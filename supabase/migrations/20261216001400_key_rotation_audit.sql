-- Migration 0014 (Fase 4E): evento KEY_ROTATED na trilha de auditoria.
--
-- Gravado por scripts/ops/rotate-keys.mjs na MESMA transação da rotação (conexão
-- Postgres direta, papel postgres). Uma linha por organização, sem ator humano
-- (operação de plataforma). metadata guarda apenas o nome da chave e contagens:
-- nunca valores de chave, IVs, tags ou cifrados.

ALTER TABLE public.security_audit_events
  DROP CONSTRAINT security_audit_events_event_type_check;

ALTER TABLE public.security_audit_events
  ADD CONSTRAINT security_audit_events_event_type_check CHECK (event_type IN (
    'TOTEM_CREATED',
    'TOTEM_REVOKED',
    'TOTEM_PIN_SET',
    'KIOSK_UNLOCKED',
    'TIMESHEET_CLOSED',
    'TIMESHEET_SIGNED',
    'FISCAL_EXPORTED',
    'PAYROLL_EXPORTED',
    'TIME_BANK_POLICY_CHANGED',
    'LGPD_CONSENT_GRANTED',
    'LGPD_CONSENT_REVOKED',
    'MEMBER_ADDED',
    'MEMBER_ROLE_CHANGED',
    'KEY_ROTATED'
  ));

CREATE OR REPLACE FUNCTION np_audit.log_key_rotation(p_key_name text)
RETURNS integer
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_count integer := 0;
  v_org record;
BEGIN
  IF p_key_name IS NULL OR p_key_name NOT IN ('BIOMETRIC_ENCRYPTION_KEY', 'CLOSURE_HMAC_KEY') THEN
    RAISE EXCEPTION 'INVALID_KEY_NAME' USING ERRCODE = '22023';
  END IF;

  FOR v_org IN
    SELECT o.id,
           (SELECT count(*) FROM public.totem_devices d WHERE d.organization_id = o.id) AS totem_devices,
           (SELECT count(*) FROM public.employee_biometric_templates t WHERE t.organization_id = o.id) AS biometric_templates
      FROM public.organizations o
     ORDER BY o.id
  LOOP
    PERFORM np_audit.record(
      v_org.id, NULL, 'KEY_ROTATED', 'key_rotation', NULL,
      CASE WHEN p_key_name = 'BIOMETRIC_ENCRYPTION_KEY'
        THEN jsonb_build_object('key', p_key_name,
                                'totem_devices', v_org.totem_devices,
                                'biometric_templates', v_org.biometric_templates)
        ELSE jsonb_build_object('key', p_key_name)
      END
    );
    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$$;

-- Somente o dono (postgres, conexão direta de ops) executa. Nunca exposto ao PostgREST.
REVOKE ALL ON FUNCTION np_audit.log_key_rotation(text) FROM PUBLIC, anon, authenticated, service_role;
