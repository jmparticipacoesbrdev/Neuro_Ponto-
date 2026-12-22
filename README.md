# Neuro Ponto

SaaS Multi-Tenant de Controle de Ponto (**REP-P** em desenvolvimento, com homologação fiscal pendente), construído com **Next.js (App Router + TypeScript)**, **Supabase Local (Postgres + Auth + RLS + RPCs atômicas)** e **Motor de Cálculo CLT puro (`server-only`, TDD com Vitest)**.

## Setup Local

1. Instale as dependências:
   ```bash
   npm install
   ```
2. Suba o Supabase local (portas `54421`/`54422` configuradas em `supabase/config.toml`):
   ```bash
   npm run db:start
   ```
3. Copie `.env.example` para `.env.local` e preencha `NEXT_PUBLIC_SUPABASE_ANON_KEY` e `SUPABASE_SERVICE_ROLE_KEY` com os valores exibidos pelo Supabase local.
4. Execute o seed programático (cria usuários via `auth.admin.createUser()`):
   ```bash
   npm run db:seed
   ```
5. Inicie a aplicação:
   ```bash
   npm run dev
   ```

## App Android e iOS

Projeto Capacitor em [`mobile/`](mobile/README.md), com dependências próprias.

## Testes e Verificação

```bash
npm run typecheck
npm run lint
npm test                 # Testes unitários de domínio (TZ=UTC)
npm run test:integration # Testes de integração contra o Supabase local (RLS, NSR concorrente, 42501, geofencing, hash)
npm run build
npm run test:e2e         # E2E Playwright (recria o banco local, sincroniza a chave HMAC, roda o seed e sobe o app na porta 3100)
```

O `test:e2e` **apaga e recria o banco local** do Neuro Ponto (`supabase db reset --local`, portas 54420–54429) antes de rodar, porque as tabelas append-only não permitem limpeza. O script se recusa a rodar se o `.env.local` não apontar para `127.0.0.1:54421`. Instale o navegador uma vez com `npx playwright install chromium`. Para repetir só os testes sobre o banco atual, use `npm run test:e2e:only` (os fluxos de batida respeitam o debounce de 60s por colaborador, então prefira o comando completo). Relatório: `playwright-report/`.

## Produção com Docker

A imagem é gerada pelo `Dockerfile` em três estágios: `deps`, `build` e `runner`. O estágio final usa `node:24-bookworm-slim` com digest fixo, roda como o usuário `node` (não root) e define `TZ=UTC`. Ele contém só o build standalone, mais `openssl` e `zip` para a assinatura CAdES e o pacote fiscal. Nenhum `.env` entra na imagem. `NEXT_PUBLIC_SUPABASE_URL` e `NEXT_PUBLIC_SUPABASE_ANON_KEY` são build args, porque o Next grava esses valores no bundle do navegador. Por isso cada ambiente tem a própria imagem.

```bash
docker compose -f docker-compose.prod.yml build   # exige NEXT_PUBLIC_* no ambiente
docker compose -f docker-compose.prod.yml up -d
```

O `docker-compose.prod.yml` é uma referência. Ele define sistema de arquivos somente leitura, com `tmpfs` em `/tmp` (emissão fiscal) e em `.next/cache`, `cap_drop: ALL`, `no-new-privileges`, `init`, limites de memória e de processos, e a porta publicada só em `127.0.0.1`, atrás de um proxy TLS. Os certificados ICP-Brasil ficam em `/run/neuro-ponto/fiscal`, somente leitura. O `.env.production` **não pode conter** `SUPABASE_SERVICE_ROLE_KEY`, porque o container se recusa a subir com ela. O `HEALTHCHECK` consulta `/api/health?probe=live`.

### Rate limit persistente

As rotas `/api/totem/kiosk-punch` e `/api/invitations/claim` consultam a RPC `consume_rate_limit` antes de qualquer outra validação. O contador fica no Postgres, no schema privado `np_rate`, e vale entre instâncias e reinícios. A aplicação envia só subjects HMAC (IP, chave do dispositivo e CPF nunca em claro) com uma prova HMAC conferida contra `np_closure.signing_key`. Os limites ficam no banco:

| Bucket | Limite |
|---|---|
| `kiosk_punch:ip` | 120 por minuto |
| `kiosk_punch:device` | 60 por minuto |
| `kiosk_punch:cpf` (dispositivo + CPF) | 10 a cada 15 minutos |
| `invitation_claim:ip` | 10 a cada 15 minutos |
| `invitation_claim:user` | 5 a cada 15 minutos |

