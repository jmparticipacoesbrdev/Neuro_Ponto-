# Operação em produção do Neuro Ponto

Este runbook é para quem opera a instalação (infraestrutura, segurança e encarregado de dados). Os scripts de `scripts/ops/` usam **conexão Postgres direta** com o papel `postgres`. São ferramentas de operação e não fazem parte da imagem da aplicação. A aplicação continua sem `service_role` (o servidor não sobe se a variável estiver presente em produção).

Pré-requisitos da estação de operação:

- Node 24 e `npm ci` no checkout do repositório (o driver `pg` é dependência de desenvolvimento).
- `pg_dump`, `pg_restore` e `psql` na mesma versão principal do servidor (Postgres 15).
- Credenciais em `~/.pgpass` ou `PGPASSWORD`. Não coloque a senha no URL, porque ele aparece na lista de processos.
- **Conexão direta** com o Postgres (porta 5432 do banco). Não use o pooler em modo transação: o backup exporta um snapshot e a rotação mantém locks durante a transação.

## 1. Backup verificado

```bash
DB_URL='postgresql://postgres@db.<projeto>.supabase.co:5432/postgres?sslmode=require' \
BACKUP_DIR=/srv/backups/neuro-ponto \
  scripts/ops/backup-verify.sh
```

Sem `DB_URL`, o script usa o Supabase local do projeto (container `supabase_db_neuro-ponto`, portas 54420–54429). Ele recusa as portas 54321–54327, que pertencem a outro projeto.

O que o script faz:

1. Exporta um snapshot `REPEATABLE READ` e gera o dump `pg_dump -Fc` dos schemas `public`, `auth`, `supabase_migrations` e `np_*` nesse snapshot. O dump fica consistente mesmo com o ponto sendo registrado durante o backup.
2. Grava `neuro-ponto-<UTC>.dump` e `.dump.sha256` (formato `sha256sum`) com permissão 0600 e confere o hash.
3. Restaura num banco temporário `np_restore_<UTC>` da mesma instância, com `pg_restore --exit-on-error`.
4. Compara contagem e checksum de conteúdo de **todas** as tabelas entre o snapshot de origem e a restauração. Qualquer divergência encerra com exit 1 e lista as tabelas.
5. Remove o banco temporário, inclusive em caso de erro. `--keep-restore` mantém o banco para inspeção; nesse caso, apague-o manualmente depois.
6. Grava `<dump>.meta.json` com o instante exato do snapshot (relógio do banco) e o SHA-256. O `restore-reconcile` usa esse arquivo (seção 1.2).

Os dados de `np_restore.release` (liberação da instância) nunca entram no dump. Por isso o banco restaurado nasce em quarentena.

O relatório final é um JSON no stdout com arquivo, SHA-256, tamanho, número de tabelas e de linhas e o instante do snapshot. Ele não contém dados.

Política recomendada:

| Item | Regra |
|---|---|
| Frequência | Dump diário com verificação, fora do horário de pico, além do PITR do provedor. Retrato do registro de acessos a cada 15 minutos (seção 1.1) |
| Cópia externa | Enviar o `.dump` e o `.sha256` para armazenamento de outro provedor ou conta, cifrado em repouso e com bloqueio de exclusão (object lock/WORM) |
| Retenção | Diários por 35 dias, mensais por 12 meses e um anual por competência, por no mínimo **5 anos** (seção 3) |
| Teste de restauração | O próprio script verifica cada dump. Faça trimestralmente um ensaio completo de recuperação num projeto separado e registre a evidência |
| Acesso | Os arquivos de backup contêm dados pessoais e segredos cifrados. O acesso fica restrito à equipe de operação e é registrado |

A restauração de verificação usa `--no-owner --no-privileges`, porque serve para comparar dados.

### 1.1 Registro de acessos (fora do banco)

Um backup devolve o estado de acesso da data em que foi feito. Sem correção, voltariam a valer:

- vínculos desligados e membros suspensos depois do backup;
- usuários bloqueados ou excluídos;
- totens revogados, consentimentos LGPD revogados (com a biometria) e convites cancelados;
- PIN, senha ou e-mail trocados (o PIN, a senha ou o e-mail antigos voltariam a funcionar).

O registro de acessos guarda o estado atual **fora** do banco e do backup:

```bash
DB_URL='postgresql://postgres@db.<projeto>.supabase.co:5432/postgres?sslmode=require' \
  node scripts/ops/access-ledger.mjs snapshot --dir /srv/access-ledger/neuro-ponto --key-file /etc/neuro-ponto/access-ledger.secret
```

- **Conteúdo:** cada retrato tem organizações, membros (papel e situação), vínculos (situação e conta), usuários (bloqueio e exclusão), totens, consentimentos concedidos e convites abertos. PINs, templates, senhas e e-mails entram só como **impressão HMAC**. O retrato nunca guarda o hash original nem o dado biométrico.
- **Cadeia:** os retratos são numerados e encadeados pelo hash do anterior e assinados com a chave `ACCESS_LEDGER_HMAC_KEY` (32 bytes em hex, arquivo 0600, guardada no cofre e **nunca** no servidor do banco). O script recusa anexar um retrato a uma cadeia adulterada.
- **Frequência:** cron a cada 15 minutos e, logo depois de desligamentos em massa, bloqueios ou revogações, uma execução manual. O intervalo entre retratos é a janela em que uma mudança de acesso pode se perder numa restauração.
- **Guarda:** diretório 0700 em máquina diferente da do banco, com cópia em armazenamento WORM (o mesmo do backup, em outra pasta). Retenção mínima igual à dos backups: sem um retrato anterior ao backup, a restauração é recusada.

