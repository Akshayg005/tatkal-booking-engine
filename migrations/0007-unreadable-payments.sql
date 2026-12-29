-- A payment whose booking id nobody can read is stored without one, so that it can be refunded like any other that is not used (I6).
ALTER TABLE payments ALTER booking_id DROP NOT NULL;
ALTER TABLE outbox ALTER booking_id DROP NOT NULL, ADD CHECK (kind = 'refund' OR booking_id IS NOT NULL);
