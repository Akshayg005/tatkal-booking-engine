-- PostgreSQL plans with what it last counted, and in a rush that was before the rush. An index of only the people in line, or only the sold berths, then looks almost
-- empty, and reading all of it looks as cheap as finding one row by its id. With 16,000 people in line, each berth that was given to one of them cost 3 ms for that.
-- "status || ''" is the same text, but PostgreSQL cannot match it to such an index. So it has to use the id. The rules stay the same (0020, 0017).
-- The same trick is in src/payments.ts and src/jobs.ts.

-- As in 0011, except for that one line.
CREATE OR REPLACE FUNCTION give_to_the_line() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  freed record;
  taken int4multirange;
  next_in_line uuid;
  met_a_circle boolean := false;
BEGIN
  -- Always in the same order. Two programs that each free berths on several trains could otherwise wait for each other's turn in a circle.
  FOR freed IN
    SELECT DISTINCT a.train_number, a.run_id, a.class, a.berth_id FROM before b JOIN after a USING (id)
    WHERE b.status IN ('held', 'confirmed') AND a.status NOT IN ('held', 'confirmed') ORDER BY 2, 3, 4
  LOOP
    PERFORM take_turn(freed.run_id, freed.class);
    LOOP
      SELECT coalesce(range_agg(k.segments), '{}') INTO taken FROM bookings k
      WHERE k.run_id = freed.run_id AND k.berth_id = freed.berth_id AND k.status IN ('held', 'confirmed');
      SELECT first.id INTO next_in_line FROM stops a JOIN stops b ON b.train_number = a.train_number AND b.position > a.position, LATERAL (
        SELECT w.id, w.waitlist_number FROM bookings w
        WHERE w.run_id = freed.run_id AND w.class = freed.class AND w.from_stop = a.position AND w.to_stop = b.position AND w.status = 'waiting'
        ORDER BY w.waitlist_number LIMIT 1) first
      WHERE a.train_number = freed.train_number AND NOT taken && int4range(a.position, b.position)
      ORDER BY first.waitlist_number LIMIT 1;
      EXIT WHEN NOT FOUND;
      BEGIN
        UPDATE bookings SET status = 'held', berth_id = freed.berth_id, hold_expires_at = now() + time_to_accept()
        WHERE id = next_in_line AND status || '' = 'waiting'; -- They may have given up a moment ago. Then the next look finds somebody else.
        IF FOUND THEN
          INSERT INTO outbox (kind, booking_id) VALUES ('berth_offered', next_in_line);
        END IF;
      EXCEPTION
        WHEN exclusion_violation THEN
          NULL; -- An ordinary buyer has just taken another part of this berth that was free all along. The next look sees that, so this ends by itself.
        WHEN deadlock_detected THEN
          -- Somebody waited for us while we waited for them. This gives back what we locked since BEGIN, so if they waited for that, they can go on. If they wait
          -- for anything else of ours, we meet again. PostgreSQL needs a second to notice each circle, and our programs give up after two, so the
          -- second one undoes the whole statement. It can simply be repeated.
          IF met_a_circle THEN
            RAISE;
          END IF;
          met_a_circle := true;
          PERFORM pg_sleep(0.05);
      END;
    END LOOP;
  END LOOP;
  RETURN NULL;
END $$;

-- As in 0008, except for that one line.
CREATE OR REPLACE FUNCTION check_refund() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM lock_payment(NEW.payment_id);
  IF EXISTS (SELECT FROM payments p JOIN bookings k ON k.id = p.booking_id AND k.payment_id = p.id
      WHERE p.id = NEW.payment_id AND k.status || '' = 'confirmed') THEN
    RAISE EXCEPTION 'a payment that a booking is using cannot be refunded';
  END IF;
  RETURN NULL;
END $$;
