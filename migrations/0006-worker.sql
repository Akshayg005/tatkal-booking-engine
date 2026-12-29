-- The outbox is also the job queue (0019). Taking a job moves its next try into the future, so a job is never lost with its worker.
ALTER TABLE outbox
  ADD COLUMN next_try_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN done_at timestamptz;
CREATE INDEX jobs_to_do ON outbox (next_try_at) WHERE done_at IS NULL;
CREATE INDEX holds_by_deadline ON bookings (hold_expires_at) WHERE status = 'held';

GRANT UPDATE (next_try_at, attempts, done_at) ON outbox TO booking_app;

-- The worker pays every refund that is written here, so the database accepts one only for a payment that no booking is using. This
-- runs at the end of the statement: when a paid booking is cancelled, one statement gives up the booking and writes the refund.
CREATE FUNCTION check_refund() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT FROM payments p JOIN bookings k ON k.id = p.booking_id AND k.payment_id = p.id
      WHERE p.id = NEW.payment_id AND k.status = 'confirmed') THEN
    RAISE EXCEPTION 'a payment that a booking is using cannot be refunded';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER check_refund AFTER INSERT ON outbox FOR EACH ROW WHEN (NEW.kind = 'refund') EXECUTE FUNCTION check_refund();