Ao estourar o limite, a rota responde `429` com `Retry-After`. A RPC tem prazo de 2 s. Se o banco estiver indisponível ou lento, vale um limitador local por instância com os mesmos limites, e o log registra `rate-limit.unavailable`. Se a falha for de configuração (prova HMAC recusada, função ausente, resposta fora do contrato), o log registra `rate-limit.misconfigured`: os convites respondem `503` e o kiosk segue com o limitador local, para não parar a marcação. O IP de todas as rotas, inclusive o gravado como evidência em ciência de aviso, consentimento LGPD e assinatura do espelho, vem de `X-Forwarded-For`, conforme `TRUSTED_PROXY_COUNT`:

| Valor | Cenário |
|---|---|
| `1` (padrão) | Nginx ou Caddy |
| `2` | Cloudflare + Nginx |
| `0` | Aplicação exposta direto. Os cabeçalhos são ignorados, o limite por IP passa a valer para todos os clientes juntos e o IP das evidências fica vazio |

O limite `kiosk_punch:cpf` (10) fica acima do bloqueio do banco, que dispara após 5 falhas. Assim, o bloqueio atua primeiro e o desbloqueio feito pelo RH vale na hora. Os 10 funcionam como teto contra força bruta.

## Integração contínua (GitHub Actions)

O arquivo `.github/workflows/ci.yml` roda em push para `main`, em pull requests e por disparo manual. As actions são fixadas por SHA e o workflow só tem permissão de leitura do repositório. Nenhum secret do repositório é usado.

| Job | Etapas |
|---|---|
| `quality` | `typecheck`, `lint`, `npm test` (`TZ=UTC`) e `build` |
| `docker-build` | Monta a imagem sem publicar, com cache de camadas do GitHub Actions. Confere que o Node major do `Dockerfile` é o mesmo do CI e que a imagem roda sem root, tem `openssl` e `zip` e não contém `.env` |
| `integration-e2e` | Sobe um Supabase descartável no runner (portas 54420–54429) e gera o `.env.local` do job com `scripts/ci-env.mjs`. Em seguida verifica divergências entre o banco e as migrations (`scripts/ci-schema-drift.mjs`) e entre os tipos gerados e `database.types.ts`, e roda `test:integration` e `test:e2e` |

O Dependabot (`.github/dependabot.yml`) abre PRs toda segunda-feira às 6h no horário de Brasília. As atualizações menores e de correção ficam num PR por ecossistema (npm e GitHub Actions), e as atualizações de versão principal chegam em PRs separados para revisão. O CI roda em cada PR, e o merge continua manual.

Quando o E2E falha, o relatório do Playwright fica disponível como artifact `playwright-report` por 7 dias, na aba Actions. Se a verificação dos tipos falhar, rode `npm run db:types` e faça o commit do arquivo. No dia 1 de cada mês, antes das 16h no horário de Brasília, o E2E de fechamento falha por regra do banco: a competência anterior ainda está aberta.

## Observabilidade, health check e auditoria

O ambiente é validado ao subir o servidor (`src/instrumentation.ts` e `src/infrastructure/config/env.ts`). Os erros citam apenas o nome da variável. Em produção, uma configuração inválida encerra o processo. O mesmo acontece se `SUPABASE_SERVICE_ROLE_KEY` estiver presente, porque a chave fica restrita a seeds, testes e scripts de operação. Por isso o `npm start` local com o `.env.local` completo não sobe. Use `SUPABASE_SERVICE_ROLE_KEY= npm start`, como o E2E faz. O `npm run dev` apenas avisa.

- Logs: uma linha JSON por evento (`ts`, `level`, `msg`, `requestId`), com nível definido por `LOG_LEVEL`. O logger mascara CPF, PIN, senhas, tokens, chaves, cookies, provas e JWT antes de escrever.
- `x-request-id`: o middleware aceita um id seguro recebido ou gera um UUID e devolve o valor na resposta. O cliente Supabase do servidor repassa o id ao PostgREST, e as triggers gravam o mesmo id na auditoria.
- `GET /api/health`: verifica o ambiente e o banco (`health_ping` com a chave anônima, limite de 2 s) e responde 200 ou 503. `GET /api/health?probe=live` só confirma que o processo responde. Nenhuma das rotas expõe segredos.
- Auditoria: a tabela `public.security_audit_events` aceita só inclusões. As triggers retornam o código `42501` para alteração ou exclusão, inclusive com `service_role`. Ela registra totens, PIN do kiosk, desbloqueios, fechamento e assinatura de espelho, exportações fiscal e de folha, mudança da política de banco de horas, consentimento LGPD, papéis de membros e rotação de chaves (`KEY_ROTATED`). Os eventos são gravados por triggers nas tabelas de origem, o que impede que uma rota os omita. A exportação de folha usa a RPC `log_payroll_export` e não entrega o arquivo se o registro falhar. A consulta fica em `/painel/auditoria` (proprietário, administrador e RH). Os eventos não guardam CPF, PIN nem hashes de prova.

