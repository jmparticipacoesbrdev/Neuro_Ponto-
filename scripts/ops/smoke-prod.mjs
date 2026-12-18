#!/usr/bin/env node
// Smoke test de produção (build standalone, container ou deploy real).
//
// Somente leitura, exceto a exportação de folha, que grava PAYROLL_EXPORTED na
// auditoria da organização de smoke (desligue com --skip-payroll). Nunca registra
// batidas. Autentica como usuário comum (chave anon + senha), sem service_role.
//
// Configuração (variáveis de ambiente e/ou SMOKE_ENV_FILE, arquivo 0600):
//   SMOKE_BASE_URL            URL da aplicação (https://, ou http em 127.0.0.1/localhost)
//   SMOKE_SUPABASE_URL        padrão NEXT_PUBLIC_SUPABASE_URL (mesmas regras de URL)
//   SMOKE_SUPABASE_ANON_KEY   padrão NEXT_PUBLIC_SUPABASE_ANON_KEY (chave pública)
//   SMOKE_HR_EMAIL / SMOKE_EMPLOYEE_EMAIL
//   SMOKE_HR_PASSWORD_FILE / SMOKE_EMPLOYEE_PASSWORD_FILE  (0600; ou *_PASSWORD dentro do SMOKE_ENV_FILE)
//   SMOKE_COMPANY_ID, SMOKE_PUNCH_ID, SMOKE_PAYROLL_MONTH  (opcionais)
//   SMOKE_FORBIDDEN_VALUES_FILE  (0600) valores que nunca podem aparecer em respostas
//
// Flags: --skip-payroll  --strict (skip conta como falha)  --timeout-ms=N (padrão 10000)
import { closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createServerClient } from '@supabase/ssr';
import { parse as parseDotenv } from 'dotenv';
import { assertPrivateFileMode } from './lib/rekey.mjs';
import {
  assertSafeUrl,
  checkSecurityHeaders,
  findLeaks,
  parseForbiddenValues,
  previousMonthInSaoPaulo,
} from './lib/smoke.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(message, code = 2) {
  process.stderr.write(`smoke: ${message}\n`);
  process.exit(code);
}

// ---------------------------------------------------------------------------
// Configuração
// ---------------------------------------------------------------------------
const flags = { skipPayroll: false, strict: false, timeoutMs: 10_000 };
for (const arg of process.argv.slice(2)) {
  if (arg === '--skip-payroll') flags.skipPayroll = true;
  else if (arg === '--strict') flags.strict = true;
  else if (/^--timeout-ms=\d{3,6}$/.test(arg)) flags.timeoutMs = Number(arg.split('=')[1]);
  else fail(`argumento desconhecido: ${arg}`);
}

