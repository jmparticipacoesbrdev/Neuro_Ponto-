// Endereço do servidor aberto pelo app. O padrão é localhost, e não o IP da rede, porque
// o GPS do WebView só funciona em HTTPS ou em localhost (contexto seguro).
export const DEFAULT_SERVER_URL = 'http://localhost:3000';

export function resolveServerUrl(value = process.env.CAP_SERVER_URL) {
  const url = new URL(value?.trim() || DEFAULT_SERVER_URL);
  const isLocal = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal)) {
    throw new Error(`CAP_SERVER_URL precisa ser HTTPS (HTTP só em localhost): ${url.origin}`);
  }
  if (url.pathname !== '/' || url.search || url.hash || url.username) {
    throw new Error('CAP_SERVER_URL deve ter apenas o domínio, por exemplo https://ponto.exemplo.com.br');
  }
  return url;
}
