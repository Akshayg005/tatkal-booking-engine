-- The numbers of the waiting room (0022), so that tickets stay good after a restart of the server. One row, which only ever goes up.
CREATE TABLE waiting_room (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  door bigint NOT NULL DEFAULT 0 CHECK (door >= 0),
  given bigint NOT NULL DEFAULT 0 CHECK (given >= door), -- The last number given out when this was saved.
  reserved bigint NOT NULL DEFAULT 0 CHECK (reserved BETWEEN given AND 9007199254740991) -- No higher one is given out before the next save. The limit is the highest whole number that JavaScript keeps exactly.
);
INSERT INTO waiting_room DEFAULT VALUES;

-- If they went down, the same numbers would be given out again, and somebody new would share the place of somebody who has waited for long.
CREATE FUNCTION only_upwards() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.door < OLD.door OR NEW.given < OLD.given OR NEW.reserved < OLD.reserved THEN
    RAISE EXCEPTION 'the numbers of the waiting room never go down';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER only_upwards BEFORE UPDATE ON waiting_room FOR EACH ROW EXECUTE FUNCTION only_upwards();

GRANT SELECT (door, given, reserved), UPDATE (door, given, reserved) ON waiting_room TO booking_app;
