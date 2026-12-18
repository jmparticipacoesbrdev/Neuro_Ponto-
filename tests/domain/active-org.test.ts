import { describe, expect, it } from 'vitest';
import { activeOrgHeaderConflict, resolveActiveOrg } from '@/lib/active-org';

// A02-04: com mais de um vínculo, a organização ativa nunca é escolhida em silêncio.
const org = (id: string, name: string) => ({ organizationId: id, organizationName: name });
const A = org('a', 'Alfa');
const B = org('b', 'Beta');
const C = org('c', 'Cesta');

describe('resolveActiveOrg', () => {
  it('um único vínculo: seleção automática, com ou sem preferência', () => {
    expect(resolveActiveOrg([B], null)).toMatchObject({ activeOrg: B, selection: null });
    expect(resolveActiveOrg([B], 'x')).toMatchObject({ activeOrg: B, selection: null });
  });

  it('preferência válida entre vários vínculos', () => {
    expect(resolveActiveOrg([A, B, C], 'c')).toMatchObject({ activeOrg: C, selection: null });
  });

  it('primeiro acesso com vários vínculos: exige escolha', () => {
    expect(resolveActiveOrg([B, A], null)).toMatchObject({ activeOrg: null, selection: 'FIRST_ACCESS' });
  });

  it('preferência revogada com vários vínculos: exige escolha e avisa', () => {
    expect(resolveActiveOrg([A, C], 'b')).toMatchObject({ activeOrg: null, selection: 'PREFERENCE_REVOKED' });
  });

  it('sem vínculo: nenhuma organização e nada a escolher', () => {
    expect(resolveActiveOrg([], 'a')).toMatchObject({ activeOrg: null, selection: null });
  });

  it('lista em ordem alfabética', () => {
    expect(resolveActiveOrg([C, A, B], null).memberships.map((m) => m.organizationId)).toEqual(['a', 'b', 'c']);
  });

  it('organização declarada pela página diverge da resolvida: ORG_CHANGED', () => {
    expect(resolveActiveOrg([A, B], 'b', 'a')).toMatchObject({ activeOrg: null, selection: 'ORG_CHANGED' });
    // Vínculo único restante, mas a página ainda mostra a organização revogada.
    expect(resolveActiveOrg([B], 'a', 'a')).toMatchObject({ activeOrg: null, selection: 'ORG_CHANGED' });
    expect(resolveActiveOrg([A, B], 'b', 'b')).toMatchObject({ activeOrg: B, selection: null });
  });
});

describe('activeOrgHeaderConflict (middleware)', () => {
  const base = { method: 'POST', pathname: '/api/notices', header: 'a', cookie: 'b' };

  it('gravação com cabeçalho diferente do cookie: conflito', () => {
    expect(activeOrgHeaderConflict(base)).toBe(true);
    expect(activeOrgHeaderConflict({ ...base, method: 'DELETE' })).toBe(true);
  });

  it('sem conflito quando coincide, sem cabeçalho, sem cookie, leitura, fora de /api ou na troca de organização', () => {
    expect(activeOrgHeaderConflict({ ...base, header: 'b' })).toBe(false);
    expect(activeOrgHeaderConflict({ ...base, header: null })).toBe(false);
    expect(activeOrgHeaderConflict({ ...base, cookie: null })).toBe(false);
    expect(activeOrgHeaderConflict({ ...base, method: 'GET' })).toBe(false);
    expect(activeOrgHeaderConflict({ ...base, pathname: '/painel' })).toBe(false);
    expect(activeOrgHeaderConflict({ ...base, pathname: '/api/active-org' })).toBe(false);
  });
});
