# Especificação de Design — Neuro Ponto (Fase 1: Fundação Completa)

**Data:** 2026-12-15  
**Status:** Aprovado em design iterativo — aguardando revisão final do documento antes do plano de implementação  
**Referência:** [blueprint_e_curadoria_de_skills_saas_de_ponto.md](../../../blueprint_e_curadoria_de_skills_saas_de_ponto.md)

---

## 1. Objetivo e Recorte da Fase 1

Construir a fundação de produção do **Neuro Ponto**, um SaaS Multi-Tenant de Controle de Ponto (REP-P em conformidade com a **Portaria MTE nº 671/2021**), sob o princípio de **Defesa em Profundidade**: invariantes de integridade, isolamento multi-tenant, NSR e geofencing blindados no Postgres (Supabase local), regras trabalhistas isoladas em domínio TypeScript puro (TDD) e camada web fina em Next.js sem uso de `service_role` nos fluxos de usuário.

### 1.1 Dentro do Escopo (Fase 1)
- Infraestrutura local com **Supabase CLI** (Postgres + Auth + migrations + RLS + triggers + RPCs) e seed programático seguro (`supabase/seed.ts`).
- Modelo de dados multi-tenant (`organizations`, `companies`, `branches`, `work_schedules`, `organization_members`, `employees`) com FKs compostas cross-tenant, validação de CPF/CNPJ no banco e RLS estrito.
- Registro imutável de ponto (`time_punches` *append-only*, `company_nsr_counters`, `punch_rejected_attempts`) + RPCs atômicas `register_punch` e `log_rejected_punch_attempt`.
- Motor de cálculo CLT puro em TypeScript (`src/domain/clt/`) com TDD (Vitest), cobrindo escalas `5x2`, `6x1`, `12x36` (intervalo gozado e indenizado) e `flexible`, virada de meia-noite, tolerância Art. 58 §1º / Súmula 366, Art. 71 intrajornada e hora noturna reduzida + prorrogação (Art. 73 §1º / Súmula 60 II / Art. 59-A § único).
- Aplicação Next.js (App Router + TypeScript + Tailwind CSS) com autenticação (`/login`), tela mobile-first de batida + comprovante imprimível/PDF + resumo diário (`/ponto`) e painel mínimo gerencial (`/painel`).
- Suíte de testes unitários de domínio (Vitest, `TZ=UTC`) e testes de integração contra o Supabase local (RLS, imutabilidade, concorrência de NSR, geofencing e paridade de hash).

### 1.2 Fora do Escopo (Fases 2+)
- App mobile nativo (React Native / Expo) e fila offline persistente no dispositivo.
- Modo Totem (QR Code TOTP dinâmico e reconhecimento facial / biometria LGPD).
- Fluxo de ajustes/justificativas (`punch_adjustments`) e aprovações de gestor.
- Banco de Horas (ledger contábil com vencimentos), Sobreaviso e Férias.
- Espelho de ponto mensal com assinatura eletrônica 2FA e exportação fiscal AFD/AEJ (ICP-Brasil).
- Cobrança SaaS (Stripe).

---

## 2. Arquitetura Geral e Fronteiras

Repositório único Next.js + Supabase com fronteiras rígidas:

```text
.
├── supabase/
│   ├── config.toml
│   ├── migrations/
│   │   ├── 0001_validators_and_multi_tenant.sql
│   │   ├── 0002_rls_helpers_and_policies.sql
│   │   └── 0003_time_punches_nsr_and_rpcs.sql
│   └── seed.ts                        # Cria usuários via auth.admin.createUser() + dados demo
├── src/
│   ├── domain/                        # 100% PURO (server-only) — 0 imports de Next, React, Supabase ou infra
│   │   ├── clt/
│   │   │   ├── index.ts               # Entrypoint server-only
│   │   │   ├── types.ts
│   │   │   ├── timezone.ts
│   │   │   ├── pairing.ts
│   │   │   ├── schedule.ts
│   │   │   ├── tolerance.ts
│   │   │   ├── intrajornada.ts
│   │   │   ├── night-shift.ts
│   │   │   └── calculate-day.ts
│   │   ├── punch/
│   │   │   └── integrity-hash.ts      # SHA-256 compatível 1:1 com Postgres (server-only)
│   │   └── validators/
│   │       ├── cpf.ts
│   │       └── cnpj.ts
│   ├── lib/
│   │   └── formatters.ts              # Formatadores puramente visuais (CPF/CNPJ/data na UI)
│   ├── infrastructure/
│   │   ├── supabase/
│   │   │   ├── client.ts              # Browser client (@supabase/ssr)
│   │   │   ├── server.ts              # Server client (@supabase/ssr, server-only)
│   │   │   ├── middleware.ts          # Refresh de sessão
│   │   │   └── database.types.ts      # Gerado via `supabase gen types typescript --local`
│   │   └── repositories/              # Repositórios server-only
│   │       ├── employee-repository.ts
│   │       └── punch-repository.ts
│   └── app/
│       ├── login/page.tsx
│       ├── (protected)/
│       │   ├── layout.tsx             # Guard autenticado + contexto de org/papel
│       │   ├── ponto/page.tsx         # Batida mobile-first + comprovante + resumo CLT
│       │   └── painel/
│       │       ├── layout.tsx         # Guard de papel (owner|admin|hr|manager); employee -> /ponto
│       │       └── page.tsx           # Listagem de batidas, flags CLT e tentativas recusadas
│       └── api/
│           └── punches/route.ts       # POST fino (Zod + RPC com JWT do usuário)
└── tests/
    ├── mocks/server-only.ts           # Mock vazio para permitir Vitest fora do runtime Next
    ├── domain/                        # Testes unitários TDD (Vitest, TZ=UTC)
    └── integration/                   # Testes reais contra Supabase local (Vitest, TZ=UTC)
```

