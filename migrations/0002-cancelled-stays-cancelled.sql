-- The server's user may write cancelled_at, so without this rule it could also bring a cancelled booking back.
CREATE FUNCTION refuse_new_cancelled_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'a cancelled booking stays cancelled';
END $$;

CREATE TRIGGER cancelled_stays_cancelled
  BEFORE UPDATE ON bookings FOR EACH ROW
  WHEN (OLD.cancelled_at IS NOT NULL AND NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at)
  EXECUTE FUNCTION refuse_new_cancelled_at();
