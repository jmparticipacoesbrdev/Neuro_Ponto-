#!/usr/bin/env bash
# Backup lógico verificado do Neuro Ponto.
#
# 1. Exporta um snapshot REPEATABLE READ e gera o dump (pg_dump -Fc) nesse snapshot.
# 2. Grava SHA-256 (formato sha256sum) e confere o arquivo.
# 3. Restaura num banco temporário np_restore_<UTC> da MESMA instância.
# 4. Compara contagem + checksum de conteúdo de todas as tabelas (public, auth,
#    supabase_migrations e np_*) entre o snapshot de origem e a restauração.
# 5. Remove o banco temporário (trap), salvo --keep-restore.
# 6. Grava <dump>.meta.json com o instante do snapshot (usado por restore-reconcile).
#
# A10-02: os dados de np_restore.release (liberação da instância) nunca entram no dump: o
# banco restaurado nasce em quarentena até a reconciliação de acessos.
#
# Modos de conexão:
#   local (padrão sem DB_URL): docker exec no container supabase_db_neuro-ponto
#                              (porta publicada deve estar em 54420–54429).
#   remoto (DB_URL definido):  binários pg_dump/pg_restore/psql do host, conexão
#                              DIRETA (não usar pooler em modo transação).
#
# Variáveis: DB_URL, BACKUP_DIR (padrão ./backups), PG_CONTAINER, PG_SOURCE_DB (só modo local;
#            padrão postgres).
# Saída: um JSON de relatório no stdout (sem dados); logs no stderr. Exit 1 em divergência.
set -Eeuo pipefail
umask 077

KEEP_RESTORE=0
for arg in "$@"; do
  case "$arg" in
    --keep-restore) KEEP_RESTORE=1 ;;
    -h|--help) sed -n '2,23p' "$0"; exit 0 ;;
    *) echo "backup-verify: argumento desconhecido: $arg" >&2; exit 2 ;;
  esac
done

log() { printf 'backup-verify: %s\n' "$*" >&2; }
die() { log "ERRO: $*"; exit 1; }

BACKUP_DIR="${BACKUP_DIR:-./backups}"
CONTAINER="${PG_CONTAINER:-supabase_db_neuro-ponto}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
RESTORE_DB="np_restore_${STAMP,,}"
DUMP_FILE="${BACKUP_DIR%/}/neuro-ponto-${STAMP}.dump"
SUM_FILE="${DUMP_FILE}.sha256"
SOURCE_DB="postgres"
META_FILE="${DUMP_FILE}.meta.json"

