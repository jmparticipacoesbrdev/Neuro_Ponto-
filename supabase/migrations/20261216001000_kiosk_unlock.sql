-- Migration 0010 (Fase 3C): desbloqueio do kiosk pelo RH com trilha imutável.
-- Complementa a 0009 (bloqueio anti força bruta): o RH (owner/admin/hr) lista os bloqueios
-- ativos da própria organização e libera colaborador ou dispositivo, registrando quem liberou.

-- =====================================================================
-- 1. Trilha append-only de desbloqueios
-- =====================================================================
CREATE TABLE public.kiosk_unlock_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  scope text NOT NULL CHECK (scope IN ('EMPLOYEE', 'DEVICE')),
  subject_id uuid NOT NULL,
  failed_count_at_release integer NOT NULL CHECK (failed_count_at_release >= 0),
  locked_until_at_release timestamptz NULL,
  released_by_user_id uuid NOT NULL REFERENCES auth.users(id),
  released_at timestamptz NOT NULL DEFAULT now(),
  reason text NOT NULL CHECK (char_length(trim(reason)) BETWEEN 3 AND 300)
);

CREATE INDEX idx_kiosk_unlock_events_org_time
  ON public.kiosk_unlock_events (organization_id, released_at DESC);
CREATE INDEX idx_kiosk_unlock_events_released_by
  ON public.kiosk_unlock_events (released_by_user_id);

ALTER TABLE public.kiosk_unlock_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kiosk_unlock_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.kiosk_unlock_events FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.guard_kiosk_unlock_events_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'kiosk_unlock_events is append-only (audit trail)' USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER trg_kiosk_unlock_events_append_only
  BEFORE UPDATE OR DELETE ON public.kiosk_unlock_events
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_kiosk_unlock_events_append_only();

CREATE TRIGGER trg_kiosk_unlock_events_no_truncate
  BEFORE TRUNCATE ON public.kiosk_unlock_events
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.guard_kiosk_unlock_events_append_only();

-- =====================================================================
-- 2. Listagem dos bloqueios ativos (owner/admin/hr da organização)
-- =====================================================================
CREATE OR REPLACE FUNCTION public.list_kiosk_lockouts(p_organization_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;
  IF NOT public.has_org_role(p_organization_id, ARRAY['owner', 'admin', 'hr']) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
             'scope', l.scope,
             'subject_id', l.subject_id,
             'label', COALESCE(e.full_name, d.name, l.subject_id::text),
             'detail', COALESCE(b.name, db.name),
             'failed_count', l.failed_count,
             'locked_until', l.locked_until
           ) ORDER BY l.locked_until DESC)
      FROM public.kiosk_credential_lockouts l
      LEFT JOIN public.employees e ON l.scope = 'EMPLOYEE' AND e.id = l.subject_id
      LEFT JOIN public.branches b ON b.id = e.branch_id
      LEFT JOIN public.totem_devices d ON l.scope = 'DEVICE' AND d.id = l.subject_id
      LEFT JOIN public.branches db ON db.id = d.branch_id
     WHERE l.organization_id = p_organization_id
       AND l.locked_until > now()
  ), '[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.list_kiosk_lockouts(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_kiosk_lockouts(uuid) TO authenticated;

-- =====================================================================
-- 3. Liberação (zera o contador e grava o evento na mesma transação)
-- =====================================================================
CREATE OR REPLACE FUNCTION public.release_kiosk_lockout(
  p_organization_id uuid,
  p_scope text,
  p_subject_id uuid,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := (SELECT auth.uid());
  v_row public.kiosk_credential_lockouts;
  v_event_id uuid;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;
  IF NOT public.has_org_role(p_organization_id, ARRAY['owner', 'admin', 'hr']) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p_scope NOT IN ('EMPLOYEE', 'DEVICE') THEN
    RAISE EXCEPTION 'INVALID_SCOPE' USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.kiosk_credential_lockouts
   WHERE scope = p_scope
     AND subject_id = p_subject_id
     AND organization_id = p_organization_id
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'LOCKOUT_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.kiosk_unlock_events (
    organization_id, scope, subject_id, failed_count_at_release,
    locked_until_at_release, released_by_user_id, reason
  )
  VALUES (
    p_organization_id, p_scope, p_subject_id, v_row.failed_count,
    v_row.locked_until, v_user_id, trim(p_reason)
  )
  RETURNING id INTO v_event_id;

  RETURN jsonb_build_object('released', true, 'event_id', v_event_id);
END;
$$;

REVOKE ALL ON FUNCTION public.release_kiosk_lockout(uuid, text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.release_kiosk_lockout(uuid, text, uuid, text) TO authenticated;
