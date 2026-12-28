-- Migration: Allow 100% full concurrent ('Rangkap Jabatan Penuh') assignments
-- Keeps strict < 100% constraint for 'mutation' and 'secondary' (Durasi Tidak Penuh),
-- while allowing up to 100% for 'concurrent' (e.g. Direktur + Unit Medis).

ALTER TABLE public.t_employee_period_assignments
  DROP CONSTRAINT IF EXISTS t_employee_period_assignments_partial_duration_percentage_check;

ALTER TABLE public.t_employee_period_assignments
  ADD CONSTRAINT chk_emp_period_assignment_pct CHECK (
    (assignment_type = 'concurrent' AND partial_duration_percentage > 0 AND partial_duration_percentage <= 100)
    OR
    (assignment_type <> 'concurrent' AND partial_duration_percentage > 0 AND partial_duration_percentage < 100)
  );

