# Auditoria final — Fase 3C (16/12/2026)

Escopo: banco (`supabase-postgres-best-practices`), segurança de aplicação (RLS, `REVOKE`, HMAC, zero `service_role`, validação de entrada) e Next.js/React (`vercel-react-best-practices`), com a suíte E2E Playwright como evidência de comportamento real no browser.

## Resultado

| Gravidade | Corrigidos | Aceitos / recomendações |
|---|---|---|
| Alta | 2 | 0 |
| Média | 2 | 0 |
| Baixa | 9 | 3 |

Verificação final: `typecheck` e `lint` sem erros · `npm test` 91/91 · `npm run build` ok · `test:integration` 27/27 · `test:e2e` 53/53.

## Achados corrigidos

### C1 · Alta · PDF do comprovante de batida retornava 404 para todos
`GET /api/pdf/punch/[id]` fazia o join `time_punches → companies`, mas `time_punches` só tem FK composta para `branches` e `employees`. O PostgREST respondia *"Could not find a relationship"* e a rota devolvia "Comprovante não encontrado" a qualquer usuário. A falha passou na 3B porque só o gerador do PDF (domínio) tinha teste.
**Correção:** a empresa passa a ser lida pela FK da filial (`branches → companies`).
**Teste:** `e2e/02-punch-pdf.spec.ts` (download + `%PDF-` + nome com NSR).

### C2 · Alta · Força bruta de PIN (e de biometria) no kiosk
O kiosk aceitava tentativas ilimitadas de CPF + PIN de 6 dígitos (10⁶ combinações), sem conta nem sessão. Também não havia limite para tentativas de biometria nem para varredura de CPFs.
**Correção:** migration `20261216000900`:
- tabela privada `kiosk_credential_lockouts` (RLS forçada, `REVOKE ALL`);
- RPC `register_kiosk_credential_failure` com prova HMAC `totem-fail-v1|device|cpf`;
- bloqueio de 15 min após **5 falhas em 15 min por colaborador** ou **20 por dispositivo** (pega a varredura de CPFs);
- `resolve_kiosk_employee_credentials` recusa com `KIOSK_LOCKED` enquanto houver bloqueio.

O estado fica no Postgres, então vale para todas as instâncias. A API responde `429`.
**Testes:** domínio (prova HMAC = fórmula SQL), integração (`fase-3a-totem-lgpd`: prova obrigatória, tabela ilegível, bloqueio por colaborador e por dispositivo) e E2E (`03-totem`: 4×401 → 429).

### C3 · Média · Sem cabeçalhos de segurança
Não havia proteção contra clickjacking do botão de batida, do `/totem` e do painel. JSON com dados pessoais não tinha `Cache-Control` explícito e o `X-Powered-By` era exposto.
**Correção:** `next.config.ts` com:
- `CSP frame-ancestors 'none'`, `base-uri`, `form-action` e `object-src`;
- `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy` e HSTS;
- `Permissions-Policy` com geolocalização e câmera só na própria origem;
- `Cache-Control: private, no-store` em `/api/*`;
- `poweredByHeader: false`.

**Teste:** `e2e/01-auth.spec.ts`.

### C4 · Média · `getSessionContext` sem deduplicação por request
Layouts aninhados e páginas chamavam `getSessionContext` até 4 vezes por render, por exemplo em `/painel/totens`. Cada chamada fazia uma ida ao GoTrue (`auth.getUser`) e uma consulta de vínculos.
**Correção:** `React.cache` (regra `server-cache-react`).

### C5 · Baixa · Polling do painel ao vivo
Requisições podiam se sobrepor, e uma resposta antiga podia sobrescrever uma nova. Ao voltar para a aba, o painel esperava até 15 s para atualizar.
**Correção:** `AbortController` cancela a requisição anterior, a atualização é imediata no `visibilitychange` e a limpeza acontece no unmount.
**Teste:** `03-totem` (o painel atualiza sem reload após a batida no kiosk).

### C6 · Baixa · Privilégio excedente
Os privilégios padrão do Supabase davam `EXECUTE` ao `anon` em `resolve_totem_by_id_for_server`, que serve só ao fluxo QR com sessão. A função é protegida por HMAC, mas o acesso foi revogado por menor privilégio.

