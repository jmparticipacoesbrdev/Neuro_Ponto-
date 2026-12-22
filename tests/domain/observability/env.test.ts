import { describe, expect, it } from 'vitest';
import { evaluateServerEnv } from '@/infrastructure/config/env';

const HEX = 'ab'.repeat(32);
const base = {
  NEXT_PUBLIC_SUPABASE_URL: 'https://xyz.supabase.co',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-key-123',
  CLOSURE_HMAC_KEY: HEX,
  BIOMETRIC_ENCRYPTION_KEY: 'cd'.repeat(32),
  NODE_ENV: 'production',
  APP_ORIGINS: 'https://ponto.example.com',
};

describe('evaluateServerEnv — validação fail-fast do ambiente', () => {
  it('aceita a configuração mínima válida e expõe os valores tipados', () => {
    const result = evaluateServerEnv(base);
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
    expect(result.env?.supabaseUrl).toBe('https://xyz.supabase.co');
    expect(result.env?.fiscal).toEqual({ afd: false, aej: false });
    expect(result.serviceRoleKeyPresent).toBe(false);
  });

  it('SUPPORT_URL é opcional e só aceita https: ou mailto:', () => {
    expect(evaluateServerEnv(base).env?.supportUrl).toBeNull();
    for (const url of ['https://wa.me/5567999990000', 'mailto:suporte@example.com']) {
      expect(evaluateServerEnv({ ...base, SUPPORT_URL: url }).env?.supportUrl).toBe(url);
    }
    for (const url of ['javascript:alert(1)', 'http://example.com', 'mailto:', '67 99999-0000']) {
      expect(evaluateServerEnv({ ...base, SUPPORT_URL: url }).issues.map((i) => i.variable)).toEqual(['SUPPORT_URL']);
    }
  });

  it('lista só os NOMES das variáveis inválidas, nunca os valores', () => {
    const result = evaluateServerEnv({
      ...base,
      NEXT_PUBLIC_SUPABASE_URL: 'nao-e-url',
      CLOSURE_HMAC_KEY: 'segredo-curto',
      BIOMETRIC_ENCRYPTION_KEY: undefined,
    });
    expect(result.ok).toBe(false);
    expect(result.issues.map((i) => i.variable).sort()).toEqual([
      'BIOMETRIC_ENCRYPTION_KEY',
      'CLOSURE_HMAC_KEY',
      'NEXT_PUBLIC_SUPABASE_URL',
    ]);
    expect(JSON.stringify(result.issues)).not.toContain('segredo-curto');
  });

  it('opção B: service_role presente em produção é erro; em dev é só aviso; vazio = ausente', () => {
    const prod = evaluateServerEnv({ ...base, SUPABASE_SERVICE_ROLE_KEY: 'srk' });
    expect(prod.ok).toBe(false);
    expect(prod.serviceRoleKeyPresent).toBe(true);
    expect(prod.issues).toEqual([
      { variable: 'SUPABASE_SERVICE_ROLE_KEY', problem: expect.stringContaining('runtime') },
    ]);

    const dev = evaluateServerEnv({ ...base, NODE_ENV: 'development', SUPABASE_SERVICE_ROLE_KEY: 'srk' });
    expect(dev.ok).toBe(true);
    expect(dev.warnings.map((w) => w.variable)).toEqual(['SUPABASE_SERVICE_ROLE_KEY']);

    const empty = evaluateServerEnv({ ...base, SUPABASE_SERVICE_ROLE_KEY: '  ' });
    expect(empty.ok).toBe(true);
    expect(empty.serviceRoleKeyPresent).toBe(false);
  });

  it('grupo fiscal é tudo-ou-nada por emissor (AFD=REP_*, AEJ=PTRP_*) + comuns', () => {
    const rep = {
      REP_INPI: 'BR512026000001-0',
      REP_INPI_DOCUMENT: '/etc/np/inpi.pdf',
      REP_DEVELOPER_ID: '11222333000181',
      REP_CERT_SHA256: HEX,
      REP_CERT_PEM: '/etc/np/rep.pem',
      REP_KEY_PEM: '/etc/np/rep.key',
      REP_CHAIN_PEM: '/etc/np/chain.pem',
      ICP_BRASIL_ROOTS_PEM: '/etc/np/roots.pem',
      ICP_BRASIL_CRL_PEM: '/etc/np/crl.pem',
      FISCAL_TIME_ZONE: 'America/Sao_Paulo',
    };
    const full = evaluateServerEnv({ ...base, ...rep });
    expect(full.ok).toBe(true);
    expect(full.env?.fiscal).toEqual({ afd: true, aej: false });

    const partial = evaluateServerEnv({ ...base, REP_DEVELOPER_ID: '11222333000181', REP_CERT_PEM: 'relativo.pem' });
    expect(partial.ok).toBe(false);
    const names = partial.issues.map((i) => i.variable);
    expect(names).toContain('REP_KEY_PEM');
    expect(names).toContain('REP_CERT_PEM');
    expect(names).toContain('FISCAL_TIME_ZONE');
    expect(names).not.toContain('PTRP_DEVELOPER_NAME');

    const badZone = evaluateServerEnv({ ...base, ...rep, FISCAL_TIME_ZONE: 'Mars/Base' });
    expect(badZone.issues.map((i) => i.variable)).toEqual(['FISCAL_TIME_ZONE']);
  });

  it('valida LOG_LEVEL opcional', () => {
    expect(evaluateServerEnv({ ...base, LOG_LEVEL: 'debug' }).env?.logLevel).toBe('debug');
    expect(evaluateServerEnv(base).env?.logLevel).toBe('info');
    expect(evaluateServerEnv({ ...base, LOG_LEVEL: 'verbose' }).issues.map((i) => i.variable)).toEqual([
      'LOG_LEVEL',
    ]);
  });

  it('TRUSTED_PROXY_COUNT: padrão 1, aceita 0..5 e rejeita o resto', () => {
    expect(evaluateServerEnv(base).env?.trustedProxyCount).toBe(1);
    expect(evaluateServerEnv({ ...base, TRUSTED_PROXY_COUNT: '0' }).env?.trustedProxyCount).toBe(0);
    expect(evaluateServerEnv({ ...base, TRUSTED_PROXY_COUNT: '2' }).env?.trustedProxyCount).toBe(2);
    for (const bad of ['-1', '6', 'abc', '1.5']) {
      expect(evaluateServerEnv({ ...base, TRUSTED_PROXY_COUNT: bad }).issues.map((i) => i.variable)).toEqual([
        'TRUSTED_PROXY_COUNT',
      ]);
    }
  });

  it('A04-03: APP_ORIGINS obrigatória em produção, https fora de localhost, sem caminho nem curinga', () => {
    const ok = evaluateServerEnv({ ...base, APP_ORIGINS: 'https://Ponto.Example.com, http://127.0.0.1:3100, http://localhost:3000' });
    expect(ok.ok).toBe(true);
    expect(ok.env?.appOrigins).toEqual(['https://ponto.example.com', 'http://127.0.0.1:3100', 'http://localhost:3000']);

    const missing = evaluateServerEnv({ ...base, APP_ORIGINS: undefined });
    expect(missing.issues).toEqual([{ variable: 'APP_ORIGINS', problem: expect.stringContaining('obrigatória') }]);

    for (const bad of ['http://ponto.example.com', 'https://ponto.example.com/app', '*', 'ponto.example.com']) {
      const r = evaluateServerEnv({ ...base, APP_ORIGINS: bad });
      expect(r.issues.map((i) => i.variable), bad).toEqual(['APP_ORIGINS']);
      expect(JSON.stringify(r.issues)).not.toContain(bad === '*' ? '"*"' : bad);
    }

    const dev = evaluateServerEnv({ ...base, NODE_ENV: 'development', APP_ORIGINS: undefined });
    expect(dev.ok).toBe(true);
    expect(dev.env?.appOrigins).toEqual([]);
  });
});
