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

## Integração contínua (GitHub Actions)

O arquivo `.github/workflows/ci.yml` roda em push para `main`, em pull requests e por disparo manual. As actions são fixadas por SHA e o workflow só tem permissão de leitura do repositório. Nenhum secret do repositório é usado.

| Job | Etapas |
|---|---|
| `quality` | `typecheck`, `lint`, `npm test` (`TZ=UTC`) e `build` |
| `integration-e2e` | Sobe um Supabase descartável no runner (portas 54420–54429) e gera o `.env.local` do job com `scripts/ci-env.mjs`. Em seguida verifica divergências entre o banco e as migrations (`scripts/ci-schema-drift.mjs`) e entre os tipos gerados e `database.types.ts`, e roda `test:integration` e `test:e2e` |

O Dependabot (`.github/dependabot.yml`) abre PRs toda segunda-feira às 6h no horário de Brasília. As atualizações menores e de correção ficam num PR por ecossistema (npm e GitHub Actions), e as atualizações de versão principal chegam em PRs separados para revisão. O CI roda em cada PR, e o merge continua manual.

Quando o E2E falha, o relatório do Playwright fica disponível como artifact `playwright-report` por 7 dias, na aba Actions. Se a verificação dos tipos falhar, rode `npm run db:types` e faça o commit do arquivo. No dia 1 de cada mês, antes das 16h no horário de Brasília, o E2E de fechamento falha por regra do banco: a competência anterior ainda está aberta.

## Observabilidade, health check e auditoria

O ambiente é validado ao subir o servidor (`src/instrumentation.ts` e `src/infrastructure/config/env.ts`). Os erros citam apenas o nome da variável. Em produção, uma configuração inválida encerra o processo. O mesmo acontece se `SUPABASE_SERVICE_ROLE_KEY` estiver presente, porque a chave fica restrita a seeds, testes e scripts de operação. Por isso o `npm start` local com o `.env.local` completo não sobe. Use `SUPABASE_SERVICE_ROLE_KEY= npm start`, como o E2E faz. O `npm run dev` apenas avisa.

- Logs: uma linha JSON por evento (`ts`, `level`, `msg`, `requestId`), com nível definido por `LOG_LEVEL`. O logger mascara CPF, PIN, senhas, tokens, chaves, cookies, provas e JWT antes de escrever.
- `x-request-id`: o middleware aceita um id seguro recebido ou gera um UUID e devolve o valor na resposta. O cliente Supabase do servidor repassa o id ao PostgREST, e as triggers gravam o mesmo id na auditoria.
- `GET /api/health`: verifica o ambiente e o banco (`health_ping` com a chave anônima, limite de 2 s) e responde 200 ou 503. `GET /api/health?probe=live` só confirma que o processo responde. Nenhuma das rotas expõe segredos.
- Auditoria: a tabela `public.security_audit_events` aceita só inclusões. As triggers retornam o código `42501` para alteração ou exclusão, inclusive com `service_role`. Ela registra totens, PIN do kiosk, desbloqueios, fechamento e assinatura de espelho, exportações fiscal e de folha, mudança da política de banco de horas, consentimento LGPD e papéis de membros. Os eventos são gravados por triggers nas tabelas de origem, o que impede que uma rota os omita. A exportação de folha usa a RPC `log_payroll_export` e não entrega o arquivo se o registro falhar. A consulta fica em `/painel/auditoria` (proprietário, administrador e RH). Os eventos não guardam CPF, PIN nem hashes de prova.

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
| `ABONO_MIN`, `FERIAS_DIAS` e `ABONO_PEC_DIAS` | Ausências abonadas, dias de férias e abono pecuniário das férias iniciadas na competência |

O CSV usa UTF-8 com BOM, `;`, CRLF e horas centesimais com vírgula, e neutraliza fórmulas nos campos de texto. O XLSX traz horas decimais exatas na aba Folha e indicadores e totais na aba Resumo. O filtro de filial usa a filial atual do colaborador, e o arquivo mostra a filial gravada no espelho. Os valores em reais e o mapeamento para as rubricas do software de folha ficam fora do sistema.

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
