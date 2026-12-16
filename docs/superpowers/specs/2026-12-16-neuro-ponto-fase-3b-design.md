# Neuro Ponto — Fase 3B Design Spec (Tempo Real + PDFs Oficiais + Mural de Avisos)

**Data:** 2026-12-16
**Status:** Aprovado

## 1. Painel de Status da Equipe em Tempo Real
- **Domínio puro (`src/domain/live/live-status.ts`):** classifica cada colaborador ativo no fuso da filial em `WORKING`, `ON_BREAK`, `FINISHED`, `VACATION`, `DAY_OFF` ou `NOT_STARTED` (com indicador `isLate` quando ultrapassa `entryTime + 10 min`).
- **API (`GET /api/panel/live-status`):** autenticada via sessão + RLS (`owner|admin|hr|manager`), `Cache-Control: no-store`.
- **UI (`/painel`):** cards KPI, filtros por status e filial, auto-refresh a cada 15s (pausado quando `document.visibilityState === 'hidden'`).

## 2. PDFs Oficiais Gerados no Servidor (`pdf-lib`, Portaria MTE nº 671/2021)
- **Domínio `server-only` (`src/domain/pdf/official-pdfs.ts`):** gera PDFs binários determinísticos com sanitização WinAnsi.
  - `GET /api/pdf/punch/[id]` — Comprovante de Registro de Ponto do Trabalhador (Razão Social, CNPJ, Nome, CPF, Data/Hora no fuso da filial, NSR, Origem/Método, Cerca Eletrônica, Hash SHA-256).
  - `GET /api/pdf/timesheet/[id]` — Espelho de Ponto Mensal A4 multipágina (tabela diária completa, totais mensais, saldo do Banco de Horas, Hash SHA-256, assinatura eletrônica por CPF).
- **Segurança:** leitura exclusivamente via RLS do usuário autenticado (zero `service_role`).

## 3. Mural de Avisos com Confirmação de Leitura (Migration `0008`)
- `public.notices`: segmentação por Organização (`company_id IS NULL`), Empresa ou Filial (`branch_id` exige `company_id`), prioridade (`INFO|IMPORTANT|URGENT`), `requires_ack`, `expires_at`.
- `public.notice_acknowledgments`: **append-only** (trigger `42501` bloqueando UPDATE/DELETE/TRUNCATE), `UNIQUE (notice_id, employee_id)`, timestamp, IP e user-agent via RPC `acknowledge_notice`.
- **Telas:** avisos pendentes em `/ponto` + gestão e taxa de leitura em `/painel/avisos`.
