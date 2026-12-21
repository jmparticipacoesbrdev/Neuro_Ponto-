-- Migration 20261221000100: metodos de verificacao de local da batida.
-- A empresa escolhe, por filial, como a batida pelo app comprova o local: GPS (cerca),
-- NETWORK (IP publico da rede da filial, atestado pelo servidor com prova HMAC) e QR
-- (QR rotativo do totem, fluxo register_totem_punch). Basta um metodo conferir; o
-- geofence_mode continua decidindo o que acontece sem conferencia (STRICT recusa,
-- AUDIT grava como UNVERIFIED, NONE dispensa). O RH pode abrir excecao por colaborador.
-- O hash de integridade e a captura fiscal nao mudam: location_verification fica fora do
-- hash (time_punches segue append-only pelo trigger).

-- 1. Metodos por filial. Filiais existentes mantem o comportamento: GPS + QR (o QR do
--    totem ja era aceito); NONE fica sem metodos.
ALTER TABLE public.branches
  ADD COLUMN punch_verification_methods text[] NOT NULL DEFAULT ARRAY['GPS', 'QR']::text[];

UPDATE public.branches SET punch_verification_methods = ARRAY[]::text[] WHERE geofence_mode = 'NONE';

ALTER TABLE public.branches
  ADD CONSTRAINT branches_punch_verification_methods_check CHECK (
    punch_verification_methods <@ ARRAY['GPS', 'NETWORK', 'QR']::text[]
    AND (geofence_mode = 'NONE' OR cardinality(punch_verification_methods) >= 1)
  );

-- Coordenadas so sao exigidas quando o GPS e um dos metodos.
ALTER TABLE public.branches DROP CONSTRAINT branches_geofence_coords_check;
ALTER TABLE public.branches
  ADD CONSTRAINT branches_geofence_coords_check CHECK (
    geofence_mode = 'NONE'
    OR NOT ('GPS' = ANY(punch_verification_methods))
    OR (latitude IS NOT NULL AND longitude IS NOT NULL AND geofence_radius_meters IS NOT NULL)
  );

-- 2. Excecao por colaborador (NULL = herda da filial).
ALTER TABLE public.employees
  ADD COLUMN punch_verification_methods_override text[] NULL;

ALTER TABLE public.employees
  ADD CONSTRAINT employees_punch_verification_methods_override_check CHECK (
    punch_verification_methods_override IS NULL
    OR (
      cardinality(punch_verification_methods_override) >= 1
      AND punch_verification_methods_override <@ ARRAY['GPS', 'NETWORK', 'QR']::text[]
    )
  );

GRANT UPDATE (punch_verification_methods) ON public.branches TO authenticated;
GRANT UPDATE (punch_verification_methods_override) ON public.employees TO authenticated;

-- 3. Redes da empresa por filial (IP publico ou faixa CIDR da internet do escritorio).
CREATE TABLE public.branch_networks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  company_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  cidr cidr NOT NULL,
  label text NULL CHECK (label IS NULL OR char_length(label) <= 80),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT branch_networks_branch_fk
    FOREIGN KEY (branch_id, company_id, organization_id)
    REFERENCES public.branches (id, company_id, organization_id) ON DELETE CASCADE,
  CONSTRAINT branch_networks_unique UNIQUE (branch_id, cidr),
  -- Sem faixas amplas demais (ex.: 0.0.0.0/0): IPv4 ate /16, IPv6 ate /32.
  CONSTRAINT branch_networks_prefix_check CHECK (
    (family(cidr) = 4 AND masklen(cidr) >= 16) OR (family(cidr) = 6 AND masklen(cidr) >= 32)
  )
);

CREATE INDEX idx_branch_networks_branch ON public.branch_networks (branch_id);
CREATE INDEX idx_branch_networks_org ON public.branch_networks (organization_id);

ALTER TABLE public.branch_networks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.branch_networks FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.branch_networks FROM anon, PUBLIC, authenticated;
GRANT SELECT, INSERT, DELETE ON public.branch_networks TO authenticated;

