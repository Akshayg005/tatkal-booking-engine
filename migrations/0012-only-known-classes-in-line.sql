-- take_turn() (0011) wrote down any text as a class, and booking_app cannot remove such rows. The same four classes as for berths.
DELETE FROM lines WHERE class NOT IN ('SL', '3A', '2A', '1A');
ALTER TABLE lines ADD CONSTRAINT known_class CHECK (class IN ('SL', '3A', '2A', '1A'));
