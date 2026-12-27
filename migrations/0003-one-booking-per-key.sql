-- The key that a client sends with a booking, and sends again with every repeat (I3). It is on the booking itself, so
-- both are saved at the same moment. Bookings that are older than this file get a key that nobody knows.
ALTER TABLE bookings ADD COLUMN idempotency_key uuid NOT NULL DEFAULT gen_random_uuid();
-- From now on, every program that books must give a key.
ALTER TABLE bookings ALTER COLUMN idempotency_key DROP DEFAULT;
ALTER TABLE bookings ADD CONSTRAINT one_booking_per_key UNIQUE (idempotency_key);

GRANT INSERT (idempotency_key) ON bookings TO booking_app;