function readPrivateFile(path, label) {
  let fd;
  try {
    fd = openSync(path, 'r');
  } catch {
    fail(`${label}: não foi possível abrir o arquivo.`);
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) fail(`${label}: não é um arquivo regular.`);
    try {
      assertPrivateFileMode(st.mode, label);
    } catch (e) {
      fail(e.message);
    }
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

for (const name of ['SMOKE_HR_PASSWORD', 'SMOKE_EMPLOYEE_PASSWORD']) {
  if (process.env[name]) fail(`${name} não é aceita por variável de ambiente; use ${name}_FILE (0600) ou SMOKE_ENV_FILE.`);
}

const fileEnv = process.env.SMOKE_ENV_FILE
  ? parseDotenv(readPrivateFile(process.env.SMOKE_ENV_FILE, 'SMOKE_ENV_FILE'))
  : {};
const cfg = (name) => process.env[name] || fileEnv[name] || '';

function password(prefix) {
  const file = cfg(`${prefix}_PASSWORD_FILE`);
  if (file) return readPrivateFile(file, `${prefix}_PASSWORD_FILE`).replace(/\r?\n$/, '');
  return fileEnv[`${prefix}_PASSWORD`] ?? '';
}

let baseUrl;
let supabaseUrl;
try {
  baseUrl = assertSafeUrl(cfg('SMOKE_BASE_URL') || 'http://127.0.0.1:3000', 'SMOKE_BASE_URL');
  supabaseUrl = assertSafeUrl(cfg('SMOKE_SUPABASE_URL') || cfg('NEXT_PUBLIC_SUPABASE_URL'), 'SMOKE_SUPABASE_URL');
} catch (e) {
  fail(e.message);
}
const anonKey = cfg('SMOKE_SUPABASE_ANON_KEY') || cfg('NEXT_PUBLIC_SUPABASE_ANON_KEY');
if (!anonKey) fail('defina SMOKE_SUPABASE_ANON_KEY (chave anon pública).');

const accounts = {
  hr: { email: cfg('SMOKE_HR_EMAIL'), password: password('SMOKE_HR') },
  employee: { email: cfg('SMOKE_EMPLOYEE_EMAIL'), password: password('SMOKE_EMPLOYEE') },
};
for (const [role, a] of Object.entries(accounts)) {
  if (!a.email || !a.password) fail(`credenciais da conta de smoke "${role}" ausentes.`);
}

const forbidden = cfg('SMOKE_FORBIDDEN_VALUES_FILE')
  ? parseForbiddenValues(readPrivateFile(cfg('SMOKE_FORBIDDEN_VALUES_FILE'), 'SMOKE_FORBIDDEN_VALUES_FILE'))
  : [];
// As senhas de smoke também nunca podem voltar em resposta alguma.
forbidden.push(
  { label: 'SMOKE_HR_PASSWORD', value: accounts.hr.password },
  { label: 'SMOKE_EMPLOYEE_PASSWORD', value: accounts.employee.password },
);

// ---------------------------------------------------------------------------
// HTTP com timeout, redirect manual e varredura de vazamentos
// ---------------------------------------------------------------------------
const leaks = [];
let responsesScanned = 0;

async function http(path, { session, accept, method = 'GET', extraHeaders = {}, requestBody } = {}) {
  const url = new URL(path, baseUrl);
  const headers = { 'x-request-id': `smoke-${randomUUID()}`, ...extraHeaders };
  if (accept) headers.accept = accept;
  if (session) headers.cookie = session.cookieHeader();
  const res = await fetch(url, {
    method,
    body: requestBody,
    redirect: 'manual',
    headers,
    signal: AbortSignal.timeout(flags.timeoutMs),
  });
  const body = Buffer.from(await res.arrayBuffer());
  responsesScanned++;
  for (const leak of findLeaks(forbidden, { headers: res.headers, body })) {
    leaks.push({ ...leak, path: url.pathname });
  }
  return { status: res.status, headers: res.headers, body, text: () => body.toString('utf8') };
}

function redirectTarget(res) {
  const location = res.headers.get('location');
  return location ? new URL(location, baseUrl).pathname : null;
}

// ---------------------------------------------------------------------------
// Sessões (cookies no formato do @supabase/ssr, como o navegador grava)
// ---------------------------------------------------------------------------
async function login(role) {
  const jar = new Map();
  const client = createServerClient(supabaseUrl.origin, anonKey, {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (list) => {
        for (const { name, value } of list) {
          if (value) jar.set(name, value);
          else jar.delete(name);
        }
      },
    },
    global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(flags.timeoutMs) }) },
  });
  const { error } = await client.auth.signInWithPassword(accounts[role]);
  if (error) throw new Error(`login ${role} recusado (${error.status ?? 'erro'})`);
  return {
    client,
    cookieHeader: () => [...jar].map(([n, v]) => `${n}=${v}`).join('; '),
  };
}

// ---------------------------------------------------------------------------
// Verificações
// ---------------------------------------------------------------------------
const results = [];
class Skip extends Error {}

async function check(id, name, fn) {
  const started = performance.now();
  let status = 'pass';
  let detail = '';
  try {
    detail = (await fn()) ?? '';
  } catch (e) {
    status = e instanceof Skip ? 'skip' : 'fail';
    detail = e instanceof Error ? e.message : 'erro inesperado';
    if (e?.name === 'TimeoutError') detail = `timeout de ${flags.timeoutMs} ms`;
  }
  results.push({ id, name, status, ms: Math.round(performance.now() - started), detail });
}

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

const sessions = {};

