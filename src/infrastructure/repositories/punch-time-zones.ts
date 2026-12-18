import 'server-only';
import type { createSupabaseServerClient } from '@/infrastructure/supabase/server';
import { IncompleteReadError } from './complete-read';

type Client = Awaited<ReturnType<typeof createSupabaseServerClient>>;

export interface PunchTimeZone {
  zone: string;
  /** true quando o fuso foi reconstruído na implantação (batida anterior à captura). */
  reconstructed: boolean;
}

// Abaixo do max_rows do PostgREST (1000), que também corta respostas de RPC: cada lote
// devolve no máximo um registro por id, então a resposta nunca é truncada.
const BATCH = 500;

/**
 * A05-01: fuso em que cada batida foi capturada (rep_fiscal_records kind=7), lido pela RPC
 * get_punch_time_zones com a sessão do usuário (mesma visibilidade de time_punches).
 * Batidas sem registro simplesmente não aparecem no mapa; o chamador decide o fallback.
 */
export async function loadPunchTimeZones(
  db: Client,
  punchIds: readonly string[],
): Promise<Map<string, PunchTimeZone>> {
  const result = new Map<string, PunchTimeZone>();
  const ids = [...new Set(punchIds)];
  for (let i = 0; i < ids.length; i += BATCH) {
    const { data, error } = await db.rpc('get_punch_time_zones', { p_punch_ids: ids.slice(i, i + BATCH) });
    if (error || !data) throw new IncompleteReadError(error?.code);
    if (data.length > BATCH) throw new IncompleteReadError();
    for (const row of data) result.set(row.punch_id, { zone: row.zone, reconstructed: row.reconstructed });
  }
  return result;
}
