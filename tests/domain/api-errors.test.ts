import { describe, expect, it } from 'vitest';
import { GENERIC_MESSAGE, classifyApiError } from '@/lib/api-errors';

// A04-01: o corpo público nunca carrega a mensagem crua do banco/driver.
describe('classifyApiError', () => {
  it('código catalogado vira status e mensagem pública em pt-BR, sem o detalhe do banco', () => {
    const out = classifyApiError({ message: 'PERIOD_CLOSED: competência fechada TEST_INTERNAL', code: '42501' });
    expect(out).toEqual({
      status: 409,
      body: { code: 'PERIOD_CLOSED', message: 'Competência fechada: o registro não pode ser alterado.' },
    });
    expect(JSON.stringify(out)).not.toContain('TEST_INTERNAL');
  });

  it('A02-05: conta já vinculada na mesma empresa tem código próprio (não o 23505 genérico)', () => {
    expect(classifyApiError({ message: 'USER_ALREADY_LINKED_IN_COMPANY: detalhe', code: 'P0001' })).toEqual({
      status: 409,
      body: { code: 'USER_ALREADY_LINKED_IN_COMPANY', message: 'Sua conta já está vinculada a outro cadastro nesta empresa.' },
    });
  });

  it('A02-06: sessão revogada pela trava do PostgREST vira 401 com mensagem pública', () => {
    expect(classifyApiError({ message: 'SESSION_REVOKED: session is no longer valid', code: 'PT401' })).toEqual({
      status: 401,
      body: { code: 'SESSION_REVOKED', message: 'Sua sessão foi encerrada. Entre novamente.' },
    });
  });

  it('A10-02: banco restaurado em quarentena vira 503 com mensagem pública', () => {
    expect(classifyApiError({ message: 'RESTORE_QUARANTINE: database restored and not yet reconciled', code: 'PT503' })).toEqual({
      status: 503,
      body: { code: 'RESTORE_QUARANTINE', message: 'Sistema em manutenção. Tente novamente em alguns minutos.' },
    });
  });

  it('override por rota troca status e mensagem de um código', () => {
    const out = classifyApiError(
      { message: 'PERIOD_CLOSED: x' },
      { PERIOD_CLOSED: { message: 'Competência fechada: o sobreaviso não pode ser alterado.' } },
    );
    expect(out.body.message).toBe('Competência fechada: o sobreaviso não pode ser alterado.');
    expect(out.status).toBe(409);
  });

  it('código no formato, mas fora do catálogo: 422 genérico, mantendo só o código', () => {
    const out = classifyApiError({ message: 'SOME_NEW_RULE: detail TEST_INTERNAL' });
    expect(out).toEqual({ status: 422, body: { code: 'SOME_NEW_RULE', message: 'Operação recusada pelo servidor.' } });
  });

  it.each([
    ['23505', 409, 'DUPLICATE', 'Registro duplicado.'],
    ['23503', 422, 'INVALID_DATA', 'Dados inválidos.'],
    ['23514', 422, 'INVALID_DATA', 'Dados inválidos.'],
    ['22P02', 422, 'INVALID_DATA', 'Dados inválidos.'],
    ['42501', 403, 'FORBIDDEN', 'Sem permissão.'],
  ])('erro nativo do Postgres %s → %i', (pgCode, status, code, message) => {
    const out = classifyApiError({ message: 'duplicate key value violates unique constraint "TEST_INTERNAL"', code: pgCode });
    expect(out).toEqual({ status, body: { code, message } });
  });

  it('qualquer outro erro: 500 genérico com requestId', () => {
    const out = classifyApiError(new Error('TEST_INTERNAL boom'), undefined, 'req-123');
    expect(out).toEqual({ status: 500, body: { code: 'INTERNAL_ERROR', message: GENERIC_MESSAGE, requestId: 'req-123' } });
  });

  it('A03-03: código sozinho (RAISE sem detalhe) vale quando está no catálogo', () => {
    expect(classifyApiError({ message: 'NOTICE_NOT_FOUND', code: 'P0001' })).toEqual({
      status: 404, body: { code: 'NOTICE_NOT_FOUND', message: 'Comunicado não encontrado.' },
    });
    expect(classifyApiError({ message: 'COMPANY_NOT_FOUND', code: 'P0001' }).status).toBe(404);
    expect(classifyApiError({ message: 'TOTEM_NOT_FOUND', code: 'P0001' }).status).toBe(404);
    expect(classifyApiError({ message: 'LOCKOUT_NOT_FOUND', code: 'P0001' }).status).toBe(404);
    // Fora do catálogo continua erro interno (sem expor a mensagem crua).
    expect(classifyApiError({ message: 'SOMETHING_UNLISTED', code: 'P0001' }).status).toBe(500);
  });

  it('mensagens sem prefixo de código, ou com prefixo minúsculo, não são tratadas como código', () => {
    expect(classifyApiError({ message: 'TEST_INTERNAL' }).status).toBe(500);
    expect(classifyApiError({ message: 'fetch failed: TEST_INTERNAL' }).status).toBe(500);
    expect(classifyApiError(null).status).toBe(500);
    expect(classifyApiError('PERIOD_CLOSED: string solta').status).toBe(500);
  });

  it('não confunde o SQLSTATE 42501 do RAISE de domínio: vale o código da mensagem', () => {
    const out = classifyApiError({ message: 'SELF_APPROVAL_FORBIDDEN: users cannot review', code: '42501' });
    expect(out.status).toBe(403);
    expect(out.body.code).toBe('SELF_APPROVAL_FORBIDDEN');
  });
});
