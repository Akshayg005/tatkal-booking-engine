-- For turns that were renewed with "busy" (0022): how many seconds the door of the waiting room has been open, ever. A renewed turn is good for 60 of them, also after a restart.
ALTER TABLE waiting_room ADD COLUMN open_seconds bigint NOT NULL DEFAULT 0 CHECK (open_seconds BETWEEN 0 AND 9007199254740991);

-- As in 0015, and the new number as well. If it went down, turns that are over would be good again.
CREATE OR REPLACE FUNCTION only_upwards() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.door < OLD.door OR NEW.given < OLD.given OR NEW.reserved < OLD.reserved OR NEW.open_seconds < OLD.open_seconds THEN
    RAISE EXCEPTION 'the numbers of the waiting room never go down';
  END IF;
  RETURN NEW;
END $$;

GRANT SELECT (open_seconds), UPDATE (open_seconds) ON waiting_room TO booking_app;
