import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  canManageDirectory,
  getSessionContext,
} from '@/infrastructure/repositories/session-context';
import { createSupabaseServerClient } from '@/infrastructure/supabase/server';

const createBranchSchema = z.object({
  companyId: z.string().uuid(),
  name: z.string().trim().min(2),
  timezone: z.string().trim().min(3).default('America/Sao_Paulo'),
  geofenceMode: z.enum(['STRICT', 'AUDIT', 'NONE']),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  geofenceRadiusMeters: z.number().int().positive().nullable().optional(),
});

const patchBranchSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(2).optional(),
  timezone: z.string().trim().min(3).optional(),
  geofenceMode: z.enum(['STRICT', 'AUDIT', 'NONE']).optional(),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  geofenceRadiusMeters: z.number().int().positive().nullable().optional(),
  active: z.boolean().optional(),
});

export async function POST(request: Request) {
  const session = await getSessionContext();
  if (!session?.activeOrg || !canManageDirectory(session.activeOrg.role)) {
    return NextResponse.json({ message: 'Sem permissao.' }, { status: 403 });
  }

  const parsed = createBranchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ message: 'Dados de filial invalidos.' }, { status: 400 });
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from('branches')
    .insert({
      organization_id: session.activeOrg.organizationId,
      company_id: parsed.data.companyId,
      name: parsed.data.name,
      timezone: parsed.data.timezone,
      geofence_mode: parsed.data.geofenceMode,
      latitude: parsed.data.latitude ?? null,
      longitude: parsed.data.longitude ?? null,
      geofence_radius_meters: parsed.data.geofenceRadiusMeters ?? null,
    })
    .select('*')
    .single();

  if (error) {
    return NextResponse.json({ message: error.message }, { status: 422 });
  }

  return NextResponse.json({ branch: data }, { status: 201 });
}

export async function PATCH(request: Request) {
  const session = await getSessionContext();
  if (!session?.activeOrg || !canManageDirectory(session.activeOrg.role)) {
    return NextResponse.json({ message: 'Sem permissao.' }, { status: 403 });
  }

  const parsed = patchBranchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ message: 'Dados invalidos.' }, { status: 400 });
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from('branches')
    .update({
      ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
      ...(parsed.data.timezone !== undefined ? { timezone: parsed.data.timezone } : {}),
      ...(parsed.data.geofenceMode !== undefined ? { geofence_mode: parsed.data.geofenceMode } : {}),
      ...(parsed.data.latitude !== undefined ? { latitude: parsed.data.latitude } : {}),
      ...(parsed.data.longitude !== undefined ? { longitude: parsed.data.longitude } : {}),
      ...(parsed.data.geofenceRadiusMeters !== undefined
        ? { geofence_radius_meters: parsed.data.geofenceRadiusMeters }
        : {}),
      ...(parsed.data.active !== undefined ? { active: parsed.data.active } : {}),
    })
    .eq('id', parsed.data.id)
    .eq('organization_id', session.activeOrg.organizationId)
    .select('*')
    .single();

  if (error) {
    return NextResponse.json({ message: error.message }, { status: 422 });
  }

  return NextResponse.json({ branch: data });
}
