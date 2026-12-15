# Especificação de Design — Neuro Ponto (Fase 2C: AFD/AEJ Portaria 671, Férias Art. 130/134/143 & Sobreaviso Art. 244/66)

**Data:** 2026-12-15  
**Status:** Aprovado  
**Pré-requisitos:** [Fase 1](./2026-12-15-neuro-ponto-fase-1-design.md), [Fase 2A](./2026-12-15-neuro-ponto-fase-2a-design.md) e [Fase 2B](./2026-12-15-neuro-ponto-fase-2b-design.md)

---

## 1. Escopo da Etapa 2C
- **Gestão de Férias (`vacation_requests` — CLT Art. 130, 134 e 143):**
  - Direito proporcional às faltas injustificadas no período aquisitivo (`entitled_days IN (0, 12, 18, 24, 30)`).
  - Abono pecuniário dinâmico `<= floor(entitled_days / 3)` (Art. 143) e sinalização `abono_requires_employer_consent` quando solicitado após `acquisition_end - 15 days` (Art. 143 §1º).
  - Fracionamento Art. 134 §1º: máx. 3 parcelas por período aquisitivo, cada parcela `>= 5` dias (ou saldo integral se `entitled_days < 14`), garantindo ao menos uma parcela `>= 14` dias quando fracionado ou `entitled_days >= 14`.
  - Vedação Art. 134 §3º: proibido iniciar férias no dia ou nos **2 dias anteriores** a DSR ou feriado da organização **ou da filial (`holidays.branch_id`)**.
  - Segregação de funções na revisão (`SELF_APPROVAL_FORBIDDEN` exceto `owner`) e bloqueio físico de `DELETE` (`42501`).
  - Integração no motor CLT: `status: 'VACATION'` com `expectedMinutes = 0`; batida em dia de férias **não** vira hora extra comum e dispara flag crítica `'PUNCH_DURING_VACATION'`.
- **Sobreaviso (`on_call_shifts` — CLT Art. 244 §2º e Art. 66):**
  - Teto físico no Postgres `ends_at - starts_at <= interval '24 hours'` e bloqueio de sobreposição entre escalas `SCHEDULED`.
  - Bloqueio de sobreposição com a jornada normal de expediente da escala (`ON_CALL_OVERLAPS_WORK_SHIFT`).
  - Espera noturna (`22:00–05:00`) gera apenas adicional de 1/3 (sem adicional noturno); minutos efetivamente trabalhados durante acionamento são descontados da espera e apurados como jornada efetiva com hora noturna reduzida (52m30s) quando em janela noturna.
  - Verificação da interjornada mínima de 11h (`660 min`, Art. 66 CLT) em acionamentos, emitindo `'INTERJORNADA_VIOLATION'` e `interjornadaDeficitMinutes`.
- **Exportação Fiscal Portaria MTE nº 671/2021 (`src/domain/fiscal/`, `fiscal_export_logs`):**
  - **AFD (REP-P):** arquivo posicional CRLF (`1` Cabeçalho + CRC-16/XMODEM, `7` Marcações REP-P com NSR 9 dígitos + timestamp ISO-8601 com offset + CPF 12 dígitos + SHA-256, `9` Trailer).
  - **AEJ:** arquivo delimitado por `|` (`01` Cabeçalho, `02` REP-P, `03` Vínculos, `04` Horários, `05` Marcações `O`/`I`/`D`, `07` Ausências/Férias/Banco de Horas, `08` PTRP, `99` Trailer).
  - Auditoria *append-only* em `fiscal_export_logs` gravando `file_sha256`, período, CNPJ e usuário responsável.