### 1.2 Restauração com reconciliação

O banco restaurado fica em **quarentena**: anon e authenticated recebem 503 `RESTORE_QUARANTINE` em toda chamada (trava `db_pre_request`, a mesma da seção 9). A liberação fica presa à instância (`system_identifier` do cluster e oid do banco). Um dump de terceiros que traga a tabela de liberação, restaurado em outro banco ou cluster, também nasce em quarentena.

1. **Projeto novo:** aplique as migrations (`supabase db push`), que recriam schemas, RLS, `GRANT`/`REVOKE` e triggers. O banco vazio nasce em quarentena. Restaure somente os dados com triggers desligados (`session_replication_role = replica`, conforme o procedimento de restauração do provedor), para não reexecutar as capturas fiscais e de auditoria. Em seguida, rode `backup-verify.sh` contra o banco recuperado.
2. **Mesmo projeto, restauração física (PITR):** a instância é preservada e a liberação antiga continua valendo. Antes de abrir o tráfego, rode:
   ```bash
   DB_URL=... node scripts/ops/restore-reconcile.mjs --quarantine
   ```
3. Tire um retrato **da origem**, se ela ainda estiver acessível.
4. Ensaie a reconciliação com `--dry-run`. O script aplica tudo, confere e desfaz:
   ```bash
   DB_URL=<banco restaurado> node scripts/ops/restore-reconcile.mjs \
     --ledger-dir /srv/access-ledger/neuro-ponto --key-file /etc/neuro-ponto/access-ledger.secret \
     --dump /srv/backups/neuro-ponto/neuro-ponto-<UTC>.dump --dry-run
   ```
   Em PITR, troque `--dump` por `--backup-at <instante de recuperação ISO-8601>`.
5. Rode de novo sem `--dry-run`. Numa única transação, o script:
   - aplica o retrato mais recente;
   - confere o banco contra ele;
   - grava a liberação com a evidência (instante do backup, SHA-256 do dump, seq e hash do retrato, contagens).

   A evidência fica em `np_restore.release`, que só aceita inclusões. A única alteração permitida é marcar `revoked_at` uma vez.

O que a reconciliação faz, com o retrato como fonte da verdade:

| Item | Ação |
|---|---|
| Vínculo ativo no banco e desligado ou ausente no retrato | Desligado. O trigger de desligamento apaga PIN e templates e revoga os consentimentos (`DESLIGAMENTO`) |
| Vínculo desligado no banco e ativo no retrato | Reativado **sem** PIN nem biometria (refazer o cadastro) |
| Membro, papel, organização | Iguais ao retrato. Ausentes ficam inativos |
| Usuário bloqueado, excluído ou ausente no retrato | `banned_until` igual ao retrato (ausente ou excluído: indeterminado) |
| Totem revogado no retrato | Desativado. Um totem revogado nunca volta |
| Consentimento concedido no banco e não no retrato | Revogado com o motivo `REVOGACAO_RECONCILIADA`, e o template é apagado |
| Convite aberto no banco e não no retrato | Revogado |
| PIN ou template com impressão diferente ou ausente no retrato | Apagado (refazer o cadastro). Nunca é reposto |
| Senha diferente | Anulada. O usuário redefine pela recuperação de senha |
| E-mail diferente | Usuário bloqueado para tratamento manual, porque a recuperação iria para o endereço antigo |
| Sessões, refresh tokens, links de uso único | Todos apagados. Todos entram de novo |

Motivos de recusa (exit 1, sem alterar nada):

| Motivo | Situação |
|---|---|
| `SCHEMA_MISMATCH` | As migrations do banco diferem das do código. Aplique as migrations antes |
| `LEDGER_INCOMPLETE` | Não há retrato anterior ao backup, nem posterior a ele, ou há lacuna na numeração |
| `LEDGER_TAMPERED` | Assinatura, hash, elo ou data inconsistentes, ou chave errada |
| `DUMP_MISMATCH` | O SHA-256 do dump não confere com o `.meta.json` |
| `NOT_QUARANTINED` | O banco já está liberado (proteção contra rodar na produção viva) |
| `VERIFICATION_FAILED` | O banco não ficou igual ao retrato (`ROLLBACK`) |

Limites conhecidos:

- Mudanças feitas depois do último retrato não estão no registro. Por isso a frequência do cron importa (seção 1.1).
- Dados criados depois do backup (vínculo, totem, consentimento novos) não são recriados. A reconciliação só remove acesso ou credencial; o RH refaz o cadastro.
- Backups anteriores ao primeiro retrato não podem ser reconciliados pelo script. Depois de instalar esta versão, tire o primeiro retrato e logo em seguida um backup verificado.
- Instalação nova (banco sem organizações): libere com `restore-reconcile --initial-release`, que recusa se já houver organizações. `npm run db:reset`, o E2E e o CI fazem isso no ambiente local.

