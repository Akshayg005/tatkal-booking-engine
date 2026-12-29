-- Each payment is stored once, and is either used for its booking or refunded (0017). Events wait in the outbox (0018).

CREATE TABLE payments (
  id text PRIMARY KEY, -- The provider's own number, so a repeated message finds it here.
  booking_id uuid NOT NULL, -- What the provider says. There may be no such booking.
  amount_paise integer NOT NULL CHECK (amount_paise > 0),
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, booking_id, amount_paise) -- Only for the foreign key below.
);

-- I3: a booking can only carry a payment that was made for it, of exactly its price. So one payment never confirms two bookings.
ALTER TABLE bookings
  ADD COLUMN payment_id text,
  ADD CONSTRAINT paid_for_this_booking FOREIGN KEY (payment_id, id, fare_paise) REFERENCES payments (id, booking_id, amount_paise);

CREATE TABLE outbox (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  kind text NOT NULL CHECK (kind IN ('booking_confirmed', 'refund')),
  booking_id uuid NOT NULL,
  payment_id text REFERENCES payments CHECK (kind <> 'refund' OR payment_id IS NOT NULL),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX one_refund_per_payment ON outbox (payment_id) WHERE kind = 'refund';

GRANT SELECT, INSERT (id, booking_id, amount_paise) ON payments TO booking_app;
GRANT SELECT, INSERT (kind, booking_id, payment_id) ON outbox TO booking_app;
GRANT UPDATE (payment_id) ON bookings TO booking_app;
-- From now on the trigger writes these two.
REVOKE INSERT (fare_paise), UPDATE (cancelled_at) ON bookings FROM booking_app;

-- The same steps as in 0004. New: the database works out the price and the time of a cancellation itself, only a payment confirms,
-- and the real clock decides. now() would not do, because it stays at the start of a transaction. PostgreSQL calls this function
-- once it has locked the row, so nothing can wait between this look at the clock and the change.
CREATE OR REPLACE FUNCTION check_booking_step() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  over CONSTANT boolean := TG_OP = 'UPDATE' AND clock_timestamp() >= OLD.hold_expires_at;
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
  ELSIF NEW.status = 'cancelled' THEN
    NEW.cancelled_at := now();
  END IF;
  IF NEW.payment_id IS DISTINCT FROM OLD.payment_id AND (OLD.status, NEW.status) <> ('held', 'confirmed') THEN
    RAISE EXCEPTION 'the payment of a booking cannot be changed';
  END IF;
  RETURN NEW;
END $$;