## Backup e rotação de chaves

Procedimentos de produção (backup, janela de manutenção, guarda legal de 5 anos, LGPD no desligamento, certificados A1 e INPI) estão em [docs/operacao-producao.md](docs/operacao-producao.md). Os scripts usam conexão Postgres direta e não fazem parte da imagem.

```bash
scripts/ops/backup-verify.sh                       # local: dump + SHA-256 + restauração verificada em banco temporário
DB_URL=... node scripts/ops/rotate-keys.mjs biometric --old-key-file F --new-key-file F [--apply]
DB_URL=... node scripts/ops/rotate-keys.mjs closure --out-file F [--apply]
DB_URL=... node scripts/ops/access-ledger.mjs snapshot --dir D --key-file F   # retrato assinado dos acessos (cron)
DB_URL=... node scripts/ops/restore-reconcile.mjs --ledger-dir D --key-file F --dump F [--dry-run]
```

Sem `--apply`, a rotação roda em dry-run. Os backups locais vão para `./backups/` (ignorado pelo git).

Restauração (A10-02): um banco restaurado nasce em **quarentena**, e a API responde 503 `RESTORE_QUARANTINE` até `restore-reconcile` aplicar o último retrato do registro de acessos. Isso evita que desligamentos, bloqueios, revogações e trocas de PIN ou senha feitos depois do backup sejam desfeitos. Banco novo e vazio é liberado com `restore-reconcile --initial-release`, que `npm run db:reset`, o E2E e o CI já executam.

### Smoke test de produção

