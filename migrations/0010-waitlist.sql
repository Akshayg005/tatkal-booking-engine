-- The waitlist (0020). A waiting booking has no berth yet. A berth that becomes free goes to the first in line whose whole journey fits, in the
-- same transaction that frees it. The database does that itself, so it does not matter which program frees the berth.

-- Every booking now says which class it is for, because one that waits has no berth to tell.
ALTER TABLE bookings ADD COLUMN class text, ADD COLUMN waitlist_number bigint, ALTER COLUMN berth_id DROP NOT NULL;
UPDATE bookings k SET class = b.class FROM berths b WHERE b.id = k.berth_id;
ALTER TABLE berths ADD UNIQUE (id, train_number, class);
ALTER TABLE bookings
  ALTER COLUMN class SET NOT NULL,
  ADD CONSTRAINT known_class CHECK (class IN ('SL', '3A', '2A', '1A')), -- take_turn() has a number for each of these.
  ADD FOREIGN KEY (train_number, class) REFERENCES fares,
  DROP CONSTRAINT bookings_berth_id_train_number_fkey,
  ADD FOREIGN KEY (berth_id, train_number, class) REFERENCES berths (id, train_number, class),
  DROP CONSTRAINT known_status,
  ADD CONSTRAINT known_status CHECK (status IN ('waiting', 'held', 'confirmed', 'cancelled', 'expired')),
  -- Whoever waits has a place in line and no berth. Only somebody who gave up waiting may end without one.
  ADD CONSTRAINT waiting_without_a_berth CHECK (CASE status WHEN 'waiting' THEN berth_id IS NULL AND waitlist_number IS NOT NULL
    WHEN 'cancelled' THEN berth_id IS NOT NULL OR waitlist_number IS NOT NULL ELSE berth_id IS NOT NULL END);
CREATE INDEX people_in_line ON bookings (run_id, class, waitlist_number) WHERE status = 'waiting';
CREATE SEQUENCE waitlist_numbers CACHE 1; -- With a larger cache, each connection would give out numbers of its own, out of order.

ALTER TABLE outbox
  DROP CONSTRAINT outbox_kind_check,
  ADD CONSTRAINT outbox_kind_check CHECK (kind IN ('booking_confirmed', 'booking_cancelled', 'berth_offered', 'refund'));

GRANT INSERT (class) ON bookings TO booking_app;
GRANT USAGE ON SEQUENCE waitlist_numbers TO booking_app;

-- How long somebody from the waitlist has to pay (0020).
CREATE FUNCTION time_to_accept() RETURNS interval LANGUAGE sql IMMUTABLE AS $$ SELECT interval '30 minutes' $$;

-- Joining a line and giving a berth to it take turns, for each class of a train on one day. Otherwise somebody could join just after a look at an empty
-- line, and wait while a berth is free. The look must be a statement of its own after this one, in a function that is neither STABLE nor in
-- LANGUAGE sql, or it would still see the time before the wait. Ordinary buyers do not need this.
CREATE FUNCTION take_turn(run integer, class text) RETURNS void LANGUAGE sql AS $$
  SELECT pg_advisory_xact_lock(run, array_position('{SL,3A,2A,1A}'::text[], class)) $$;

-- The same steps as in 0008. New: a booking can start as waiting, and from there it can get a berth or be cancelled.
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
      IF EXISTS (SELECT FROM berths b WHERE b.train_number = NEW.train_number AND b.class = NEW.class AND NOT EXISTS (
          SELECT FROM bookings k WHERE k.run_id = NEW.run_id AND k.berth_id = b.id AND k.status IN ('held', 'confirmed')
            AND k.segments && int4range(NEW.from_stop, NEW.to_stop))) THEN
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

-- I4: gives every berth that this statement has freed to the first in line whose whole journey fits, then to the next one, until it fits nobody. One berth
-- can serve several short journeys. It runs as the owner of the tables, because neither the server nor the worker has the right to give out berths. So
-- limit_the_worker() (0009) does not see the worker in here. That is safe: nobody can call this function, it only runs after a berth was freed.
CREATE FUNCTION give_to_the_line() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  freed record;
  next_in_line uuid;
BEGIN
  -- Always in the same order. Two programs that each free berths on several trains could otherwise wait for each other's turn in a circle.
  FOR freed IN
    SELECT DISTINCT a.run_id, a.class, a.berth_id FROM before b JOIN after a USING (id)
    WHERE b.status IN ('held', 'confirmed') AND a.status NOT IN ('held', 'confirmed') ORDER BY 1, 2, 3
  LOOP
    PERFORM take_turn(freed.run_id, freed.class);
    LOOP
      SELECT w.id INTO next_in_line FROM bookings w
      WHERE w.run_id = freed.run_id AND w.class = freed.class AND w.status = 'waiting' AND NOT EXISTS (
        SELECT FROM bookings k WHERE k.run_id = freed.run_id AND k.berth_id = freed.berth_id AND k.segments && w.segments AND k.status IN ('held', 'confirmed'))
      ORDER BY w.waitlist_number LIMIT 1;
      EXIT WHEN NOT FOUND;
      BEGIN
        UPDATE bookings SET status = 'held', berth_id = freed.berth_id, hold_expires_at = now() + time_to_accept()
        WHERE id = next_in_line AND status = 'waiting'; -- They may have given up a moment ago. Then the next look finds somebody else.
        IF FOUND THEN
          INSERT INTO outbox (kind, booking_id) VALUES ('berth_offered', next_in_line);
        END IF;
      EXCEPTION
        WHEN exclusion_violation THEN
          NULL; -- An ordinary buyer has just taken another part of this berth that was free all along. Look again.
        WHEN deadlock_detected THEN
          PERFORM pg_sleep(0.05); -- Somebody waited for us while we waited for them. They go first, or we would meet again in the same circle.
      END;
    END LOOP;
  END LOOP;
  RETURN NULL;
END $$;
CREATE TRIGGER give_to_the_line AFTER UPDATE ON bookings REFERENCING OLD TABLE AS before NEW TABLE AS after
  FOR EACH STATEMENT EXECUTE FUNCTION give_to_the_line();

-- All these steps look at what others did while they waited, so none of them may run with an older view (0009).
CREATE OR REPLACE FUNCTION need_a_fresh_look() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'this step needs a read committed transaction';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER need_a_fresh_look ON bookings;
CREATE TRIGGER need_a_fresh_look BEFORE UPDATE ON bookings FOR EACH ROW WHEN (NEW.status IS DISTINCT FROM OLD.status) EXECUTE FUNCTION need_a_fresh_look();
CREATE TRIGGER need_a_fresh_look_to_wait BEFORE INSERT ON bookings FOR EACH ROW WHEN (NEW.status = 'waiting') EXECUTE FUNCTION need_a_fresh_look();
