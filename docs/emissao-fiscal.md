# Emissão fiscal do Neuro Ponto

## Escopo

A implementação segue os leiautes [AFD 004](https://www.gov.br/trabalho-e-emprego/pt-br/assuntos/inspecao-do-trabalho/fiscalizacao-do-trabalho/leiaute-do-arquivo-fonte-de-dados-afd.pdf) e [AEJ 002](https://www.gov.br/trabalho-e-emprego/pt-br/assuntos/inspecao-do-trabalho/fiscalizacao-do-trabalho/leiaute-do-arquivo-eletronico-de-jornada-aej.pdf). As [orientações do MTE](https://www.gov.br/trabalho-e-emprego/pt-br/assuntos/inspecao-do-trabalho/fiscalizacao-do-trabalho/Perguntas%20e%20Respostas%20REP) esclarecem os responsáveis, a assinatura destacada, a numeração do INPI, o CPF e os pares da jornada.

O escopo atual cobre estabelecimentos com CNPJ numérico, marcações on-line e arquivos assinados no servidor. A validação interna não comprova a homologação do produto. A assinatura do comprovante PDF exige um fluxo próprio.

## Habilitação

1. Registrar o programa no INPI. Conferir o documento, a versão do software, a titularidade e os dados dos responsáveis pelo REP-P e pelo PTRP. A verificação documental é manual. O sistema confere a correspondência do arquivo pelo SHA-256 após essa análise.
2. Usar um ambiente Node 24 com OpenSSL 3 compatível com CAdES, utilitário zip e diretório temporário privado com espaço para o TXT e o ZIP. O teste de integração também usa unzip. Cada emissão mantém o conteúdo em memória. Dimensionar o processo para os maiores períodos previstos.
3. Manter documentos e chaves fora do projeto e de diretórios públicos. Definir as variáveis do servidor indicadas em [.env.example](../.env.example). Nunca expor essas variáveis ao navegador.
4. Provisionar o cadastro fiscal somente após conferir os dados do estabelecimento. Antes da primeira emissão, validar o acesso aos arquivos, a cadeia ICP-Brasil e as listas de revogação. Homologar o par TXT/P7S com os responsáveis fiscais. Em caso de renovação, validar novamente o certificado e atualizar sua impressão digital.

| Configuração | Valor esperado |
|---|---|
| `REP_INPI` e `REP_INPI_DOCUMENT` | Registro no formato BR 51 AAAA NNNNNN-D e caminho absoluto do certificado de registro do software |
| `FISCAL_TIME_ZONE` | Fuso IANA de geração do arquivo. A marcação usa o fuso capturado na filial |
| `REP_DEVELOPER_ID` e `PTRP_DEVELOPER_ID` | CPF ou CNPJ numérico do respectivo desenvolvedor |
| `PTRP_DEVELOPER_NAME` e `PTRP_DEVELOPER_EMAIL` | Identificação do desenvolvedor do programa de tratamento |
| `REP_*` e `PTRP_*` | Para cada responsável configurar `CERT_PEM`, `KEY_PEM`, `CHAIN_PEM`, `CERT_SHA256` e, para chave cifrada, `PASSWORD_FILE`. A impressão SHA-256 é do certificado em DER. Os demais valores são caminhos absolutos |
| `ICP_BRASIL_ROOTS_PEM` | Somente raízes ICP-Brasil autênticas conferidas pelo operador, sem autoridades de teste |
| `ICP_BRASIL_CRL_PEM` | Listas de revogação atualizadas para toda a cadeia. O operador mantém a atualização |
| `CLOSURE_HMAC_KEY` | Chave privada da instalação. A autenticação do registro da emissão usa um contexto separado do fechamento |

A implementação usa certificado e chave em arquivos PEM, com CPF ou CNPJ no final do CN após dois-pontos. Outros formatos de identificação, token A3, HSM ou assinatura remota precisam de integração específica. Não enviar o material privado pelo chat. O vínculo de confiança depende da origem verificada do arquivo de raízes e da proteção do servidor.

## Cadastro no PostgreSQL

O operador de implantação confere a documentação e insere o registro em `public.rep_registrations` por canal administrativo seguro. As contas do aplicativo não podem inserir ou modificar esses registros. Conservar evidência da conferência.

- `company_id` e `organization_id` identificam a empresa e sua organização. Conferir a unicidade do estabelecimento no ambiente.
- `inpi` recebe os 13 dígitos do registro. `inpi_document_sha256` recebe o hash hexadecimal minúsculo dos bytes do documento conferido.
- `developer_id` e `ptrp_developer_id` identificam os desenvolvedores. `service_location`, `zone` e, quando aplicável, `cno` identificam o local de prestação, o fuso e a obra.
- `registered_by` identifica o responsável autorizado. Deve ser proprietário, administrador ou RH ativo com CPF inequívoco no cadastro de empregado ou em `np_fiscal.operators`. Alterações cadastrais de empresas habilitadas também exigem responsável identificado.
- `verified_from` determina o primeiro dia de histórico conferido. Não antecipar a data sem evidências. A habilitação registra a inclusão do estabelecimento e dos empregados ativos na data efetiva, sem retroagir esses eventos.

A migration preserva as batidas anteriores, com o fuso disponível na filial na instalação. Consulte `reconstructed` em `rep_fiscal_records` para separar essa origem. Não é possível deduzir mudanças antigas de fuso, eventos históricos ausentes ou responsáveis que não foram armazenados. Se houver divergência, interromper a habilitação e reconciliar as fontes. Os espelhos anteriores sem escala congelada exigem tratamento histórico próprio.

A gravação de ponto e os eventos cadastrais utilizam o mesmo contador por empresa. As operações de relógio e disponibilidade dependem de uma fonte operacional confiável. A função privada `np_fiscal.record_event` recebe empresa, tipo, fuso e dados. Para o tipo 4 usar `actorCpf` e `adjustedAt`. Para o tipo 6 usar `event` com o código do evento. A função grava o instante do servidor. Para registrar eventos ocorridos durante indisponibilidade é necessário integrar a fonte de monitoramento e reconciliar os instantes. Não há monitor automático nesta etapa.

## Conferência dos arquivos

- O AFD valida a cadeia fiscal das marcações com o hash anterior preservado no banco. O hash interno do comprovante continua separado. Na geração da versão 004 o CRC usa KERMIT. O identificador do INPI recebe espaços à direita no AFD.
- O AEJ usa espelhos fechados, vínculos do período, pares efetivos, motivos de ajustes e movimentos do banco de horas da competência. A data dos movimentos mensais é o fim da competência. Desconsiderações usam sequência zero. O número do par das marcações válidas recomeça a cada jornada.
- Informar as matrículas eSocial para múltiplos vínculos do mesmo CPF. Cadastrar horário contratual real, intervalo fixo quando houver e DSR quando fixo. O sistema bloqueia escalas sem horários ou jornadas incompletas. Confirmar a duração contratual com redução noturna nos casos aplicáveis. DSR variável e folga compensatória de feriado exigem classificação explícita na fonte. Não presumir que toda folga seja DSR. Férias e abonos não são codificados como falta injustificada.
- Os geradores usam ISO-8859-1 e CRLF. Antes da assinatura, o validador relê os bytes gerados. A assinatura é CAdES-BES destacada, com verificação do certificado e do conteúdo. O ZIP contém o TXT e o arquivo com sufixo .txt.p7s. Não converter a codificação após a emissão.
- O banco confere o usuário, a organização, o manifesto autenticado e a versão dos dados antes de liberar o ZIP. O histórico comprova emissão, não o recebimento pelo navegador. O campo de contagem registra o total de marcações. Os hashes do TXT, da assinatura e do certificado ficam separados.

## Testes e limites

Executar `npm test`, `npm run test:integration` em Supabase descartável e `npm run build`. As credenciais do banco, inclusive a chave de fechamento, precisam corresponder a essa instância. Os testes fiscais usam uma autoridade local temporária, rejeitam conteúdo alterado e certificados revogados e conferem a paginação além de mil marcações. O ambiente de testes não substitui a verificação externa da assinatura ICP-Brasil ou a revisão dos casos reais de jornada e histórico.
