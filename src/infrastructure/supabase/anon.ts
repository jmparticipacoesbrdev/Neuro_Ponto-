import 'server-only';
import { createClient } from '@supabase/supabase-js';
import { getServerEnv } from '@/infrastructure/config/env';
import { getRequestId } from '@/infrastructure/observability/request-context';
import { REQUEST_ID_HEADER } from '@/lib/request-id';
import type { Database } from './database.types';

/**
 * Cliente Supabase com a chave anon e SEM sessão (rotas públicas: totem/kiosk, rate
 * limit). Autorização sempre via provas HMAC conferidas no Postgres; nunca service_role.
 */
export async function createSupabaseAnonServerClient() {
  const { supabaseUrl, supabaseAnonKey } = getServerEnv();
  const requestId = await getRequestId();
  return createClient<Database>(supabaseUrl, supabaseAnonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: requestId ? { [REQUEST_ID_HEADER]: requestId } : {} },
  });
}