CREATE POLICY branch_networks_select_admin_hr ON public.branch_networks
  FOR SELECT TO authenticated
  USING (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr']));
CREATE POLICY branch_networks_insert_admin_hr ON public.branch_networks
  FOR INSERT TO authenticated
  WITH CHECK (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr']));
CREATE POLICY branch_networks_delete_admin_hr ON public.branch_networks
  FOR DELETE TO authenticated
  USING (public.has_org_role(organization_id, ARRAY['owner', 'admin', 'hr']));

-- 4. Como o local da batida foi comprovado (NULL em batidas anteriores e do totem).
ALTER TABLE public.time_punches
  ADD COLUMN location_verification text NULL
  CHECK (location_verification IS NULL OR location_verification IN ('GPS', 'NETWORK', 'QR', 'NOT_REQUIRED', 'UNVERIFIED'));

-- 5. register_punch com p_client_ip/p_network_proof (troca de assinatura: remove a antiga
--    para o PostgREST nao ver duas sobrecargas).
DROP FUNCTION public.register_punch(uuid, text, text, uuid, uuid, double precision, double precision, double precision, timestamp with time zone);

CREATE FUNCTION public.register_punch(p_idempotency_key uuid, p_source text, p_punch_type text DEFAULT NULL::text, p_organization_id uuid DEFAULT NULL::uuid, p_employee_id uuid DEFAULT NULL::uuid, p_latitude double precision DEFAULT NULL::double precision, p_longitude double precision DEFAULT NULL::double precision, p_accuracy_meters double precision DEFAULT NULL::double precision, p_client_recorded_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_client_ip text DEFAULT NULL::text, p_network_proof text DEFAULT NULL::text)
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
  v_methods text[];
  v_verification text;
  v_expected_proof text;
  v_net_ok boolean := false;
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
    e.punch_verification_methods_override,
    c.legal_name AS company_legal_name,
    c.cnpj AS company_cnpj,
    b.name AS branch_name,
    b.timezone AS branch_timezone,
    b.latitude AS branch_latitude,
    b.longitude AS branch_longitude,
    b.geofence_radius_meters AS branch_geofence_radius_meters,
    b.geofence_mode AS branch_geofence_mode,
    b.punch_verification_methods AS branch_verification_methods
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
      'location_verification', v_existing.location_verification,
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

  -- 4. Verificacao de local no Postgres (antes do NSR). Metodos da filial (ou excecao do
  --    colaborador): GPS, NETWORK (IP da rede da empresa, atestado pelo servidor) e QR (via
  --    register_totem_punch). Basta um metodo conferir. Sem conferencia: STRICT recusa,
  --    AUDIT grava como UNVERIFIED.
  v_mode := COALESCE(v_emp.geofence_mode_override, v_emp.branch_geofence_mode);
  -- Excecao STRICT/AUDIT do colaborador numa filial NONE (sem metodos) segue exigindo GPS.
  v_methods := COALESCE(
    v_emp.punch_verification_methods_override,
    CASE WHEN cardinality(v_emp.branch_verification_methods) = 0 THEN ARRAY['GPS']::text[]
         ELSE v_emp.branch_verification_methods END
  );
  v_distance := NULL;
  v_verification := NULL;

  IF v_mode = 'NONE' THEN
    v_geofence_status := 'NOT_REQUIRED';
    v_verification := 'NOT_REQUIRED';
  ELSE
    -- 4a. GPS: status fiscal (entra no hash) descreve so a localizacao.
    IF 'GPS' = ANY(v_methods)
       AND (v_emp.branch_latitude IS NULL OR v_emp.branch_longitude IS NULL OR v_emp.branch_geofence_radius_meters IS NULL) THEN
      RAISE EXCEPTION 'BRANCH_GEOFENCE_NOT_CONFIGURED: branch lacks geofence coordinates'
        USING ERRCODE = 'P0001';
    END IF;

    IF p_latitude IS NULL OR p_longitude IS NULL THEN
      v_geofence_status := CASE WHEN 'GPS' = ANY(v_methods) THEN 'NO_LOCATION' ELSE 'NOT_REQUIRED' END;
    ELSIF v_emp.branch_latitude IS NULL OR v_emp.branch_longitude IS NULL OR v_emp.branch_geofence_radius_meters IS NULL THEN
      v_geofence_status := 'NOT_REQUIRED';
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

      v_geofence_status := CASE
        WHEN v_effective_distance <= v_emp.branch_geofence_radius_meters THEN 'INSIDE'
        ELSE 'OUT_OF_RANGE'
      END;
    END IF;

    IF 'GPS' = ANY(v_methods) AND v_geofence_status = 'INSIDE' THEN
      v_verification := 'GPS';
    END IF;

    -- 4b. Rede da empresa: o IP so vale com a prova HMAC do servidor (np_closure.signing_key),
    --     ligada ao usuario e a chave de idempotencia; chamada direta com IP inventado nao confere.
    IF v_verification IS NULL AND 'NETWORK' = ANY(v_methods)
       AND p_client_ip IS NOT NULL AND p_network_proof ~ '^[a-f0-9]{64}$' THEN
      SELECT encode(
        extensions.hmac(
          convert_to('punch-network-v1|' || v_user_id::text || '|' || p_idempotency_key::text || '|' || p_client_ip, 'UTF8'),
          secret,
          'sha256'
        ),
        'hex'
      ) INTO v_expected_proof FROM np_closure.signing_key;

      IF v_expected_proof IS NOT NULL AND v_expected_proof = p_network_proof THEN
        BEGIN
          SELECT EXISTS (
            SELECT 1 FROM public.branch_networks n
             WHERE n.branch_id = v_emp.branch_id
               AND p_client_ip::inet <<= n.cidr
          ) INTO v_net_ok;
        EXCEPTION WHEN invalid_text_representation THEN
          v_net_ok := false;
        END;
        IF v_net_ok THEN
          v_verification := 'NETWORK';
        END IF;
      END IF;
    END IF;

    IF v_verification IS NULL THEN
      IF v_mode = 'STRICT' THEN
        -- Filial so com GPS (e QR, que tem fluxo proprio): mantem os codigos historicos.
        IF 'GPS' = ANY(v_methods) AND NOT ('NETWORK' = ANY(v_methods)) THEN
          IF v_geofence_status = 'NO_LOCATION' THEN
            RAISE EXCEPTION 'LOCATION_REQUIRED: geolocation is required by branch policy'
              USING ERRCODE = 'P0001';
          END IF;
          RAISE EXCEPTION 'OUT_OF_GEOFENCE: distance=%m effective=%m radius=%m',
            v_distance, v_effective_distance, v_emp.branch_geofence_radius_meters
            USING ERRCODE = 'P0001';
        END IF;
        RAISE EXCEPTION 'LOCATION_NOT_VERIFIED: methods=%', array_to_string(v_methods, ',')
          USING ERRCODE = 'P0001';
      END IF;
      v_verification := 'UNVERIFIED';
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
    integrity_hash,
    location_verification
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
    v_hash,
    v_verification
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
    'location_verification', v_verification,
    'integrity_hash', trim(v_hash),
    'idempotent_replay', false
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.register_punch(uuid, text, text, uuid, uuid, double precision, double precision, double precision, timestamp with time zone, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_punch(uuid, text, text, uuid, uuid, double precision, double precision, double precision, timestamp with time zone, text, text) TO authenticated;

NOTIFY pgrst, 'reload schema';

