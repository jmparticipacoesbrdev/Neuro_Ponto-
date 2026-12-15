-- Migration 0003: time_punches (append-only), company_nsr_counters, punch_rejected_attempts e RPCs

-- ============================================================================
-- Contador atomico de NSR por CNPJ (company_id)
-- ============================================================================

CREATE TABLE public.company_nsr_counters (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id),
  last_nsr bigint NOT NULL DEFAULT 0 CHECK (last_nsr >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.company_nsr_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_nsr_counters FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.company_nsr_counters FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.init_company_nsr_counter()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.company_nsr_counters (company_id, last_nsr)
  VALUES (NEW.id, 0)
  ON CONFLICT (company_id) DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_companies_init_nsr_counter
  AFTER INSERT ON public.companies
  FOR EACH ROW
  EXECUTE FUNCTION public.init_company_nsr_counter();

-- Backfill preventivo
INSERT INTO public.company_nsr_counters (company_id, last_nsr)
SELECT id, 0 FROM public.companies
ON CONFLICT (company_id) DO NOTHING;

-- ============================================================================
-- Tabela imutavel (append-only) time_punches — Portaria MTE 671/2021
-- ============================================================================

CREATE TABLE public.time_punches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  company_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  nsr bigint NOT NULL CHECK (nsr > 0),
  punched_at timestamptz NOT NULL DEFAULT now(),
  client_recorded_at timestamptz NULL,
  punch_type text NULL CHECK (punch_type IS NULL OR punch_type IN ('IN', 'BREAK_OUT', 'BREAK_IN', 'OUT')),
  source text NOT NULL CHECK (source IN ('WEB', 'MOBILE', 'TOTEM')),
  idempotency_key uuid NOT NULL,
  latitude double precision NULL CHECK (latitude IS NULL OR (latitude >= -90 AND latitude <= 90)),
  longitude double precision NULL CHECK (longitude IS NULL OR (longitude >= -180 AND longitude <= 180)),
  accuracy_meters double precision NULL CHECK (accuracy_meters IS NULL OR accuracy_meters >= 0),
  geofence_mode_applied text NOT NULL CHECK (geofence_mode_applied IN ('STRICT', 'AUDIT', 'NONE')),
  geofence_status text NOT NULL CHECK (geofence_status IN ('INSIDE', 'OUT_OF_RANGE', 'NO_LOCATION', 'NOT_REQUIRED')),
  distance_meters integer NULL CHECK (distance_meters IS NULL OR distance_meters >= 0),
  integrity_hash char(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT time_punches_branch_company_org_fk
    FOREIGN KEY (branch_id, company_id, organization_id)
    REFERENCES public.branches(id, company_id, organization_id),
  CONSTRAINT time_punches_employee_company_org_fk
    FOREIGN KEY (employee_id, company_id, organization_id)
    REFERENCES public.employees(id, company_id, organization_id),
  CONSTRAINT time_punches_company_nsr_unique UNIQUE (company_id, nsr),
  CONSTRAINT time_punches_employee_idempotency_unique UNIQUE (employee_id, idempotency_key),
  CONSTRAINT time_punches_coords_pair_check
    CHECK ((latitude IS NULL AND longitude IS NULL) OR (latitude IS NOT NULL AND longitude IS NOT NULL))
);

CREATE INDEX idx_time_punches_emp_time
  ON public.time_punches (employee_id, punched_at DESC);

CREATE INDEX idx_time_punches_org_time
  ON public.time_punches (organization_id, punched_at DESC);

ALTER TABLE public.time_punches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.time_punches FORCE ROW LEVEL SECURITY;

-- Trava 1 de imutabilidade: revogar toda escrita direta para roles de aplicacao
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.time_punches FROM anon, authenticated;

-- Trava 2 de imutabilidade: trigger bloqueando UPDATE, DELETE e TRUNCATE (ERRCODE 42501)
CREATE OR REPLACE FUNCTION public.prevent_time_punches_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'time_punches is append-only under Portaria MTE 671/2021'
    USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_time_punches_no_update_delete
  BEFORE UPDATE OR DELETE ON public.time_punches
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_time_punches_mutation();

CREATE TRIGGER trg_time_punches_no_truncate
  BEFORE TRUNCATE ON public.time_punches
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.prevent_time_punches_mutation();

-- Politicas de leitura em time_punches
CREATE POLICY time_punches_select_privileged
  ON public.time_punches
  FOR SELECT
  TO authenticated
  USING (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr', 'manager']));

CREATE POLICY time_punches_select_self
  ON public.time_punches
  FOR SELECT
  TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND EXISTS (
      SELECT 1
        FROM public.employees e
       WHERE e.id = time_punches.employee_id
         AND e.user_id = (SELECT auth.uid())
    )
  );

-- ============================================================================
-- Tabela auxiliar punch_rejected_attempts (auditoria de bloqueios STRICT)
-- ============================================================================

CREATE TABLE public.punch_rejected_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  company_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  reason text NOT NULL CHECK (reason IN ('LOCATION_REQUIRED', 'OUT_OF_GEOFENCE')),
  source text NOT NULL CHECK (source IN ('WEB', 'MOBILE', 'TOTEM')),
  latitude double precision NULL CHECK (latitude IS NULL OR (latitude >= -90 AND latitude <= 90)),
  longitude double precision NULL CHECK (longitude IS NULL OR (longitude >= -180 AND longitude <= 180)),
  accuracy_meters double precision NULL CHECK (accuracy_meters IS NULL OR accuracy_meters >= 0),
  distance_meters integer NULL CHECK (distance_meters IS NULL OR distance_meters >= 0),
  effective_distance_meters integer NULL CHECK (effective_distance_meters IS NULL OR effective_distance_meters >= 0),
  geofence_radius_meters integer NOT NULL CHECK (geofence_radius_meters > 0),
  CONSTRAINT punch_rejected_branch_company_org_fk
    FOREIGN KEY (branch_id, company_id, organization_id)
    REFERENCES public.branches(id, company_id, organization_id),
  CONSTRAINT punch_rejected_employee_company_org_fk
    FOREIGN KEY (employee_id, company_id, organization_id)
    REFERENCES public.employees(id, company_id, organization_id)
);