### 2.1 Travas Automáticas de Fronteira, Server-Only e Fuso
- **Execução exclusiva no servidor (Node + Postgres — zero regras de negócio no bundle do navegador):**
  - `import 'server-only'` nos entrypoints de domínio (`src/domain/clt/index.ts`, `src/domain/clt/calculate-day.ts`, `src/domain/punch/integrity-hash.ts`) e na camada server (`src/infrastructure/supabase/server.ts`, `src/infrastructure/repositories/**`), garantindo que o build do Next.js falhe imediatamente se qualquer componente `'use client'` tentar importar regras de negócio (com mock vazio para `'server-only'` configurado no `vitest.config.ts`).
  - Formatadores puramente visuais para UI (ex.: máscara de CPF/CNPJ e data/hora no comprovante) ficam isolados em `src/lib/formatters.ts`, mantendo os componentes `'use client'` sem qualquer dependência de `src/domain/**`.
- **ESLint (`no-restricted-imports`):**
  - Em `src/domain/**`: proíbe qualquer import de `next`, `next/*`, `react`, `react-*`, `@supabase/*`, `../infrastructure/*`, `../../infrastructure/*`, `@/infrastructure/*`, `../app/*`, `../../app/*`, `@/app/*` (permitindo apenas `'server-only'` como trava de build).
  - Em componentes client (`src/app/**/*-client.tsx`, `src/components/client/**`): proíbe imports de `@/domain/*`, `**/domain/*`, `@/infrastructure/supabase/server` e `@/infrastructure/repositories/*`.
- **Timezone determinístico nos testes:** todos os scripts de teste no `package.json` fixam `TZ=UTC`:
  - `"test": "TZ=UTC vitest run"`
  - `"test:watch": "TZ=UTC vitest"`
  - `"test:integration": "TZ=UTC vitest run --config vitest.integration.config.ts"`

---

## 3. Modelo de Dados Multi-Tenant, Papéis e Isolamento (RLS)

### 3.1 Validadores SQL Imutáveis
Antes das tabelas, a migration cria funções `IMMUTABLE STRICT` (com `SET search_path = ''`):
- `public.is_valid_cpf(p_cpf text) RETURNS boolean`: valida 11 dígitos numéricos, rejeita sequências repetidas (`00000000000`..`99999999999`) e valida ambos os dígitos verificadores.
- `public.is_valid_cnpj(p_cnpj text) RETURNS boolean`: valida 14 dígitos numéricos, rejeita sequências repetidas e valida ambos os dígitos verificadores.

### 3.2 Tabelas Multi-Tenant (`public`)

1. **`organizations`**
   - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
   - `name text NOT NULL`
   - `slug text NOT NULL UNIQUE`
   - `active boolean NOT NULL DEFAULT true`
   - `created_at timestamptz NOT NULL DEFAULT now()`

2. **`companies`** (cada CNPJ pertence a uma organização; NSR é isolado por `company_id`)
   - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
   - `organization_id uuid NOT NULL REFERENCES public.organizations(id)`
   - `legal_name text NOT NULL`
   - `trade_name text NOT NULL`
   - `cnpj char(14) NOT NULL CHECK (public.is_valid_cnpj(cnpj))`
   - `active boolean NOT NULL DEFAULT true`
   - `created_at timestamptz NOT NULL DEFAULT now()`
   - Constraints e índices:
     - `UNIQUE (id, organization_id)` (habilita FKs compostas cross-tenant)
     - Índice único parcial: `UNIQUE (organization_id, cnpj) WHERE active = true` (evita travar contas de homologação em outra org ou reativações)

3. **`branches`**
   - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
   - `organization_id uuid NOT NULL`
   - `company_id uuid NOT NULL`
   - `name text NOT NULL`
   - `timezone text NOT NULL DEFAULT 'America/Sao_Paulo'`
   - `latitude double precision NULL CHECK (latitude IS NULL OR (latitude >= -90 AND latitude <= 90))`
   - `longitude double precision NULL CHECK (longitude IS NULL OR (longitude >= -180 AND longitude <= 180))`
   - `geofence_radius_meters integer NULL CHECK (geofence_radius_meters IS NULL OR geofence_radius_meters > 0)`
   - `geofence_mode text NOT NULL DEFAULT 'AUDIT' CHECK (geofence_mode IN ('STRICT', 'AUDIT', 'NONE'))`
   - `active boolean NOT NULL DEFAULT true`
   - `created_at timestamptz NOT NULL DEFAULT now()`
   - Constraints:
     - FK composta: `FOREIGN KEY (company_id, organization_id) REFERENCES public.companies(id, organization_id)`
     - `UNIQUE (id, company_id, organization_id)`
     - `CHECK (geofence_mode = 'NONE' OR (latitude IS NOT NULL AND longitude IS NOT NULL AND geofence_radius_meters IS NOT NULL))`

4. **`work_schedules`**
   - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
   - `organization_id uuid NOT NULL REFERENCES public.organizations(id)`
   - `name text NOT NULL`
   - `schedule_type text NOT NULL CHECK (schedule_type IN ('5x2', '6x1', '12x36', 'flexible'))`
   - `daily_expected_minutes integer NOT NULL CHECK (daily_expected_minutes > 0 AND daily_expected_minutes <= 1440)`
   - `break_minutes integer NOT NULL DEFAULT 60 CHECK (break_minutes >= 0 AND break_minutes <= 240)`
   - `entry_time time NULL`
   - `exit_time time NULL`
   - `tolerance_per_punch_minutes integer NOT NULL DEFAULT 5 CHECK (tolerance_per_punch_minutes >= 0 AND tolerance_per_punch_minutes <= 15)`
   - `tolerance_daily_minutes integer NOT NULL DEFAULT 10 CHECK (tolerance_daily_minutes >= 0 AND tolerance_daily_minutes <= 30)`
   - `config jsonb NOT NULL DEFAULT '{}'::jsonb`
   - `active boolean NOT NULL DEFAULT true`
   - `created_at timestamptz NOT NULL DEFAULT now()`
   - Constraints:
     - `UNIQUE (id, organization_id)`
     - `CHECK (schedule_type = 'flexible' OR (entry_time IS NOT NULL AND exit_time IS NOT NULL))`