await check(1, 'health readiness e liveness', async () => {
  const ready = await http('/api/health');
  expect(ready.status === 200, `/api/health respondeu ${ready.status}`);
  expect(JSON.parse(ready.text()).status === 'ok', '/api/health sem status ok');
  const live = await http('/api/health?probe=live');
  expect(live.status === 200, `liveness respondeu ${live.status}`);
});

await check(2, 'cabeçalhos de segurança', async () => {
  const page = await http('/login');
  expect(page.status === 200, `/login respondeu ${page.status}`);
  const problems = checkSecurityHeaders(page.headers);
  expect(problems.length === 0, problems.join('; '));
  const api = await http('/api/health');
  expect((api.headers.get('cache-control') ?? '').includes('no-store'), '/api/health sem no-store');
});

await check(3, 'sem sessão: redireciona e nega APIs', async () => {
  const ponto = await http('/ponto');
  expect([302, 303, 307, 308].includes(ponto.status), `/ponto respondeu ${ponto.status} (esperado redirect)`);
  expect(redirectTarget(ponto) === '/login', `/ponto redirecionou para ${redirectTarget(ponto)}`);
  const pdf = await http(`/api/pdf/punch/${randomUUID()}`);
  expect(pdf.status === 401, `PDF sem sessão respondeu ${pdf.status}`);
  const payroll = await http('/api/payroll/export');
  expect(payroll.status === 401, `folha sem sessão respondeu ${payroll.status}`);
});

await check(4, 'login colaborador e /ponto', async () => {
  sessions.employee = await login('employee');
  const ponto = await http('/ponto', { session: sessions.employee });
  expect(ponto.status === 200, `/ponto respondeu ${ponto.status}`);
});

await check(5, 'PDF oficial do comprovante', async () => {
  if (!sessions.employee) throw new Skip('sem sessão do colaborador');
  let punchId = cfg('SMOKE_PUNCH_ID');
  if (!punchId) {
    // RLS: o colaborador só enxerga as próprias marcações.
    const { data, error } = await sessions.employee.client
      .from('time_punches')
      .select('id')
      .order('punched_at', { ascending: false })
      .limit(1);
    if (error) throw new Error(`consulta de marcações falhou (${error.code ?? 'erro'})`);
    punchId = data?.[0]?.id ?? '';
  }
  if (!UUID.test(punchId)) throw new Skip('conta de smoke sem marcações (defina SMOKE_PUNCH_ID)');
  const pdf = await http(`/api/pdf/punch/${punchId}`, { session: sessions.employee });
  expect(pdf.status === 200, `PDF respondeu ${pdf.status}`);
  expect((pdf.headers.get('content-type') ?? '').includes('application/pdf'), 'content-type não é PDF');
  expect(pdf.body.subarray(0, 5).toString('latin1') === '%PDF-', 'corpo não começa com %PDF-');
  expect((pdf.headers.get('cache-control') ?? '').includes('no-store'), 'PDF sem no-store');
});

