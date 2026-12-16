// Content-Security-Policy por requisição (nonce), usada pelo middleware (Edge runtime).
// Módulo puro, sem 'server-only': o middleware não roda com a condição react-server.

const NONCE_PATTERN = /^[A-Za-z0-9+/]{16,}={0,2}$/;

export function generateCspNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function supabaseOrigins(supabaseUrl: string | undefined): string[] {
  if (!supabaseUrl) return [];
  try {
    const url = new URL(supabaseUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return [];
    const ws = url.protocol === 'https:' ? 'wss:' : 'ws:';
    return [url.origin, `${ws}//${url.host}`];
  } catch {
    return [];
  }
}

export function buildContentSecurityPolicy(input: {
  nonce: string;
  supabaseUrl: string | undefined;
  isDevelopment: boolean;
}): string {
  if (!NONCE_PATTERN.test(input.nonce)) {
    throw new Error('Nonce de CSP inválido.');
  }

  const scriptSrc = ["'self'", `'nonce-${input.nonce}'`, "'strict-dynamic'"];
  if (input.isDevelopment) scriptSrc.push("'unsafe-eval'");

  const directives: Array<[string, string[]]> = [
    ['default-src', ["'self'"]],
    ['script-src', scriptSrc],
    // Atributos style do React/Tailwind exigem 'unsafe-inline' (CSS não executa código).
    ['style-src', ["'self'", "'unsafe-inline'"]],
    ['img-src', ["'self'", 'data:', 'blob:']],
    ['font-src', ["'self'"]],
    ['connect-src', ["'self'", ...supabaseOrigins(input.supabaseUrl)]],
    ['object-src', ["'none'"]],
    ['base-uri', ["'self'"]],
    ['form-action', ["'self'"]],
    ['frame-ancestors', ["'none'"]],
  ];

  return directives.map(([name, values]) => `${name} ${values.join(' ')}`).join('; ');
}