5. **`organization_members`**
   - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
   - `organization_id uuid NOT NULL REFERENCES public.organizations(id)`
   - `user_id uuid NOT NULL REFERENCES auth.users(id)`
   - `role text NOT NULL CHECK (role IN ('owner', 'admin', 'hr', 'manager', 'employee'))`
   - `active boolean NOT NULL DEFAULT true`
   - `created_at timestamptz NOT NULL DEFAULT now()`
   - `UNIQUE (organization_id, user_id)`

6. **`employees`**
   - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
   - `organization_id uuid NOT NULL`
   - `company_id uuid NOT NULL`
   - `branch_id uuid NOT NULL`
   - `work_schedule_id uuid NOT NULL`
   - `user_id uuid NULL REFERENCES auth.users(id)` (`NULL` permitido para pré-cadastro pelo RH e uso futuro exclusivo em Totem)
   - `full_name text NOT NULL`
   - `cpf char(11) NOT NULL CHECK (public.is_valid_cpf(cpf))`
   - `pis_nis char(11) NULL CHECK (pis_nis IS NULL OR pis_nis ~ '^[0-9]{11}$')`
   - `admission_date date NOT NULL`
   - `terminated_at date NULL`
   - `geofence_mode_override text NULL CHECK (geofence_mode_override IN ('STRICT', 'AUDIT', 'NONE'))`
   - `active boolean NOT NULL DEFAULT true`
   - `created_at timestamptz NOT NULL DEFAULT now()`
   - Constraints e índices:
     - FK composta: `FOREIGN KEY (branch_id, company_id, organization_id) REFERENCES public.branches(id, company_id, organization_id)`
     - FK composta: `FOREIGN KEY (work_schedule_id, organization_id) REFERENCES public.work_schedules(id, organization_id)`
     - `UNIQUE (id, company_id, organization_id)` (habilita FK composta em `time_punches` preservando histórico de `branch_id` mesmo se o colaborador mudar de filial)
     - `CHECK (terminated_at IS NULL OR terminated_at >= admission_date)`
     - Trigger de invariante de geofence (`employees` e `branches`): impede definir `employees.geofence_mode_override IN ('STRICT', 'AUDIT')` se a filial vinculada não tiver `latitude`, `longitude` e `geofence_radius_meters` preenchidos (e impede limpar coordenadas de uma filial que possua colaboradores ativos com override `'STRICT'`/`'AUDIT'`).
     - Índice único parcial de CPF (permite recontratação no mesmo CNPJ): `UNIQUE (company_id, cpf) WHERE active = true`
     - Índice único parcial de usuário: `UNIQUE (company_id, user_id) WHERE user_id IS NOT NULL AND active = true`

### 3.3 Blindagem RLS e Índices
- **100% das tabelas** em `public` possuem `ALTER TABLE ... ENABLE ROW LEVEL SECURITY;` e `ALTER TABLE ... FORCE ROW LEVEL SECURITY;`.
- **Helpers `SECURITY DEFINER` (`STABLE`, `SET search_path = ''`)** evitando recursão em `organization_members` e avaliando `(SELECT auth.uid())` uma única vez por query:
  - `public.is_org_member(p_org_id uuid) RETURNS boolean` (verifica `active = true` em `organization_members` e `organizations`)
  - `public.has_org_role(p_org_id uuid, p_roles text[]) RETURNS boolean`
- **Políticas de Acesso:**

| Tabela | `owner`, `admin`, `hr` | `manager` | `employee` |
| :--- | :--- | :--- | :--- |
| `organizations` | `SELECT` (e `UPDATE` para `owner`/`admin`) da própria org | `SELECT` da própria org | `SELECT` da própria org |
| `companies`, `branches`, `work_schedules` | `SELECT`, `INSERT`, `UPDATE` na própria org | `SELECT` na própria org | `SELECT` na própria org |
| `organization_members` | `SELECT` (e `INSERT`/`UPDATE` por `owner`/`admin`) na própria org | `SELECT` na própria org | `SELECT` apenas da própria linha (`user_id = (SELECT auth.uid())`) |
| `employees` | `SELECT`, `INSERT`, `UPDATE` na própria org | `SELECT` na própria org | `SELECT` apenas da própria linha (`user_id = (SELECT auth.uid())`) |
| `time_punches` | `SELECT` na própria org (escrita bloqueada) | `SELECT` na própria org (escrita bloqueada) | `SELECT` apenas das próprias batidas (escrita bloqueada) |
| `punch_rejected_attempts` | `SELECT` na própria org (escrita bloqueada) | `SELECT` na própria org (escrita bloqueada) | Sem `SELECT` direto (escrita somente via RPC controlada) |
| `company_nsr_counters` | Sem acesso direto (`REVOKE ALL`) | Sem acesso direto | Sem acesso direto |

- **Índices obrigatórios:**
  - `idx_org_members_user_org ON organization_members (user_id, organization_id) WHERE active = true`
  - `idx_companies_org ON companies (organization_id)`
  - `idx_branches_org_company ON branches (organization_id, company_id)`
  - `idx_employees_org_user ON employees (organization_id, user_id) WHERE user_id IS NOT NULL`
  - `idx_employees_org_branch ON employees (organization_id, branch_id)`
  - `idx_time_punches_emp_time ON time_punches (employee_id, punched_at DESC)`
  - `idx_time_punches_org_time ON time_punches (organization_id, punched_at DESC)`
  - `idx_rejected_attempts_emp_time ON punch_rejected_attempts (employee_id, attempted_at DESC)`
  - `idx_rejected_attempts_org_time ON punch_rejected_attempts (organization_id, attempted_at DESC)`

---

## 4. Registro Imutável de Ponto, NSR Atômico e Geofencing

### 4.1 Tabelas de Registro e Controle

1. **`company_nsr_counters`**
   - `company_id uuid PRIMARY KEY REFERENCES public.companies(id)`
   - `last_nsr bigint NOT NULL DEFAULT 0 CHECK (last_nsr >= 0)`
   - `updated_at timestamptz NOT NULL DEFAULT now()`
   - Trigger `AFTER INSERT ON public.companies` insere `(NEW.id, 0)` automaticamente.
   - `REVOKE ALL ON public.company_nsr_counters FROM anon, authenticated;`

