-- Migration 0001: Validadores CPF/CNPJ e schema Multi-Tenant (Fase 1)

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- ============================================================================
-- Validadores SQL imutaveis (CPF e CNPJ)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.is_valid_cpf(p_cpf text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
STRICT
SET search_path = ''
AS $$
DECLARE
  v_digits integer[];
  v_sum integer;
  v_rem integer;
  v_d1 integer;
  v_d2 integer;
  i integer;
BEGIN
  IF p_cpf !~ '^[0-9]{11}$' THEN
    RETURN false;
  END IF;

  IF p_cpf ~ '^([0-9])\1{10}$' THEN
    RETURN false;
  END IF;

  v_digits := ARRAY(
    SELECT substring(p_cpf FROM g FOR 1)::integer
    FROM generate_series(1, 11) AS g
  );

  v_sum := 0;
  FOR i IN 1..9 LOOP
    v_sum := v_sum + v_digits[i] * (11 - i);
  END LOOP;
  v_rem := (v_sum * 10) % 11;
  v_d1 := CASE WHEN v_rem = 10 THEN 0 ELSE v_rem END;

  IF v_d1 <> v_digits[10] THEN
    RETURN false;
  END IF;

  v_sum := 0;
  FOR i IN 1..10 LOOP
    v_sum := v_sum + v_digits[i] * (12 - i);
  END LOOP;
  v_rem := (v_sum * 10) % 11;
  v_d2 := CASE WHEN v_rem = 10 THEN 0 ELSE v_rem END;

  RETURN v_d2 = v_digits[11];
END;
$$;

CREATE OR REPLACE FUNCTION public.is_valid_cnpj(p_cnpj text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
STRICT
SET search_path = ''
AS $$
DECLARE
  v_digits integer[];
  v_weights1 integer[] := ARRAY[5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  v_weights2 integer[] := ARRAY[6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  v_sum integer;
  v_rem integer;
  v_d1 integer;
  v_d2 integer;
  i integer;
BEGIN
  IF p_cnpj !~ '^[0-9]{14}$' THEN
    RETURN false;
  END IF;

  IF p_cnpj ~ '^([0-9])\1{13}$' THEN
    RETURN false;
  END IF;

  v_digits := ARRAY(
    SELECT substring(p_cnpj FROM g FOR 1)::integer
    FROM generate_series(1, 14) AS g
  );

  v_sum := 0;
  FOR i IN 1..12 LOOP
    v_sum := v_sum + v_digits[i] * v_weights1[i];
  END LOOP;
  v_rem := v_sum % 11;
  v_d1 := CASE WHEN v_rem < 2 THEN 0 ELSE 11 - v_rem END;

  IF v_d1 <> v_digits[13] THEN
    RETURN false;
  END IF;

  v_sum := 0;
  FOR i IN 1..13 LOOP
    v_sum := v_sum + v_digits[i] * v_weights2[i];
  END LOOP;
  v_rem := v_sum % 11;
  v_d2 := CASE WHEN v_rem < 2 THEN 0 ELSE 11 - v_rem END;

  RETURN v_d2 = v_digits[14];
END;
$$;

-- ============================================================================
-- Tabelas Multi-Tenant
-- ============================================================================

CREATE TABLE public.organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(trim(name)) > 0),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$'),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.companies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  legal_name text NOT NULL CHECK (char_length(trim(legal_name)) > 0),
  trade_name text NOT NULL CHECK (char_length(trim(trade_name)) > 0),
  cnpj char(14) NOT NULL CHECK (public.is_valid_cnpj(cnpj)),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT companies_id_org_unique UNIQUE (id, organization_id)
);

CREATE UNIQUE INDEX ux_companies_org_cnpj_active
  ON public.companies (organization_id, cnpj)
  WHERE active = true;

CREATE INDEX idx_companies_org
  ON public.companies (organization_id);

CREATE TABLE public.branches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  company_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(trim(name)) > 0),
  timezone text NOT NULL DEFAULT 'America/Sao_Paulo',
  latitude double precision NULL CHECK (latitude IS NULL OR (latitude >= -90 AND latitude <= 90)),
  longitude double precision NULL CHECK (longitude IS NULL OR (longitude >= -180 AND longitude <= 180)),
  geofence_radius_meters integer NULL CHECK (geofence_radius_meters IS NULL OR geofence_radius_meters > 0),
  geofence_mode text NOT NULL DEFAULT 'AUDIT' CHECK (geofence_mode IN ('STRICT', 'AUDIT', 'NONE')),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT branches_company_org_fk
    FOREIGN KEY (company_id, organization_id)
    REFERENCES public.companies(id, organization_id),
  CONSTRAINT branches_id_company_org_unique
    UNIQUE (id, company_id, organization_id),
  CONSTRAINT branches_geofence_coords_check
    CHECK (
      geofence_mode = 'NONE'
      OR (latitude IS NOT NULL AND longitude IS NOT NULL AND geofence_radius_meters IS NOT NULL)
    )
);

CREATE INDEX idx_branches_org_company
  ON public.branches (organization_id, company_id);

