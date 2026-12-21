# Matriz de autorização

Comprovada com sessões reais (Supabase Auth e PostgREST) em [tests/integration/a03-01-role-matrix.test.ts](../tests/integration/a03-01-role-matrix.test.ts). O teste é a referência: se esta tabela e o teste divergirem, vale o teste. Quando uma tabela pública nova surge sem linha na matriz de leitura, o teste falha.

Aqui ficam o banco e a API do Supabase. Telas e rotas da aplicação (painel, PDFs, exportações) ficam na A03-03.

## Cenário

| Elemento | Descrição |
|---|---|
| Organização X | Empresas **A** e **B**, com uma filial cada (**A1** e **B1**) |
| Organização Y | Controle de isolamento: um owner e dados próprios |
| owner, admin, hr, manager | Papéis de X, sem cadastro de colaborador |
| empA, empB | Colaboradores de X, na empresa A (filial A1) e na empresa B (filial B1) |
| duo | Uma pessoa com contrato nas duas empresas de X |
| susp | Colaborador com o vínculo suspenso (`organization_members.active = false`) |
| desl | Colaborador desligado (contrato inativo), com o vínculo ainda ativo |

**Privilegiados** são owner, admin, hr e manager. Empresa e filial não são papéis: o privilégio vale para a organização inteira.

## Leitura

| Recurso | Privilegiados | empA / empB | duo | susp e desl | Outra organização |
|---|---|---|---|---|---|
| organizations, companies, branches, work_schedules, holidays | Toda a organização | Toda a organização | Toda a organização | Nada | Nada |
| employees | Todos | Só o próprio cadastro | Os dois contratos | Nada | Nada |
| organization_members | Todos | Só o próprio vínculo | Só o próprio vínculo | Nada | Nada |
| time_punches, punch_adjustments, vacation_requests, on_call_shifts | Todos | Só os próprios | Os dos dois contratos | Nada | Nada |
| monthly_timesheets, time_bank_entries | Todos | Só os próprios | Só os próprios | Nada | Nada |
| notices (mural) | Todos, inclusive expirados | Os da organização inteira, da própria empresa e da própria filial, ainda vigentes | Soma dos dois contratos | Nada | Nada |
| notice_acknowledgments | Todas | Só as próprias | Só as próprias | Nada | Nada |
| biometric_consents | Todos | Só os próprios | Só os próprios | Nada | Nada |
| punch_rejected_attempts, totem_devices (colunas públicas) | Todos | Nada | Nada | Nada | Nada |
| security_audit_events, employee_invitations, rep_fiscal_records, rep_registrations, fiscal_export_logs, branch_networks | owner, admin e hr (o manager não lê) | Nada | Nada | Nada | Nada |
| company_nsr_counters, employee_biometric_templates, employee_totem_pins, kiosk_credential_lockouts, totem_totp_redemptions, kiosk_unlock_events | Recusado (42501) para todos os papéis autenticados | | | | |

Nas linhas de biometric_consents, punch_rejected_attempts, totem_devices e nas tabelas fiscais e de auditoria, o cenário não planta dados para todos os papéis. Por isso, o teste confere só que nenhum papel enxerga além do permitido (nem dados de outra organização). As regras dessas linhas vêm das políticas RLS.

Quem tem o papel employee só é membro enquanto tiver contrato ativo. O desligado perde o acesso aos próprios dados pela aplicação. O acesso como titular (LGPD) segue o processo de desligamento, na seção 4 do runbook.

## Escrita direta (PostgREST)

| Recurso | owner | admin | hr | manager | Colaboradores |
|---|---|---|---|---|---|
| organizations (UPDATE) | Sim | Sim | Não | Não | Não |
| companies, branches, work_schedules, employees, holidays (UPDATE); holidays e branch_networks (INSERT e DELETE) | Sim | Sim | Sim | Não | Não |
| organization_members (UPDATE de papel abaixo do próprio) | Sim | Sim, só para hr, manager e employee | Não | Não | Não |
| on_call_shifts (INSERT) | Sim | Sim | Sim | Sim | Não |
| time_punches, notices, punch_adjustments, monthly_timesheets, vacation_requests, security_audit_events, employee_invitations | Não (só por RPC) | Não | Não | Não | Não |

Nenhum papel de X altera registros de Y, e o owner de Y não altera os de X.

## Escrita por RPC

| Operação | Quem pode | Recusa sem efeito |
|---|---|---|
| `create_notice` | Privilegiados | Colaboradores, suspenso, desligado e outra organização |
| `acknowledge_notice` | Colaborador ativo dentro do alcance do aviso (empresa e filial) | Fora do alcance: `NOTICE_OUT_OF_SCOPE`. Suspenso, desligado e outra organização: `FORBIDDEN` |
| `register_punch` | Titular com contrato ativo | Dois contratos sem indicar qual: `AMBIGUOUS_EMPLOYMENT`. Contrato de outra pessoa, suspenso, desligado e privilegiado sem cadastro: `EMPLOYEE_INACTIVE` |
| `request_punch_adjustment` e `request_vacation` para outra pessoa | Privilegiados | Colaboradores e outra organização |
| `review_punch_adjustment` | Privilegiados (o owner pode aprovar o próprio pedido) | Os demais: o ajuste continua `PENDING` |
| `create_employee_invitation` e `close_monthly_timesheet` | owner, admin e hr | manager, colaboradores e outra organização |
| `list_security_audit_events` | owner, admin e hr | Os demais |