2. **`time_punches`** (*append-only* sob Portaria MTE nº 671/2021)
   - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
   - `organization_id uuid NOT NULL`
   - `company_id uuid NOT NULL`
   - `branch_id uuid NOT NULL`
   - `employee_id uuid NOT NULL`
   - `nsr bigint NOT NULL CHECK (nsr > 0)`
   - `punched_at timestamptz NOT NULL DEFAULT now()` (**sempre relógio do Postgres**)
   - `client_recorded_at timestamptz NULL` (metadado de auditoria para futuro offline)
   - `punch_type text NULL CHECK (punch_type IS NULL OR punch_type IN ('IN', 'BREAK_OUT', 'BREAK_IN', 'OUT'))` (**opcional e meramente informativo**; sem trava de sequência no banco)
   - `source text NOT NULL CHECK (source IN ('WEB', 'MOBILE', 'TOTEM'))`
   - `idempotency_key uuid NOT NULL`
   - `latitude double precision NULL CHECK (latitude IS NULL OR (latitude >= -90 AND latitude <= 90))`
   - `longitude double precision NULL CHECK (longitude IS NULL OR (longitude >= -180 AND longitude <= 180))`
   - `accuracy_meters double precision NULL CHECK (accuracy_meters IS NULL OR accuracy_meters >= 0)`
   - `geofence_mode_applied text NOT NULL CHECK (geofence_mode_applied IN ('STRICT', 'AUDIT', 'NONE'))`
   - `geofence_status text NOT NULL CHECK (geofence_status IN ('INSIDE', 'OUT_OF_RANGE', 'NO_LOCATION', 'NOT_REQUIRED'))`
   - `distance_meters integer NULL CHECK (distance_meters IS NULL OR distance_meters >= 0)` (distância real sem desconto)
   - `integrity_hash char(64) NOT NULL`
   - `created_at timestamptz NOT NULL DEFAULT now()`
   - Constraints:
     - `FOREIGN KEY (branch_id, company_id, organization_id) REFERENCES public.branches(id, company_id, organization_id)`
     - `FOREIGN KEY (employee_id, company_id, organization_id) REFERENCES public.employees(id, company_id, organization_id)`
     - `UNIQUE (company_id, nsr)`
     - `UNIQUE (employee_id, idempotency_key)`
   - **Dupla Trava de Imutabilidade:**
     1. `REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.time_punches FROM anon, authenticated;`
     2. Trigger `BEFORE UPDATE OR DELETE OR TRUNCATE ON public.time_punches` levantando exceção com `ERRCODE = '42501'` (`time_punches is append-only under Portaria MTE 671/2021`).

3. **`punch_rejected_attempts`** (auditoria de bloqueios no modo `STRICT`)
   - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
   - `organization_id uuid NOT NULL`
   - `company_id uuid NOT NULL`
   - `branch_id uuid NOT NULL`
   - `employee_id uuid NOT NULL`
   - `attempted_at timestamptz NOT NULL DEFAULT now()`
   - `reason text NOT NULL CHECK (reason IN ('LOCATION_REQUIRED', 'OUT_OF_GEOFENCE'))`
   - `source text NOT NULL CHECK (source IN ('WEB', 'MOBILE', 'TOTEM'))`
   - `latitude double precision NULL`
   - `longitude double precision NULL`
   - `accuracy_meters double precision NULL`
   - `distance_meters integer NULL`
   - `effective_distance_meters integer NULL`
   - `geofence_radius_meters integer NOT NULL`
   - `REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.punch_rejected_attempts FROM anon, authenticated;`

### 4.2 Geofencing com Haversine e Margem de Precisão GPS
Função auxiliar SQL `public.haversine_distance_meters(lat1, lon1, lat2, lon2) RETURNS double precision` (raio da Terra = `6371000` metros).
- `distance_meters = ROUND(raw_distance)::integer` (gravado integralmente para auditoria).
- `effective_distance_meters = GREATEST(0, distance_meters - LEAST(GREATEST(COALESCE(ROUND(accuracy_meters)::integer, 0), 0), 50))` (desconta a margem de erro do aparelho com teto de **50 metros**).
- Critério de cerca: dentro se `effective_distance_meters <= branch.geofence_radius_meters`.

### 4.3 Fórmula Determinística do `integrity_hash` (SHA-256)
Calculado no Postgres via `encode(extensions.digest(payload, 'sha256'), 'hex')` e espelhado 1:1 em `src/domain/punch/integrity-hash.ts`:

```text
payload =
  organization_id || '|' ||
  company_id || '|' ||
  nsr::text || '|' ||
  employee_id || '|' ||
  employee_cpf || '|' ||
  to_char(punched_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' ||
  COALESCE(punch_type, '') || '|' ||
  geofence_status
```

A formatação UTC ISO-8601 fixa garante recálculo determinístico no TypeScript independentemente do fuso horário da sessão Postgres ou do cliente.

### 4.4 RPC Atômica `public.register_punch(...)`
`SECURITY DEFINER`, `SET search_path = ''`, concedida a `authenticated`.

**Assinatura:**
```sql
public.register_punch(
  p_idempotency_key uuid,
  p_source text,
  p_punch_type text DEFAULT NULL,
  p_organization_id uuid DEFAULT NULL,
  p_employee_id uuid DEFAULT NULL,
  p_latitude double precision DEFAULT NULL,
  p_longitude double precision DEFAULT NULL,
  p_accuracy_meters double precision DEFAULT NULL,
  p_client_recorded_at timestamptz DEFAULT NULL
) RETURNS jsonb
```

**Fluxo exato dentro da transação (toda validação antes do lock de NSR):**
1. **Autenticação e Resolução Multi-Org:** obtém `v_user_id := auth.uid()`. Se `NULL`, lança erro `UNAUTHORIZED`. Busca vínculos ativos em `employees` (juntando `organization_members`, `organizations`, `companies`, `branches` todos com `active = true`) filtrando por `e.user_id = v_user_id`, e opcionalmente `e.organization_id = p_organization_id` e/ou `e.id = p_employee_id`:
   - `0` resultados → erro `EMPLOYEE_INACTIVE`.
   - `> 1` resultados → erro `AMBIGUOUS_EMPLOYMENT` (nunca escolhe arbitrariamente).
