-- An invented train, so that a freshly started service has something to book. Safe to run again.
INSERT INTO trains VALUES ('99001', 'Demo Express') ON CONFLICT DO NOTHING;
INSERT INTO stops VALUES ('99001', 0, 'NDLS'), ('99001', 1, 'CNB'), ('99001', 2, 'PRYJ'), ('99001', 3, 'DDU')
  ON CONFLICT DO NOTHING;
INSERT INTO runs (train_number, departs_on) VALUES ('99001', '2030-01-01') ON CONFLICT DO NOTHING;
INSERT INTO fares VALUES ('99001', 'SL', 15000), ('99001', '3A', 40000) ON CONFLICT DO NOTHING;
INSERT INTO berths (train_number, class, coach, number)
  SELECT '99001', class, coach, number
  FROM (VALUES ('SL', 'S1', 72), ('3A', 'B1', 64)) AS coaches (class, coach, size), generate_series(1, size) AS number
  ON CONFLICT DO NOTHING;