## Rotas da aplicação

Comprovadas com sessões reais no servidor standalone em [e2e/18-cross-org-routes.spec.ts](../e2e/18-cross-org-routes.spec.ts), com duas organizações (X e Y). Em toda recusa, o teste confere que o estado de X não mudou.

**Regra geral:** um recurso de outra organização recebe exatamente a mesma resposta (status, `code` e mensagem) que um ID inexistente, e nenhuma recusa responde 5xx.

| Grupo | Rotas | Recurso de outra organização / ID inexistente |
|---|---|---|
| Cadastros | `PATCH /api/admin/{companies,branches,employees,schedules}`, `DELETE /api/admin/holidays` | 404 `NOT_FOUND` "Registro indisponível." |
| Cadastro em empresa ou filial de outra organização | `POST /api/admin/{branches,employees}` | 422 `INVALID_DATA` |
| Mural | `PATCH /api/notices` (arquivar), `POST /api/notices/[id]/ack` | 404 `NOT_FOUND` |
| Ajustes e férias | `POST /api/{adjustments,vacations}/[id]/{review,cancel}` | 404 |
| Sobreaviso | `POST` e `PATCH /api/on-call` | 404 `NOT_FOUND` |
| Espelho | `POST /api/timesheets/close`, `POST /api/timesheets/[id]/sign` | 404 |
| Convite | `POST /api/invitations` | 404 |
| Totem | `POST` e `PATCH /api/totem/devices`, `POST /api/totem/pin`, `POST /api/totem/lockouts` | 404 |
| Biometria (LGPD) | `POST /api/lgpd/biometrics/{consent,enroll,revoke}` | 404 |
| Aprovações | `POST /api/approvals/batch-review` | 200, com cada item em `failed`: "Solicitação não encontrada." |
| Lembrete de assinatura | `POST /api/approvals/remind-unsigned` (empresa de outra organização) | 404 `COMPANY_NOT_FOUND` |
| Pedidos para colaborador de outra organização | `POST /api/{adjustments,vacations,punches}` | 403 `EMPLOYEE_INACTIVE` |
| Documentos | `GET /api/pdf/punch/[id]`, `GET /api/pdf/timesheet/[id]`, `GET /api/payroll/export` | 404 |
| Fiscal | `GET /api/fiscal/{afd,aej}` | 422 |

**Organização ativa forjada:**

| Tentativa | Resposta |
|---|---|
| Cookie `np_active_org_id` de uma organização sem vínculo | Ignorado: a sessão usa o vínculo real, sem leitura nem gravação na outra organização |
| `organizationId` de outra organização no corpo | 403 `ORG_MISMATCH` |
| Cabeçalho `x-active-org` diferente do cookie | 409 `ORG_CHANGED` |

**Papéis dentro da organização:**

| Ator | Rotas | Resposta |
|---|---|---|
| manager | Cadastros, convite, fechamento, folha, AFD, AEJ, totem | 403 |
| employee | Painel ao vivo, sobreaviso, publicar aviso, cadastros, revisar o próprio ajuste | 403 |
| employee | PDF da marcação de um colega | Igual a ID inexistente (404) |
| employee | Qualquer página `/painel/*` | Redireciona para `/ponto` |
| manager | `/painel/{cadastros,relatorios,fiscal,fechamento,totens,auditoria}` | Redireciona para `/painel` |

### Totem com várias réplicas (A07-03)

O totem não guarda estado de autorização na aplicação: a chave do dispositivo, o código TOTP e o resgate do código são conferidos no banco a cada requisição. Por isso, o comportamento é o mesmo com uma réplica ou com várias. A spec `e2e/21-totem-replicas.spec.ts` mantém isso como regressão, com uma segunda réplica do mesmo build.

| Cenário | Resultado |
|---|---|
| Mesmo QR apresentado ao mesmo tempo nas duas réplicas | um 201 e um 409 `TOTP_REPLAYED`, uma única marcação |
| Reenvio com a mesma chave de idempotência na outra réplica | mesmo NSR, nenhuma marcação nova |
| Revogação feita numa réplica | a outra recusa QR e kiosk com 401 na hora |
| Navegador pareado recarregado ou sem conexão | a chave continua no `localStorage` e o QR volta com a conexão |
| Revogação com a tela aberta | na renovação do QR a tela mostra "Chave do Totem inválida ou dispositivo revogado." e para de exibir código; a chave fica até alguém desparear |
| Desparear | apaga a chave e volta à tela de pareamento |

Qualquer cache por instância de dispositivo, QR ou resgate quebra a revogação imediata e o bloqueio de reuso entre réplicas; a spec detecta isso.
