// A02-06: Secure nos cookies de sessão (Supabase) e de organização ativa sempre que houver
// qualquer sinal de https: o protocolo da conexão ou o x-forwarded-proto do proxy.
// Um cabeçalho "http" nunca desliga o Secure de uma conexão https.
export function isSecureRequest(headers: Headers, protocol?: string): boolean {
  if (protocol?.replace(/:$/, '').toLowerCase() === 'https') return true;
  const forwarded = headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  return forwarded === 'https';
}
