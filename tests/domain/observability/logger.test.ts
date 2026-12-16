import { describe, expect, it } from 'vitest';
import { createLogger } from '@/infrastructure/observability/logger';
import { resolveRequestId } from '@/lib/request-id';

function capture(level: 'debug' | 'info' | 'warn' | 'error' = 'info') {
  const lines: { stream: 'out' | 'err'; line: string }[] = [];
  const logger = createLogger({
    level,
    now: () => new Date('2026-12-16T12:00:00.000Z'),
    write: (stream, line) => lines.push({ stream, line }),
  });
  return { logger, lines };
}

describe('logger JSON estruturado', () => {
  it('emite uma linha JSON com ts, level, msg, requestId e contexto mascarado', () => {
    const { logger, lines } = capture();
    logger.info('kiosk.punch', { requestId: 'req-1', cpf: '11144477735', deviceId: 'd1' });
    expect(lines).toHaveLength(1);
    expect(lines[0]!.stream).toBe('out');
    expect(JSON.parse(lines[0]!.line)).toEqual({
      ts: '2026-12-16T12:00:00.000Z',
      level: 'info',
      msg: 'kiosk.punch',
      requestId: 'req-1',
      cpf: '[REDACTED]',
      deviceId: 'd1',
    });
    expect(lines[0]!.line.endsWith('\n')).toBe(false);
  });

  it('respeita o nível mínimo e envia warn/error para stderr', () => {
    const { logger, lines } = capture('warn');
    logger.debug('a');
    logger.info('b');
    logger.warn('c');
    logger.error('d', { err: new Error('boom') });
    expect(lines.map((l) => [l.stream, JSON.parse(l.line).msg])).toEqual([
      ['err', 'c'],
      ['err', 'd'],
    ]);
    expect(JSON.parse(lines[1]!.line).err).toEqual({ name: 'Error', message: 'boom' });
  });

  it('child() herda contexto fixo e o contexto não sobrescreve campos reservados', () => {
    const { logger, lines } = capture();
    logger.child({ requestId: 'req-9', route: '/api/x' }).warn('evento', { level: 'hack', msg: 'hack', extra: 1 });
    expect(JSON.parse(lines[0]!.line)).toEqual({
      ts: '2026-12-16T12:00:00.000Z',
      level: 'warn',
      msg: 'evento',
      requestId: 'req-9',
      route: '/api/x',
      extra: 1,
    });
  });
});

describe('resolveRequestId', () => {
  it('aceita um id recebido com formato seguro', () => {
    expect(resolveRequestId('abc-123_DEF.456')).toBe('abc-123_DEF.456');
  });

  it('gera UUID quando ausente, longo demais ou com caracteres perigosos', () => {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    expect(resolveRequestId(null)).toMatch(uuid);
    expect(resolveRequestId('x'.repeat(129))).toMatch(uuid);
    expect(resolveRequestId('a\r\nSet-Cookie: x')).toMatch(uuid);
    expect(resolveRequestId('<script>')).toMatch(uuid);
    expect(resolveRequestId('short')).toMatch(uuid);
  });
});
