-- Add partial duration ('Durasi Tidak Penuh') columns for all units in KPI assessments
ALTER TABLE t_kpi_assessments ADD COLUMN IF NOT EXISTS is_partial_duration BOOLEAN DEFAULT false;
ALTER TABLE t_kpi_assessments ADD COLUMN IF NOT EXISTS partial_duration_percentage NUMERIC DEFAULT 100;

