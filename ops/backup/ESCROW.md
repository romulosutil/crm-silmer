# Escrow das chaves de recuperação — INT-3 / ADR 106

O backup do mel é inútil sem as chaves abaixo, e as chaves nunca entram no
Git, nos backups, em logs, tickets ou no chat com agentes. Dois custodians
guardam o pacote: o proprietário e o sócio. Cada um consegue, sozinho, abrir
o pacote numa emergência; a regra de duas pessoas vale para **criar, trocar ou
destruir** o pacote, que exige os dois presentes.

## Conteúdo do pacote

| Item                                          | Onde está hoje                                       | Por que é necessário                                        |
| --------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------- |
| Senha do restic (`RESTIC_PASSWORD`)           | env do `silmer-backup` e `/etc/silmer-backup` no mel | abrir qualquer snapshot                                     |
| Senha do usuário `silmer-vps` no rest-server  | env do `silmer-backup` e htpasswd do mel             | ler o repositório pela tailnet no restore                   |
| Ambiente do `silmer-api` e do `silmer-worker` | EasyPanel → Ambiente                                 | `ENCRYPTION_KEY` e `*_ENVELOPE_KEY` decifram colunas do CRM |
| Ambiente do `n8n`                             | EasyPanel → Ambiente                                 | `N8N_ENCRYPTION_KEY` decifra as credenciais dos workflows   |
| Ambiente da `silmer-evolution`                | EasyPanel → Ambiente                                 | API key, webhook e banco da ponte WhatsApp                  |
| Ambiente do `silmer-edge-web`                 | EasyPanel → Ambiente                                 | configuração pública do edge                                |

Variáveis que mudam por host (URLs de banco, domínios) são reescritas no
restore; as chaves de criptografia não podem mudar.

## Criar ou atualizar o pacote (os dois custodians juntos)

1. Num computador confiável, copie o texto de **Ambiente** de cada serviço da
   tabela para arquivos `silmer-api.env`, `silmer-worker.env`, `n8n.env`,
   `silmer-evolution.env` e `silmer-edge-web.env` numa pasta temporária, mais
   `restic.env` com as duas senhas do restic.
2. Empacote e cifre com uma frase-senha longa escolhida pelos dois:

   ```bash
   tar -C pasta-temporaria -cf - . | age -p > silmer-escrow-AAAAMMDD.tar.age
   ```

3. Apague a pasta temporária (`shred -u` ou lixeira esvaziada).
4. Cada custodian guarda uma cópia do `.age` em lugar próprio (gerenciador de
   senhas, pendrive cifrado ou nuvem pessoal) e a frase-senha no seu
   gerenciador de senhas. A frase-senha nunca fica junto do arquivo.
5. Registre na issue #3 só a data, o SHA-256 do arquivo e os papéis dos
   custodians (`custodian://owner`, `custodian://partner`), sem nomes de
   arquivos pessoais, locais ou valores.

Refaça o pacote sempre que uma chave da tabela mudar e pelo menos a cada
trimestre, antes do drill.

## Prova de acesso (antes do drill trimestral)

Cada custodian, separadamente, abre o pacote numa máquina limpa
(`age -d silmer-escrow-AAAAMMDD.tar.age | tar -t`) e confirma que lista os seis
arquivos. A evidência é o horário e o resultado (`ok`), sem prints do conteúdo.

## No restore

O operador decifra o pacote **só no host de recuperação**, em
`/root/silmer-escrow/` com permissão `0700`, usa os arquivos `.env` do
`drill-compose.yaml` e apaga a pasta ao destruir o host.
