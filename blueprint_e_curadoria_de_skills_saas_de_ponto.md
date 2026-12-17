# Blueprint & Curadoria de Skills — SaaS de Controle de Ponto (REP-P)

Este documento reúne o plano estrutural do projeto de **Controle de Ponto Multi-Tenant (SaaS)** em conformidade com a **Portaria MTE nº 671/2021**, junto com a curadoria de **Agent Skills** (compatíveis com Claude Code, Cursor, Codex e Gemini CLI) para acelerar cada etapa do desenvolvimento com qualidade de produção.

---

## 1. Visão Geral do Produto

* **Modelo:** Uso interno inicial + evolução para SaaS Multi-Tenant (Múltiplos CNPJs por organização).
* **Canais de Registro:** Web, App Mobile (com suporte offline-first) e Modo Totem (QR Code dinâmico TOTP + Reconhecimento Facial).
* **Módulos Core:**
  * Registro de ponto imutável (*append-only*) com **NSR** atômico por CNPJ.
  * Geolocalização e Cerca Eletrônica (*Geofencing*).
  * Motor de Cálculo de Jornada (escalas 5x2, 6x1, 12x36, flexíveis, tolerância de 5/10 min, hora noturna reduzida).
  * Banco de Horas (ledger contábil com controle de vencimento) e Sobreaviso.
  * Gestão de Férias (períodos aquisitivos/concessivos e solicitações).
  * Espelho de Ponto Mensal com **Assinatura Eletrônica** + Exportação fiscal (**AFD** e **AEJ**).
  * Relatórios Gerenciais, Status em Tempo Real e Engajamento (mural de avisos).

---

## 2. Curadoria de Agent Skills por Etapa do Projeto

Abaixo estão as skills recomendadas para instalar no seu agente de código. A maioria pode ser instalada diretamente pelo ecossistema `npx skills@latest add <repo>`.

### Fase 1: Planejamento, Descoberta e Especificação
Antes de escrever código, use skills de questionamento estratégico para eliminar premissas ocultas nas regras trabalhistas e de SaaS.

| Skill / Repositório | O que faz | Quando usar neste projeto |
| :--- | :--- | :--- |
| **`grill-me`** (`mattpocock/skills`) | Faz uma entrevista intensa em rodadas para testar sua ideia até fechar cada ramificação de decisão. | Para validar regras de negócio complexas: fechamento de banco de horas, virada de turno 12x36, fluxo de sobreaviso e precificação SaaS. |
| **`grill-with-docs`** (`mattpocock/skills`) | Mesma lógica do `grill-me`, mas lê seu repositório e registra decisões em `GLOSSARY.md` e ADRs. | Assim que o repositório existir, para manter o glossário trabalhista (NSR, AFD, AEJ, REP-P) sincronizado com o código. |
| **`to-spec`** (`mattpocock/skills`) | Transforma a conversa do `grill-me` em uma especificação técnica pronta para implementação. | Para gerar o PRD/Spec de cada módulo (ex: Módulo de Férias, Motor de Cálculo). |
| **`obra/superpowers`** (`brainstorming`, `writing-plans`) | Conjunto de skills de engenharia disciplinada (planejamento em etapas, TDD e debugging sistemático). | Para quebrar o desenvolvimento em sprints pequenas e garantir testes automatizados no motor de cálculo de horas. |

**Instalação rápida:**
```bash
npx skills@latest add mattpocock/skills
npx skills@latest add obra/superpowers
```

---

### Fase 2: Banco de Dados, Postgres e RLS (Multi-Tenant)
A fundação do seu SaaS depende de isolamento rigoroso entre tenants e performance em tabelas de alto volume (`time_punches`).

| Skill / Repositório | O que faz | Quando usar neste projeto |
| :--- | :--- | :--- |
| **`supabase-postgres-best-practices`** (`supabase/agent-skills`) | Guia oficial da Supabase com regras priorizadas para índices, **Security & RLS**, schema design, locks e concorrência. | Essencial para revisar todas as migrations, políticas de RLS por `organization_id`, índices compostos e o lock atômico do contador de NSR. |
| **`neondatabase/neon-postgres`** | Boas práticas de Postgres Serverless, branching de banco para previews e otimização de egress. | Caso opte por hospedar o Postgres no Neon em vez da Supabase. |

