import 'server-only';
import { resolveClientIp } from '@/domain/security/rate-limit-proof';
import { getServerEnv } from '@/infrastructure/config/env';

/**
 * A04-04: única fonte do IP do cliente (limites e evidências gravadas). Conta
 * TRUSTED_PROXY_COUNT proxies da direita no X-Forwarded-For; o valor à esquerda é do
 * cliente e não é confiável. null quando não identificável (inclusive com 0 proxies).
 */
export function clientIp(headers: Headers): string | null {
  let proxies = 1;
  try {
    proxies = getServerEnv().trustedProxyCount;
  } catch {
    // ambiente inválido: o boot já barra em produção; mantém o padrão
  }
  return resolveClientIp(headers.get('x-forwarded-for'), headers.get('x-real-ip'), proxies);
}

/** Chave de limite por IP: IP desconhecido compartilha a chave 'unknown'. */
export function clientIpKey(headers: Headers): string {
  return clientIp(headers) ?? 'unknown';
}
