-- A booking starts as a hold with a deadline, and has a price (0016, 0017).

-- Invented prices, in paise, for each part of a journey between two stops.
CREATE TABLE fares (
  train_number text NOT NULL REFERENCES trains,
  class text NOT NULL,
  paise_per_part integer NOT NULL CHECK (paise_per_part > 0),
  PRIMARY KEY (train_number, class)
);
INSERT INTO fares SELECT DISTINCT train_number, class,
  CASE class WHEN 'SL' THEN 15000 WHEN '3A' THEN 40000 WHEN '2A' THEN 60000 ELSE 100000 END FROM berths;
-- So a berth without a price can never be sold.
ALTER TABLE berths ADD FOREIGN KEY (train_number, class) REFERENCES fares;
GRANT SELECT ON fares TO booking_app;

-- Bookings that are older than this file were sold without a hold or a price.
ALTER TABLE bookings
  ADD COLUMN status text NOT NULL DEFAULT 'confirmed',
  ADD COLUMN hold_expires_at timestamptz,
  ADD COLUMN fare_paise integer CHECK (fare_paise > 0);
UPDATE bookings SET status = 'cancelled' WHERE cancelled_at IS NOT NULL;

DROP TRIGGER cancelled_stays_cancelled ON bookings;
DROP FUNCTION refuse_new_cancelled_at;

ALTER TABLE bookings
  ALTER COLUMN status DROP DEFAULT,
  ADD CONSTRAINT known_status CHECK (status IN ('held', 'confirmed', 'cancelled', 'expired')),
  ADD CONSTRAINT cancelled_has_a_time CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  -- I1: the same rule as before. Holds and bookings both keep the berth, whether the hold is over or not.
  DROP CONSTRAINT no_berth_sold_twice,
  ADD CONSTRAINT no_berth_sold_twice
    EXCLUDE USING gist (run_id WITH =, berth_id WITH =, segments WITH &&) WHERE (status IN ('held', 'confirmed'));

-- I2: a hold ends once, in one of three ways. This holds for every program, whatever it asks for.
CREATE FUNCTION check_booking_step() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'held' OR NEW.hold_expires_at IS NULL OR NEW.fare_paise IS NULL THEN
      RAISE EXCEPTION 'a new booking is a hold, with a deadline and a price';
    END IF;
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
  ELSIF OLD.status = 'held' AND NEW.status <> 'expired' AND now() >= OLD.hold_expires_at THEN
    RAISE EXCEPTION 'this hold is over';
  ELSIF NEW.status = 'expired' AND now() < OLD.hold_expires_at THEN
    RAISE EXCEPTION 'this hold is not over yet';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER booking_steps BEFORE INSERT OR UPDATE ON bookings FOR EACH ROW EXECUTE FUNCTION check_booking_step();

GRANT INSERT (status, hold_expires_at, fare_paise), UPDATE (status) ON bookings TO booking_app;