### C7 · Baixa · FKs sem índice em joins
Criados índices para:
- `time_bank_entries.timesheet_id`
- `employee_invitations.employee_id`
- `holidays.branch_id`
- `totem_devices.branch_id`
- `rep_fiscal_records.employee_id`
- `fiscal_export_logs.company_id`
- `time_punches.branch_id`

### C8 · Baixa · Bloqueio do kiosk sem desbloqueio pelo RH (antes R2)
Um bloqueio legítimo ou provocado (alguém que sabe o CPF de um colega) só expirava após 15 min.
**Correção:** migration `20261216001000`:
- RPCs `list_kiosk_lockouts` e `release_kiosk_lockout`, restritas a owner/admin/hr da própria organização;
- trilha append-only `kiosk_unlock_events` com quem liberou, quando, quantas falhas havia e o motivo obrigatório. `UPDATE`/`DELETE`/`TRUNCATE` são bloqueados por trigger, inclusive para o `service_role`;
- seção "Bloqueios Ativos do Kiosk" em `/painel/totens`;
- alerta no `/painel` com link direto para essa seção.

**Testes:** integração (colaborador recebe 42501; organização errada falha; liberar o colaborador não libera o dispositivo; a trilha é imutável) e E2E (`03-totem`: alerta → desbloqueio com motivo → o kiosk volta a responder 401).

### C9 · Baixa · Acessibilidade dos formulários (antes R5)
Havia 66 campos sem nome acessível em 13 telas: rótulos sem `htmlFor` ou campos só com placeholder.
**Correção:**
- rótulos visíveis associados por `htmlFor`/`id` (kiosk, LGPD, ajustes, férias, avisos, totens);
- `aria-label` descritivo nos campos sem rótulo visível (cadastros, fechamento, fiscal, sobreaviso, espelho, ajustes do RH);
- `role="alert"`/`role="status"` nas mensagens do painel de totens;
- botões por linha com nome único ("Definir PIN de …", "Revogar totem …").

Uma varredura automática confirma que não sobrou nenhum campo sem nome. O E2E passou a localizar campos pelo rótulo (`getByLabel`) em vez do placeholder.

### C10 · Baixa · Anti-replay do QR TOTP em memória (antes R1)
O `Map` no processo do Next.js não era compartilhado entre instâncias e se perdia no restart.
**Correção:** migration `20261216001100`:
- tabela privada `totem_totp_redemptions`, com PK `(totem, colaborador, contador TOTP)`;
- RPC `claim_totem_totp`, com prova HMAC `totem-totp-v1`. Exige que o colaborador seja o usuário autenticado, ativo e da empresa do totem ativo;
- retry com a mesma `idempotency_key` é aceito;
- nova tentativa com o mesmo código recebe `TOTP_REPLAYED` (API 409);
- linhas com mais de 10 min são removidas de forma oportunista.

O `Map` do processo foi removido.
**Testes:** domínio (prova = fórmula SQL), integração (prova inválida, anônimo e RH em nome de outro recusados, retry idempotente, replay recusado, outro colaborador pode usar o mesmo código, tabela ilegível) e E2E (`03-totem`, replay da Maria).

### C11 · Baixa · Auditoria WCAG automatizada (antes R5)
Incluí o `@axe-core/playwright` no E2E (`e2e/07-a11y.spec.ts`), com as regras WCAG 2.0/2.1 nível A e AA, em 14 estados de tela:
- públicas: `/login`, `/totem` sem pareamento e `/totem` pareado com QR ativo;
- colaborador: `/ponto`, `/espelho` e `/ferias`;
- RH: as 8 telas do `/painel`, com `/painel/avisos` avaliado com as leituras expandidas.

As telas são avaliadas já com os dados reais gerados pelos fluxos anteriores. O axe encontrou uma única regra violada: contraste de `text-slate-400` sobre branco (2,63:1, mínimo 4,5:1), em 4 pontos de 3 telas. Troquei por `text-slate-500` (cerca de 4,8:1). No `/totem`, de fundo escuro, o `slate-400` passa.