if [[ -n "${DB_URL:-}" ]]; then
  MODE=remote
  [[ "$DB_URL" =~ ^postgres(ql)?:// ]] || die "DB_URL deve começar com postgresql://"
  if [[ "$DB_URL" =~ @(localhost|127\.0\.0\.1|\[::1\]):(5432[1-7])(/|$|\?) ]]; then
    die "porta ${BASH_REMATCH[2]} pertence a outro projeto local; o Neuro Ponto usa 54420–54429."
  fi
  for bin in pg_dump pg_restore psql; do command -v "$bin" >/dev/null || die "$bin não encontrado no PATH."; done
  # Troca o nome do banco no URL (preserva usuário, host, porta e query string).
  url_for_db() { printf '%s' "$DB_URL" | sed -E "s#^(postgres(ql)?://[^/]+)/[^?]*#\1/$1#"; }
  SOURCE_DB="$(printf '%s' "$DB_URL" | sed -E 's#^postgres(ql)?://[^/]+/([^?]*).*#\2#')"
  [[ -n "$SOURCE_DB" ]] || SOURCE_DB=postgres
  pgtool() { local tool="$1" db="$2"; shift 2; "$tool" -d "$(url_for_db "$db")" "$@"; }
  pgtool_in() { pgtool "$@"; }
else
  MODE=local
  command -v docker >/dev/null || die "docker não encontrado."
  published="$(docker port "$CONTAINER" 5432/tcp 2>/dev/null | head -n1 || true)"
  port="${published##*:}"
  [[ "$port" =~ ^544(2[0-9])$ ]] || die "container $CONTAINER não publica 5432 na faixa 54420–54429 (achado: '${published:-nenhum}')."
  SOURCE_DB="${PG_SOURCE_DB:-postgres}"
  [[ "$SOURCE_DB" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || die "PG_SOURCE_DB inválido."
  pgtool() { local tool="$1" db="$2"; shift 2; docker exec "$CONTAINER" "$tool" -U postgres -d "$db" "$@"; }
  pgtool_in() { local tool="$1" db="$2"; shift 2; docker exec -i "$CONTAINER" "$tool" -U postgres -d "$db" "$@"; }
fi

psql_at() { local db="$1"; shift; pgtool psql "$db" -X -v ON_ERROR_STOP=1 -Atq "$@"; }

mkdir -p "$BACKUP_DIR"
SNAP_PID=""
RESTORE_CREATED=0

close_snapshot() {
  [[ -n "$SNAP_PID" ]] || return 0
  local fd="${SNAP_IN:-}"
  if [[ -n "$fd" ]]; then
    ( trap '' PIPE; echo 'COMMIT;' >&"$fd" ) 2>/dev/null || true
    exec {fd}>&-
  fi
  wait "$SNAP_PID" 2>/dev/null || true
  SNAP_PID=""
}

cleanup() {
  local rc=$?
  close_snapshot
  if [[ "$RESTORE_CREATED" == 1 && "$KEEP_RESTORE" != 1 ]]; then
    psql_at "$SOURCE_DB" -c "DROP DATABASE IF EXISTS \"$RESTORE_DB\" WITH (FORCE)" >/dev/null 2>&1 \
      || log "AVISO: não foi possível remover $RESTORE_DB; remova manualmente."
  fi
  if [[ $rc -ne 0 ]]; then
    log "falhou (exit $rc)."
  fi
}
trap cleanup EXIT

# --- 1. Snapshot exportado (dump e checksums enxergam exatamente o mesmo estado) ---
coproc SNAP { pgtool_in psql "$SOURCE_DB" -X -v ON_ERROR_STOP=1 -Atq; }
SNAP_IN="${SNAP[1]}"
printf '%s\n' "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;" \
  "SELECT pg_export_snapshot() || '|' || to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"');" >&"$SNAP_IN"
read -r -t 30 -u "${SNAP[0]}" SNAP_LINE || die "não foi possível exportar o snapshot."
SNAPSHOT_ID="${SNAP_LINE%%|*}"
SNAPSHOT_AT="${SNAP_LINE#*|}"
[[ "$SNAPSHOT_ID" =~ ^[0-9A-F-]+$ ]] || die "snapshot inválido."
[[ "$SNAPSHOT_AT" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z$ ]] || die "instante do snapshot inválido."
log "snapshot $SNAPSHOT_ID exportado."

# Tabelas cobertas: public, auth, supabase_migrations e np_* (todas as tabelas da aplicação).
SCHEMA_FILTER="(n.nspname IN ('public','auth','supabase_migrations') OR n.nspname LIKE 'np\\_%')
  AND NOT (n.nspname = 'np_restore' AND c.relname = 'release')"
CHECKSUM_SQL_GEN="SELECT string_agg(format(
  'SELECT %L, count(*), coalesce(sum((''x'' || left(md5(t::text), 16))::bit(64)::bigint::numeric), 0) FROM %I.%I t',
  n.nspname || '.' || c.relname, n.nspname, c.relname), ' UNION ALL ' ORDER BY n.nspname, c.relname)
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE c.relkind IN ('r', 'p') AND ($SCHEMA_FILTER)"

checksums() { # $1 = banco, $2 = snapshot opcional
  local db="$1" snap="${2:-}" query
  query="$(psql_at "$db" -c "$CHECKSUM_SQL_GEN")"
  [[ -n "$query" ]] || die "nenhuma tabela encontrada em $db."
  {
    echo "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;"
    [[ -n "$snap" ]] && echo "SET TRANSACTION SNAPSHOT '$snap';"
    echo "SET LOCAL TimeZone = 'UTC'; SET LOCAL extra_float_digits = 3; SET LOCAL DateStyle = 'ISO, YMD';"
    echo "SELECT * FROM ($query) s ORDER BY 1;"
    echo "COMMIT;"
  } | pgtool_in psql "$db" -X -v ON_ERROR_STOP=1 -Atq -F ' '
}

# --- 2. Dump no snapshot ---
log "gerando dump ($MODE) em $DUMP_FILE"
pgtool pg_dump "$SOURCE_DB" -Fc --snapshot="$SNAPSHOT_ID" \
  -n public -n auth -n supabase_migrations -n 'np_*' --exclude-table-data='np_restore.release' > "$DUMP_FILE"
[[ -s "$DUMP_FILE" ]] || die "dump vazio."
SOURCE_SUMS="$(checksums "$SOURCE_DB" "$SNAPSHOT_ID")"
# Snapshot não é mais necessário.
close_snapshot

# --- 3. SHA-256 ---
( cd "$(dirname "$DUMP_FILE")" && sha256sum "$(basename "$DUMP_FILE")" > "$(basename "$SUM_FILE")" )
( cd "$(dirname "$DUMP_FILE")" && sha256sum -c "$(basename "$SUM_FILE")" >/dev/null ) || die "SHA-256 não confere."
SHA256="$(cut -d' ' -f1 "$SUM_FILE")"
BYTES="$(wc -c < "$DUMP_FILE" | tr -d ' ')"
printf '{"snapshot_at":"%s","sha256":"%s","bytes":%s,"source_db":"%s"}\n' \
  "$SNAPSHOT_AT" "$SHA256" "$BYTES" "$SOURCE_DB" > "$META_FILE"

# --- 4. Restauração em banco temporário ---
log "restaurando em $RESTORE_DB"
psql_at "$SOURCE_DB" -c "CREATE DATABASE \"$RESTORE_DB\""
RESTORE_CREATED=1
psql_at "$RESTORE_DB" -c "DROP SCHEMA public; CREATE SCHEMA extensions;
  CREATE EXTENSION pgcrypto WITH SCHEMA extensions; CREATE EXTENSION \"uuid-ossp\" WITH SCHEMA extensions;"
pgtool_in pg_restore "$RESTORE_DB" --no-owner --no-privileges --exit-on-error < "$DUMP_FILE"

# --- 5. Comparação ---
RESTORE_SUMS="$(checksums "$RESTORE_DB")"
if [[ "$SOURCE_SUMS" != "$RESTORE_SUMS" ]]; then
  DIVERGENT="$(awk 'NR == FNR { src[$1] = $0; next }
      { seen[$1] = 1; if (src[$1] != $0) bad[$1] = 1 }
      END { for (t in src) if (!(t in seen)) bad[t] = 1; for (t in bad) print t }' \
    <(printf '%s\n' "$SOURCE_SUMS") <(printf '%s\n' "$RESTORE_SUMS") | sort | paste -sd, -)"
  die "restauração diverge da origem nas tabelas: ${DIVERGENT:-?}"
fi
TABLES="$(printf '%s\n' "$SOURCE_SUMS" | wc -l | tr -d ' ')"
ROWS="$(printf '%s\n' "$SOURCE_SUMS" | awk '{s += $2} END {print s + 0}')"
log "ok: $TABLES tabelas, $ROWS linhas idênticas."

KEPT="null"
[[ "$KEEP_RESTORE" == 1 ]] && KEPT="\"$RESTORE_DB\""
printf '{"ok":true,"mode":"%s","dump":"%s","sha256":"%s","bytes":%s,"tables":%s,"rows":%s,"snapshot_at":"%s","restore_db_kept":%s}\n' \
  "$MODE" "$DUMP_FILE" "$SHA256" "$BYTES" "$TABLES" "$ROWS" "$SNAPSHOT_AT" "$KEPT"