CREATE INDEX idx_rejected_attempts_emp_time
  ON public.punch_rejected_attempts (employee_id, attempted_at DESC);

CREATE INDEX idx_rejected_attempts_org_time
  ON public.punch_rejected_attempts (organization_id, attempted_at DESC);

ALTER TABLE public.punch_rejected_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.punch_rejected_attempts FORCE ROW LEVEL SECURITY;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.punch_rejected_attempts FROM anon, authenticated;

CREATE POLICY punch_rejected_attempts_select_privileged
  ON public.punch_rejected_attempts
  FOR SELECT
  TO authenticated
  USING (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr', 'manager']));

-- ============================================================================
-- Funcoes puras auxiliares: Haversine + Hash SHA-256 UTC fixo
-- ============================================================================

CREATE OR REPLACE FUNCTION public.haversine_distance_meters(
  p_lat1 double precision,
  p_lon1 double precision,
  p_lat2 double precision,
  p_lon2 double precision
)
RETURNS double precision
LANGUAGE sql
IMMUTABLE
STRICT
SET search_path = ''
AS $$
  SELECT 6371000.0 * 2.0 * asin(
    sqrt(
      LEAST(
        1.0,
        power(sin(radians(p_lat2 - p_lat1) / 2.0), 2)
        + cos(radians(p_lat1)) * cos(radians(p_lat2))
        * power(sin(radians(p_lon2 - p_lon1) / 2.0), 2)
      )
    )
  );
$$;

CREATE OR REPLACE FUNCTION public.compute_punch_integrity_hash(
  p_organization_id uuid,
  p_company_id uuid,
  p_nsr bigint,
  p_employee_id uuid,
  p_employee_cpf text,
  p_punched_at timestamptz,
  p_punch_type text,
  p_geofence_status text
)
RETURNS char(64)
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT encode(
    extensions.digest(
      convert_to(
        p_organization_id::text || '|' ||
        p_company_id::text || '|' ||
        p_nsr::text || '|' ||
        p_employee_id::text || '|' ||
        trim(p_employee_cpf) || '|' ||
        to_char(p_punched_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' ||
        COALESCE(p_punch_type, '') || '|' ||
        p_geofence_status,
        'UTF8'
      ),
      'sha256'
    ),
    'hex'
  )::char(64);
$$;

-- ============================================================================
-- RPC Atomica: register_punch
-- ============================================================================

CREATE OR REPLACE FUNCTION public.register_punch(
  p_idempotency_key uuid,
  p_source text,
  p_punch_type text DEFAULT NULL,
  p_organization_id uuid DEFAULT NULL,
  p_employee_id uuid DEFAULT NULL,
  p_latitude double precision DEFAULT NULL,
  p_longitude double precision DEFAULT NULL,
  p_accuracy_meters double precision DEFAULT NULL,
  p_client_recorded_at timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
  v_match_count integer;
  v_emp record;
  v_existing record;
  v_last_punched_at timestamptz;
  v_mode text;
  v_distance integer;
  v_effective_distance integer;
  v_geofence_status text;
  v_nsr bigint;
  v_now timestamptz;
  v_hash char(64);
  v_punch_id uuid;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: authenticated user required'
      USING ERRCODE = '42501';
  END IF;

  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'INVALID_INPUT: idempotency_key is required'
      USING ERRCODE = '22023';
  END IF;

  IF p_source NOT IN ('WEB', 'MOBILE', 'TOTEM') THEN
    RAISE EXCEPTION 'INVALID_INPUT: invalid punch source'
      USING ERRCODE = '22023';
  END IF;

  IF p_punch_type IS NOT NULL AND p_punch_type NOT IN ('IN', 'BREAK_OUT', 'BREAK_IN', 'OUT') THEN
    RAISE EXCEPTION 'INVALID_INPUT: invalid punch_type'
      USING ERRCODE = '22023';
  END IF;

  IF (p_latitude IS NULL) <> (p_longitude IS NULL) THEN
    RAISE EXCEPTION 'INVALID_INPUT: latitude and longitude must be provided together'
      USING ERRCODE = '22023';
  END IF;

  IF p_latitude IS NOT NULL AND (p_latitude < -90 OR p_latitude > 90 OR p_longitude < -180 OR p_longitude > 180) THEN
    RAISE EXCEPTION 'INVALID_INPUT: coordinates out of valid range'
      USING ERRCODE = '22023';
  END IF;

  IF p_accuracy_meters IS NOT NULL AND p_accuracy_meters < 0 THEN
    RAISE EXCEPTION 'INVALID_INPUT: accuracy_meters must be >= 0'
      USING ERRCODE = '22023';
  END IF;

  -- 1. Resolver vinculo ativo unico do usuario autenticado
  SELECT count(*)
    INTO v_match_count
    FROM public.employees e
    JOIN public.organization_members om
      ON om.organization_id = e.organization_id
     AND om.user_id = e.user_id
     AND om.active = true
    JOIN public.organizations o ON o.id = e.organization_id AND o.active = true
    JOIN public.companies c ON c.id = e.company_id AND c.active = true
    JOIN public.branches b ON b.id = e.branch_id AND b.active = true
   WHERE e.user_id = v_user_id
     AND e.active = true
     AND (p_organization_id IS NULL OR e.organization_id = p_organization_id)
     AND (p_employee_id IS NULL OR e.id = p_employee_id);

  IF v_match_count = 0 THEN
    RAISE EXCEPTION 'EMPLOYEE_INACTIVE: no active employee profile found for current user'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_match_count > 1 THEN
    RAISE EXCEPTION 'AMBIGUOUS_EMPLOYMENT: multiple active employments found; specify p_organization_id or p_employee_id'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT
    e.id AS employee_id,
    e.organization_id,
    e.company_id,
    e.branch_id,
    e.full_name AS employee_full_name,
    e.cpf AS employee_cpf,
    e.geofence_mode_override,
    c.legal_name AS company_legal_name,
    c.cnpj AS company_cnpj,
    b.name AS branch_name,
    b.timezone AS branch_timezone,
    b.latitude AS branch_latitude,
    b.longitude AS branch_longitude,
    b.geofence_radius_meters AS branch_geofence_radius_meters,
    b.geofence_mode AS branch_geofence_mode
    INTO v_emp
    FROM public.employees e
    JOIN public.organization_members om
      ON om.organization_id = e.organization_id
     AND om.user_id = e.user_id
     AND om.active = true
    JOIN public.organizations o ON o.id = e.organization_id AND o.active = true
    JOIN public.companies c ON c.id = e.company_id AND c.active = true
    JOIN public.branches b ON b.id = e.branch_id AND b.active = true
   WHERE e.user_id = v_user_id
     AND e.active = true
     AND (p_organization_id IS NULL OR e.organization_id = p_organization_id)
     AND (p_employee_id IS NULL OR e.id = p_employee_id)
   LIMIT 1;

  -- Serializa requisicoes concorrentes do MESMO colaborador (evita race de debounce/idempotencia)
  PERFORM pg_advisory_xact_lock(hashtextextended(v_emp.employee_id::text, 0));

  -- 2. Idempotencia (antes de debounce e antes de tocar no NSR)
  SELECT tp.*
    INTO v_existing
    FROM public.time_punches tp
   WHERE tp.employee_id = v_emp.employee_id
     AND tp.idempotency_key = p_idempotency_key;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'id', v_existing.id,
      'organization_id', v_existing.organization_id,
      'company_id', v_existing.company_id,
      'company_legal_name', v_emp.company_legal_name,
      'company_cnpj', trim(v_emp.company_cnpj),
      'branch_id', v_existing.branch_id,
      'branch_name', v_emp.branch_name,
      'branch_timezone', v_emp.branch_timezone,
      'employee_id', v_existing.employee_id,
      'employee_full_name', v_emp.employee_full_name,
      'employee_cpf', trim(v_emp.employee_cpf),
      'nsr', v_existing.nsr,
      'punched_at', to_char(v_existing.punched_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'punch_type', v_existing.punch_type,
      'source', v_existing.source,
      'geofence_mode_applied', v_existing.geofence_mode_applied,
      'geofence_status', v_existing.geofence_status,
      'distance_meters', v_existing.distance_meters,
      'integrity_hash', trim(v_existing.integrity_hash),
      'idempotent_replay', true
    );
  END IF;

  -- 3. Debounce anti-duplo-clique (60 segundos)
  SELECT max(tp.punched_at)
    INTO v_last_punched_at
    FROM public.time_punches tp
   WHERE tp.employee_id = v_emp.employee_id;

  IF v_last_punched_at IS NOT NULL AND (now() - v_last_punched_at) < interval '60 seconds' THEN
    RAISE EXCEPTION 'PUNCH_TOO_SOON: minimum 60 seconds interval between punches'
      USING ERRCODE = 'P0001';
  END IF;

  -- 4. Validacao de Geofencing no Postgres (antes do NSR)
  v_mode := COALESCE(v_emp.geofence_mode_override, v_emp.branch_geofence_mode);

  IF v_mode = 'NONE' THEN
    v_geofence_status := 'NOT_REQUIRED';
    v_distance := NULL;
  ELSE
    IF v_emp.branch_latitude IS NULL OR v_emp.branch_longitude IS NULL OR v_emp.branch_geofence_radius_meters IS NULL THEN
      RAISE EXCEPTION 'BRANCH_GEOFENCE_NOT_CONFIGURED: branch lacks geofence coordinates'
        USING ERRCODE = 'P0001';
    END IF;

    IF p_latitude IS NULL OR p_longitude IS NULL THEN
      IF v_mode = 'STRICT' THEN
        RAISE EXCEPTION 'LOCATION_REQUIRED: geolocation is required by branch policy'
          USING ERRCODE = 'P0001';
      END IF;
      v_geofence_status := 'NO_LOCATION';
      v_distance := NULL;
    ELSE
      v_distance := ROUND(
        public.haversine_distance_meters(
          p_latitude,
          p_longitude,
          v_emp.branch_latitude,
          v_emp.branch_longitude
        )
      )::integer;

      v_effective_distance := GREATEST(
        0,
        v_distance - LEAST(GREATEST(COALESCE(ROUND(p_accuracy_meters)::integer, 0), 0), 50)
      );

      IF v_effective_distance <= v_emp.branch_geofence_radius_meters THEN
        v_geofence_status := 'INSIDE';
      ELSIF v_mode = 'STRICT' THEN
        RAISE EXCEPTION 'OUT_OF_GEOFENCE: distance=%m effective=%m radius=%m',
          v_distance, v_effective_distance, v_emp.branch_geofence_radius_meters
          USING ERRCODE = 'P0001';
      ELSE
        v_geofence_status := 'OUT_OF_RANGE';
      END IF;
    END IF;
  END IF;

  -- 5. Lock de linha por company_id e incremento atomico de NSR sem buracos
  UPDATE public.company_nsr_counters
     SET last_nsr = last_nsr + 1,
         updated_at = now()
   WHERE company_id = v_emp.company_id
  RETURNING last_nsr INTO v_nsr;

  IF v_nsr IS NULL THEN
    RAISE EXCEPTION 'NSR_COUNTER_MISSING: counter not initialized for company'
      USING ERRCODE = 'P0001';
  END IF;

  -- 6. Timestamp oficial do servidor + Hash SHA-256 UTC fixo + Persistencia
  v_now := now();
  v_hash := public.compute_punch_integrity_hash(
    v_emp.organization_id,
    v_emp.company_id,
    v_nsr,
    v_emp.employee_id,
    v_emp.employee_cpf,
    v_now,
    p_punch_type,
    v_geofence_status
  );

  INSERT INTO public.time_punches (
    organization_id,
    company_id,
    branch_id,
    employee_id,
    nsr,
    punched_at,
    client_recorded_at,
    punch_type,
    source,
    idempotency_key,
    latitude,
    longitude,
    accuracy_meters,
    geofence_mode_applied,
    geofence_status,
    distance_meters,
    integrity_hash
  )
  VALUES (
    v_emp.organization_id,
    v_emp.company_id,
    v_emp.branch_id,
    v_emp.employee_id,
    v_nsr,
    v_now,
    p_client_recorded_at,
    p_punch_type,
    p_source,
    p_idempotency_key,
    p_latitude,
    p_longitude,
    p_accuracy_meters,
    v_mode,
    v_geofence_status,
    v_distance,
    v_hash
  )
  RETURNING id INTO v_punch_id;

  RETURN jsonb_build_object(
    'id', v_punch_id,
    'organization_id', v_emp.organization_id,
    'company_id', v_emp.company_id,
    'company_legal_name', v_emp.company_legal_name,
    'company_cnpj', trim(v_emp.company_cnpj),
    'branch_id', v_emp.branch_id,
    'branch_name', v_emp.branch_name,
    'branch_timezone', v_emp.branch_timezone,
    'employee_id', v_emp.employee_id,
    'employee_full_name', v_emp.employee_full_name,
    'employee_cpf', trim(v_emp.employee_cpf),
    'nsr', v_nsr,
    'punched_at', to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'punch_type', p_punch_type,
    'source', p_source,
    'geofence_mode_applied', v_mode,
    'geofence_status', v_geofence_status,
    'distance_meters', v_distance,
    'integrity_hash', trim(v_hash),
    'idempotent_replay', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.register_punch(uuid, text, text, uuid, uuid, double precision, double precision, double precision, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_punch(uuid, text, text, uuid, uuid, double precision, double precision, double precision, timestamptz) TO authenticated;

-- ============================================================================
-- RPC Blindada: log_rejected_punch_attempt
-- Deriva identidade exclusivamente de auth.uid(), revalida violacao STRICT e aplica rate limit
-- ============================================================================

CREATE OR REPLACE FUNCTION public.log_rejected_punch_attempt(
  p_source text,
  p_organization_id uuid DEFAULT NULL,
  p_employee_id uuid DEFAULT NULL,
  p_latitude double precision DEFAULT NULL,
  p_longitude double precision DEFAULT NULL,
  p_accuracy_meters double precision DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
  v_match_count integer;
  v_emp record;
  v_mode text;
  v_reason text;
  v_distance integer;
  v_effective_distance integer;
  v_recent_count integer;
  v_attempt_id uuid;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: authenticated user required'
      USING ERRCODE = '42501';
  END IF;

  IF p_source NOT IN ('WEB', 'MOBILE', 'TOTEM') THEN
    RAISE EXCEPTION 'INVALID_INPUT: invalid punch source'
      USING ERRCODE = '22023';
  END IF;

  IF (p_latitude IS NULL) <> (p_longitude IS NULL) THEN
    RETURN NULL;
  END IF;

  IF p_latitude IS NOT NULL AND (p_latitude < -90 OR p_latitude > 90 OR p_longitude < -180 OR p_longitude > 180) THEN
    RETURN NULL;
  END IF;

  IF p_accuracy_meters IS NOT NULL AND p_accuracy_meters < 0 THEN
    RETURN NULL;
  END IF;

  -- Derivar exclusivamente via auth.uid()
  SELECT count(*)
    INTO v_match_count
    FROM public.employees e
    JOIN public.organization_members om
      ON om.organization_id = e.organization_id
     AND om.user_id = e.user_id
     AND om.active = true
    JOIN public.organizations o ON o.id = e.organization_id AND o.active = true
    JOIN public.companies c ON c.id = e.company_id AND c.active = true
    JOIN public.branches b ON b.id = e.branch_id AND b.active = true
   WHERE e.user_id = v_user_id
     AND e.active = true
     AND (p_organization_id IS NULL OR e.organization_id = p_organization_id)
     AND (p_employee_id IS NULL OR e.id = p_employee_id);

  IF v_match_count <> 1 THEN
    RETURN NULL;
  END IF;

  SELECT
    e.id AS employee_id,
    e.organization_id,
    e.company_id,
    e.branch_id,
    e.geofence_mode_override,
    b.latitude AS branch_latitude,
    b.longitude AS branch_longitude,
    b.geofence_radius_meters AS branch_geofence_radius_meters,
    b.geofence_mode AS branch_geofence_mode
    INTO v_emp
    FROM public.employees e
    JOIN public.organization_members om
      ON om.organization_id = e.organization_id
     AND om.user_id = e.user_id
     AND om.active = true
    JOIN public.organizations o ON o.id = e.organization_id AND o.active = true
    JOIN public.companies c ON c.id = e.company_id AND c.active = true
    JOIN public.branches b ON b.id = e.branch_id AND b.active = true
   WHERE e.user_id = v_user_id
     AND e.active = true
     AND (p_organization_id IS NULL OR e.organization_id = p_organization_id)
     AND (p_employee_id IS NULL OR e.id = p_employee_id)
   LIMIT 1;

  PERFORM pg_advisory_xact_lock(hashtextextended('rejected:' || v_emp.employee_id::text, 0));

  v_mode := COALESCE(v_emp.geofence_mode_override, v_emp.branch_geofence_mode);
  IF v_mode <> 'STRICT' THEN
    RETURN NULL;
  END IF;

  IF v_emp.branch_latitude IS NULL OR v_emp.branch_longitude IS NULL OR v_emp.branch_geofence_radius_meters IS NULL THEN
    RETURN NULL;
  END IF;

  -- Revalidar a violacao real no servidor
  IF p_latitude IS NULL OR p_longitude IS NULL THEN
    v_reason := 'LOCATION_REQUIRED';
    v_distance := NULL;
    v_effective_distance := NULL;
  ELSE
    v_distance := ROUND(
      public.haversine_distance_meters(
        p_latitude,
        p_longitude,
        v_emp.branch_latitude,
        v_emp.branch_longitude
      )
    )::integer;

    v_effective_distance := GREATEST(
      0,
      v_distance - LEAST(GREATEST(COALESCE(ROUND(p_accuracy_meters)::integer, 0), 0), 50)
    );

    IF v_effective_distance <= v_emp.branch_geofence_radius_meters THEN
      -- Nao houve violacao real: ignora para impedir forjar logs
      RETURN NULL;
    END IF;

    v_reason := 'OUT_OF_GEOFENCE';
  END IF;

  -- Rate limit por colaborador (max 1 a cada 10s e max 10 nos ultimos 5 min)
  IF EXISTS (
    SELECT 1
      FROM public.punch_rejected_attempts a
     WHERE a.employee_id = v_emp.employee_id
       AND a.attempted_at > now() - interval '10 seconds'
  ) THEN
    RETURN NULL;
  END IF;

  SELECT count(*)
    INTO v_recent_count
    FROM public.punch_rejected_attempts a
   WHERE a.employee_id = v_emp.employee_id
     AND a.attempted_at > now() - interval '5 minutes';

  IF v_recent_count >= 10 THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.punch_rejected_attempts (
    organization_id,
    company_id,
    branch_id,
    employee_id,
    reason,
    source,
    latitude,
    longitude,
    accuracy_meters,
    distance_meters,
    effective_distance_meters,
    geofence_radius_meters
  )
  VALUES (
    v_emp.organization_id,
    v_emp.company_id,
    v_emp.branch_id,
    v_emp.employee_id,
    v_reason,
    p_source,
    p_latitude,
    p_longitude,
    p_accuracy_meters,
    v_distance,
    v_effective_distance,
    v_emp.branch_geofence_radius_meters
  )
  RETURNING id INTO v_attempt_id;

  RETURN v_attempt_id;
END;
$$;

REVOKE ALL ON FUNCTION public.log_rejected_punch_attempt(text, uuid, uuid, double precision, double precision, double precision) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.log_rejected_punch_attempt(text, uuid, uuid, double precision, double precision, double precision) TO authenticated;
