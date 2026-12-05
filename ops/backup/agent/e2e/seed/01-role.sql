-- Synthetic e2e seed shared by the three databases. No real data.
CREATE ROLE silmer_backup LOGIN PASSWORD 'synthetic-e2e-backup-only';
GRANT pg_read_all_data TO silmer_backup;

CREATE TABLE public.synthetic_rows (
  id integer PRIMARY KEY,
  label text NOT NULL
);
INSERT INTO public.synthetic_rows (id, label)
SELECT g, 'synthetic-row-' || g FROM generate_series(1, 200) AS g;
