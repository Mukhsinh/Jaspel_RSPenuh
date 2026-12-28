-- Migration: Multi-Unit Period Assignments (Durasi Tidak Penuh / Mutasi Tengah Bulan)
-- Allows a single employee to appear in 2 (or more) units within the same period
-- specifically for partial duration ('Durasi Tidak Penuh'), while keeping m_employees
-- and t_employee_period_snapshots strictly 1 primary unit per employee per period.

CREATE TABLE IF NOT EXISTS public.t_employee_period_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  period VARCHAR(7) NOT NULL, -- 'YYYY-MM' e.g. '2026-04'
  employee_id UUID NOT NULL REFERENCES public.m_employees(id) ON DELETE CASCADE,
  unit_id UUID NOT NULL REFERENCES public.m_units(id) ON DELETE RESTRICT,
  partial_duration_percentage NUMERIC NOT NULL DEFAULT 50 CHECK (partial_duration_percentage > 0 AND partial_duration_percentage < 100),
  assignment_type VARCHAR(50) NOT NULL DEFAULT 'secondary', -- 'secondary' | 'mutation'
  notes TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by VARCHAR(255),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_emp_period_unit_assignment UNIQUE (period, employee_id, unit_id)
);

CREATE INDEX IF NOT EXISTS idx_emp_period_assign_period ON public.t_employee_period_assignments (period);
CREATE INDEX IF NOT EXISTS idx_emp_period_assign_period_unit ON public.t_employee_period_assignments (period, unit_id);
CREATE INDEX IF NOT EXISTS idx_emp_period_assign_period_emp ON public.t_employee_period_assignments (period, employee_id);
CREATE INDEX IF NOT EXISTS idx_emp_period_assign_active ON public.t_employee_period_assignments (period, is_active);

ALTER TABLE public.t_employee_period_assignments ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 't_employee_period_assignments'
      AND policyname = 'Allow read t_employee_period_assignments'
  ) THEN
    CREATE POLICY "Allow read t_employee_period_assignments"
      ON public.t_employee_period_assignments
      FOR SELECT
      USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 't_employee_period_assignments'
      AND policyname = 'Allow all t_employee_period_assignments for authenticated'
  ) THEN
    CREATE POLICY "Allow all t_employee_period_assignments for authenticated"
      ON public.t_employee_period_assignments
      FOR ALL
      TO authenticated
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;

