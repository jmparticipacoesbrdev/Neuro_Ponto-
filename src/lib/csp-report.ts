// Normaliza relatórios de violação de CSP enviados pelo navegador (sem sessão).
// Aceita o formato legado (report-uri, application/csp-report) e a Reporting API
// (report-to, application/reports+json). Remove query/fragmento das URLs (podem conter
// tokens, ex.: /ativar?token=) e limita tamanho e quantidade para não inflar os logs.

export interface CspViolationReport {
  documentUrl: string | null;
  blockedUrl: string | null;
  directive: string;
  disposition: 'enforce' | 'report' | null;
  sourceFile: string | null;
  line: number | null;
  column: number | null;
  sample: string | null;
}

export const CSP_REPORT_CONTENT_TYPES = ['application/csp-report', 'application/reports+json'] as const;
const MAX_REPORTS = 20;
const MAX_SAMPLE = 40;
const DIRECTIVE_PATTERN = /^[a-z-]{3,40}$/;
const KEYWORDS = new Set(['inline', 'eval', 'wasm-eval', 'trusted-types-policy', 'trusted-types-sink', 'self']);

type Raw = Record<string, unknown>;

function str(value: unknown, max = 2048): string | null {
  return typeof value === 'string' && value.length > 0 ? value.slice(0, max) : null;
}

function int(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

function sanitizeUrl(value: unknown): string | null {
  const raw = str(value);
  if (!raw) return null;
  if (KEYWORDS.has(raw)) return raw;
  try {
    const url = new URL(raw);
    if (url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'ws:' || url.protocol === 'wss:') {
      return `${url.origin}${url.pathname}`;
    }
    return url.protocol;
  } catch {
    return null;
  }
}

function fromFields(fields: {
  documentUrl: unknown;
  blockedUrl: unknown;
  directive: unknown;
  disposition: unknown;
  sourceFile: unknown;
  line: unknown;
  column: unknown;
  sample: unknown;
}): CspViolationReport | null {
  const directive = str(fields.directive, 64);
  if (!directive || !DIRECTIVE_PATTERN.test(directive)) return null;
  const disposition =
    fields.disposition === 'enforce' || fields.disposition === 'report' ? fields.disposition : null;
  return {
    documentUrl: sanitizeUrl(fields.documentUrl),
    blockedUrl: sanitizeUrl(fields.blockedUrl),
    directive,
    disposition,
    sourceFile: sanitizeUrl(fields.sourceFile),
    line: int(fields.line),
    column: int(fields.column),
    sample: str(fields.sample, MAX_SAMPLE),
  };
}

export function normalizeCspReports(body: unknown, contentType: string): CspViolationReport[] {
  const type = contentType.split(';')[0]!.trim().toLowerCase();
  const out: CspViolationReport[] = [];

  if (type === 'application/csp-report') {
    const report = (body as Raw | null)?.['csp-report'];
    if (!report || typeof report !== 'object') return [];
    const r = report as Raw;
    const normalized = fromFields({
      documentUrl: r['document-uri'],
      blockedUrl: r['blocked-uri'],
      directive: r['effective-directive'] ?? r['violated-directive'],
      disposition: r.disposition,
      sourceFile: r['source-file'],
      line: r['line-number'],
      column: r['column-number'],
      sample: r['script-sample'],
    });
    return normalized ? [normalized] : [];
  }

  if (type === 'application/reports+json') {
    if (!Array.isArray(body)) return [];
    for (const item of body) {
      if (out.length >= MAX_REPORTS) break;
      if (!item || typeof item !== 'object' || (item as Raw).type !== 'csp-violation') continue;
      const b = (item as Raw).body;
      if (!b || typeof b !== 'object') continue;
      const r = b as Raw;
      const normalized = fromFields({
        documentUrl: r.documentURL,
        blockedUrl: r.blockedURL,
        directive: r.effectiveDirective,
        disposition: r.disposition,
        sourceFile: r.sourceFile,
        line: r.lineNumber,
        column: r.columnNumber,
        sample: r.sample,
      });
      if (normalized) out.push(normalized);
    }
  }

  return out;
}
