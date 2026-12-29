-- The worker logs in as a user of its own (0011). The server is the part that the internet can reach, and it never touches a job again
-- once it is written, so it loses that right.
DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO booking_worker', current_database());
END $$;
REVOKE UPDATE (next_try_at, attempts, done_at) ON outbox FROM booking_app;
GRANT SELECT, UPDATE (next_try_at, attempts, done_at) ON outbox TO booking_worker;
GRANT SELECT ON payments TO booking_worker;
GRANT SELECT (id, status, hold_expires_at, passenger_name, payment_id), UPDATE (status) ON bookings TO booking_worker;

-- Refunds and messages are taken separately, so that neither has to wait for the other. "attempts" has limits, because one row with a number
-- that is too large to count on would make every query that takes jobs fail.
ALTER TABLE outbox
  DROP CONSTRAINT outbox_kind_check,
  ADD CONSTRAINT outbox_kind_check CHECK (kind IN ('booking_confirmed', 'booking_cancelled', 'refund')),
  ADD CHECK (attempts BETWEEN 0 AND 1000000);
DROP INDEX jobs_to_do;
CREATE INDEX jobs_to_do ON outbox ((kind = 'refund'), next_try_at) WHERE done_at IS NULL;

CREATE FUNCTION refuse_to_reopen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'a job that is done cannot be changed';
END $$;
CREATE TRIGGER refuse_to_reopen BEFORE UPDATE ON outbox FOR EACH ROW WHEN (OLD.done_at IS NOT NULL) EXECUTE FUNCTION refuse_to_reopen();

-- A payment is either used or refunded, never both (I6), also when somebody tries both at the same moment. So both steps lock the payment
-- first, and the second one then sees what the first one did. That works only while the lock and the look are two statements in a function that
-- is neither STABLE nor in LANGUAGE sql: otherwise the look would still see the time before the wait. Locking a row needs a right to change it, which nobody but the owner
-- has, so this one function runs as the owner.
CREATE FUNCTION lock_payment(number text) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$ SELECT FROM public.payments WHERE id = number FOR NO KEY UPDATE $$;
REVOKE EXECUTE ON FUNCTION lock_payment FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lock_payment TO booking_app;

CREATE OR REPLACE FUNCTION check_refund() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM lock_payment(NEW.payment_id);
  IF EXISTS (SELECT FROM payments p JOIN bookings k ON k.id = p.booking_id AND k.payment_id = p.id
      WHERE p.id = NEW.payment_id AND k.status = 'confirmed') THEN
    RAISE EXCEPTION 'a payment that a booking is using cannot be refunded';
  END IF;
  RETURN NULL;
END $$;

-- The same steps as in 0005. New: a payment with a refund confirms nothing. Waiting for its lock comes before the look at the clock.
CREATE OR REPLACE FUNCTION check_booking_step() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  over boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'held' OR NEW.hold_expires_at IS NULL
        OR NEW.hold_expires_at NOT BETWEEN now() AND now() + interval '1 hour' THEN
      RAISE EXCEPTION 'a new booking is a hold that ends within an hour';
    END IF;
    NEW.fare_paise := (NEW.to_stop - NEW.from_stop) * (
      SELECT f.paise_per_part FROM berths b JOIN fares f USING (train_number, class) WHERE b.id = NEW.berth_id);
    RETURN NEW;
  END IF;
  IF (OLD.status, NEW.status) = ('held', 'confirmed') THEN
    PERFORM lock_payment(NEW.payment_id);
  END IF;
  over := clock_timestamp() >= OLD.hold_expires_at;
  IF NEW.hold_expires_at IS DISTINCT FROM OLD.hold_expires_at THEN
    RAISE EXCEPTION 'the deadline of a hold cannot be moved';
  END IF;
  IF NEW.status = OLD.status THEN
    IF NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at THEN
      RAISE EXCEPTION 'the time of a cancellation cannot be changed';
    END IF;
  ELSIF (OLD.status, NEW.status) NOT IN
      (('held', 'confirmed'), ('held', 'expired'), ('held', 'cancelled'), ('confirmed', 'cancelled')) THEN
    RAISE EXCEPTION 'a booking cannot go from % to %', OLD.status, NEW.status;
  ELSIF NEW.status = 'expired' AND NOT over THEN
    RAISE EXCEPTION 'this hold is not over yet';
  ELSIF OLD.status = 'held' AND NEW.status <> 'expired' AND over THEN
    RETURN NULL; -- Skips this change without an error, so that the statement goes on and can refund the payment (I6).
  ELSIF NEW.status = 'confirmed' AND NEW.payment_id IS NULL THEN
    RAISE EXCEPTION 'only a payment confirms a booking';
  ELSIF NEW.status = 'confirmed' AND EXISTS (SELECT FROM outbox WHERE payment_id = NEW.payment_id AND kind = 'refund') THEN
    RAISE EXCEPTION 'a payment that is refunded cannot confirm a booking';
  ELSIF NEW.status = 'cancelled' THEN
    NEW.cancelled_at := now();
  END IF;
  IF NEW.payment_id IS DISTINCT FROM OLD.payment_id AND (OLD.status, NEW.status) <> ('held', 'confirmed') THEN
    RAISE EXCEPTION 'the payment of a booking cannot be changed';
  END IF;
  RETURN NEW;
END $$;
