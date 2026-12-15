# Especificação de Design — Neuro Ponto (Fase 2A: Ajustes Imutáveis, Convites e CRUD Administrativo)

**Data:** 2026-12-15  
**Status:** Aprovado  
**Pré-requisito:** [Fase 1 — Fundação Completa](./2026-12-15-neuro-ponto-fase-1-design.md)

---

## 1. Escopo da Etapa 2A
- **Ajustes e Abonos Imutáveis (`punch_adjustments`):** inclusão de marcação esquecida (`INCLUDE_PUNCH`), desconsideração justificada de batida real (`DISREGARD_PUNCH`) e abono/atestado (`EXCUSED_ABSENCE`, integral ou parcial) **sem nunca mutar `time_punches`**, com segregação de funções blindada no Postgres (`SELF_APPROVAL_FORBIDDEN` exceto `owner`).
- **Convite e Ativação sem `service_role` (`employee_invitations`):** RH pré-cadastra colaborador (`user_id NULL`), gera link temporário `/ativar?token=...` (somente SHA-256 salvo no banco) e o colaborador cria/entra na própria conta via Supabase Auth, vinculando-se via RPC com conferência obrigatória de CPF.
- **Motor CLT (`src/domain/clt/`, TDD):** suporte a `adjustments?: ApprovedAdjustment[]` em `calculateDay`, status `'EXCUSED'`, flag `'HAS_ADJUSTMENTS'` e garantia trabalhista de que abono nunca gera hora extra.
- **CRUD Administrativo (`/painel/cadastros`):** gestão de Empresas, Filiais (geofence), Escalas e Colaboradores restrita a `owner`/`admin`/`hr` via RLS + guarda server-side.

---

## 2. Banco de Dados, RLS e RPCs (`20261215000400_adjustments_and_invitations.sql`)

### 2.1 `public.punch_adjustments`
- Colunas: `id`, `organization_id`, `company_id`, `employee_id` (FK composta para `employees(id, company_id, organization_id)`), `adjustment_type` (`INCLUDE_PUNCH | DISREGARD_PUNCH | EXCUSED_ABSENCE`), `shift_date`, `requested_punched_at`, `requested_punch_type`, `target_punch_id -> time_punches(id)`, `excused_minutes`, `absence_category` (`MEDICAL_CERTIFICATE | LEGAL_LEAVE | COMPANY_EXCUSED | OTHER`), `reason` (`>= 10` chars), `status` (`PENDING | APPROVED | REJECTED | CANCELLED`), `requested_by_user_id`, `requested_at`, `reviewed_by_user_id`, `reviewed_at`, `review_note`.
- Invariantes:
  - CHECKs estritos por `adjustment_type` e por transição de revisão (`REJECTED` exige `review_note >= 5` chars).
  - `requested_punched_at` não pode estar no futuro (`<= now() + interval '5 minutes'`).
  - Índice único parcial: `UNIQUE (target_punch_id) WHERE adjustment_type = 'DISREGARD_PUNCH' AND status IN ('PENDING', 'APPROVED')`.
  - `REVOKE INSERT, UPDATE, DELETE, TRUNCATE` para `anon`/`authenticated`.
  - Trigger `BEFORE UPDATE OR DELETE`: `DELETE` sempre proibido (`42501`); registros em estado terminal (`APPROVED`, `REJECTED`, `CANCELLED`) são 100% imutáveis (`42501`).
- RLS `SELECT`: `owner`/`admin`/`hr`/`manager` leem toda a org; `employee` lê apenas as próprias linhas.
- RPCs (`SECURITY DEFINER`, `SET search_path = ''`):
  - `request_punch_adjustment(...)`
  - `review_punch_adjustment(p_adjustment_id, p_decision, p_review_note)` — trava linha com `FOR UPDATE`, valida `PENDING` e bloqueia auto-aprovação (`SELF_APPROVAL_FORBIDDEN`, `42501`) quando `employee.user_id = auth.uid()` e papel != `'owner'`.
  - `cancel_punch_adjustment(p_adjustment_id)` — apenas `requested_by_user_id` enquanto `PENDING`.

### 2.2 `public.employee_invitations`
- Colunas: `id`, `organization_id`, `company_id`, `employee_id`, `token_hash char(64) UNIQUE`, `expires_at`, `created_by_user_id`, `claimed_at`, `claimed_by_user_id`, `revoked_at`, `created_at`.
- `REVOKE INSERT, UPDATE, DELETE, TRUNCATE` para `anon`/`authenticated`; RLS `SELECT` para `owner`/`admin`/`hr`.
- RPCs:
  - `create_employee_invitation(p_employee_id, p_expires_hours = 72)` — exige `owner`/`admin`/`hr`, colaborador ativo sem `user_id`, revoga convites abertos anteriores, gera token via `gen_random_bytes(18)`, grava apenas SHA-256 e devolve o token uma única vez.
  - `claim_employee_invitation(p_token, p_cpf)` — exige `auth.uid()`, valida `sha256(token)`, expiração, não uso, colaborador ativo sem `user_id` e igualdade exata de `p_cpf` com `employee.cpf`; vincula `employees.user_id = auth.uid()`, garante `organization_members` (`ON CONFLICT DO NOTHING`, preservando papel superior se já existir) e marca convite como consumido.

---

## 3. Motor CLT (`src/domain/clt/`)
- `ApprovedAdjustment` aceito opcionalmente em `CalculateDayInput`:
  - `INCLUDE_PUNCH`: adiciona marcação virtual no pareamento cronológico.
  - `DISREGARD_PUNCH`: remove `targetPunchId` do cálculo efetivo e registra em `disregardedPunchIds`.
  - `EXCUSED_ABSENCE`: integral (`excusedMinutes = null`) zera déficit (retornando `status = 'EXCUSED'` sem batidas); parcial (`excusedMinutes > 0`) abate apenas `deficitMinutes`, **nunca gerando hora extra**.
- Emite flag `'HAS_ADJUSTMENTS'` quando qualquer ajuste aprovado atuar no dia.

---

## 4. APIs e Telas
- APIs (100% JWT do usuário): `/api/adjustments`, `/api/adjustments/[id]/review`, `/api/adjustments/[id]/cancel`, `/api/invitations`, `/api/invitations/claim`, `/api/admin/{companies,branches,schedules,employees}`.
- Telas: `/ponto` (solicitações do colaborador), `/ativar` (ativação por convite + CPF), `/painel/ajustes` (fila de aprovação), `/painel/cadastros` (restrita server-side a `owner`/`admin`/`hr`).
