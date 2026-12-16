import 'server-only';
import { cookies } from 'next/headers';
import { createServerClient } from '@supabase/ssr';
import { getServerEnv } from '@/infrastructure/config/env';
import { getRequestId } from '@/infrastructure/observability/request-context';
import { REQUEST_ID_HEADER } from '@/lib/request-id';
import type { Database } from './database.types';

export async function createSupabaseServerClient() {
  const { supabaseUrl, supabaseAnonKey } = getServerEnv();
  const [cookieStore, requestId] = await Promise.all([cookies(), getRequestId()]);

  return createServerClient<Database>(supabaseUrl, supabaseAnonKey, {
    // PostgREST expõe os cabeçalhos em request.headers: as triggers de auditoria
    // gravam o x-request-id, correlacionando evento de auditoria e log da aplicação.
    global: { headers: requestId ? { [REQUEST_ID_HEADER]: requestId } : {} },
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Server Components nao podem mutar cookies durante render; middleware renova a sessao.
        }
      },
    },
  });
}