2. **Idempotência:** se existir linha em `time_punches` com `(employee_id = v_employee.id, idempotency_key = p_idempotency_key)`, retorna imediatamente o comprovante dessa linha **sem incrementar NSR**.
3. **Debounce (60 segundos):** consulta o maior `punched_at` de `time_punches` para `v_employee.id`. Se `now() - v_last_punched_at < interval '60 seconds'`, lança erro `PUNCH_TOO_SOON`.
4. **Validação de Geofencing:** resolve `v_mode := COALESCE(v_employee.geofence_mode_override, v_branch.geofence_mode)`:
   - `'NONE'` → `geofence_status := 'NOT_REQUIRED'`, `distance_meters := NULL`.
   - `'STRICT'` ou `'AUDIT'`:
     - Se `p_latitude IS NULL OR p_longitude IS NULL`:
       - `'STRICT'` → lança `LOCATION_REQUIRED` (rollback, NSR intacto).
       - `'AUDIT'` → `geofence_status := 'NO_LOCATION'`, `distance_meters := NULL`.
     - Senão, calcula `distance_meters` e `effective_distance_meters`:
       - `effective_distance_meters <= v_branch.geofence_radius_meters` → `geofence_status := 'INSIDE'`.
       - Caso contrário:
         - `'STRICT'` → lança `OUT_OF_GEOFENCE` com detalhe da distância/raio (rollback, NSR intacto).
         - `'AUDIT'` → `geofence_status := 'OUT_OF_RANGE'`.
5. **Lock e Incremento Atômico de NSR:**
   ```sql
   UPDATE public.company_nsr_counters
      SET last_nsr = last_nsr + 1,
          updated_at = now()
    WHERE company_id = v_company.id
   RETURNING last_nsr INTO v_nsr;
   ```
   O lock de linha afeta exclusivamente aquele `company_id`, e qualquer erro subsequente reverte o incremento sem gerar buracos.
6. **Persistência e Comprovante:** grava `time_punches` com `v_now := now()` e `integrity_hash`, retornando JSON com todos os dados do comprovante: `id`, `organization_id`, `company_id`, `company_legal_name`, `company_cnpj`, `branch_id`, `branch_name`, `branch_timezone`, `employee_id`, `employee_full_name`, `employee_cpf`, `nsr`, `punched_at`, `punch_type`, `source`, `geofence_mode_applied`, `geofence_status`, `distance_meters`, `integrity_hash`.

### 4.5 RPC Blindada `public.log_rejected_punch_attempt(...)`
`SECURITY DEFINER`, `SET search_path = ''`, concedida a `authenticated`.
- Aceita apenas `(p_source, p_organization_id DEFAULT NULL, p_employee_id DEFAULT NULL, p_latitude DEFAULT NULL, p_longitude DEFAULT NULL, p_accuracy_meters DEFAULT NULL)`.
- **Deriva exclusivamente de `auth.uid()`** os IDs (`organization_id`, `company_id`, `branch_id`, `employee_id`) usando a mesma resolução unívoca de `register_punch`.
- **Revalida a violação no Postgres:** confirma que o modo efetivo é `'STRICT'` e que os dados recebidos de fato violam a cerca (`LOCATION_REQUIRED` ou `OUT_OF_GEOFENCE` com a mesma Haversine + desconto de precisão teto 50m). Se não houver violação real, retorna `NULL` sem gravar.
- **Rate limit por colaborador:** se o colaborador já tiver registro em `punch_rejected_attempts` nos últimos `10 segundos` ou `>= 10` registros nos últimos `5 minutos`, retorna `NULL` sem gravar (evita flood de logs).
- Caso contrário, insere em `punch_rejected_attempts` e retorna o `id`.

---

## 5. Motor de Cálculo CLT em Domínio Puro (`src/domain/clt/`)

### 5.1 Princípios de Modelagem
- 100% funções puras determinísticas em TypeScript; sem `Date.now()`, sem fuso do sistema operacional e sem I/O.
- Conversão de timestamps UTC para minutos inteiros relativos a `shiftDate` (`YYYY-MM-DD`) no `timezone` IANA da filial via `Intl.DateTimeFormat` (`timezone.ts`).
- Todos os cálculos de duração, tolerância, intervalos e horas extras operam em **minutos inteiros** (timestamps truncados ao minuto para apuração, preservando o timestamp completo no objeto de entrada para auditoria).

### 5.2 Pareamento Cronológico e Janela de 16h (`pairing.ts`)
- Ignora `punch_type` para fins de cálculo: ordena as batidas por `punchedAt` (UTC crescente) dentro de uma janela de contexto (`shiftDate - 1d` até `shiftDate + 1d` + 16h).
- Forma pares sequenciais `(entry, exit)` atribuindo cada par ao `shiftDate` da primeira entrada do turno, com janela máxima de fechamento de turno de **16 horas (960 min)** para acomodar viradas de meia-noite (`12x36` noturno, turnos noturnos `5x2`/`6x1` e horas extras na madrugada).
- **Batida ímpar (turno incompleto):** nunca inventa saída; calcula apenas pares fechados e marca `status = 'INCOMPLETE_PUNCHES'` + flag `'INCOMPLETE_PUNCHES'`.
- **Trava de sanidade (`EXCESSIVE_PAIR_DURATION`):** se qualquer par contínuo individual ultrapassar `maxSinglePairMinutes` (padrão **840 min / 14h**, configurável em `schedule.config.maxSinglePairMinutes`), emite flag `'EXCESSIVE_PAIR_DURATION'` para alertar o RH sobre possível esquecimento de saída no turno anterior.

### 5.3 Configuração das Escalas (`schedule.ts`)
Estrutura do `WorkSchedule`:
- **`5x2` e `6x1`:**
  - `workDays: number[]` (`0` = Dom .. `6` = Sáb), `entryTime: "HH:MM"`, `exitTime: "HH:MM"`, `dailyExpectedMinutes`, `breakMinutes`.
  - Opcional em `config`: `breakStartTime?: "HH:MM"`, `breakEndTime?: "HH:MM"` (para empresas com almoço em horário fixo), `minIntrajornadaMinutes?: number` (padrão `60`, mínimo `30`), `nightExtensionEnabled?: boolean` (padrão **`true`**).
