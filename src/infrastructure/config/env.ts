import { z } from 'zod';
import { parseAllowedOrigins } from '@/lib/request-origin';

/**
 * Validação fail-fast do ambiente do servidor. Sem 'server-only' de propósito:
 * é importado pelo instrumentation.ts (fora do grafo react-server).
 * Problemas são reportados apenas pelo NOME da variável, nunca pelo valor.
 */

export type RawEnv = Record<string, string | undefined>;

export interface EnvIssue {
  variable: string;
  problem: string;
}

export interface ServerEnv {
  nodeEnv: string;
  supabaseUrl: string;
  supabaseAnonKey: string;
  closureHmacKey: string;
  biometricEncryptionKey: string;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  trustedProxyCount: number;
  /** A04-03: origens aceitas nas gravações em /api/* (vazio em dev = origem da própria requisição). */
  appOrigins: string[];
  /** Contato de "Fale com o suporte" nas telas de acesso (https: ou mailto:). */
  supportUrl: string | null;
  fiscal: { afd: boolean; aej: boolean };
}

export interface EnvEvaluation {
  ok: boolean;
  env: ServerEnv | null;
  issues: EnvIssue[];
  warnings: EnvIssue[];
  serviceRoleKeyPresent: boolean;
}

const HEX64 = /^[a-f0-9]{64}$/i;

const baseSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z
    .string({ required_error: 'obrigatória' })
    .trim()
    .url('URL inválida')
    .refine((v) => /^https?:\/\//.test(v), 'URL deve ser http(s)'),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string({ required_error: 'obrigatória' }).trim().min(10, 'inválida'),
  CLOSURE_HMAC_KEY: z.string({ required_error: 'obrigatória' }).trim().regex(HEX64, 'deve ter 64 caracteres hexadecimais'),
  BIOMETRIC_ENCRYPTION_KEY: z
    .string({ required_error: 'obrigatória' })
    .trim()
    .regex(HEX64, 'deve ter 64 caracteres hexadecimais'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  // Proxies confiáveis à frente da app: 1 = Nginx/Caddy; 2 = Cloudflare + Nginx; 0 = sem proxy.
  TRUSTED_PROXY_COUNT: z
    .string()
    .regex(/^[0-5]$/, 'inteiro de 0 a 5')
    .default('1')
    .transform(Number),
});

const FISCAL_COMMON = [
  'REP_INPI',
  'REP_INPI_DOCUMENT',
  'ICP_BRASIL_ROOTS_PEM',
  'ICP_BRASIL_CRL_PEM',
  'FISCAL_TIME_ZONE',
] as const;
const FISCAL_GROUPS = {
  afd: ['REP_DEVELOPER_ID', 'REP_CERT_SHA256', 'REP_CERT_PEM', 'REP_KEY_PEM', 'REP_CHAIN_PEM'],
  aej: [
    'PTRP_DEVELOPER_ID',
    'PTRP_DEVELOPER_NAME',
    'PTRP_DEVELOPER_EMAIL',
    'PTRP_CERT_SHA256',
    'PTRP_CERT_PEM',
    'PTRP_KEY_PEM',
    'PTRP_CHAIN_PEM',
  ],
} as const;
const OPTIONAL_PATHS = ['REP_PASSWORD_FILE', 'PTRP_PASSWORD_FILE'] as const;

function isValidTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

// A04-03: problema da APP_ORIGINS sem repetir o valor (só a posição do item).
function appOriginsProblem(raw: string | undefined, nodeEnv: string): { origins: string[]; problem: string | null } {
  if (raw === undefined) {
    return { origins: [], problem: nodeEnv === 'production' ? 'obrigatória em produção (origem pública da aplicação)' : null };
  }
  const { origins, invalid } = parseAllowedOrigins(raw);
  if (invalid.length > 0) return { origins: [], problem: 'cada item deve ser uma origem http(s) sem caminho nem curinga' };
  if (nodeEnv === 'production' && origins.some((o) => o.startsWith('http://') && !LOCAL_HOSTS.has(new URL(o).hostname))) {
    return { origins: [], problem: 'deve usar https fora de localhost/127.0.0.1' };
  }
  if (origins.length === 0 && nodeEnv === 'production') return { origins, problem: 'obrigatória em produção (origem pública da aplicação)' };
  return { origins, problem: null };
}

