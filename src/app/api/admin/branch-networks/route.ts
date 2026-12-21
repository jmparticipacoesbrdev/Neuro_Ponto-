import { NextResponse } from 'next/server';
import { z } from 'zod';
import { apiErrorResponse } from '@/infrastructure/observability/api-error-response';
import {
  canManageDirectory,
  getSessionContext,
} from '@/infrastructure/repositories/session-context';
import { recordUnavailable } from '@/infrastructure/repositories/active-write';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';
import { parseBranchCidr } from '@/domain/security/cidr';

// Redes da empresa (método NETWORK): IP público ou faixa da internet de cada filial.
const createNetworkSchema = z.object({
  branchId: z.string().uuid(),
  cidr: z.string().trim().min(3).max(64),
  label: z.string().trim().max(80).nullable().optional(),
});

const deleteNetworkSchema = z.object({
  id: z.string().uuid(),
});

export async function POST(request: Request) {
  const session = await getSessionContext();
  if (!session?.activeOrg || !canManageDirectory(session.activeOrg.role)) {
    return NextResponse.json({ message: 'Sem permissao.' }, { status: 403 });
  }

  const parsed = createNetworkSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ message: 'Dados da rede invalidos.' }, { status: 400 });
  }

  const cidr = parseBranchCidr(parsed.data.cidr);
  if (!cidr.ok) {
    return NextResponse.json(
      {
        code: cidr.reason === 'TOO_BROAD' ? 'NETWORK_TOO_BROAD' : 'INVALID_NETWORK',
        message:
          cidr.reason === 'TOO_BROAD'
            ? 'Faixa ampla demais. Use o IP fixo da filial ou uma faixa de até /16 (IPv4) ou /32 (IPv6).'
            : 'Informe um IP ou faixa válida (ex.: 200.10.20.30 ou 200.10.20.0/24).',
      },
      { status: 400 },
    );
  }

  const supabase = await createSupabaseServerClient();
  const organizationId = session.activeOrg.organizationId;

  const { data: branch } = await supabase
    .from('branches')
    .select('id, company_id')
    .eq('id', parsed.data.branchId)
    .eq('organization_id', organizationId)
    .maybeSingle();
  if (!branch) return recordUnavailable();

  const { data, error } = await supabase
    .from('branch_networks')
    .insert({
      organization_id: organizationId,
      company_id: branch.company_id,
      branch_id: branch.id,
      cidr: cidr.cidr,
      label: parsed.data.label?.trim() || null,
    })
    .select('id, branch_id, cidr, label')
    .single();

  if (error) {
    return apiErrorResponse(error, '/api/admin/branch-networks', {
      DUPLICATE: { message: 'Esta rede já está cadastrada na filial.' },
    });
  }

  return NextResponse.json({ network: data }, { status: 201 });
}

export async function DELETE(request: Request) {
  const session = await getSessionContext();
  if (!session?.activeOrg || !canManageDirectory(session.activeOrg.role)) {
    return NextResponse.json({ message: 'Sem permissao.' }, { status: 403 });
  }

  const parsed = deleteNetworkSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ message: 'Dados invalidos.' }, { status: 400 });
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from('branch_networks')
    .delete()
    .eq('id', parsed.data.id)
    .eq('organization_id', session.activeOrg.organizationId)
    .select('id')
    .maybeSingle();

  if (error) {
    return apiErrorResponse(error, '/api/admin/branch-networks');
  }
  if (!data) return recordUnavailable();

  return NextResponse.json({ deleted: data.id });
}
