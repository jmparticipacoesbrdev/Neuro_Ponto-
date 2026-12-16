import 'server-only';
import { headers } from 'next/headers';
import { REQUEST_ID_HEADER } from '@/lib/request-id';
import { logger, type Logger } from './logger';

/** requestId definido pelo middleware (undefined fora de uma requisição). */
export async function getRequestId(): Promise<string | undefined> {
  try {
    return (await headers()).get(REQUEST_ID_HEADER) ?? undefined;
  } catch {
    return undefined;
  }
}

export async function requestLogger(route: string): Promise<Logger> {
  return logger.child({ requestId: await getRequestId(), route });
}