> **LGPD:** depois da reconciliação, confira `SELECT np_lgpd.purge_inactive_employee_biometrics();` (deve retornar zero) e registre a evidência da liberação no processo de incidente.

> Os segredos cifrados no dump dependem da `BIOMETRIC_ENCRYPTION_KEY` vigente na data do backup. Guarde no cofre o histórico de chaves com data de vigência pelo mesmo prazo de retenção dos backups.

## 2. Rotação de chaves (janela de manutenção)

As duas chaves entram no script só por arquivo com permissão 0600, ou por stdin com `-`. Os valores nunca são impressos. Sem `--apply`, o script roda em **dry-run**: valida tudo e faz `ROLLBACK`. Cada rotação aplicada grava o evento `KEY_ROTATED` em `security_audit_events`, um por organização, com o nome da chave e contagens, na mesma transação.

### 2.1 `BIOMETRIC_ENCRYPTION_KEY`

Esta chave cifra `totem_devices.totp_secret_encrypted` (`v1:iv:tag:ct`) e os embeddings de `employee_biometric_templates` (AES-256-GCM).

```bash
umask 077
openssl rand -hex 32 > /secure/new-bio.key      # gerar no cofre/estação segura
# /secure/old-bio.key contém a chave vigente
DB_URL=... node scripts/ops/rotate-keys.mjs biometric \
  --old-key-file /secure/old-bio.key --new-key-file /secure/new-bio.key            # dry-run
DB_URL=... node scripts/ops/rotate-keys.mjs biometric \
  --old-key-file /secure/old-bio.key --new-key-file /secure/new-bio.key --apply
```

Procedimento:

1. Abra a janela de manutenção. Rode um backup verificado.
2. Rode o dry-run. Se aparecer qualquer linha ilegível, `ok:false` lista as tabelas e os ids. Investigue antes de seguir; nada é alterado.
3. Pare a aplicação (`docker compose -f docker-compose.prod.yml stop`). As tabelas ficam bloqueadas para escrita durante a transação.
4. Rode `--apply`. A transação é única: ou todas as linhas são recifradas ou nenhuma é.
5. Atualize `BIOMETRIC_ENCRYPTION_KEY` no gerenciador de segredos e suba a aplicação.
6. Faça o smoke test: o QR do totem continua sendo gerado e a biometria de um colaborador cadastrado é reconhecida.
7. Guarde a chave antiga no cofre, marcada como **aposentada** e com data, pelo prazo de retenção dos backups. Apague os arquivos temporários.

**Rollback:** rode o mesmo comando invertendo os arquivos (`--old-key-file` com a nova e `--new-key-file` com a antiga) e restaure a variável anterior.

### 2.2 `CLOSURE_HMAC_KEY` (`np_closure.signing_key`)

Esta chave só **verifica provas no momento da chamada**: fechamento de espelho, emissão fiscal, totem/kiosk e rate limit. Os hashes persistidos são SHA-256 sem chave: `timesheet_hash`, `signature_hash`, `integrity_hash`, `fiscal_hash`/`previous_hash` e `device_key_hash`. Por isso a rotação **não altera nenhum hash histórico** nem invalida AFD, AEJ, espelhos assinados ou comprovantes já emitidos. O teste de integração confere isso.

Efeitos esperados durante a troca:

- provas emitidas com a chave antiga falham até a aplicação receber a nova. Prévias de fechamento ou emissão abertas precisam ser refeitas;
- os contadores de rate limit em andamento são reiniciados, porque os subjects mudam. As janelas são de no máximo 15 minutos.

```bash
DB_URL=... node scripts/ops/rotate-keys.mjs closure --out-file /secure/closure-<data>.env            # dry-run
DB_URL=... node scripts/ops/rotate-keys.mjs closure --out-file /secure/closure-<data>.env --apply
```

Procedimento:

1. Na janela de manutenção, pare a aplicação.
2. Rode `--apply`. O script gera 32 bytes aleatórios, troca a chave no banco e confere o HMAC entre banco e aplicação. Ele grava `CLOSURE_HMAC_KEY=<hex>` no arquivo novo (0600, nunca sobrescreve) **antes** do `COMMIT`.
3. Copie o valor para o gerenciador de segredos, suba a aplicação e faça o smoke test: login, batida no `/ponto`, totem e prévia de fechamento.
4. Apague o arquivo de saída. Se o script avisar "COMMIT incerto", confira a chave no banco antes de descartar o arquivo.

Ambiente local: depois de rotacionar, rode `node supabase/configure-closure-key.mjs` para sincronizar o `.env.local`.

**Periodicidade sugerida:** anual, ou imediatamente diante de suspeita de exposição, desligamento de alguém com acesso aos segredos ou incidente.

### 2.3 `ACCESS_LEDGER_HMAC_KEY` (registro de acessos)

A chave do registro não fica no banco. Para trocá-la:

1. Guarde a chave antiga no cofre pelo prazo de retenção dos backups.
2. Comece um diretório novo de registro com a chave nova e tire o primeiro retrato.
3. Tire logo em seguida um backup verificado.

A cadeia antiga continua verificável com a chave antiga para os backups do período dela.

## 3. Guarda legal (5 anos)