`npm run smoke` confere um build standalone, um container ou um deploy real em 11 verificações: health, cabeçalhos, redirecionamentos sem sessão, `/ponto`, PDF oficial, `/totem`, painel do RH, exportação de folha, isolamento de papéis, origem das gravações e cache privado, e ausência de segredos nas respostas. Ele usa contas de smoke dedicadas e não usa `service_role`. Veja a configuração e as travas em [docs/operacao-producao.md](docs/operacao-producao.md#6-smoke-test-de-produção).

## Estado da Fase 4 (Go-Live)

| Etapa | Entrega |
|---|---|
| 4A | Relatórios gerenciais e exportação de folha CSV/XLSX auditada |
| 4B | Logs JSON mascarados, `x-request-id`, `/api/health` e trilha de auditoria append-only |
| 4C | CI no GitHub Actions (qualidade, integração/E2E, drift, Docker) e Dependabot |
| 4D | Docker standalone não-root e read-only, hardening de cabeçalhos e rate limit persistente |
| 4E | Backup verificado, rotação de chaves e runbook de operação |
| 4F | Smoke test de produção e checklist de compliance atualizado |

O checklist de compliance e as pendências antes do primeiro cliente estão em [blueprint_e_curadoria_de_skills_saas_de_ponto.md](blueprint_e_curadoria_de_skills_saas_de_ponto.md#4-checklist-de-compliance-portaria-6712021--lgpd).

## Fechamento mensal verificado

Use Node 24 para a aplicação e os testes do Supabase. Em uma instalação local existente, aplique as migrations com `npx supabase migration up --local`. Após a primeira instalação ou uma recriação do banco, rode `node supabase/configure-closure-key.mjs` com acesso ao Docker e reinicie o Next.js. O script sincroniza a chave local com `.env.local`. Em outros ambientes, provisione o valor hexadecimal de 32 bytes da tabela privada `np_closure.signing_key` pelo gerenciador de segredos do servidor, como `CLOSURE_HMAC_KEY`. Nunca use o prefixo público do Next.js para essa chave.

A prévia fica disponível até as 16h locais do primeiro dia seguinte à competência, cobrindo a janela de pareamento de 16 horas. O cálculo usa o JWT do gestor e o motor TypeScript. A prova HMAC vincula usuário e hash ao conteúdo calculado pelo servidor. O PostgreSQL confere o hash, a revisão dos dados, os dias, os totais e os lançamentos antes da gravação atômica. Em caso de conflito, atualize a prévia. O sobreaviso é dividido nos limites locais do mês. O equivalente de espera fica separado das horas extras e do saldo FIFO. A prova interna não substitui a assinatura do colaborador nem uma assinatura fiscal.

Os testes de integração criam usuários e dados. Use um Supabase descartável com as chaves da mesma instância, inclusive a chave de fechamento.

## Relatórios e exportação de folha

A tela `/painel/relatorios` e a rota `GET /api/payroll/export?companyId=&month=YYYY-MM&branchId=&format=csv|xlsx` ficam restritas a proprietário, administrador e RH, com leitura pela sessão do usuário (RLS). As verbas vêm somente dos espelhos fechados (`totals_json` e `snapshot_json` congelados). Nada é recalculado. Os espelhos ainda não fechados ficam fora do arquivo e são listados na tela, na aba Resumo do XLSX e no cabeçalho `X-Payroll-Open-Timesheets`.

| Código | Verba |
|---|---|
| `HE50` e `HE100` | Horas extras pagas na folha. Com banco de horas, `HE50` exclui o vencido, que sai em `BH_EXP` para não ser pago em dobro |
| `ADN` e `RHN` | Horas noturnas com a prorrogação e a redução da hora noturna |
| `FALTA` | Faltas e atrasos descontados na folha, após a compensação no banco |
| `BH_CRED`, `BH_DEB`, `BH_SALDO` e `BH_EXP` | Movimentos e saldo final do banco de horas |
| `SOBREAV` e `ACION` | Sobreaviso equivalente (1/3) e horas acionadas |
| `ABONO_MIN`, `FERIAS_DIAS` e `ABONO_PEC_DIAS` | Ausências abonadas, dias de férias e abono pecuniário das férias iniciadas na competência. O abono vem congelado no espelho fechado |

O CSV usa UTF-8 com BOM, `;`, CRLF e horas centesimais com vírgula, e neutraliza fórmulas nos campos de texto. O XLSX traz as mesmas linhas na aba Folha e indicadores e totais na aba Resumo.

**Arredondamento.** Cada rubrica de horas de cada colaborador é convertida de minutos para centésimos de hora **uma única vez**: a meia unidade sobe, com sinal simétrico (−1 min vira −0,02). O CSV e a aba Folha trazem exatamente esse valor. O total em horas do Resumo é a soma dos valores arredondados das linhas, e portanto bate com a soma do CSV. Ao lado, a coluna "Total (min)" traz o total exato em minutos, para conciliar com a apuração. A diferença entre os dois totais é de no máximo 0,005 h por linha. Os indicadores gerenciais do Resumo (horas extras geradas) vêm dos minutos brutos e são arredondados uma vez no total, porque não são lançamento de folha.

O filtro de filial usa a filial gravada no espelho fechado; espelhos anteriores a esse campo usam a filial atual do colaborador. Os valores em reais e o mapeamento para as rubricas do software de folha ficam fora do sistema.

## Permissões por organização

A migration `20261216000400_tenant_permissions.sql` mantém as decisões de acesso no PostgreSQL. As APIs de escrita também conferem a organização ativa da sessão. Convites são resgatados antes da seleção da organização.

| Papel | Gestão de membros |
|---|---|
| Proprietário | Pode cadastrar membros e promover terceiros, inclusive a administrador ou proprietário. Não altera proprietários existentes pela edição comum. |
| Administrador | Pode gerenciar RH, gestores e funcionários. Não pode editar a própria participação, outros administradores ou proprietários. |
| RH e gestor | Podem consultar membros. Apenas RH, administrador e proprietário podem emitir convites de funcionário. |
| Funcionário | Consulta a própria participação enquanto houver vínculo ativo. |

O cadastro de funcionário começa sem conta vinculada. A ativação exige convite válido e CPF. A edição comum preserva CPF, conta e organização. Um convite não reativa uma participação suspensa. A suspensão da participação bloqueia o acesso à organização em novas operações mesmo com sessão aberta.

Os papéis de gestão são independentes do contrato de trabalho. Para remover todo o acesso de um gestor desligado, suspenda também sua participação em `organization_members`. O fim de uma participação não revoga as de outras organizações. Para conceder acesso de proprietário, confirme o destinatário antes da promoção. A remoção ou transferência de proprietários exige um processo separado da edição comum.


## Emissão fiscal

O [guia de configuração e validação fiscal](docs/emissao-fiscal.md) descreve as versões dos leiautes, a habilitação do estabelecimento, o cadastro do INPI, a assinatura e a revisão de períodos anteriores. O painel bloqueia a emissão oficial sem a configuração verificada. O ambiente de teste usa certificados descartáveis.