- **`12x36`:**
  - `anchorDate: "YYYY-MM-DD"` (dias trabalhados quando `diffCalendarDays(shiftDate, anchorDate) % 2 === 0`), `entryTime`, `exitTime`.
  - `breakMode: 'TAKEN' | 'INDEMNIFIED'` (obrigatório em `config`):
    - `'TAKEN'` (intervalo gozado): `expectedMinutes = 660`, `breakMinutes = 60`, aplica validação Art. 71.
    - `'INDEMNIFIED'` (intervalo indenizado previsto em acordo): `expectedMinutes = 720`, `breakMinutes = 0`, **não** dispara `INTRAJORNADA_VIOLATION`.
  - `nightExtensionEnabled?: boolean` (padrão **`false`**, conforme Art. 59-A, parágrafo único, da CLT).
- **`flexible`:**
  - `workDays: number[]`, `dailyExpectedMinutes`, `breakMinutes`, `minIntrajornadaMinutes?: number` (padrão `60`), `nightExtensionEnabled?: boolean` (padrão **`true`**).
- **Trabalho em Folga (`WORK_ON_REST_DAY`):**
  - Se `expectedMinutes === 0` e não há batidas → `status = 'DAY_OFF'`.
  - Se `expectedMinutes === 0` e há ao menos uma batida → emite flag `'WORK_ON_REST_DAY'`; todo o tempo computado entra integralmente em `overtimeMinutes` (sem abatimento por tolerância).
- **Falta Integral:** se `expectedMinutes > 0` e não há batidas → `status = 'ABSENT'`, `deficitMinutes = expectedMinutes`.

### 5.4 Tolerância Art. 58 §1º CLT + Súmula 366 TST (`tolerance.ts`)
- **Escalas fixas (`5x2`, `6x1`, `12x36`) em dia com `expectedMinutes > 0` e batidas completas:**
  - Calcula desvios absolutos em minutos:
    - `entryDelta = |firstEntryMinute - scheduledEntryMinute|`
    - `exitDelta = |lastExitMinute - scheduledExitMinute|`
    - **Intervalo fixo** (`breakStartTime` e `breakEndTime` configurados e pelo menos 2 pares): `breakStartDelta = |pair[0].end - scheduledBreakStart|` e `breakEndDelta = |pair[1].start - scheduledBreakEnd|`; cada uma das 4 marcações deve ser `<= tolerancePerPunchMinutes` (5 min) e a soma dos 4 desvios `<= toleranceDailyMinutes` (10 min).
    - **Intervalo flexível** (sem `breakStartTime`/`breakEndTime`): `breakDelta = |breakTakenMinutes - expectedBreakMinutes|`; exige `entryDelta <= 5`, `exitDelta <= 5`, `breakDelta <= 5` e `entryDelta + exitDelta + breakDelta <= 10` (ou `entryDelta + exitDelta <= 10` quando `expectedBreakMinutes === 0`).
  - Se **todos** os desvios individuais `<= tolerancePerPunchMinutes` **E** a soma dos desvios `<= toleranceDailyMinutes` **E** `|totalComputedMinutes - expectedMinutes| <= toleranceDailyMinutes`: `toleranceApplied = true`, `overtimeMinutes = 0`, `deficitMinutes = 0` (garantindo que variações de relógio dentro dos 5/10 min sejam desprezadas sem jamais engolir acréscimos reais de hora noturna reduzida).
  - Se qualquer limite for ultrapassado (**Súmula 366 TST**): `toleranceApplied = false`, e computa-se a **integralidade** da diferença `totalComputedMinutes - expectedMinutes` (`> 0` → `overtimeMinutes`; `< 0` → `deficitMinutes`).
- **Escala `flexible` em dia com `expectedMinutes > 0` e batidas completas:**
  - Sem tolerância por batida individual; compara `|totalComputedMinutes - expectedMinutes| <= toleranceDailyMinutes` (10 min). Dentro do limite → `toleranceApplied = true`, saldo `0`; fora do limite → computa diferença integral.

### 5.5 Intervalo Intrajornada — Art. 71 CLT (`intrajornada.ts`)
- Mede todos os intervalos reais entre pares consecutivos (`pair[i+1].startMinute - pair[i].endMinute`):
  - `breakTakenMinutes`: soma de todos os intervalos do turno.
  - `maxBreakMinutes`: **maior intervalo contínuo** do turno.
- Mínimo obrigatório com base em `workedClockMinutes` (exceto `12x36` com `breakMode = 'INDEMNIFIED'`, onde `required = 0`):
  - `workedClockMinutes <= 240` (≤ 4h): `0 min`
  - `240 < workedClockMinutes <= 360` (> 4h até 6h): `15 min`
  - `workedClockMinutes > 360` (> 6h): `minIntrajornadaMinutes` (padrão `60 min`, mínimo `30 min` por ACT)
- Validação pelo maior intervalo contínuo:
  - `intrajornadaDeficitMinutes = Math.max(0, requiredBreakMinutes - maxBreakMinutes)`
  - Se `intrajornadaDeficitMinutes > 0`, emite flag `'INTRAJORNADA_VIOLATION'`.

### 5.6 Hora Noturna Reduzida (Art. 73 §1º) + Prorrogação Pós-05h (`night-shift.ts`)
- Janelas noturnas urbanas no fuso da filial relativas ao `shiftDate`: `[0, 300]` (`00:00–05:00` do `shiftDate`) e `[1320, 1740]` (`22:00` do `shiftDate` às `05:00` do dia seguinte).
- `nightClockMinutes`: soma das interseções dos pares efetivamente trabalhados com as janelas noturnas (intervalos intrajornada não são trabalhados e não entram nesta soma).
- **Prorrogação pós-05h (Súmula 60, II, TST):**
  - Aplicada somente quando `nightExtensionEnabled === true`.
  - Condição de cumprimento do núcleo noturno `22:00–05:00`: primeira entrada do turno `<= 1320 + tolerancePerPunchMinutes` (até `22:05` no `shiftDate`) **E** última saída do turno `> 1740` (após `05:00` do dia seguinte) **E** `nightClockMinutes > 0`. O intervalo intrajornada dentro da madrugada **não** quebra o direito à prorrogação, apenas não entra em `eligibleNightClockMinutes`.
  - `nightExtensionMinutes`: soma do tempo efetivamente trabalhado nos pares após `1740` (`05:00` do dia seguinte).