CREATE TABLE public.work_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  name text NOT NULL CHECK (char_length(trim(name)) > 0),
  schedule_type text NOT NULL CHECK (schedule_type IN ('5x2', '6x1', '12x36', 'flexible')),
  daily_expected_minutes integer NOT NULL CHECK (daily_expected_minutes > 0 AND daily_expected_minutes <= 1440),
  break_minutes integer NOT NULL DEFAULT 60 CHECK (break_minutes >= 0 AND break_minutes <= 240),
  entry_time time NULL,
  exit_time time NULL,
  tolerance_per_punch_minutes integer NOT NULL DEFAULT 5 CHECK (tolerance_per_punch_minutes >= 0 AND tolerance_per_punch_minutes <= 15),
  tolerance_daily_minutes integer NOT NULL DEFAULT 10 CHECK (tolerance_daily_minutes >= 0 AND tolerance_daily_minutes <= 30),
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT work_schedules_id_org_unique UNIQUE (id, organization_id),
  CONSTRAINT work_schedules_fixed_times_check
    CHECK (schedule_type = 'flexible' OR (entry_time IS NOT NULL AND exit_time IS NOT NULL))
);

CREATE INDEX idx_work_schedules_org
  ON public.work_schedules (organization_id);

CREATE TABLE public.organization_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  user_id uuid NOT NULL REFERENCES auth.users(id),
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'hr', 'manager', 'employee')),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT organization_members_org_user_unique UNIQUE (organization_id, user_id)
);

CREATE INDEX idx_org_members_user_org
  ON public.organization_members (user_id, organization_id)
  WHERE active = true;

CREATE INDEX idx_org_members_org
  ON public.organization_members (organization_id);

CREATE TABLE public.employees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  company_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  work_schedule_id uuid NOT NULL,
  user_id uuid NULL REFERENCES auth.users(id),
  full_name text NOT NULL CHECK (char_length(trim(full_name)) > 0),
  cpf char(11) NOT NULL CHECK (public.is_valid_cpf(cpf)),
  pis_nis char(11) NULL CHECK (pis_nis IS NULL OR pis_nis ~ '^[0-9]{11}$'),
  admission_date date NOT NULL,
  terminated_at date NULL,
  geofence_mode_override text NULL CHECK (geofence_mode_override IN ('STRICT', 'AUDIT', 'NONE')),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT employees_branch_company_org_fk
    FOREIGN KEY (branch_id, company_id, organization_id)
    REFERENCES public.branches(id, company_id, organization_id),
  CONSTRAINT employees_schedule_org_fk
    FOREIGN KEY (work_schedule_id, organization_id)
    REFERENCES public.work_schedules(id, organization_id),
  CONSTRAINT employees_id_company_org_unique
    UNIQUE (id, company_id, organization_id),
  CONSTRAINT employees_dates_check
    CHECK (terminated_at IS NULL OR terminated_at >= admission_date)
);

CREATE UNIQUE INDEX ux_employees_company_cpf_active
  ON public.employees (company_id, cpf)
  WHERE active = true;

CREATE UNIQUE INDEX ux_employees_company_user_active
  ON public.employees (company_id, user_id)
  WHERE user_id IS NOT NULL AND active = true;

CREATE INDEX idx_employees_org_user
  ON public.employees (organization_id, user_id)
  WHERE user_id IS NOT NULL;

CREATE INDEX idx_employees_org_branch
  ON public.employees (organization_id, branch_id);

-- ============================================================================
-- Triggers de invariante de geofence override entre employees e branches
-- ============================================================================

CREATE OR REPLACE FUNCTION public.validate_employee_geofence_override()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_has_coords boolean;
BEGIN
  IF NEW.active = true AND NEW.geofence_mode_override IN ('STRICT', 'AUDIT') THEN
    SELECT (b.latitude IS NOT NULL AND b.longitude IS NOT NULL AND b.geofence_radius_meters IS NOT NULL)
      INTO v_has_coords
      FROM public.branches b
     WHERE b.id = NEW.branch_id;

    IF NOT COALESCE(v_has_coords, false) THEN
      RAISE EXCEPTION 'BRANCH_GEOFENCE_NOT_CONFIGURED: branch must have coordinates and radius when employee geofence_mode_override is STRICT or AUDIT'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_employees_validate_geofence_override
  BEFORE INSERT OR UPDATE OF branch_id, geofence_mode_override, active
  ON public.employees
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_employee_geofence_override();

CREATE OR REPLACE FUNCTION public.validate_branch_geofence_clear()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.latitude IS NULL OR NEW.longitude IS NULL OR NEW.geofence_radius_meters IS NULL THEN
    IF EXISTS (
      SELECT 1
        FROM public.employees e
       WHERE e.branch_id = NEW.id
         AND e.active = true
         AND e.geofence_mode_override IN ('STRICT', 'AUDIT')
    ) THEN
      RAISE EXCEPTION 'BRANCH_GEOFENCE_REQUIRED_BY_EMPLOYEE_OVERRIDE: cannot clear branch geofence coordinates while active employees enforce STRICT or AUDIT override'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_branches_validate_geofence_clear
  BEFORE UPDATE OF latitude, longitude, geofence_radius_meters
  ON public.branches
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_branch_geofence_clear();
