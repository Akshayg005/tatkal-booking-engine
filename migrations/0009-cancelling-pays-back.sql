-- A paid booking that is cancelled always gets its refund, and the passenger a message (I6). The database writes both itself, so it does not
-- matter who cancels. After the step, because until then the booking still uses its payment, and the refund would be refused.
CREATE FUNCTION pay_back() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO outbox (kind, booking_id, payment_id) VALUES ('refund', NEW.id, NEW.payment_id);
  INSERT INTO outbox (kind, booking_id) VALUES ('booking_cancelled', NEW.id); -- They were told of the confirmation.
  RETURN NULL;
END $$;
CREATE TRIGGER pay_back AFTER UPDATE ON bookings FOR EACH ROW
  WHEN (OLD.status = 'confirmed' AND NEW.status = 'cancelled' AND NEW.payment_id IS NOT NULL) EXECUTE FUNCTION pay_back();

-- The right to change a status covers every step, but the worker needs only one.
CREATE FUNCTION limit_the_worker() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'booking_worker' THEN
    RAISE EXCEPTION 'the worker only ends holds';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER limit_the_worker BEFORE UPDATE ON bookings FOR EACH ROW
  WHEN (NEW.status IS DISTINCT FROM OLD.status AND NEW.status <> 'expired') EXECUTE FUNCTION limit_the_worker();

-- Using and refunding a payment lock it first, and then look at what the other one did (0008). In every other mode, that look shows the time when the
-- transaction began, so both would be allowed.
CREATE FUNCTION need_a_fresh_look() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'a payment can only be used or refunded in a read committed transaction';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER need_a_fresh_look BEFORE UPDATE ON bookings FOR EACH ROW
  WHEN (OLD.status = 'held' AND NEW.status = 'confirmed') EXECUTE FUNCTION need_a_fresh_look();
CREATE TRIGGER need_a_fresh_look BEFORE INSERT ON outbox FOR EACH ROW WHEN (NEW.kind = 'refund') EXECUTE FUNCTION need_a_fresh_look();
