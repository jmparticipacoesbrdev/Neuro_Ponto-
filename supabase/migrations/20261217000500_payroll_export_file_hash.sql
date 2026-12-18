-- A09-03: PAYROLL_EXPORTED passa a identificar o arquivo entregue (SHA-256 e tamanho dos
-- bytes). A rota gera o arquivo em memória antes de chamar esta RPC; falha de geração não
-- grava evento e falha da RPC bloqueia a entrega. A assinatura antiga (sem hash) é removida
-- para que nenhuma exportação seja registrada sem identificar o arquivo.

DROP FUNCTION public.log_payroll_export(uuid, uuid, text, uuid, text, integer);

CREATE FUNCTION public.log_payroll_export(
  p_organization_id uuid,
  p_company_id uuid,
  p_reference_month text,
  p_branch_id uuid,
  p_format text,
  p_row_count integer,
  p_file_sha256 text,
  p_byte_size integer
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;
  IF NOT (SELECT public.has_org_role(p_organization_id, ARRAY['owner', 'admin', 'hr'])) THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p_reference_month IS NULL OR p_reference_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
     OR p_format IS NULL OR p_format NOT IN ('csv', 'xlsx')
     OR p_row_count IS NULL OR p_row_count < 0
     OR p_file_sha256 IS NULL OR p_file_sha256 !~ '^[0-9a-f]{64}$'
     OR p_byte_size IS NULL OR p_byte_size <= 0 THEN
    RAISE EXCEPTION 'INVALID_INPUT' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.companies c
     WHERE c.id = p_company_id AND c.organization_id = p_organization_id
  ) THEN
    RAISE EXCEPTION 'COMPANY_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  IF p_branch_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.branches b
     WHERE b.id = p_branch_id AND b.company_id = p_company_id AND b.organization_id = p_organization_id
  ) THEN
    RAISE EXCEPTION 'BRANCH_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;

  RETURN np_audit.record(p_organization_id, p_company_id, 'PAYROLL_EXPORTED', 'companies', p_company_id,
    jsonb_build_object('reference_month', p_reference_month, 'branch_id', p_branch_id,
                       'format', p_format, 'row_count', p_row_count,
                       'file_sha256', p_file_sha256, 'byte_size', p_byte_size));
END;
$$;

REVOKE ALL ON FUNCTION public.log_payroll_export(uuid, uuid, text, uuid, text, integer, text, integer) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.log_payroll_export(uuid, uuid, text, uuid, text, integer, text, integer) TO authenticated;