await check(6, '/totem público com CSP', async () => {
  const totem = await http('/totem');
  expect(totem.status === 200, `/totem respondeu ${totem.status}`);
  expect(/'nonce-/.test(totem.headers.get('content-security-policy') ?? ''), '/totem sem CSP com nonce');
});

await check(7, 'login RH: relatórios e auditoria', async () => {
  sessions.hr = await login('hr');
  for (const path of ['/painel/relatorios', '/painel/auditoria']) {
    const page = await http(path, { session: sessions.hr });
    expect(page.status === 200, `${path} respondeu ${page.status}`);
  }
});

await check(8, 'exportação de folha (CSV)', async () => {
  if (flags.skipPayroll) throw new Skip('--skip-payroll (execução sem escrita)');
  if (!sessions.hr) throw new Skip('sem sessão do RH');
  let companyId = cfg('SMOKE_COMPANY_ID');
  if (!companyId) {
    const { data, error } = await sessions.hr.client.from('companies').select('id').order('legal_name').limit(1);
    if (error) throw new Error(`consulta de empresas falhou (${error.code ?? 'erro'})`);
    companyId = data?.[0]?.id ?? '';
  }
  if (!UUID.test(companyId)) throw new Skip('nenhuma empresa visível (defina SMOKE_COMPANY_ID)');
  const month = cfg('SMOKE_PAYROLL_MONTH') || previousMonthInSaoPaulo();
  const q = new URLSearchParams({ companyId, month, format: 'csv' });
  const csv = await http(`/api/payroll/export?${q}`, { session: sessions.hr });
  expect(csv.status === 200, `exportação respondeu ${csv.status}`);
  expect((csv.headers.get('content-type') ?? '').includes('text/csv'), 'content-type não é CSV');
  expect(csv.body.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'CSV sem BOM UTF-8');
  const firstLine = csv.text().slice(1).split('\r\n')[0] ?? '';
  expect(firstLine.includes(';'), 'CSV sem separador ;');
  return `competência ${month}`;
});

await check(9, 'isolamento de papéis (colaborador)', async () => {
  if (!sessions.employee) throw new Skip('sem sessão do colaborador');
  const payroll = await http('/api/payroll/export', { session: sessions.employee });
  expect(payroll.status === 403, `folha para colaborador respondeu ${payroll.status}`);
  const audit = await http('/painel/auditoria', { session: sessions.employee });
  expect([302, 303, 307, 308].includes(audit.status), `/painel/auditoria respondeu ${audit.status} (esperado redirect)`);
  expect(redirectTarget(audit) === '/ponto', `/painel/auditoria redirecionou para ${redirectTarget(audit)}`);
});

await check(10, 'origem das gravações e cache privado', async () => {
  if (!sessions.employee) throw new Skip('sem sessão do colaborador');
  // A04-03: gravação com Origin de outro site é recusada antes da sessão (sem Set-Cookie).
  const forged = await http('/api/active-org', {
    session: sessions.employee,
    method: 'POST',
    extraHeaders: { origin: 'https://smoke-outra-origem.invalid', 'content-type': 'application/json' },
    requestBody: JSON.stringify({ organizationId: randomUUID() }),
  });
  expect(forged.status === 403, `POST com outra origem respondeu ${forged.status}`);
  expect(JSON.parse(forged.text()).code === 'ORIGIN_REJECTED', 'POST com outra origem sem ORIGIN_REJECTED');
  expect(!forged.headers.get('set-cookie'), 'resposta recusada trouxe Set-Cookie');
  expect((forged.headers.get('cache-control') ?? '').includes('no-store'), 'resposta recusada sem no-store');
  // Página e API autenticadas (inclusive a resposta de erro) não podem ir para cache compartilhado.
  for (const [path, status] of [['/ponto', 200], ['/api/payroll/export', 403]]) {
    const res = await http(path, { session: sessions.employee });
    expect(res.status === status, `${path} respondeu ${res.status}`);
    expect((res.headers.get('cache-control') ?? '').includes('no-store'), `${path} autenticado sem no-store`);
  }
});

await check(11, 'nenhum segredo em cabeçalhos ou corpos', async () => {
  expect(responsesScanned > 0, 'nenhuma resposta foi analisada');
  const unique = [...new Set(leaks.map((l) => `${l.label} em ${l.where} de ${l.path}`))];
  expect(unique.length === 0, unique.join('; '));
  return `${responsesScanned} respostas, ${forbidden.length} valores`;
});

for (const s of Object.values(sessions)) {
  await s.client.auth.signOut({ scope: 'local' }).catch(() => {});
}

const failed = results.filter((r) => r.status === 'fail' || (flags.strict && r.status === 'skip'));
for (const r of results) {
  const mark = r.status === 'pass' ? 'ok  ' : r.status === 'skip' ? 'skip' : 'FAIL';
  process.stderr.write(`smoke: [${mark}] ${r.id}. ${r.name} (${r.ms} ms)${r.detail ? ` — ${r.detail}` : ''}\n`);
}
process.stdout.write(JSON.stringify({
  ok: failed.length === 0,
  base_url: baseUrl.origin,
  passed: results.filter((r) => r.status === 'pass').length,
  skipped: results.filter((r) => r.status === 'skip').length,
  failed: failed.length,
  results,
}) + '\n');
process.exitCode = failed.length === 0 ? 0 : 1;
