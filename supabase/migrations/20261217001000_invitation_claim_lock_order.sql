-- A02-05: resgate de convite sob concorrência.
--
-- D6: o resgate travava o convite e depois o colaborador; create_employee_invitation trava o
--     colaborador e depois os convites (ao revogar os abertos). Em paralelo, a ordem invertida
--     terminava em deadlock (40P01). Agora o resgate localiza o convite sem trava, trava o
--     colaborador, trava o convite e repete todas as verificações: mesma ordem da reemissão.
-- D7: a conta já vinculada a outro cadastro ativo da mesma empresa recebia 23505 genérico do
--     índice ux_employees_company_user_active; agora recebe USER_ALREADY_LINKED_IN_COMPANY.

CREATE OR REPLACE FUNCTION public.claim_employee_invitation(
  p_token text,
  p_cpf text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
  v_clean_token text;
  v_clean_cpf text;
  v_token_hash char(64);
  v_employee_id uuid;
  v_inv record;
  v_emp record;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: authenticated user required'
      USING ERRCODE = '42501';
  END IF;

  v_clean_token := trim(COALESCE(p_token, ''));
  v_clean_cpf := regexp_replace(COALESCE(p_cpf, ''), '[^0-9]', '', 'g');

  IF v_clean_token = '' OR char_length(v_clean_cpf) <> 11 THEN
    RAISE EXCEPTION 'INVALID_INVITATION: invalid token or CPF'
      USING ERRCODE = '22023';
  END IF;

  v_token_hash := encode(extensions.digest(convert_to(v_clean_token, 'UTF8'), 'sha256'), 'hex')::char(64);

  -- 1) Localiza sem trava: employee_id de um convite nunca muda.
  SELECT inv.employee_id
    INTO v_employee_id
    FROM public.employee_invitations inv
   WHERE inv.token_hash = v_token_hash;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_INVALID: invitation not found'
      USING ERRCODE = 'P0001';
  END IF;

  -- 2) Colaborador antes do convite (mesma ordem de create_employee_invitation).
  SELECT e.*
    INTO v_emp
    FROM public.employees e
   WHERE e.id = v_employee_id
   FOR UPDATE;

  -- 3) Convite travado e relido: as verificações valem para o estado confirmado.
  SELECT inv.*
    INTO v_inv
    FROM public.employee_invitations inv
   WHERE inv.token_hash = v_token_hash
   FOR UPDATE;

  IF v_inv.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'INVITATION_REVOKED: invitation was revoked'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_inv.claimed_at IS NOT NULL THEN
    RAISE EXCEPTION 'INVITATION_ALREADY_CLAIMED: invitation was already used'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_inv.expires_at <= now() THEN
    RAISE EXCEPTION 'INVITATION_EXPIRED: invitation has expired'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_emp.id IS NULL OR NOT v_emp.active THEN
    RAISE EXCEPTION 'EMPLOYEE_INACTIVE: employee profile is inactive'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_emp.user_id IS NOT NULL THEN
    RAISE EXCEPTION 'EMPLOYEE_ALREADY_LINKED: employee already has a linked user'
      USING ERRCODE = 'P0001';
  END IF;

  -- Conferência exata do CPF impede sequestro de convite se o link vazar
  IF trim(v_emp.cpf) <> v_clean_cpf THEN
    RAISE EXCEPTION 'CPF_MISMATCH: CPF does not match the invited employee'
      USING ERRCODE = '42501';
  END IF;

  -- O índice ux_employees_company_user_active continua sendo a garantia final.
  IF EXISTS (
    SELECT 1 FROM public.employees e
     WHERE e.company_id = v_emp.company_id
       AND e.user_id = v_user_id
       AND e.active
       AND e.id <> v_emp.id
  ) THEN
    RAISE EXCEPTION 'USER_ALREADY_LINKED_IN_COMPANY: user already linked to another employee of this company'
      USING ERRCODE = 'P0001';
  END IF;

  -- O convite nunca reativa uma participação suspensa, mesmo com um novo contrato.
  PERFORM 1 FROM public.organizations WHERE id = v_emp.organization_id AND active FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORGANIZATION_INACTIVE' USING ERRCODE = '42501';
  END IF;

  UPDATE public.employees
     SET user_id = v_user_id
   WHERE id = v_emp.id;

  -- Garante participação como employee (nunca rebaixa papel superior existente)
  INSERT INTO public.organization_members (organization_id, user_id, role, active)
  VALUES (v_emp.organization_id, v_user_id, 'employee', true)
  ON CONFLICT (organization_id, user_id)
  DO NOTHING;

  PERFORM 1 FROM public.organization_members
    WHERE organization_id = v_emp.organization_id AND user_id = v_user_id AND active FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MEMBERSHIP_REVOKED: participação suspensa' USING ERRCODE = '42501';
  END IF;

  UPDATE public.employee_invitations
     SET claimed_at = now(),
         claimed_by_user_id = v_user_id
   WHERE id = v_inv.id;

  RETURN jsonb_build_object(
    'organization_id', v_emp.organization_id,
    'company_id', v_emp.company_id,
    'employee_id', v_emp.id,
    'employee_full_name', v_emp.full_name
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_employee_invitation(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_employee_invitation(text, text) TO authenticated, service_role;
