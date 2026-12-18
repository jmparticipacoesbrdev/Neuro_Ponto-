import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A04-01: repete o ensaio da auditoria. Uma falha interna com marcador sintético na criação
// de empresa não pode chegar ao corpo da resposta; o marcador fica só no log, com requestId.
const MARKER = 'TEST_INTERNAL_5D';
let dbError: { message: string; code?: string } | null = null;

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-request-id': 'req-5d-0001' }),
}));
vi.mock('@/infrastructure/repositories/session-context', () => ({
  canManageDirectory: () => true,
  getSessionContext: async () => ({ userId: 'u-5d', activeOrg: { organizationId: 'org-5d', role: 'admin' } }),
}));
vi.mock('@/infrastructure/supabase/server', () => ({
  createSupabaseServerClient: async () => ({
    from: () => ({
      insert: () => ({
        select: () => ({ single: async () => ({ data: null, error: dbError }) }),
      }),
    }),
  }),
}));

function createCompany() {
  return new Request('http://localhost/api/admin/companies', {
    method: 'POST',
    body: JSON.stringify({ legalName: 'Empresa 5D Ltda', tradeName: 'Empresa 5D', cnpj: '11.222.333/0001-81' }),
  });
}

describe('Fase 5D Integration — erros públicos padronizados (A04-01)', () => {
  let logged: string[];

  beforeEach(() => {
    logged = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      logged.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('falha interna: 500 genérico com requestId; o marcador só aparece no log', async () => {
    dbError = { message: `connection reset by peer (${MARKER})` };
    const { POST } = await import('@/app/api/admin/companies/route');
    const res = await POST(createCompany());
    const text = await res.text();
    expect(res.status).toBe(500);
    expect(text).not.toContain(MARKER);
    expect(JSON.parse(text)).toEqual({
      code: 'INTERNAL_ERROR',
      message: 'Não foi possível concluir a operação.',
      requestId: 'req-5d-0001',
    });
    const line = logged.find((l) => l.includes('"api.error"'));
    expect(line).toContain(MARKER);
    expect(line).toContain('"requestId":"req-5d-0001"');
  });

  it('variantes: erro nativo do Postgres e código fora do catálogo também não vazam o texto', async () => {
    const { POST } = await import('@/app/api/admin/companies/route');

    dbError = { message: `duplicate key value violates unique constraint "${MARKER}"`, code: '23505' };
    const duplicate = await POST(createCompany());
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toEqual({ code: 'DUPLICATE', message: 'Já existe uma empresa ativa com este CNPJ.' });

    dbError = { message: `NEW_RULE_5D: ${MARKER}` };
    const unlisted = await POST(createCompany());
    const body = await unlisted.text();
    expect(unlisted.status).toBe(422);
    expect(body).not.toContain(MARKER);
    expect(JSON.parse(body)).toEqual({ code: 'NEW_RULE_5D', message: 'Operação recusada pelo servidor.' });
  });
});