**Instalação rápida:**
```bash
npx skills@latest add supabase/agent-skills
```

---

### Fase 3: Backend, Autenticação e Integrações
Foco em APIs seguras, autenticação multi-organização, geração de PDFs (comprovantes e espelhos) e cobrança SaaS.

| Skill / Repositório | O que faz | Quando usar neste projeto |
| :--- | :--- | :--- |
| **`better-auth`** (`better-auth/organization`, `twoFactor`) | Boas práticas oficiais de autenticação, gestão de organizações/papéis (`owner`, `admin`, `hr`, `manager`, `employee`) e 2FA. | Para estruturar o controle de acesso multi-tenant e a confirmação em duas etapas na assinatura eletrônica do espelho de ponto. |
| **`anthropics/pdf`** (`anthropics/skills`) | Geração, extração e manipulação estruturada de documentos PDF. | Para gerar o comprovante de batida de ponto, o espelho mensal para assinatura e relatórios gerenciais exportáveis. |
| **`stripe/stripe-best-practices`** | Padrões oficiais de integração com Stripe (assinaturas, webhooks idempotentes, cobrança por assento/colaborador ativo). | Quando abrir o produto como SaaS para outros clientes (cobrança por colaborador ativo ou por CNPJ). |

**Instalação rápida:**
```bash
npx skills@latest add anthropics/skills
npx skills@latest add stripe/agent-skills
```

---

### Fase 4: Frontend Web, UX e Testes E2E
Interfaces de RH precisam lidar com tabelas densas (espelho de ponto, calendário de escalas) sem perder clareza, enquanto a tela de batida precisa ser instantânea no celular.

| Skill / Repositório | O que faz | Quando usar neste projeto |
| :--- | :--- | :--- |
| **`anthropics/frontend-design`** (`anthropics/skills`) | Eleva a qualidade visual e de UI/UX, evitando interfaces genéricas. | Para criar o dashboard de status em tempo real, o cartão de ponto mensal e a interface mobile/totem de batida. |
| **`anthropics/webapp-testing`** (`anthropics/skills`) | Testes automatizados ponta a ponta (E2E) usando Playwright. | Para testar fluxos críticos: bater ponto, solicitar ajuste, gestor aprovar ajuste, assinar espelho de ponto e validar bloqueios de permissão. |

---

### Fase 5: Segurança, Code Review e Qualidade
Um sistema de ponto lida com **dados sensíveis (LGPD — biometria facial e geolocalização)** e **passivo trabalhista**.

| Skill / Repositório | O que faz | Quando usar neste projeto |
| :--- | :--- | :--- |
| **`adversarial-reviewer`** (`alirezarezvani/claude-skills`) | Faz revisão hostil de diffs e PRs assumindo personas críticas para encontrar falhas de segurança e pontos cegos. | Antes de dar merge em qualquer PR que toque em RLS, cálculo de horas, validação de QR Code TOTP, geofencing ou armazenamento de biometria. |
| **`grill-me` (Codebase)** (`joshuawheelock/grill-me`) | Faz perguntas sobre o código já escrito para garantir que você realmente entende a implementação mantida pelos agentes. | Periodicamente, para evitar "dívida cognitiva" no motor de cálculo trabalhista e nas regras de segurança. |

> **Catálogo Geral:** Se quiser explorar skills adicionais (como React Native/Expo para o app mobile), consulte o repositório curado `VoltAgent/awesome-agent-skills`.

---

## 3. Fluxo de Trabalho Recomendado (Ordem de Execução)