### C12 · Baixa · CSP sem restrição de scripts (antes R4)
A política anterior cobria só `frame-ancestors`, `base-uri`, `form-action` e `object-src`. Um XSS conseguiria executar scripts inline.
**Correção:**
- `src/middleware.ts` gera um nonce de 128 bits por requisição e emite a política montada pela função pura `src/lib/csp.ts`:
  - `script-src 'self' 'nonce-…' 'strict-dynamic'`, sem `'unsafe-inline'`; `'unsafe-eval'` só em desenvolvimento;
  - `connect-src` restrito à própria origem e ao Supabase (HTTP e WS);
  - `img-src 'self' data: blob:`, por causa do QR do totem;
  - `default-src`, `object-src 'none'`, `base-uri`, `form-action` e `frame-ancestors 'none'`.
- O nonce chega ao Next.js pelo cabeçalho da requisição, e o Next o aplica aos próprios scripts. O cabeçalho é preservado (com os cookies sincronizados) quando o Supabase renova a sessão no middleware.
- O layout raiz passou a ser `force-dynamic`, porque páginas estáticas, como o `/totem`, não teriam como receber o nonce.
- `style-src` mantém `'unsafe-inline'`: os atributos `style` do React (barras de progresso) exigem isso, e CSS não executa código.

**Testes:**
- unitário (`tests/domain/csp.test.ts`): diretivas, nonce em base64 de 128 bits, URL do Supabase maliciosa ignorada e nonce inválido rejeitado;
- E2E (`e2e/08-csp.spec.ts`): o nonce muda a cada requisição; todo `<script>` do HTML usa o nonce da própria resposta, inclusive no `/totem`; login, navegação do RH, `/ponto` e `/totem` funcionam sem nenhuma violação; HTML injetado com `onerror` não executa e o navegador registra a violação de `script-src`;
- toda a suíte E2E e o axe passaram sob a nova política.

### C13 · Baixa · Violações de CSP sem monitoramento
**Correção:**
- a política passou a ter `report-to csp-endpoint` (Reporting API: Chrome/Edge) e `report-uri /api/csp-report` (legado: Firefox/Safari);
- o middleware envia `Reporting-Endpoints` com a origem pública, derivada e validada de `Host`/`X-Forwarded-Host`/`X-Forwarded-Proto`. O `request.nextUrl` reflete o host interno: o E2E pegou `localhost` em vez de `127.0.0.1`;
- o coletor `POST /api/csp-report` não exige sessão (o navegador envia sem credenciais) e **não grava no banco**, para não abrir escrita anônima. Cada violação vira uma linha de log JSON (`"type":"csp-violation"`) para a plataforma de logs/alertas;
- o normalizador puro (`src/lib/csp-report.ts`):
  - remove query e fragmento das URLs, que podem conter tokens (ex.: `/ativar?token=`);
  - reduz `data:`/`blob:`/`javascript:` ao esquema;
  - corta o trecho do script em 40 caracteres;
  - valida a diretiva, o que impede injetar quebras de linha no log;
  - limita a 20 relatórios por requisição e o corpo a 64 KB (`413`); content-type errado recebe `415`.

**Testes:** unitários (dois formatos, sanitização, descarte de malformados, limites, origem forjada) e E2E (cabeçalhos, os dois formatos aceitos, `415`/`400`/`413`, e o Chrome gerando via CDP o `csp-violation` para o `csp-endpoint` quando o XSS é bloqueado).
**Limitação:** a entrega em lote da Reporting API pelo Chrome headless não ocorreu dentro de 90 s no teste. Então o E2E prova a geração e o destino do relatório no navegador e, separadamente, o contrato HTTP do coletor, mas não a entrega ponta a ponta. Ela deve ser conferida no primeiro deploy, nos logs.
**Rate limit (na aplicação):** `src/lib/rate-limit.ts`, janela fixa de 1 min em memória:
- 30 requisições por IP;
- teto de 600 por instância, que vale também para quem forja `X-Forwarded-For`;
- memória limitada a 10 mil chaves (as excedentes dividem um balde de transbordo);
- as rejeições não consomem a cota.

