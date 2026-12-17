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

O relatório final é um JSON no stdout com arquivo, SHA-256, tamanho, número de tabelas e de linhas. Ele não contém dados.

Política recomendada:

| Item | Regra |
|---|---|
| Frequência | Dump diário com verificação, fora do horário de pico, além do PITR do provedor |
| Cópia externa | Enviar o `.dump` e o `.sha256` para armazenamento de outro provedor ou conta, cifrado em repouso e com bloqueio de exclusão (object lock/WORM) |
| Retenção | Diários por 35 dias, mensais por 12 meses e um anual por competência, por no mínimo **5 anos** (seção 3) |
| Teste de restauração | O próprio script verifica cada dump. Faça trimestralmente um ensaio completo de recuperação num projeto separado e registre a evidência |
| Acesso | Os arquivos de backup contêm dados pessoais e segredos cifrados. O acesso fica restrito à equipe de operação e é registrado |

A restauração de verificação usa `--no-owner --no-privileges`, porque serve para comparar dados. Numa recuperação real em projeto novo, aplique antes as migrations (`supabase db push`), que recriam schemas, RLS, `GRANT`/`REVOKE` e triggers. Depois restaure somente os dados com triggers desligados (`session_replication_role = replica`, conforme o procedimento de restauração do provedor), para não reexecutar as capturas fiscais e de auditoria. Por fim, rode `backup-verify.sh` contra o banco recuperado.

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

## 3. Guarda legal (5 anos)

- **Prazo:** a pretensão trabalhista prescreve em 5 anos, limitada a 2 anos após a extinção do contrato (CF Art. 7º XXIX e CLT Art. 11). O FGTS segue o mesmo quinquênio. A Portaria MTE 671/2021 exige a disponibilidade dos arquivos do REP-P (AFD, AEJ e comprovantes) para a fiscalização. Adote **no mínimo 5 anos após o fim de cada competência e 2 anos após o desligamento**, valendo o que terminar por último. Confirme com o jurídico se convenções coletivas ou processos em curso exigem prazos maiores, por exemplo em caso de suspensão por ação judicial.
- **Proteção no sistema:** marcações, ajustes, espelhos, registros fiscais, consentimentos e auditoria são append-only (`REVOKE` mais triggers `42501`). Não existe rotina de exclusão desses registros, e nenhuma deve ser criada sem parecer jurídico.
- **Arquivamento:** competências encerradas com mais de 12 meses podem ir para armazenamento frio por meio dos dumps mensais e anuais da seção 1. O banco transacional continua sendo a fonte de verdade enquanto o prazo correr.
- **Exportações:** guarde os ZIPs de AFD/AEJ entregues à fiscalização, com o `.p7s`, junto da evidência de entrega. `fiscal_export_logs` registra a emissão, não o recebimento.

## 4. LGPD no desligamento

| Dado | Tratamento | Base legal |
|---|---|---|
| Template biométrico (dado sensível) | **Eliminar** no desligamento: revogar o consentimento (`revoke_biometric_consent`), que apaga o template e mantém o registro do termo | Art. 11 I e Art. 16 (término do tratamento) |
| Termo de consentimento (aceite e revogação) | Manter como prova pelo prazo legal | Art. 16 I e Art. 7º VI |
| Marcações, espelhos, AFD/AEJ, ajustes | **Manter** pelo prazo da seção 3 | Art. 7º II e Art. 16 I (obrigação legal) |
| PIN do kiosk e acesso ao app | Inativar o colaborador (`active=false` e `terminated_at`) e suspender o membro da organização. O PIN deixa de ser aceito com o vínculo inativo | Minimização (Art. 6º III) |
| Trilha de auditoria | Manter. Ela contém apenas ids e enums, nunca CPF ou segredos | Art. 37 |

Procedimento: o RH registra o desligamento, inativa o colaborador, revoga a biometria e suspende o acesso. A revogação (`LGPD_CONSENT_REVOKED`) e a suspensão do membro (`MEMBER_ROLE_CHANGED`) aparecem em `/painel/auditoria`. Pedidos do titular (Art. 18) sobre dados mantidos por obrigação legal são respondidos com a justificativa de retenção e o prazo. Ao fim do prazo legal, a eliminação ou anonimização deve seguir procedimento aprovado pelo encarregado (DPO) e pelo jurídico.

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
  10. nenhum valor proibido nem senha de smoke em cabeçalhos ou corpos de todas as respostas
- **Resultado:** JSON no stdout e resumo no stderr. Exit 1 se alguma verificação falhar; com `--strict`, um skip também conta como falha.

Ambiente local: crie um `.smoke.local.env` (ignorado pelo git e pelo Docker) com os usuários de seed e `SMOKE_BASE_URL` apontando para o standalone (`node .next/standalone/server.js`) ou para o container.

## 7. Checklist da janela de manutenção

1. Avisar os clientes, com data, duração e impacto no totem e no app.
2. `scripts/ops/backup-verify.sh`, com exit 0 e o relatório arquivado.
3. Dry-run da operação planejada.
4. Parar a aplicação, aplicar e atualizar os segredos.
5. Subir a aplicação e rodar `npm run smoke` (seção 6).
6. Conferir `KEY_ROTATED` em `/painel/auditoria` e registrar a mudança (quem, quando, chamado).
7. Apagar os arquivos temporários de chave e arquivar a chave aposentada no cofre.