function isSupportUrl(value: string): boolean {
  return /^https:\/\/[^\s/]+/.test(value) || /^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

/** Contato do suporte para as telas públicas; sem ele, a tela orienta a falar com o RH. */
export function getSupportUrl(): string | null {
  const url = process.env.SUPPORT_URL?.trim();
  return url && isSupportUrl(url) ? url : null;
}

function fiscalProblem(name: string, value: string): string | null {
  if (name.endsWith('_PEM') || name.endsWith('_DOCUMENT') || name.endsWith('_PASSWORD_FILE')) {
    return value.startsWith('/') ? null : 'deve ser um caminho absoluto';
  }
  if (name.endsWith('_CERT_SHA256')) {
    return HEX64.test(value.replace(/:/g, '')) ? null : 'impressão SHA-256 inválida';
  }
  if (name.endsWith('_DEVELOPER_ID')) {
    return /^(\d{11}|\d{14})$/.test(value) ? null : 'deve ser CPF ou CNPJ numérico';
  }
  if (name === 'PTRP_DEVELOPER_EMAIL') {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? null : 'e-mail inválido';
  }
  if (name === 'FISCAL_TIME_ZONE') {
    return isValidTimeZone(value) ? null : 'fuso IANA inválido';
  }
  return null;
}

export function evaluateServerEnv(raw: RawEnv): EnvEvaluation {
  const value = (name: string) => {
    const v = raw[name]?.trim();
    return v ? v : undefined;
  };
  const issues: EnvIssue[] = [];
  const warnings: EnvIssue[] = [];
  const nodeEnv = value('NODE_ENV') ?? 'development';

  const parsed = baseSchema.safeParse({
    NEXT_PUBLIC_SUPABASE_URL: value('NEXT_PUBLIC_SUPABASE_URL'),
    NEXT_PUBLIC_SUPABASE_ANON_KEY: value('NEXT_PUBLIC_SUPABASE_ANON_KEY'),
    CLOSURE_HMAC_KEY: value('CLOSURE_HMAC_KEY'),
    BIOMETRIC_ENCRYPTION_KEY: value('BIOMETRIC_ENCRYPTION_KEY'),
    LOG_LEVEL: value('LOG_LEVEL'),
    TRUSTED_PROXY_COUNT: value('TRUSTED_PROXY_COUNT'),
  });
  if (!parsed.success) {
    const seen = new Set<string>();
    for (const issue of parsed.error.issues) {
      const variable = String(issue.path[0]);
      if (seen.has(variable)) continue;
      seen.add(variable);
      issues.push({ variable, problem: issue.code === 'invalid_enum_value' ? 'valor não suportado' : issue.message });
    }
  }

  const appOrigins = appOriginsProblem(value('APP_ORIGINS'), nodeEnv);
  if (appOrigins.problem) issues.push({ variable: 'APP_ORIGINS', problem: appOrigins.problem });

  const supportUrl = value('SUPPORT_URL') ?? null;
  if (supportUrl && !isSupportUrl(supportUrl)) {
    issues.push({ variable: 'SUPPORT_URL', problem: 'deve ser um endereço https: ou mailto:' });
  }

  const fiscal = { afd: false, aej: false };
  for (const [group, names] of Object.entries(FISCAL_GROUPS) as [keyof typeof fiscal, readonly string[]][]) {
    if (!names.some((n) => value(n))) continue;
    fiscal[group] = true;
    for (const name of [...names, ...FISCAL_COMMON]) {
      if (issues.some((i) => i.variable === name)) continue;
      const v = value(name);
      const problem = v === undefined ? 'obrigatória quando o emissor fiscal está configurado' : fiscalProblem(name, v);
      if (problem) issues.push({ variable: name, problem });
    }
  }
  for (const name of OPTIONAL_PATHS) {
    const v = value(name);
    const problem = v === undefined ? null : fiscalProblem(name, v);
    if (problem) issues.push({ variable: name, problem });
  }

  const serviceRoleKeyPresent = value('SUPABASE_SERVICE_ROLE_KEY') !== undefined;
  if (serviceRoleKeyPresent) {
    const entry = {
      variable: 'SUPABASE_SERVICE_ROLE_KEY',
      problem: 'não pode estar presente no runtime da aplicação (somente scripts de ops/seed/testes)',
    };
    if (nodeEnv === 'production') issues.push(entry);
    else warnings.push(entry);
  }

  const ok = issues.length === 0;
  return {
    ok,
    env:
      ok && parsed.success
        ? {
            nodeEnv,
            supabaseUrl: parsed.data.NEXT_PUBLIC_SUPABASE_URL,
            supabaseAnonKey: parsed.data.NEXT_PUBLIC_SUPABASE_ANON_KEY,
            closureHmacKey: parsed.data.CLOSURE_HMAC_KEY.toLowerCase(),
            biometricEncryptionKey: parsed.data.BIOMETRIC_ENCRYPTION_KEY.toLowerCase(),
            logLevel: parsed.data.LOG_LEVEL,
            trustedProxyCount: parsed.data.TRUSTED_PROXY_COUNT,
            appOrigins: appOrigins.origins,
            supportUrl,
            fiscal,
          }
        : null,
    issues,
    warnings,
    serviceRoleKeyPresent,
  };
}

export class InvalidServerEnvError extends Error {
  constructor(readonly issues: EnvIssue[]) {
    super(`Configuração de ambiente inválida: ${issues.map((i) => i.variable).join(', ')}`);
    this.name = 'InvalidServerEnvError';
  }
}

/** Avaliação completa (boot/health): inclui grupos fiscais e a regra do service_role. */
export function getEnvEvaluation(): EnvEvaluation {
  return evaluateServerEnv(process.env);
}

export type CoreServerEnv = Omit<ServerEnv, 'fiscal'>;

let coreCache: { fingerprint: string; env: CoreServerEnv } | null = null;

/**
 * Variáveis essenciais do runtime validadas (Supabase, chaves HMAC/biometria, log).
 * A configuração fiscal continua validada sob demanda no emissor; o boot já
 * barrou configurações fiscais parciais e o service_role em produção.
 * Lança InvalidServerEnvError (só nomes) quando inválido.
 */
export function getServerEnv(): CoreServerEnv {
  const raw = {
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    CLOSURE_HMAC_KEY: process.env.CLOSURE_HMAC_KEY,
    BIOMETRIC_ENCRYPTION_KEY: process.env.BIOMETRIC_ENCRYPTION_KEY,
    LOG_LEVEL: process.env.LOG_LEVEL,
    TRUSTED_PROXY_COUNT: process.env.TRUSTED_PROXY_COUNT,
    APP_ORIGINS: process.env.APP_ORIGINS,
    SUPPORT_URL: process.env.SUPPORT_URL,
    NODE_ENV: process.env.NODE_ENV,
  };
  const fingerprint = Object.values(raw).join('\u0000');
  if (coreCache?.fingerprint === fingerprint) return coreCache.env;
  const evaluation = evaluateServerEnv(raw);
  if (!evaluation.env) throw new InvalidServerEnvError(evaluation.issues);
  const { fiscal: _fiscal, ...core } = evaluation.env;
  void _fiscal;
  coreCache = { fingerprint, env: core };
  return core;
}