Acima do limite, a resposta é `429` com `Retry-After`, sem ler o corpo. Fica uma única linha `csp-report-rate-limited` por janela, sem IP.
**Testes:** unitários (limite por chave, nova janela, teto global com IPs diferentes, rejeição não consome cota, memória limitada) e E2E (30 × 204 → 429 com `Retry-After`; outro IP continua em 204).
**Risco aceito:** o contador é por instância. Com N instâncias, o limite efetivo é N vezes maior. Como protege só o volume de logs (não uma decisão de segurança), isso é aceitável, mas o rate limit distribuído no edge/WAF continua recomendado em produção.

## Verificado sem achado

- **RLS:** todas as tabelas de `public` têm RLS `ENABLE` + `FORCE`.
- **Políticas:** nenhuma usa `auth.uid()`/`auth.jwt()` fora de `(select …)`.
- **Funções:** nenhuma `SECURITY DEFINER` está sem `search_path` fixo. O `anon` não tem grant em nenhuma tabela. Os schemas `np_closure` e `np_fiscal` são inacessíveis para `anon` e `authenticated`.
- **`anon` em RPC:** só executa as 3 RPCs do kiosk e a nova `register_kiosk_credential_failure`, todas protegidas por prova HMAC.
- **Append-only:** o E2E confirma que `DELETE` em `biometric_consents` e `notice_acknowledgments` falha **até para o `service_role`**.
- **Zero `service_role` no runtime:** a única ocorrência em `src/` é um comentário. Ele só aparece em seed, testes de integração e verificações E2E.
- **Bundle do cliente:** os valores de `CLOSURE_HMAC_KEY`, `BIOMETRIC_ENCRYPTION_KEY` e `SUPABASE_SERVICE_ROLE_KEY` não aparecem em `.next/static`, e o `pdf-lib` também não.
- **Entrada:** as rotas sem zod (PDFs, ack, live-status, QR) validam UUID por regex ou não recebem entrada. O PIN usa scrypt com salt e `timingSafeEqual`. AFD/AEJ já enviavam `private, no-store`.
- **Isolamento (IDOR):** Maria não baixa o PDF da batida nem o espelho do João. Aviso segmentado por filial não é visto nem confirmado fora do público-alvo.
- **Desempenho (`EXPLAIN ANALYZE`, com JWT real):** batidas do dia (RH), batidas próprias (colaborador) e mural de avisos usam index scan, com 1,7–5 ms.

## Riscos aceitos e recomendações

1. **Anti-replay do TOTP:** resolvido no Postgres (ver C10). O resgate do código e a batida ainda são duas transações: se a batida falhar depois do resgate, o colaborador espera o próximo código (≤ 30 s).
2. **DoS dirigido pelo bloqueio do kiosk:** quem souber o CPF de um colega ainda pode bloqueá-lo, mas agora o RH é alertado no `/painel` e pode liberar na hora (ver C8).
3. **Comparação da prova HMAC no SQL** com `IS DISTINCT FROM`, que não é de tempo constante. Explorar isso por timing de rede é impraticável. Ponto informativo.
4. **CSP:** nonce por requisição (C12) e relatórios de violação em log estruturado, com rate limit por instância (C13). Custo: render dinâmico em todas as rotas. Em produção: conferir a chegada dos `csp-violation` nos logs, criar alerta e somar um rate limit distribuído no edge/WAF.
5. **Acessibilidade:** campos com nome acessível (C9) e WCAG 2.1 AA verificado pelo axe a cada execução do E2E (C11). O axe cobre só as regras automatizáveis: um teste manual com leitor de tela (NVDA/VoiceOver) e navegação só por teclado continua recomendado antes da produção.
6. **FKs de auditoria** (`*_by_user_id → auth.users`) sem índice: aceitável, porque usuários não são apagados e a trilha é imutável.
7. **`/ponto`:** perfil → (LGPD ∥ avisos) é uma dependência parcial legítima, já paralelizada depois do perfil.
8. **Captura biométrica:** a UI web não captura o rosto. No E2E, o template é enviado pela API autenticada (contrato `enroll`).

## Como reproduzir

```bash
npm run typecheck && npm run lint && npm test && npm run build
npm run test:integration
npm run test:e2e   # recria o banco local 54420–54429
```
