-- Migration (Fase 5B · auditoria A05-01): fuso histórico das marcações.
--
-- A hora local de uma marcação passa a vir do fuso CAPTURADO no registro
-- (rep_fiscal_records.zone, gravado pela trigger fiscal_capture na mesma transação da
-- batida), e não do fuso atual da filial. Assim o comprovante reemitido, o cálculo do
-- espelho e a resposta idempotente não mudam se a filial trocar de fuso depois.
--
-- 1. get_punch_time_zones: devolve (punch_id, zone, reconstructed) apenas das marcações
--    que o chamador já pode ler em time_punches (mesmo predicado das políticas
--    time_punches_select_privileged e time_punches_select_self). A leitura direta de
--    rep_fiscal_records continua restrita a owner/admin/hr.
-- 2. register_punch e register_totem_punch: o ramo idempotente devolve a filial e o fuso
--    da marcação original. Os demais trechos das funções são mantidos sem alteração.

CREATE OR REPLACE FUNCTION public.get_punch_time_zones(p_punch_ids uuid[])
RETURNS TABLE (punch_id uuid, zone text, reconstructed boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;
  IF p_punch_ids IS NULL OR cardinality(p_punch_ids) = 0 THEN
    RETURN;
  END IF;
  IF cardinality(p_punch_ids) > 2000 THEN
    RAISE EXCEPTION 'TOO_MANY_PUNCH_IDS: máximo de 2000 marcações por chamada' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT r.punch_id, r.zone, r.reconstructed
    FROM public.time_punches tp
    JOIN public.rep_fiscal_records r ON r.punch_id = tp.id AND r.kind = 7
   WHERE tp.id = ANY (p_punch_ids)
     AND (
       public.has_org_role(tp.organization_id, ARRAY['owner', 'admin', 'hr', 'manager'])
       OR (
         public.is_org_member(tp.organization_id)
         AND EXISTS (
           SELECT 1 FROM public.employees e
            WHERE e.id = tp.employee_id
              AND e.user_id = (SELECT auth.uid())
         )
       )
     );
END;
$$;

REVOKE ALL ON FUNCTION public.get_punch_time_zones(uuid[]) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_punch_time_zones(uuid[]) TO authenticated;

-- 2a. register_punch
CREATE OR REPLACE FUNCTION public.register_punch(p_idempotency_key uuid, p_source text, p_punch_type text DEFAULT NULL::text, p_organization_id uuid DEFAULT NULL::uuid, p_employee_id uuid DEFAULT NULL::uuid, p_latitude double precision DEFAULT NULL::double precision, p_longitude double precision DEFAULT NULL::double precision, p_accuracy_meters double precision DEFAULT NULL::double precision, p_client_recorded_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
      -- A05-01: filial e fuso da marcação ORIGINAL (captura fiscal), não os atuais.
      'branch_name', COALESCE((SELECT b.name FROM public.branches b WHERE b.id = v_existing.branch_id), v_emp.branch_name),
      'branch_timezone', COALESCE(
        (SELECT r.zone FROM public.rep_fiscal_records r WHERE r.punch_id = v_existing.id AND r.kind = 7),
        v_emp.branch_timezone),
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
$function$;

-- 2b. register_totem_punch
CREATE OR REPLACE FUNCTION public.register_totem_punch(p_totem_device_id uuid, p_employee_id uuid, p_idempotency_key uuid, p_verification_method text, p_proof text, p_punch_type text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_expected text;
  v_dev record;
  v_emp record;
  v_existing record;
  v_last_punched_at timestamptz;
  v_nsr bigint;
  v_now timestamptz;
  v_hash char(64);
  v_punch_id uuid;
BEGIN
  IF p_verification_method NOT IN ('TOTEM_QR_TOTP', 'TOTEM_PIN', 'TOTEM_BIOMETRIC') THEN
    RAISE EXCEPTION 'INVALID_VERIFICATION_METHOD' USING ERRCODE = '22023';
  END IF;

  IF p_punch_type IS NOT NULL AND p_punch_type NOT IN ('IN', 'BREAK_OUT', 'BREAK_IN', 'OUT') THEN
    RAISE EXCEPTION 'INVALID_PUNCH_TYPE' USING ERRCODE = '22023';
  END IF;

  -- Prova HMAC obrigatoria (impede chamada direta via PostgREST sem validacao TOTP/PIN/Biometria no servidor)
  SELECT encode(
    extensions.hmac(
      convert_to(
        'totem-punch-v1|' || p_totem_device_id::text || '|' || p_employee_id::text || '|' ||
        p_idempotency_key::text || '|' || p_verification_method,
        'UTF8'
      ),
      secret,
      'sha256'
    ),
    'hex'
  ) INTO STRICT v_expected FROM np_closure.signing_key;

  IF v_expected IS NULL OR v_expected IS DISTINCT FROM p_proof THEN
    RAISE EXCEPTION 'INVALID_TOTEM_PROOF: server verification proof required' USING ERRCODE = '42501';
  END IF;

  SELECT
    d.id, d.organization_id, d.company_id, d.branch_id,
    b.name AS branch_name, b.timezone AS branch_timezone,
    c.legal_name AS company_legal_name, c.cnpj AS company_cnpj
    INTO v_dev
    FROM public.totem_devices d
    JOIN public.branches b ON b.id = d.branch_id AND b.active = true
    JOIN public.companies c ON c.id = d.company_id AND c.active = true
    JOIN public.organizations o ON o.id = d.organization_id AND o.active = true
   WHERE d.id = p_totem_device_id
     AND d.active = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'TOTEM_INACTIVE: totem device not found or inactive' USING ERRCODE = 'P0001';
  END IF;

  SELECT e.id, e.full_name, trim(e.cpf) AS cpf, e.company_id, e.organization_id, e.active
    INTO v_emp
    FROM public.employees e
   WHERE e.id = p_employee_id
     AND e.company_id = v_dev.company_id
     AND e.organization_id = v_dev.organization_id
     AND e.active = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'EMPLOYEE_INACTIVE: employee does not belong to totem company or is inactive'
      USING ERRCODE = 'P0001';
  END IF;

  -- Serializa requisicoes concorrentes do mesmo colaborador
  PERFORM pg_advisory_xact_lock(hashtextextended(v_emp.id::text, 0));

  -- 1. Idempotencia
  SELECT tp.* INTO v_existing
    FROM public.time_punches tp
   WHERE tp.employee_id = v_emp.id
     AND tp.idempotency_key = p_idempotency_key;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'id', v_existing.id,
      'organization_id', v_existing.organization_id,
      'company_id', v_existing.company_id,
      'company_legal_name', v_dev.company_legal_name,
      'company_cnpj', trim(v_dev.company_cnpj),
      'branch_id', v_existing.branch_id,
      -- A05-01: filial e fuso da marcação ORIGINAL (captura fiscal), não os atuais.
      'branch_name', COALESCE((SELECT b.name FROM public.branches b WHERE b.id = v_existing.branch_id), v_dev.branch_name),
      'branch_timezone', COALESCE(
        (SELECT r.zone FROM public.rep_fiscal_records r WHERE r.punch_id = v_existing.id AND r.kind = 7),
        v_dev.branch_timezone),
      'employee_id', v_existing.employee_id,
      'employee_full_name', v_emp.full_name,
      'employee_cpf', v_emp.cpf,
      'nsr', v_existing.nsr,
      'punched_at', to_char(v_existing.punched_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'punch_type', v_existing.punch_type,
      'source', v_existing.source,
      'verification_method', v_existing.verification_method,
      'totem_device_id', v_existing.totem_device_id,
      'geofence_mode_applied', v_existing.geofence_mode_applied,
      'geofence_status', v_existing.geofence_status,
      'distance_meters', v_existing.distance_meters,
      'integrity_hash', trim(v_existing.integrity_hash),
      'idempotent_replay', true
    );
  END IF;

  -- 2. Debounce 60s
  SELECT max(tp.punched_at) INTO v_last_punched_at
    FROM public.time_punches tp
   WHERE tp.employee_id = v_emp.id;

  IF v_last_punched_at IS NOT NULL AND (now() - v_last_punched_at) < interval '60 seconds' THEN
    RAISE EXCEPTION 'PUNCH_TOO_SOON: minimum 60 seconds interval between punches' USING ERRCODE = 'P0001';
  END IF;

  -- 3. NSR atomico sem buracos por CNPJ
  UPDATE public.company_nsr_counters
     SET last_nsr = last_nsr + 1,
         updated_at = now()
   WHERE company_id = v_dev.company_id
  RETURNING last_nsr INTO v_nsr;

  v_now := now();
  v_hash := public.compute_punch_integrity_hash(
    v_dev.organization_id,
    v_dev.company_id,
    v_nsr,
    v_emp.id,
    v_emp.cpf,
    v_now,
    p_punch_type,
    'INSIDE'
  );

  INSERT INTO public.time_punches (
    organization_id,
    company_id,
    branch_id,
    employee_id,
    nsr,
    punched_at,
    punch_type,
    source,
    idempotency_key,
    geofence_mode_applied,
    geofence_status,
    distance_meters,
    integrity_hash,
    totem_device_id,
    verification_method
  )
  VALUES (
    v_dev.organization_id,
    v_dev.company_id,
    v_dev.branch_id,
    v_emp.id,
    v_nsr,
    v_now,
    p_punch_type,
    'TOTEM',
    p_idempotency_key,
    'NONE',
    'INSIDE',
    0,
    v_hash,
    v_dev.id,
    p_verification_method
  )
  RETURNING id INTO v_punch_id;

  UPDATE public.totem_devices SET last_seen_at = v_now WHERE id = v_dev.id;

  RETURN jsonb_build_object(
    'id', v_punch_id,
    'organization_id', v_dev.organization_id,
    'company_id', v_dev.company_id,
    'company_legal_name', v_dev.company_legal_name,
    'company_cnpj', trim(v_dev.company_cnpj),
    'branch_id', v_dev.branch_id,
    'branch_name', v_dev.branch_name,
    'branch_timezone', v_dev.branch_timezone,
    'employee_id', v_emp.id,
    'employee_full_name', v_emp.full_name,
    'employee_cpf', v_emp.cpf,
    'nsr', v_nsr,
    'punched_at', to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'punch_type', p_punch_type,
    'source', 'TOTEM',
    'verification_method', p_verification_method,
    'totem_device_id', v_dev.id,
    'geofence_mode_applied', 'NONE',
    'geofence_status', 'INSIDE',
    'distance_meters', 0,
    'integrity_hash', trim(v_hash),
    'idempotent_replay', false
  );
END;
$function$;
