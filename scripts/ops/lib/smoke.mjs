// Helpers puros do smoke test de produção (sem rede nem arquivos).
// Nenhuma função devolve ou registra os valores secretos que inspeciona.

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const MIN_FORBIDDEN_LENGTH = 12;

/** Só https, ou http em loopback: credenciais nunca trafegam em texto claro. */
export function assertSafeUrl(raw, label) {
  let url;
  try {
    url = new URL(String(raw ?? ''));
  } catch {
    throw new Error(`${label}: URL inválida.`);
  }
  if (url.username || url.password) throw new Error(`${label}: não inclua credenciais na URL.`);
  if (url.protocol === 'https:') return url;
  if (url.protocol === 'http:' && LOOPBACK.has(url.hostname)) return url;
  throw new Error(`${label}: use https:// (http só é aceito em 127.0.0.1/localhost).`);
}

/** Uma linha por valor; aceita NOME=valor e aspas; ignora vazias, comentários e curtos. */
export function parseForbiddenValues(text) {
  const out = [];
  String(text ?? '')
    .split(/\r?\n/)
    .forEach((line, index) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return;
      const assignment = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
      const label = assignment ? assignment[1] : `linha ${index + 1}`;
      const value = (assignment ? assignment[2] : trimmed).trim().replace(/^(["'])(.*)\1$/, '$2');
      if (value.length < MIN_FORBIDDEN_LENGTH) return;
      out.push({ label, value });
    });
  return out;
}

/** Procura cada valor proibido nos cabeçalhos e no corpo (bytes como latin1). */
export function findLeaks(forbidden, { headers, body }) {
  const leaks = [];
  const bodyText = body ? Buffer.from(body).toString('latin1') : '';
  for (const { label, value } of forbidden) {
    const needle = Buffer.from(value, 'utf8').toString('latin1');
    for (const [name, headerValue] of headers) {
      if (headerValue.includes(value)) leaks.push({ label, where: `header ${name}` });
    }
    if (bodyText.includes(needle)) leaks.push({ label, where: 'body' });
  }
  return leaks;
}

/** Lista problemas (texto sem valores sensíveis) nos cabeçalhos de segurança de uma página. */
export function checkSecurityHeaders(headers) {
  const problems = [];
  const get = (name) => headers.get(name) ?? '';
  const csp = get('content-security-policy');
  if (!/'nonce-[A-Za-z0-9+/=_-]+'/.test(csp)) problems.push('content-security-policy sem nonce');
  if (!csp.includes("frame-ancestors 'none'")) problems.push("content-security-policy sem frame-ancestors 'none'");
  if (get('x-frame-options').toUpperCase() !== 'DENY') problems.push('x-frame-options diferente de DENY');
  if (get('x-content-type-options') !== 'nosniff') problems.push('x-content-type-options diferente de nosniff');
  if (!/max-age=\d{7,}/.test(get('strict-transport-security'))) problems.push('strict-transport-security ausente ou curto');
  if (get('cross-origin-opener-policy') !== 'same-origin') problems.push('cross-origin-opener-policy diferente de same-origin');
  if (get('cross-origin-resource-policy') !== 'same-origin') problems.push('cross-origin-resource-policy diferente de same-origin');
  const pp = get('permissions-policy');
  if (!pp.includes('camera=()')) problems.push('permissions-policy sem camera=()');
  if (!pp.includes('microphone=()')) problems.push('permissions-policy sem microphone=()');
  if (!get('referrer-policy')) problems.push('referrer-policy ausente');
  if (!/^[A-Za-z0-9._-]{8,128}$/.test(get('x-request-id'))) problems.push('x-request-id ausente ou inválido');
  if (headers.has('x-powered-by')) problems.push('x-powered-by exposto');
  return problems;
}

/** Competência anterior (AAAA-MM) no fuso America/Sao_Paulo. */
export function previousMonthInSaoPaulo(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now);
  const year = Number(parts.find((p) => p.type === 'year').value);
  const month = Number(parts.find((p) => p.type === 'month').value);
  const prevYear = month === 1 ? year - 1 : year;
  const prevMonth = month === 1 ? 12 : month - 1;
  return `${prevYear}-${String(prevMonth).padStart(2, '0')}`;
}
