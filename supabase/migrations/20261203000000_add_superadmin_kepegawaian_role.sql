-- Add 'superadmin_kepegawaian' role support to m_employees and RLS policies

-- 1. Update CHECK constraint on m_employees.role
ALTER TABLE public.m_employees
DROP CONSTRAINT IF EXISTS m_employees_role_check;

ALTER TABLE public.m_employees
ADD CONSTRAINT m_employees_role_check
CHECK (role IN ('superadmin', 'superadmin_kepegawaian', 'unit_manager', 'employee'));

-- 2. Helper function to check if current user is superadmin_kepegawaian
CREATE OR REPLACE FUNCTION public.is_superadmin_kepegawaian()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
AS $function$
BEGIN
  RETURN (
    COALESCE((auth.jwt() -> 'user_metadata' ->> 'role') = 'superadmin_kepegawaian', false)
    OR COALESCE((auth.jwt() -> 'app_metadata' ->> 'role') = 'superadmin_kepegawaian', false)
    OR EXISTS (
      SELECT 1 FROM public.m_employees
      WHERE (user_id = auth.uid() OR email = auth.jwt() ->> 'email')
        AND role = 'superadmin_kepegawaian'
        AND is_active = true
    )
  );
END;
$function$;

-- 3. Grant superadmin_kepegawaian full RLS access on m_employees (for /pegawai management)
DROP POLICY IF EXISTS "Superadmin kepegawaian full access on employees" ON public.m_employees;
CREATE POLICY "Superadmin kepegawaian full access on employees"
ON public.m_employees
FOR ALL
USING (public.is_superadmin_kepegawaian())
WITH CHECK (public.is_superadmin_kepegawaian());

