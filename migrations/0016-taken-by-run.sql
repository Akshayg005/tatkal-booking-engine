-- The searches for a free berth ask for the taken berths of one run. PostgreSQL multiplied the share of this run by the share of all held and confirmed bookings. If a run had very many
-- cancelled ones, and other trains were full, it expected far too much and read the whole table (0024, SEC-043). It counts the values of an index key like this one by themselves.
CREATE INDEX taken_by_run ON bookings ((CASE WHEN status IN ('held', 'confirmed') THEN run_id END)) WHERE status IN ('held', 'confirmed');

-- As in 0014, except that the list of the taken berths also asks for that key. The rules stay the same (0020).
CREATE OR REPLACE FUNCTION check_booking_step() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  over boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'waiting' THEN
      IF NEW.berth_id IS NOT NULL OR NEW.hold_expires_at IS NOT NULL THEN
        RAISE EXCEPTION 'a booking that waits has no berth and no deadline';
      END IF;
      PERFORM take_turn(NEW.run_id, NEW.class);
      IF EXISTS (SELECT FROM berths b WHERE b.train_number = NEW.train_number AND b.class = NEW.class AND b.id NOT IN (
          SELECT k.berth_id FROM bookings k WHERE k.run_id = NEW.run_id AND CASE WHEN k.status IN ('held', 'confirmed') THEN k.run_id END = NEW.run_id
            AND k.status IN ('held', 'confirmed') AND k.berth_id IS NOT NULL AND k.segments && int4range(NEW.from_stop, NEW.to_stop))) THEN
        RETURN NULL; -- Nobody waits while a berth is free. Leaves the row out without an error, so that the server goes and books it.
      END IF;
      NEW.waitlist_number := nextval('waitlist_numbers'); -- In this turn, so the numbers are in the order of joining. A clock could give two people the same time.
    ELSIF NEW.status <> 'held' OR NEW.hold_expires_at IS NULL
        OR NEW.hold_expires_at NOT BETWEEN now() AND now() + interval '1 hour' THEN
      RAISE EXCEPTION 'a new booking is a hold that ends within an hour';
    ELSE
      NEW.class := (SELECT b.class FROM berths b WHERE b.id = NEW.berth_id);
    END IF;
    NEW.fare_paise := (NEW.to_stop - NEW.from_stop) * (
      SELECT f.paise_per_part FROM fares f WHERE f.train_number = NEW.train_number AND f.class = NEW.class);
    RETURN NEW;
  END IF;
  IF (OLD.status, NEW.status) = ('held', 'confirmed') THEN
    PERFORM lock_payment(NEW.payment_id);
  END IF;
  over := clock_timestamp() >= OLD.hold_expires_at;
  IF (OLD.status, NEW.status) = ('waiting', 'held') THEN
    IF NEW.hold_expires_at IS NULL OR NEW.hold_expires_at NOT BETWEEN now() AND now() + interval '1 hour' THEN
      RAISE EXCEPTION 'a berth from the waitlist is a hold that ends within an hour';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.hold_expires_at IS DISTINCT FROM OLD.hold_expires_at THEN
    RAISE EXCEPTION 'the deadline of a hold cannot be moved';
  END IF;
  IF NEW.berth_id IS DISTINCT FROM OLD.berth_id THEN
    RAISE EXCEPTION 'the berth of a booking cannot be changed';
  END IF;
  IF NEW.status = OLD.status THEN
    IF NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at THEN
      RAISE EXCEPTION 'the time of a cancellation cannot be changed';
    END IF;
  ELSIF (OLD.status, NEW.status) NOT IN
      (('held', 'confirmed'), ('held', 'expired'), ('held', 'cancelled'), ('confirmed', 'cancelled'), ('waiting', 'cancelled')) THEN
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