- **Redução Ficta (52m30s → fator 8/7 = 1 + 1/7):**
  - `eligibleNightClockMinutes = nightClockMinutes + nightExtensionMinutes`
  - `nightReductionMinutes = Math.round(eligibleNightClockMinutes / 7)` (arredondamento único no fechamento do dia).
  - `totalComputedMinutes = workedClockMinutes + nightReductionMinutes`.

### 5.7 Contrato de Saída (`DailyCalculationResult`)
```ts
export interface DailyCalculationResult {
  shiftDate: string; // YYYY-MM-DD
  status: 'OK' | 'INCOMPLETE_PUNCHES' | 'ABSENT' | 'DAY_OFF';
  pairs: Array<{
    entryPunchId: string;
    exitPunchId: string;
    entryMinute: number;
    exitMinute: number;
    durationMinutes: number;
  }>;
  unpairedPunchIds: string[];
  workedClockMinutes: number;
  nightClockMinutes: number;
  nightExtensionMinutes: number;
  nightReductionMinutes: number;
  totalComputedMinutes: number;
  expectedMinutes: number;
  overtimeMinutes: number;
  deficitMinutes: number;
  breakTakenMinutes: number;
  maxBreakMinutes: number;
  intrajornadaDeficitMinutes: number;
  toleranceApplied: boolean;
  flags: Array<
    | 'INCOMPLETE_PUNCHES'
    | 'INTRAJORNADA_VIOLATION'
    | 'WORK_ON_REST_DAY'
    | 'EXCESSIVE_PAIR_DURATION'
    | 'GEOFENCE_OUT_OF_RANGE'
    | 'GEOFENCE_NO_LOCATION'
  >;
}
```

---

## 6. Camada Web (Next.js), Fluxos de UI e Segurança Operacional

### 6.1 Autenticação, Multi-Org e Guarda de Rotas
- **`/login`:** login por e-mail e senha via Supabase Auth (`@supabase/ssr`).
- **`/(protected)/layout.tsx`:** verifica sessão autenticada no servidor; redireciona anônimos para `/login`. Carrega as organizações ativas do usuário (`organization_members`). Se o usuário pertencer a mais de uma organização, resolve a organização ativa a partir do cookie `np_active_org_id` (validado contra seus vínculos ativos) e exibe seletor explícito de organização; se pertencer a apenas uma, seleciona automaticamente.
- **`/(protected)/painel/layout.tsx`:** guarda server-side estrito de papel — permite apenas `owner`, `admin`, `hr` e `manager` na organização ativa; redireciona `employee` para `/ponto`.

### 6.2 Fluxo de Batida em `/ponto` e Ciclo de Vida da `idempotency_key`
- **Captura de contexto:** relógio em tempo real no fuso da filial + botão para registrar batida capturando `navigator.geolocation` (`latitude`, `longitude`, `accuracy`).
- **Ciclo de vida rígido da `idempotency_key`:**
  1. Ao iniciar uma tentativa de batida (se ainda não houver chave pendente), gera um `crypto.randomUUID()` e guarda em ref/estado pendente.
  2. Em erro de rede, timeout ou resposta `5xx`, **mantém exatamente o mesmo UUID** para o próximo retry (impedindo NSR duplicado caso o servidor já tenha commitado a primeira requisição).
  3. Somente descarta a chave (preparando uma nova para a próxima batida) após resposta definitiva do servidor: sucesso (`200`/`201`) ou erro definitivo de negócio/autorização (`401`, `403`, `409`, `422`, `429`).
- **Route Handler `POST /api/punches`:**
  - Valida payload com Zod.
  - Usa exclusivamente o cliente Supabase SSR autenticado com o JWT do usuário (**nunca `service_role`**).
  - Chama `supabase.rpc('register_punch', { p_organization_id, p_idempotency_key, ... })`.
  - Mapeia erros estruturados da RPC:
    - `PUNCH_TOO_SOON` → `429`
    - `LOCATION_REQUIRED`, `OUT_OF_GEOFENCE` → chama `supabase.rpc('log_rejected_punch_attempt', ...)` (mesma sessão autenticada) e responde `422` com mensagem clara (incluindo distância/raio quando aplicável).
    - `AMBIGUOUS_EMPLOYMENT` → `409`
    - `EMPLOYEE_INACTIVE` → `403`
    - `UNAUTHORIZED` → `401`
- **Comprovante Mínimo (Portaria 671) em `/ponto`:**
  - Exibido imediatamente após o registro (e reabrível para qualquer batida do dia), com botão **"Imprimir / Salvar PDF"** estilizado com `@media print`.
  - Campos obrigatórios visíveis no comprovante:
    - Razão Social (`company_legal_name`)
    - CNPJ formatado (`XX.XXX.XXX/XXXX-XX`)
    - Nome completo do colaborador (`employee_full_name`)
    - CPF formatado (`XXX.XXX.XXX-XX`)
    - Data e Hora formatadas no fuso horário da filial (`branch_timezone`)
    - NSR (`#000000001`)
    - `integrity_hash` (SHA-256 completo) + badge de status de geofencing.

### 6.3 Painel Mínimo Gerencial (`/painel`)
- Lista batidas recentes da organização ativa (filtrável por data/colaborador).
- Exibe resumo diário apurado pelo `src/domain/clt/calculate-day.ts` (horas trabalhadas, noturnas, extras, déficit e badges visuais para `INTRAJORNADA_VIOLATION`, `WORK_ON_REST_DAY`, `EXCESSIVE_PAIR_DURATION`, `INCOMPLETE_PUNCHES`, `GEOFENCE_OUT_OF_RANGE`).
- Exibe tabela de auditoria de tentativas bloqueadas (`punch_rejected_attempts`) com motivo, distância real vs. efetiva, precisão GPS e horário.