- **Prazo:** a pretensão trabalhista prescreve em 5 anos, limitada a 2 anos após a extinção do contrato (CF Art. 7º XXIX e CLT Art. 11). O FGTS segue o mesmo quinquênio. A Portaria MTE 671/2021 exige a disponibilidade dos arquivos do REP-P (AFD, AEJ e comprovantes) para a fiscalização. Adote **no mínimo 5 anos após o fim de cada competência e 2 anos após o desligamento**, valendo o que terminar por último. Confirme com o jurídico se convenções coletivas ou processos em curso exigem prazos maiores, por exemplo em caso de suspensão por ação judicial.
- **Proteção no sistema:** marcações, ajustes, espelhos, registros fiscais, consentimentos e auditoria são append-only (`REVOKE` mais triggers `42501`). Não existe rotina de exclusão desses registros, e nenhuma deve ser criada sem parecer jurídico.
- **Arquivamento:** competências encerradas com mais de 12 meses podem ir para armazenamento frio por meio dos dumps mensais e anuais da seção 1. O banco transacional continua sendo a fonte de verdade enquanto o prazo correr.
- **Exportações:** guarde os ZIPs de AFD/AEJ entregues à fiscalização, com o `.p7s`, junto da evidência de entrega. `fiscal_export_logs` registra a emissão, não o recebimento.
- **Competência fechada:** o banco recusa (`PERIOD_CLOSED`) ajustes, sobreavisos (migration `20261217000300`) e férias criadas ou aprovadas (migration `20261217000400`) que toquem um mês já fechado. O fechamento é recusado com `PENDING_VACATIONS_EXIST` enquanto houver férias pendentes no mês. Desde a migration `20261217000400`, o abono pecuniário e os pedidos de origem ficam congelados no espelho (`snapshot_json.vacations`), e a folha lê esse valor. Espelhos fechados antes disso não têm o campo e continuam usando a tabela de férias. Para revisar manualmente aprovações feitas depois do fechamento nesses espelhos antigos, rode a consulta abaixo. Ela só lista, sem alterar nada; cada caso é avaliado pelo RH com o jurídico.

  ```sql
  SELECT mt.employee_id, mt.reference_month, mt.closed_at, vr.id AS vacation_id,
         vr.start_date, vr.end_date, vr.abono_pecuniario_days, vr.reviewed_at
    FROM public.monthly_timesheets mt
    JOIN public.vacation_requests vr
      ON vr.employee_id = mt.employee_id
     AND vr.status = 'APPROVED'
     AND vr.start_date <= mt.period_end AND vr.end_date >= mt.period_start
   WHERE vr.reviewed_at > mt.closed_at
     AND NOT (mt.snapshot_json ? 'vacations')
   ORDER BY mt.reference_month, mt.employee_id;
  ```
- **Meses de admissão e de desligamento:** desde a migration `20261217000800`, os dias antes da admissão e depois do desligamento ficam como `NOT_EMPLOYED`, sem jornada esperada nem falta. Batida num desses dias bloqueia o fechamento (`PUNCH_OUTSIDE_EMPLOYMENT`) até o RH desconsiderá-la por ajuste. O vínculo desligado pode ter fechada a competência da saída; as posteriores são recusadas. Espelhos fechados antes disso (sem `snapshot_json.employmentStart`) contaram esses dias como jornada esperada e falta, com débito no banco de horas. A consulta abaixo lista os casos para revisão pelo RH com o jurídico, sem alterar nada.

  ```sql
  SELECT mt.employee_id, mt.reference_month, e.admission_date, e.terminated_at,
         mt.totals_json->>'expectedMinutes' AS expected_minutes,
         mt.totals_json->>'deficitMinutes' AS deficit_minutes
    FROM public.monthly_timesheets mt
    JOIN public.employees e ON e.id = mt.employee_id
   WHERE NOT (mt.snapshot_json ? 'employmentStart')
     AND (e.admission_date > mt.period_start
          OR (e.terminated_at IS NOT NULL AND e.terminated_at < mt.period_end))
   ORDER BY mt.reference_month, mt.employee_id;
  ```

## 4. LGPD no desligamento

| Dado | Tratamento | Base legal |
|---|---|---|
| Template biométrico (dado sensível) | **Eliminado automaticamente** na inativação: na mesma transação, o banco revoga o consentimento (motivo `DESLIGAMENTO`) e apaga o template. O termo é mantido | Art. 11 I e Art. 16 (término do tratamento) |
| Termo de consentimento (aceite e revogação) | Manter como prova pelo prazo legal | Art. 16 I e Art. 7º VI |
| Marcações, espelhos, AFD/AEJ, ajustes | **Manter** pelo prazo da seção 3 | Art. 7º II e Art. 16 I (obrigação legal) |
| PIN do kiosk e acesso ao app | O PIN é **apagado** na inativação. O acesso ao app é encerrado suspendendo o membro da organização | Minimização (Art. 6º III) |
| Trilha de auditoria | Manter. Ela contém apenas ids e enums, nunca CPF ou segredos | Art. 37 |

