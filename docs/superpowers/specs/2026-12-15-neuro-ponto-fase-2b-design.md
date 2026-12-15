# Especificação de Design — Neuro Ponto (Fase 2B: Fechamento Mensal, Banco de Horas FIFO & Espelho Assinado)

**Data:** 2026-12-15  
**Status:** Aprovado  
**Pré-requisitos:** [Fase 1](./2026-12-15-neuro-ponto-fase-1-design.md) e [Fase 2A](./2026-12-15-neuro-ponto-fase-2a-design.md)

---

## 1. Escopo da Etapa 2B
- **Política de Banco de Horas por Empresa (`companies.time_bank_policy`):** `'NONE' | 'BANK_6M' | 'BANK_12M'` (padrão `'BANK_6M'`, CLT Art. 59 §5º). HE 50% e déficits vão ao ledger FIFO; HE 100% (folgas e feriados) vai sempre direto para folha de pagamento.
- **Calendário de Feriados (`holidays`):** feriados organizacionais ou por filial; em dia de feriado, `expectedMinutes = 0` e trabalho gera `WORK_ON_REST_DAY` + `overtime100Minutes`.
- **Espelho de Ponto Mensal Congelado (`monthly_timesheets`):** snapshot imutável dia-a-dia (`CLOSED` → `SIGNED`), trava de `PERIOD_CLOSED` em `punch_adjustments` e assinatura eletrônica exclusiva do colaborador com conferência de CPF + `signature_hash` SHA-256 UTC fixo.
- **Ledger Contábil *Append-Only* (`time_bank_entries`):** créditos com `expires_at`, débitos FIFO, baixas `EXPIRATION_PAYOUT` para folha e trigger `42501` bloqueando `UPDATE`/`DELETE`/`TRUNCATE`.
- **Domínio Puro (`server-only`, TDD):** `calculateMonth`, `evaluateTimeBankMonth` (FIFO + vencimentos) e `computeTimesheetHash` / `verifyTimesheetSignatureHash`.
- **Telas:** `/espelho` (colaborador: espelhos fechados, saldo/vencimentos FIFO, assinatura eletrônica + impressão PDF) e `/painel/fechamento` (`owner`/`admin`/`hr`: prévia mensal, fechamento atômico, feriados e política de banco por empresa).

---

## 2. Invariantes no Postgres (`20261215000500_holidays_time_bank_and_timesheets.sql`)
1. `companies.time_bank_policy CHECK IN ('NONE', 'BANK_6M', 'BANK_12M')`.
2. `holidays` com RLS (`SELECT` membro da org; `INSERT`/`UPDATE`/`DELETE` apenas `owner`/`admin`/`hr`).
3. `monthly_timesheets`: `UNIQUE (employee_id, reference_month)`, `REVOKE INSERT/UPDATE/DELETE/TRUNCATE`, trigger `42501` bloqueando `DELETE`, bloqueando edição de snapshot/totals/hash após `CLOSED` e bloqueando qualquer `UPDATE` após `SIGNED`.
4. `time_bank_entries`: `REVOKE INSERT/UPDATE/DELETE/TRUNCATE` + trigger `42501` bloqueando `UPDATE`/`DELETE`/`TRUNCATE`.
5. `punch_adjustments`: trigger `BEFORE INSERT OR UPDATE` verificando se `shift_date` pertence a um `monthly_timesheets` fechado para o mesmo `employee_id` → `PERIOD_CLOSED` (`42501`).
6. `close_monthly_timesheet(...)`: valida `owner`/`admin`/`hr`, bloqueia se houver `punch_adjustments` `PENDING` no período (`PENDING_ADJUSTMENTS_EXIST`), grava `monthly_timesheets` (`CLOSED`) e todos os `time_bank_entries` atomicamente.
7. `sign_monthly_timesheet(p_timesheet_id, p_cpf_confirmation, p_ip_address, p_user_agent)`: valida `auth.uid() = employee.user_id`, `status = 'CLOSED'`, conferência exata de CPF (`CPF_MISMATCH`), calcula `signature_hash` SHA-256 em UTC ISO-8601 fixo (`timesheet_hash|signed_by_user_id|signed_at_utc|employee_cpf`) e grava `SIGNED`.
