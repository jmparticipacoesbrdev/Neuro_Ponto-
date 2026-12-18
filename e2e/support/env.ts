import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'dotenv';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/infrastructure/supabase/database.types';

// Carrega .env.local apenas para os fixtures de verificacao.
// O service_role NUNCA e usado pela aplicacao: so para conferir o estado do banco nos testes.
const env = parse(readFileSync(path.resolve(__dirname, '../../.env.local'), 'utf8'));

export const SUPABASE_URL = env.NEXT_PUBLIC_SUPABASE_URL ?? '';
if (!/^http:\/\/(localhost|127\.0\.0\.1):54421\/?$/.test(SUPABASE_URL)) {
  throw new Error('E2E exige o Supabase local neuro-ponto (porta 54421).');
}

/** Chave pública (anon), para sessões de teste fora do navegador. */
export const ANON_KEY = env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';

const SERVICE_ROLE_KEY = env.SUPABASE_SERVICE_ROLE_KEY ?? '';
if (!SERVICE_ROLE_KEY) {
  throw new Error('SUPABASE_SERVICE_ROLE_KEY ausente no .env.local (necessario apenas para verificacoes E2E).');
}

let adminClient: SupabaseClient<Database> | null = null;

export function verifierDb(): SupabaseClient<Database> {
  adminClient ??= createClient<Database>(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  return adminClient;
}

export async function employeeIdByCpf(cpf: string): Promise<string> {
  const { data, error } = await verifierDb()
    .from('employees')
    .select('id')
    .eq('cpf', cpf)
    .eq('active', true)
    .single();
  if (error || !data) throw new Error(`Colaborador ${cpf} nao encontrado: ${error?.message}`);
  return data.id;
}

/** Valores do .env.local que NUNCA podem aparecer em respostas HTTP da aplicação. */
export const SECRET_VALUES: string[] = [
  env.SUPABASE_SERVICE_ROLE_KEY,
  env.CLOSURE_HMAC_KEY,
  env.BIOMETRIC_ENCRYPTION_KEY,
].filter((v): v is string => Boolean(v && v.trim()));