### 6.4 Seed Programático Seguro (`supabase/seed.ts`)
- Executa localmente com a chave `service_role` do Supabase local (apenas no script CLI de seed, nunca no runtime da aplicação web).
- Cria os usuários de teste via `supabase.auth.admin.createUser()` (idempotente: verifica se já existe antes de criar; nunca faz `INSERT` manual em `auth.users`).
- Popula:
  - 1 organização demo (`Neuro Tech Demo`), 1 empresa com CNPJ válido, 2 filiais (`Matriz - STRICT` e `Filial - AUDIT`), escalas `5x2`, `12x36` (gozado) e `flexible`.
  - 1 usuário `hr` (`rh@neuroponto.local`) e 2 usuários `employee` (`joao@neuroponto.local` na Matriz `STRICT`, `maria@neuroponto.local` na Filial `AUDIT`), mais 1 colaborador pré-cadastrado com `user_id = NULL`.

---

## 7. Estratégia de Verificação e Testes

### 7.1 Testes Unitários de Domínio (`tests/domain/`, Vitest, `TZ=UTC`, TDD)
- **Validadores:** CPF e CNPJ válidos, inválidos e sequências repetidas.
- **Hash de integridade:** formato UTC ISO-8601 exato e vetor de teste fixo compatível com o Postgres.
- **Motor CLT (`calculate-day`):**
  1. Escala `5x2` padrão (08:00–17:00, 1h almoço) — jornada exata.
  2. Tolerância Art. 58 §1º dentro do limite (ex.: +4 min entrada, +5 min saída = 9 min total → saldo `0`, `toleranceApplied = true`).
  3. Súmula 366 estourando limite individual (ex.: +6 min na entrada → computa os 6 min integrais).
  4. Súmula 366 estourando limite diário (ex.: +4, +4, +3 = 11 min → computa os 11 min integrais).
  5. Tolerância com intervalo flexível vs. intervalo fixo (`breakStartTime`/`breakEndTime`).
  6. Art. 71 pelo maior intervalo contínuo: duas pausas de 35 min (soma 70 min, `maxBreakMinutes = 35`) em jornada de 8h → dispara `INTRAJORNADA_VIOLATION` com déficit de 25 min.
  7. Hora noturna reduzida `22:00–05:00` (420 min relógio → +60 min fictos = 480 min computados).
  8. Prorrogação pós-05h (Súmula 60 II) em `5x2`: entrada `22:00`, intervalo `01:00–02:00`, saída `07:00` → intervalo não quebra prorrogação, `05:00–07:00` entra em `nightExtensionMinutes`, intervalo não entra em `eligibleNightClockMinutes`.
  9. Escala `12x36` noturna (`19:00–07:00`, virada de meia-noite) com `breakMode = 'TAKEN'` (`expected = 660`, `nightExtensionEnabled = false`) vs. `breakMode = 'INDEMNIFIED'` (`expected = 720`, sem `INTRAJORNADA_VIOLATION`).
  10. Escala `flexible` com tolerância diária de 10 min (dentro e fora do limite).
  11. Trabalho em dia de folga (`expectedMinutes = 0`) → emite `WORK_ON_REST_DAY` e tudo vai para `overtimeMinutes`.
  12. Batida ímpar → `INCOMPLETE_PUNCHES`, sem inventar saída.
  13. Par contínuo > 14h → emite `EXCESSIVE_PAIR_DURATION`.

### 7.2 Testes de Integração contra Supabase Local (`tests/integration/`, Vitest, `TZ=UTC`)
- **Isolamento RLS Multi-Tenant:** cria Org A e Org B; valida que `hr`/`employee` da Org A não enxergam nem alteram nenhum registro da Org B; `employee` só vê as próprias batidas.
- **FKs Compostas Cross-Tenant:** tentativa (mesmo com privilégio administrativo) de criar `employee` apontando para `branch` ou `work_schedule` de outra organização falha no Postgres.
- **Imutabilidade (Portaria 671):** tentativa direta de `INSERT`, `UPDATE`, `DELETE` e `TRUNCATE` em `time_punches` falha com erro `42501`.
- **Concorrência de NSR:** 10 chamadas simultâneas a `register_punch` (colaboradores distintos da mesma empresa) geram NSRs contínuos `1..10` sem buracos; batidas simultâneas em empresa B geram sequência própria `1..N`.
- **Idempotência e Debounce:** retry com mesmo `idempotency_key` devolve o mesmo NSR; segunda batida em < 60s com novo `idempotency_key` falha com `PUNCH_TOO_SOON` sem consumir NSR.
- **Geofencing e GPS Accuracy:**
  - `STRICT` sem GPS → `LOCATION_REQUIRED`, NSR intacto.
  - `STRICT` a 130m com raio 100m e `accuracy_meters = 40` → `effective = 90m <= 100m` → aceita como `INSIDE`, grava `distance_meters = 130`.
  - `STRICT` a 180m com raio 100m e `accuracy_meters = 120` (teto 50m → `effective = 130m > 100m`) → rejeita `OUT_OF_GEOFENCE`, NSR intacto.
  - `AUDIT` fora do raio → grava `OUT_OF_RANGE` + `distance_meters`.
  - `log_rejected_punch_attempt`: registra bloqueio legítimo derivando identidade de `auth.uid()`, ignora tentativas sem violação real e respeita rate limit.
- **Paridade de Hash:** `integrity_hash` retornado pelo Postgres é 100% idêntico ao recalculado por `src/domain/punch/integrity-hash.ts`.
- **Resolução Multi-Org:** usuário vinculado a 2 organizações recebe `AMBIGUOUS_EMPLOYMENT` quando omite `p_organization_id` e registra corretamente quando o informa.

### 7.3 Verificação Estática e Build
- `npm run lint` (incluindo verificação ativa de `no-restricted-imports` em `src/domain/**`)
- `npx tsc --noEmit`
- `npm run build`
