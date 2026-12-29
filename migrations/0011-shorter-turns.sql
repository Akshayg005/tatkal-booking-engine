-- Freeing berths beside a long line, and beside somebody who gets in the way (0020). The rules of who gets a berth stay the same.

-- One row for each class of a train on one day that somebody has waited for. It only exists to be locked, and only the owner may touch it. In 0010 the turn
-- was a lock that every database user could take and keep.
CREATE TABLE lines (
  run_id integer REFERENCES runs,
  class text,
  PRIMARY KEY (run_id, class)
);

-- Everything that 0010 says about the turn still holds: whoever looks afterwards must do so in a statement of its own.
CREATE OR REPLACE FUNCTION take_turn(run integer, class text) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  INSERT INTO public.lines VALUES ($1, $2) ON CONFLICT DO NOTHING;
  SELECT FROM public.lines l WHERE l.run_id = $1 AND l.class = $2 FOR UPDATE $$;
REVOKE EXECUTE ON FUNCTION take_turn FROM PUBLIC;
GRANT EXECUTE ON FUNCTION take_turn TO booking_app; -- For joining a line. The worker only frees berths, and give_to_the_line() runs as the owner.

-- The first in line for each journey, so that nobody has to read the whole line.
DROP INDEX people_in_line;
CREATE INDEX people_in_line ON bookings (run_id, class, from_stop, to_stop, waitlist_number) WHERE status = 'waiting';

-- The worker ends holds for one class of one train at a time.
GRANT SELECT (run_id, class) ON bookings TO booking_worker;

-- Both programs look at the start whether the tables are new enough for them (src/check-tables.ts).
GRANT SELECT (name) ON migrations TO booking_app, booking_worker;

-- I4: the same as in 0010. New: it asks for the first in line of each journey that fits, instead of reading the line until somebody fits. A train has few
-- journeys (190 with 20 stops), so the length of the line no longer matters. And it meets a circle of waiting only once.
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
        WHERE id = next_in_line AND status = 'waiting'; -- They may have given up a moment ago. Then the next look finds somebody else.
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
