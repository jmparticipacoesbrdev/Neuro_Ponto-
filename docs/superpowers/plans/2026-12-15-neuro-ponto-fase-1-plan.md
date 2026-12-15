# Plano de Implementação — Neuro Ponto (Fase 1: Fundação Completa)

**Spec de Referência:** [2026-12-15-neuro-ponto-fase-1-design.md](../specs/2026-12-15-neuro-ponto-fase-1-design.md)

## Ordem de Execução

1. **Scaffold Next.js, TypeScript, Vitest & ESLint**
   - `package.json`, `tsconfig.json`, `next.config.ts`, `postcss.config.mjs`, `eslint.config.mjs` (com `no-restricted-imports` em `src/domain/**` e em client components `*-client.tsx` / `src/components/client/**`), `vitest.config.ts`, `vitest.integration.config.ts`, `tests/mocks/server-only.ts`, `.env.example`, `.gitignore`.
   - Scripts de teste sempre com `TZ=UTC`.
2. **Migrations SQL e Schema Supabase Local**
   - `supabase/config.toml`
   - `supabase/migrations/20261215000100_validators_and_multi_tenant.sql`
   - `supabase/migrations/20261215000200_rls_helpers_and_policies.sql`
   - `supabase/migrations/20261215000300_time_punches_nsr_and_rpcs.sql`
3. **Supabase Local, Tipos Gerados e Seed Programático**
   - Subir Supabase local (`npx supabase start`), validar migrations (`npx supabase db reset`), gerar `src/infrastructure/supabase/database.types.ts` e implementar `supabase/seed.ts` via `supabase.auth.admin.createUser()`.
4. **Camada de Domínio Pura (`src/domain/`, TDD Red → Green)**
   - Seams testados:
     - `isValidCpf` / `isValidCnpj` (`src/domain/validators/`)
     - `computePunchIntegrityHash` / `verifyPunchIntegrityHash` (`src/domain/punch/integrity-hash.ts`, `server-only`)
     - `calculateDay` (`src/domain/clt/index.ts`, `server-only`) cobrindo fatias verticais: `5x2`/`6x1`, Art. 58 §1º / Súmula 366 (intervalo flexível e fixo), Art. 71 (`maxBreakMinutes`), hora noturna reduzida `22:00–05:00`, prorrogação Súmula 60 II preservada com intervalo no meio, `12x36` gozado vs indenizado (virada de meia-noite e `nightExtensionEnabled = false`), `flexible`, `WORK_ON_REST_DAY`, `INCOMPLETE_PUNCHES` e `EXCESSIVE_PAIR_DURATION`.
5. **Testes de Integração contra Supabase Local (`tests/integration/`)**
   - Multi-tenant RLS, FKs compostas cross-tenant, trigger/REVOKE `42501`, concorrência de NSR (10 batidas simultâneas), idempotência, debounce 60s, geofencing `STRICT`/`AUDIT`/`NONE` + margem GPS teto 50m, `log_rejected_punch_attempt` + rate limit, multi-org `AMBIGUOUS_EMPLOYMENT`, e paridade 1:1 de `integrity_hash` Postgres ↔ TS.
6. **Infraestrutura Supabase e API (`src/infrastructure/`, `src/lib/`, `src/app/api/`)**
   - `@supabase/ssr` (`client.ts`, `server.ts`, `middleware.ts`), repositórios server-only, `src/lib/formatters.ts`, `POST /api/punches` (Zod + JWT do usuário + `log_rejected_punch_attempt`) e `POST /api/active-org` para troca de organização ativa via cookie `np_active_org_id`.
7. **UI Mínima e Verificação Completa**
   - `/login`, `/(protected)/layout.tsx`, `/ponto` (batida mobile-first com ciclo de vida rígido de `idempotency_key`, comprovante imprimível/PDF Portaria 671 e resumo CLT) e `/painel` (guarda de papel server-side, batidas, flags CLT e `punch_rejected_attempts`).
   - Verificação final: `npm run lint`, `npx tsc --noEmit`, `npm test`, `npm run test:integration`, `npm run build`.
