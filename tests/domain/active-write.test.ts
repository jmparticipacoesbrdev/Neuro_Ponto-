import { randomUUID } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import { POST as punch } from '@/app/api/punches/route';
import { POST as cancel } from '@/app/api/adjustments/[id]/cancel/route';

const { session, rpc, eq, lookup } = vi.hoisted(() => ({
  session: vi.fn(), rpc: vi.fn(), eq: vi.fn().mockReturnThis(), lookup: vi.fn(),
}));
vi.mock('@/infrastructure/repositories/session-context', () => ({ getSessionContext: session }));
vi.mock('@/infrastructure/supabase/server', () => ({
  createSupabaseServerClient: async () => ({
    rpc, from: () => ({ select: () => ({ eq, maybeSingle: lookup }) }),
  }),
}));

const organizationId = randomUUID();
const request = (org?: string) => new Request('http://localhost/api/punches', {
  method: 'POST', body: JSON.stringify({ organizationId: org, idempotencyKey: randomUUID() }),
});

beforeEach(() => {
  vi.clearAllMocks();
  session.mockResolvedValue({ activeOrg: { organizationId } });
  rpc.mockResolvedValue({ data: { id: randomUUID() }, error: null });
});

it('requires authentication and rejects stale tabs before a write', async () => {
  session.mockResolvedValueOnce(null);
  expect((await punch(request())).status).toBe(401);
  expect((await punch(request(randomUUID()))).status).toBe(403);
  expect(rpc).not.toHaveBeenCalled();
});

it('uses the active organization even without a client hint', async () => {
  expect((await punch(request())).ok).toBe(true);
  expect(rpc).toHaveBeenCalledWith('register_punch', expect.objectContaining({ p_organization_id: organizationId }));
});

it('scopes resource lookups to the current organization before cancellation', async () => {
  const id = randomUUID();
  const context = { params: Promise.resolve({ id }) };
  lookup.mockResolvedValueOnce({ data: null, error: null });
  expect((await cancel(request(), context)).status).toBe(404);
  expect(eq).toHaveBeenCalledWith('organization_id', organizationId);
  expect(eq).toHaveBeenCalledWith('id', id);
  expect(rpc).not.toHaveBeenCalled();
  lookup.mockResolvedValueOnce({ data: { id }, error: null });
  expect((await cancel(request(), context)).ok).toBe(true);
  expect(rpc).toHaveBeenCalledWith('cancel_punch_adjustment', { p_adjustment_id: id });
});

it('A02-04: escolha pendente ou troca em outra aba recusam a gravação com 409', async () => {
  for (const [orgSelection, code] of [
    ['FIRST_ACCESS', 'ORG_SELECTION_REQUIRED'],
    ['PREFERENCE_REVOKED', 'ORG_SELECTION_REQUIRED'],
    ['ORG_CHANGED', 'ORG_CHANGED'],
  ] as const) {
    session.mockResolvedValueOnce({ activeOrg: null, orgSelection });
    const res = await punch(request());
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe(code);
  }
  expect(rpc).not.toHaveBeenCalled();
});
