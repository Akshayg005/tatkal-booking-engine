-- Lets a GiST index hold ordinary numbers next to ranges, which the rule at the end of this file needs.
CREATE EXTENSION btree_gist;

CREATE TABLE trains (
  number text PRIMARY KEY CHECK (number ~ '^[0-9]{5}$'),
  name text NOT NULL
);

-- Position 0 is where the train starts.
CREATE TABLE stops (
  train_number text NOT NULL REFERENCES trains,
  position integer NOT NULL CHECK (position >= 0),
  station text NOT NULL CHECK (station ~ '^[A-Z]{1,5}$'),
  PRIMARY KEY (train_number, position),
  UNIQUE (train_number, station)
);

-- One train on one day.
CREATE TABLE runs (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  train_number text NOT NULL REFERENCES trains,
  departs_on date NOT NULL,
  UNIQUE (train_number, departs_on),
  UNIQUE (id, train_number)
);

CREATE TABLE berths (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  train_number text NOT NULL REFERENCES trains,
  class text NOT NULL CHECK (class IN ('SL', '3A', '2A', '1A')),
  coach text NOT NULL,
  number integer NOT NULL CHECK (number > 0),
  UNIQUE (train_number, coach, number),
  UNIQUE (id, train_number)
);

CREATE TABLE bookings (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  train_number text NOT NULL,
  run_id integer NOT NULL,
  berth_id integer NOT NULL,
  from_stop integer NOT NULL,
  to_stop integer NOT NULL,
  -- Includes the first stop and leaves out the last, so one passenger can board where another gets off.
  segments int4range NOT NULL GENERATED ALWAYS AS (int4range(from_stop, to_stop, '[)')) STORED,
  passenger_name text NOT NULL CHECK (length(passenger_name) BETWEEN 1 AND 100),
  booked_at timestamptz NOT NULL DEFAULT now(),
  cancelled_at timestamptz,
  CHECK (from_stop < to_stop),
  -- The run, the berth and both stops must belong to the same train.
  FOREIGN KEY (run_id, train_number) REFERENCES runs (id, train_number),
  FOREIGN KEY (berth_id, train_number) REFERENCES berths (id, train_number),
  FOREIGN KEY (train_number, from_stop) REFERENCES stops (train_number, position),
  FOREIGN KEY (train_number, to_stop) REFERENCES stops (train_number, position),
  -- I1: on one run, two active bookings of the same berth can never overlap.
  CONSTRAINT no_berth_sold_twice
    EXCLUDE USING gist (run_id WITH =, berth_id WITH =, segments WITH &&) WHERE (cancelled_at IS NULL)
);

-- PostgreSQL lets everyone connect to a new database and make temporary tables in it, unless told otherwise.
DO $$ BEGIN
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO booking_app', current_database());
END $$;

-- The server may read everything, add bookings and cancel them. It can never delete or rewrite one.
GRANT SELECT ON trains, stops, runs, berths, bookings TO booking_app;
GRANT INSERT (train_number, run_id, berth_id, from_stop, to_stop, passenger_name) ON bookings TO booking_app;
GRANT UPDATE (cancelled_at) ON bookings TO booking_app;