1. **Rodada de `/grill-me` (Negócio):** Validar regras de tolerância, banco de horas, sobreaviso e o que entra no MVP (Fase 1) vs. Fase 2.
2. **Gerar Spec (`/to-spec`):** Congelar o escopo da Fase 1 em um documento de especificação.
3. **Banco de Dados + RLS:** Aplicar as migrations com a skill `supabase-postgres-best-practices` ativa, criando:
   * Tabelas multi-tenant (`organizations`, `companies`, `branches`, `employees`).
   * Tabela imutável `time_punches` com trigger bloqueando `UPDATE`/`DELETE`.
   * Função RPC atômica `register_punch` para geração do NSR por CNPJ e cálculo de Haversine (cerca eletrônica).
4. **Motor de Cálculo (TDD):** Usar `obra/superpowers` para escrever testes unitários primeiro para cada regra CLT (tolerância 5/10 min, hora noturna reduzida, virada de meia-noite).
5. **Frontend + App/PWA:** Construir a tela de batida (Geo + Foto/QR) e o painel gerencial com `frontend-design`.
6. **Auditoria de Segurança:** Rodar `adversarial-reviewer` nos PRs de autenticação, RLS, biometria (LGPD) e endpoints de batida.

---

## 4. Checklist de Compliance (Portaria 671/2021 + LGPD)

- [x] **Imutabilidade:** Trigger no banco impedindo `UPDATE` e `DELETE` em `time_punches`. Ver `20261215000300_time_punches_nsr_and_rpcs.sql`; o mesmo padrão append-only (`REVOKE` + triggers `42501`) cobre ajustes, espelhos, registros fiscais, consentimentos e auditoria.
- [x] **NSR Contínuo:** Contador isolado por `company_id` sem buracos na sequência (`company_nsr_counters`, compartilhado com os eventos cadastrais fiscais).
- [x] **Timestamp Confiável:** A hora do servidor é a fonte da verdade. `client_recorded_at` guarda a hora do aparelho nas batidas reenviadas, o que permite auditar o delta.
- [x] **Geofencing no Backend:** Raio validado no servidor (`haversine_distance_meters` na RPC de batida, modos STRICT/AUDIT por filial ou colaborador).
- [x] **QR Code Dinâmico:** TOTP de 15 ou 30 s nos totens, com proteção contra replay (`20261216000700` e `20261216001100`).
- [x] **LGPD Biometria:** Termo versionado com data, IP e user agent. Somente o embedding é guardado, cifrado em AES-256-GCM, e é apagado na revogação (`20261216000700`).
- [x] **Assinatura & Exportação:** Hash SHA-256 no espelho mensal e AFD 004 / AEJ 002 com assinatura CAdES destacada (ICP-Brasil A1). **Pendência operacional:** homologar o par TXT/P7S com certificado real e concluir o registro no INPI ([docs/emissao-fiscal.md](docs/emissao-fiscal.md)).

### Go-Live (Fase 4)

- [x] **Relatórios e folha:** KPIs gerenciais e exportação CSV/XLSX auditada (`/painel/relatorios`).
- [x] **Observabilidade:** Logs JSON mascarados com `x-request-id`, `/api/health` (readiness e liveness) e validação do ambiente na subida.
- [x] **Trilha de auditoria:** `security_audit_events` append-only, gravada por triggers, com consulta em `/painel/auditoria`.
- [x] **CI:** GitHub Actions (qualidade, integração/E2E com Supabase efêmero, drift de schema e tipos, build Docker) e Dependabot.
- [x] **Produção:** Imagem Docker standalone não-root e read-only, cabeçalhos de segurança endurecidos e rate limit persistente no Postgres.
- [x] **Backup e chaves:** Backup verificado por restauração, rotação transacional das chaves e runbook ([docs/operacao-producao.md](docs/operacao-producao.md)).
- [x] **Smoke de produção:** `npm run smoke`, com contas dedicadas, contra o standalone, o container ou o deploy.
- [ ] **Antes do primeiro cliente:** criar as contas de smoke na organização dedicada, configurar o backup diário com cópia externa, definir o cofre de chaves e homologar a emissão fiscal.