Procedimento: o RH inativa o colaborador em Cadastros, informando a data de saída, e suspende o membro da organização. Não é preciso revogar a biometria antes nem depois. Uma trigger no banco revoga o consentimento e apaga o template e o PIN na mesma transação da inativação. Se a inativação falhar, nada é apagado. Um colaborador inativo não pode receber novo consentimento, template ou PIN; na reativação, a biometria exige um novo termo. A revogação (`LGPD_CONSENT_REVOKED`, com o RH como autor) e a suspensão do membro (`MEMBER_ROLE_CHANGED`) aparecem em `/painel/auditoria`. Os inativos anteriores a esta regra foram regularizados pela migration `20261217000100`, com o motivo `DESLIGAMENTO_REGULARIZACAO`. Pedidos do titular (Art. 18) sobre dados mantidos por obrigação legal são respondidos com a justificativa de retenção e o prazo. Ao fim do prazo legal, a eliminação ou anonimização deve seguir procedimento aprovado pelo encarregado (DPO) e pelo jurídico.

## 5. Certificados ICP-Brasil A1 e registro no INPI

A referência técnica completa está em [emissao-fiscal.md](emissao-fiscal.md). Do ponto de vista operacional:

- **Armazenamento:** certificados, chaves PEM, cadeia, raízes, CRLs, arquivo de senha e documento do INPI ficam fora da imagem, montados somente leitura em `/run/neuro-ponto/fiscal` (`docker-compose.prod.yml`). Use dono root, leitura pelo uid 1000 (usuário `node`), `0400`/`0440` nos arquivos e `0500` no diretório. Nunca coloque esse material no repositório, no chat ou em variáveis `NEXT_PUBLIC_*`.
- **Configuração:** as variáveis `REP_*`, `PTRP_*`, `ICP_BRASIL_*`, `REP_INPI*` e `FISCAL_TIME_ZONE` seguem a tabela de [emissao-fiscal.md](emissao-fiscal.md#habilitação). Os grupos AFD/AEJ são "tudo ou nada": um grupo incompleto impede a aplicação de subir em produção (`env.invalid` no log).
- **Renovação do A1 (validade de 1 ano):** abra o chamado 45 dias antes do vencimento e emita o novo certificado. Atualize `*_CERT_PEM`, `*_KEY_PEM`, `*_CHAIN_PEM` e **`*_CERT_SHA256`** (SHA-256 do DER: `openssl x509 -in cert.pem -outform DER | sha256sum`). Reinicie a aplicação, emita um AFD de homologação e valide o `.p7s` externamente. Mantenha o certificado antigo arquivado, porque ele valida as assinaturas já emitidas.
- **CRLs:** atualize `ICP_BRASIL_CRL_PEM` periodicamente (no mínimo semanalmente, ou conforme o `nextUpdate` das listas). Uma CRL vencida bloqueia a emissão.
- **INPI:** qualquer nova versão do software que altere o REP-P/PTRP exige conferir se o registro precisa ser atualizado. Uma mudança do documento muda o `inpi_document_sha256` em `public.rep_registrations`, que é atualizado pelo canal administrativo descrito em [emissao-fiscal.md](emissao-fiscal.md#cadastro-no-postgresql).

## 6. Smoke test de produção

Rode `npm run smoke` depois de cada deploy, rotação de chave ou restauração. O script não usa navegador nem `service_role`. Ele entra como um usuário comum (chave anon e senha), no mesmo formato de cookie do navegador.

```bash
SMOKE_ENV_FILE=/secure/neuro-ponto.smoke.env npm run smoke               # padrão
SMOKE_ENV_FILE=/secure/neuro-ponto.smoke.env npm run smoke -- --skip-payroll   # zero escrita
```

Exemplo de `neuro-ponto.smoke.env`, com permissão 0600 e fora do repositório:

```bash
SMOKE_BASE_URL=https://ponto.exemplo.com.br
SMOKE_SUPABASE_URL=https://<projeto>.supabase.co
SMOKE_SUPABASE_ANON_KEY=<chave anon pública>
SMOKE_HR_EMAIL=smoke-rh@exemplo.com.br
SMOKE_HR_PASSWORD=<senha>
SMOKE_EMPLOYEE_EMAIL=smoke-colaborador@exemplo.com.br
SMOKE_EMPLOYEE_PASSWORD=<senha>
SMOKE_FORBIDDEN_VALUES_FILE=/secure/neuro-ponto.forbidden    # 0600: chaves que nunca podem vazar
# Opcionais: SMOKE_COMPANY_ID, SMOKE_PUNCH_ID, SMOKE_PAYROLL_MONTH (AAAA-MM)
```

- **Contas dedicadas:** um RH e um colaborador numa **organização de smoke separada**, nunca contas reais. O colaborador precisa de pelo menos uma batida antiga para o teste do PDF. Ela pode ser registrada uma única vez na implantação. O smoke nunca registra batidas, porque marcação é registro jurídico permanente.
- **Única escrita:** a exportação de folha grava `PAYROLL_EXPORTED` na auditoria da organização de smoke. Use `--skip-payroll` para uma execução sem nenhuma escrita.
- **Travas:** credenciais só trafegam por `https://`, ou por `http` em 127.0.0.1/localhost. Os arquivos `*_FILE` e o `SMOKE_ENV_FILE` precisam ter permissão 0600 ou mais restrita. Senhas não são aceitas por variável de ambiente. Cada requisição tem timeout (padrão 10 s, `--timeout-ms=N`) e redirect manual.
- **Verificações:**
  1. health
  2. cabeçalhos de segurança
  3. redirecionamentos e 401 sem sessão
  4. `/ponto`
  5. PDF oficial
  6. `/totem`
  7. relatórios e auditoria do RH
  8. exportação CSV
  9. isolamento de papéis
  10. gravação com `Origin` de outro site recusada (403 `ORIGIN_REJECTED`, sem `Set-Cookie`) e `no-store` em página e API autenticadas
  11. nenhum valor proibido nem senha de smoke em cabeçalhos ou corpos de todas as respostas
- **Resultado:** JSON no stdout e resumo no stderr. Exit 1 se alguma verificação falhar; com `--strict`, um skip também conta como falha.

Ambiente local: crie um `.smoke.local.env` (ignorado pelo git e pelo Docker) com os usuários de seed e `SMOKE_BASE_URL` apontando para o standalone (`node .next/standalone/server.js`) ou para o container.

## 7. Checklist da janela de manutenção

1. Avisar os clientes, com data, duração e impacto no totem e no app.
2. Retrato do registro de acessos (seção 1.1) e `scripts/ops/backup-verify.sh`, com exit 0 e o relatório arquivado.
3. Dry-run da operação planejada.
4. Parar a aplicação, aplicar e atualizar os segredos.
5. Subir a aplicação e rodar `npm run smoke` (seção 6).
6. Conferir `KEY_ROTATED` em `/painel/auditoria` e registrar a mudança (quem, quando, chamado).
7. Apagar os arquivos temporários de chave e arquivar a chave aposentada no cofre.

## 8. Supabase Auth: cadastro e confirmação de e-mail

A ativação de colaborador (`/ativar`) funciona com a confirmação de e-mail ligada ou desligada. Defina explicitamente no projeto Supabase de produção, sem herdar o padrão local (`enable_confirmations = false` em `supabase/config.toml`).

- **Com confirmação ligada (recomendado):** o cadastro volta sem sessão. A tela orienta a pessoa a abrir o link enviado por e-mail, e o convite não é consumido. O link retorna por `/auth/confirm`, que cria a sessão e leva de volta a `/ativar`. Na mesma aba, o código do convite volta preenchido; em outro aparelho, a pessoa digita o código e o CPF de novo. O convite só é consumido no resgate, com sessão.
- **Configuração obrigatória:** em *Authentication → URL Configuration*, o *Site URL* é a origem pública da aplicação, e a lista de *Redirect URLs* inclui `https://<domínio>/auth/confirm`. Sem isso, o Supabase recusa o `emailRedirectTo` e o link leva à página inicial sem sessão.
- **Modelo de e-mail próprio:** se o modelo usar `{{ .TokenHash }}`, aponte o link para `https://<domínio>/auth/confirm?token_hash={{ .TokenHash }}&type=email&next=/ativar`. A rota aceita somente `type` igual a `signup` ou `email`, e só redireciona para `/ativar` ou `/ponto`.
- **Link inválido ou expirado:** a pessoa vai para `/login` com uma mensagem genérica. O RH pode emitir um novo convite.

### Recuperação de senha

A pessoa pede em `/recuperar-senha`, recebe o e-mail e cria a nova senha em `/redefinir-senha`. O código do link só é usado ao salvar e vale uma vez; ao salvar, a conta sai de todos os aparelhos.

- **Envio de e-mail (obrigatório):** configure um SMTP próprio em *Authentication → Emails → SMTP Settings*. O serviço de envio padrão do Supabase é só para teste e não atende os colaboradores.
- **Modelo do e-mail (obrigatório):** em *Authentication → Emails → Templates → Reset Password*, cole o conteúdo de `supabase/templates/recovery.html`. O modelo padrão do Supabase não funciona com estas telas, porque o link precisa abrir `/redefinir-senha?token_hash=...`. O endereço do link vem do *Site URL*.
- **Tamanho da senha:** a tela informa o mínimo de 6 caracteres. Se mudar o mínimo no Supabase, mude também em `src/app/redefinir-senha/redefinir-senha-client.tsx` e em `src/app/ativar/ativar-client.tsx`.
- **"Fale com o suporte":** defina `SUPPORT_URL` (`https://` ou `mailto:`). Vazia, a tela orienta a falar com o RH.
- **Local:** o modelo entra em vigor ao reiniciar o Supabase, e os e-mails ficam na caixa de teste em `http://127.0.0.1:54424`.

## 9. Sessão: quando o acesso deixa de valer

O app consulta o Supabase Auth (`getUser`) em toda requisição, e a migration `20261217001100` instala `public.check_request_session` como `pgrst.db_pre_request`. Com isso, a API REST/RPC também recusa, com 401 `SESSION_REVOKED`, um access token cuja sessão foi encerrada, mesmo antes de o JWT expirar.

| Evento | App (telas e rotas `/api`) | API do Supabase com o token antigo |
|---|---|---|
| Conta bloqueada (`ban_duration`) | Na requisição seguinte, vai para `/login` (401 nas rotas) | Na requisição seguinte, 401 |
| Saída global ou sessão removida | Na requisição seguinte | Na requisição seguinte, 401 |
| Conta excluída | Na requisição seguinte | Na requisição seguinte, 401 |
| Vínculo suspenso (`organization_members.active = false`) | Na requisição seguinte: sem organização ativa e sem painel | Na requisição seguinte: RLS sem linhas e gravação recusada |
| Access token vencido (`jwt_expiry`, 3600 s) | Renovado pelo middleware com o refresh token, sem perder a sessão | Recusado até o cliente renovar |

**Conferência em produção**, depois de `supabase db push`:

```sql
SELECT rolconfig FROM pg_roles WHERE rolname = 'authenticator';
-- deve conter pgrst.db_pre_request=public.check_request_session
```

Se o ajuste não aparecer (por exemplo, se o provedor recusar `ALTER ROLE authenticator`), aplique pelo SQL Editor e rode `NOTIFY pgrst, 'reload config';`. Sem a trava, o token antigo vale até expirar: nesse caso, reduza `jwt_expiry`.

**Atributos dos cookies** (conferidos no E2E `17-session-lifecycle`):

| Cookie | Path | SameSite | HttpOnly | Secure | Domain |
|---|---|---|---|---|---|
| `sb-<ref>-auth-token` (e `.0`, `.1`… quando dividido) | `/` | Lax | Não: o cliente do navegador lê a sessão na ativação e na saída. A CSP com nonce reduz o risco de leitura por script injetado. | Sim quando a requisição chega por https (conexão ou `x-forwarded-proto`) | Sem `Domain` (só o host) |
| `np_active_org_id` | `/` | Lax | Sim | Sim em https | Sem `Domain` |

O proxy de produção deve repassar `x-forwarded-proto: https`. Um valor `http` nesse cabeçalho não desliga o `Secure` de uma conexão https.

## 10. Privilégios efetivos do banco

As listas de referência ficam em `tests/integration/a03-02-privileges-catalog.test.ts`, que roda no CI. Em produção, depois de `supabase db push`, rode o relatório somente leitura `scripts/ops/privileges-report.sql` (pelo SQL Editor ou por `psql`) e confira cada seção:

| Seção | Esperado |
|---|---|
| 1 anon executa | Só `check_request_session`, `consume_rate_limit`, `health_ping`, `register_kiosk_credential_failure`, `register_totem_punch`, `resolve_kiosk_employee_credentials` e `resolve_totem_device_for_server`. Todas, menos as duas primeiras de infraestrutura e `health_ping`, exigem a prova HMAC do servidor. |
| 2, 5 e 6 | Iguais às listas `AUTHENTICATED_FUNCTIONS`, `AUTHENTICATED_TABLES` e `AUTHENTICATED_COLUMNS` do teste |
| 3, 4, 7, 8, 9 e 10 | Vazias |
| 11 padrão postgres | Sem `anon` e sem `authenticated` (migration `20261217001200`) |
| 12 | `pgrst.db_pre_request=public.check_request_session` (seção 9) |

**Migrations novas:** desde a `20261217001200`, tabelas, sequências e funções criadas pelas migrations nascem sem acesso para a API. Toda migration precisa conceder explicitamente o que a aplicação usa (`GRANT SELECT ... TO authenticated`, `GRANT EXECUTE ... TO authenticated`) e acrescentar a concessão às listas do teste de catálogo. Sem isso, o CI falha.

**GraphQL:** o `config.toml` expõe o schema `graphql_public`. No banco local a extensão `pg_graphql` não está instalada, mas em projetos hospedados ela costuma vir ativa. Se a aplicação não usa GraphQL (hoje não usa), desative a extensão em *Database → Extensions* ou retire `graphql_public` de *API → Exposed schemas*. Se estiver ativa, os mesmos privilégios e a mesma RLS se aplicam. A linha "12 extensão" do relatório mostra se ela está instalada.

## 11. Origem das gravações e cache (A04-03)

Toda gravação em `/api/*` (`POST`, `PUT`, `PATCH`, `DELETE`) passa pela checagem de origem no middleware, antes de a sessão ser lida ou renovada. Uma gravação recusada recebe `403 {"code":"ORIGIN_REJECTED"}` com `Cache-Control: no-store` e sem `Set-Cookie`.

| Situação | Resultado |
|---|---|
| `Origin` igual a um item da `APP_ORIGINS` (esquema, host e porta) e `Sec-Fetch-Site` ausente ou `same-origin` | aceita |
| `Origin` de outro site, de outro subdomínio, de outra porta, ou `null` | 403 |
| Sem `Origin` e com `Sec-Fetch-Site` diferente de `same-origin` | 403 |
| Sem `Origin` e sem `Sec-Fetch-Site` (cliente fora do navegador, como o smoke) | aceita |
| `GET`, `HEAD`, `OPTIONS` e `/api/csp-report` | fora da checagem |

- **`APP_ORIGINS`:** lista separada por vírgula com a origem pública exata, por exemplo `https://ponto.suaempresa.com.br`.
  - É obrigatória em produção. O servidor não sobe sem ela, com item que tenha caminho ou curinga, ou com `http` fora de localhost/127.0.0.1.
  - Em desenvolvimento, sem ela, vale só a origem da própria requisição.
  - Inclua todo domínio pelo qual os usuários acessam a aplicação. Um domínio esquecido faz as gravações por ele falharem com 403.
- **Proxy:** o navegador envia `Origin` com o domínio público, e a comparação é feita contra a `APP_ORIGINS`, não contra o `Host`. O proxy não precisa reescrever `Origin` e não deve removê-lo.
- **Cache:** APIs respondem `private, no-store`. Páginas autenticadas e respostas que renovam a sessão saem com `no-store`. CDN e proxy não podem sobrescrever `Cache-Control` nem cachear respostas com `Set-Cookie`.
- **Conferência após o deploy:** a verificação 10 do smoke (seção 6) confirma a recusa de uma gravação com `Origin` de outro site e o `no-store` em página e API autenticadas.

## 12. Limites entre instâncias e IP do cliente (A04-04)

**Cotas compartilhadas.** Kiosk e convites contam no Postgres (`consume_rate_limit`), então todas as réplicas dividem o mesmo contador. A tabela de limites está no README.

**Falhas do limitador.**

| Falha | Exemplos | Log | Convites | Kiosk |
|---|---|---|---|---|
| Transitória | rede, prazo de 2 s, PostgREST/banco fora do ar, `57014`, `40001` | `rate-limit.unavailable` | limitador local | limitador local |
| Permanente | `42501` (chave HMAC diferente de `np_closure.signing_key`), `22023`, `PGRST202`, resposta fora do contrato, chave ausente | `rate-limit.misconfigured` | `503 RATE_LIMIT_UNAVAILABLE` | limitador local |

- O limitador local vale por instância, com os mesmos limites do banco. Com N réplicas, o teto efetivo durante a falha é N vezes maior. O bloqueio de PIN do kiosk (5 falhas) continua no banco.
- **Alertas:** `rate-limit.misconfigured` deve alertar na primeira ocorrência (configuração errada não se resolve sozinha). `rate-limit.unavailable` alerta por frequência, junto com o `/api/health`.
- **Correção típica de `misconfigured`:** rodar `node supabase/configure-closure-key.mjs` para alinhar `CLOSURE_HMAC_KEY` e `np_closure.signing_key`, ou aplicar a migration que falta.

**IP do cliente.** Uma única função lê o IP para todas as rotas, contando `TRUSTED_PROXY_COUNT` proxies da direita no `X-Forwarded-For`. O valor mais à esquerda é escolhido pelo cliente e nunca é usado. Isso vale para os limites e para o IP gravado em ciência de aviso, consentimento LGPD e assinatura do espelho.

- O proxy da borda deve **substituir** ou **acrescentar** o cabeçalho, nunca repassar só o valor do cliente:
  - Nginx: `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` (acrescenta o IP de quem chamou) e `proxy_set_header X-Real-IP $remote_addr;`
  - Caddy: `reverse_proxy` já acrescenta; configure `trusted_proxies` só se houver outro proxy antes dele.
- `TRUSTED_PROXY_COUNT` é o número de proxies seus na frente da aplicação: 1 para Nginx/Caddy, 2 para Cloudflare + Nginx. Valor maior que o real deixa o cliente escolher o IP; valor menor faz todos parecerem o proxy.
- Conferência: com `X-Forwarded-For: 6.6.6.6` enviado pelo cliente, a ciência de um aviso de teste deve gravar o IP real, não `6.6.6.6`.

**Cotas de borda.** `/api/csp-report` (30 por chave e 600 no total por minuto) e `/api/health` (120 por chave por minuto) limitam em memória, por instância. Com N réplicas, o limite efetivo é N vezes maior. Aplique também um limite na borda, por exemplo no Nginx:

```nginx
limit_req_zone $binary_remote_addr zone=np_public:10m rate=30r/m;
location = /api/csp-report { limit_req zone=np_public burst=10 nodelay; proxy_pass http://app; }
location = /api/health     { limit_req zone=np_public burst=30 nodelay; proxy_pass http://app; }
```

## 13. Regressão do fluxo único (A10-01)

Duas suítes cobrem o mesmo colaborador do totem até os arquivos, por duas competências.

| Suíte | Como o tempo é tratado | Cobre |
|---|---|---|
| `tests/integration/a10-01-fluxo-unico.test.ts` | marcações reais do totem deslocadas para outubro e novembro por um fixture do teste, que recalcula hash de integridade e registro fiscal com as funções do banco (só no banco local) | QR, kiosk, reenvio idempotente, QR reutilizado, transferência nos dois sentidos, jornada que atravessa a virada, inclusão e desconsideração, fechamento das duas competências, espelho em PDF, folha CSV/XLSX conciliada com o espelho, AFD e AEJ |
| `e2e/22-fluxo-unico.spec.ts` | sem deslocamento: novembro por inclusões aprovadas, dezembro pelo totem na hora real | telas de fechamento, relatórios, totem e `/ponto`, duas réplicas, comprovante em PDF |

**Verificação manual depois do fim de dezembro:** fechar dezembro do colaborador da spec 22 (ou de um colaborador real de homologação com batidas de totem no mês), emitir espelho, folha, AFD e AEJ, e conferir que cada batida aparece uma única vez e no fuso da filial em que foi feita. Essa é a única parte que não dá para automatizar sem mexer no tempo.
