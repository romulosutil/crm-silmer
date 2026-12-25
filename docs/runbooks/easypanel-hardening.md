# Controles operacionais do EasyPanel

Rastreabilidade: INT-3 / OPS-CHK-01, PRV-01 e regra técnica 15 de
[RULES](../../RULES.md). Complementa a [topologia](../../EASYPANEL-TOPOLOGY.md)
e não aprova os gates de produção ou recuperação.

## Acesso administrativo

Antes de restringir a porta direta, validar o certificado e o login pelo
HTTPS já configurado no painel. Ativar MFA com o titular, guardar os meios de
recuperação no local privado aprovado e manter contas individuais. Não guardar
QR, senha, códigos ou tokens em evidências ou no repositório.

Configurar Traefik > Proxies fidedignos conforme os proxies que se conectam
diretamente à VPS. Na conferência de 08/12/2026, os destinos principais
resolviam diretamente para a VPS: foi desativada a confiança em qualquer
origem, sem CIDRs adicionais. O ajuste reinicia brevemente o Traefik.
Uma futura adoção de proxy externo exige rever essa lista antes do corte.

Desativar “Servir no endereço IP” não basta para fechar a porta Docker
publicada. O bloqueio abaixo atua antes do NAT, sem editar chains geradas pelo
Docker, preservando conexões internas, SSH e as portas HTTP/HTTPS da borda.
Ele não substitui VPN/allowlist administrativa nem o firewall do provedor.

### Conferir os webhooks de implantação

Antes de bloquear a porta direta ou alterar o domínio do painel, compare os
webhooks de API, edge e worker no GitHub com os respectivos destinos de
implantação no EasyPanel. Use o domínio HTTPS do painel com verificação do
certificado. A URL de implantação contém um token e deve ser comparada sem
aparecer em logs, evidências ou commits.

Em 25/12, os webhooks da API e do edge ainda usavam a porta HTTP direta. O
GitHub registrava HTTP 502 de conexão, enquanto o webhook HTTPS do worker
recebia HTTP 200. A correção atualizou o destino e ativou a verificação TLS
dos dois webhooks, preservando os serviços e a assinatura configurada.

Confirme a entrega no primeiro push de uma revisão aprovada. No EasyPanel,
confira a revisão efetiva dos três serviços e a prontidão conforme o
[runbook de release](easypanel-release.md#verificação-por-release).

### Instalar o bloqueio da porta direta

Confirmar a interface pública com `ip -o route show default`. O script usa
`eth0`, observado na VPS; em outro host, ajustar `PANEL_PUBLIC_INTERFACE` na
unidade antes de instalar. O operador precisa de console administrativo e de
um caminho HTTPS de recuperação já validado.

```sh
install -m 0700 ops/easypanel/block-panel-http.sh /usr/local/sbin/silmer-panel-http-firewall
install -m 0644 ops/easypanel/silmer-panel-http-firewall.service /etc/systemd/system/
sh -n /usr/local/sbin/silmer-panel-http-firewall
systemd-analyze verify /etc/systemd/system/silmer-panel-http-firewall.service
systemctl daemon-reload
systemctl enable --now silmer-panel-http-firewall.service
```

A unidade executa o bloqueio antes do Docker no boot. Não habilitar o UFW
indiscriminadamente nem restaurar um dump completo de regras sobre um host
compartilhado. O script acrescenta apenas o DROP da porta TCP 3000 na interface
pública, para IPv4 e IPv6, e não duplica a regra ao ser repetido.

Conferir `systemctl is-active` e `systemctl is-enabled` da unidade, as regras
`silmer-panel-https-only` em `iptables` e `ip6tables`, e os contadores do DROP.
De uma rede externa, a porta 3000 deve deixar de responder, enquanto o painel
HTTPS, o CRM ready e o n8n continuam acessíveis. Nunca registrar cookies ou
corpos de rotas de negócio para essa checagem.

Em 08/12, essas verificações passaram: requisição externa à porta 3000
expirou; painel HTTPS, CRM ready e n8n retornaram 200. Sintaxe shell e unidade
systemd foram validadas no host; execução repetida manteve uma regra por família.
O servidor não foi reiniciado: a unidade está habilitada, mas o boot completo
não foi ensaiado nesta manutenção. Flush externo de firewall exige reaplicar
o script e repetir a verificação externa.

Uma reversão exige primeiro um caminho administrativo validado e autorização
específica para reabrir HTTP. Desabilitar a unidade não remove as regras já
aplicadas: removê-las pelo mesmo seletor `-D PREROUTING`, na tabela `raw`, em
ambas as famílias. Não remover as outras regras do host.

## Limites da API

Na conferência de 08/12, a API recebeu 1536 MiB e 1 CPU, dentro da faixa da
topologia. Após salvar Resources, é necessário implantar para efetivar.
Antes dessa implantação, conferir a revisão da branch e o CI; não trocar
silenciosamente o release para aplicar um ajuste de recursos.

Conferir no container novo:

```sh
cat /sys/fs/cgroup/memory.max /sys/fs/cgroup/cpu.max
```

Valores observados: `1610612736` e `100000 100000`. Prontidão pública 200 após
a implantação. Isso não certifica capacidade sob carga nem o orçamento global
da VPS. Reservas e limites dos outros serviços precisam de avaliação própria.

## Backup da mídia

O agente dedicado precisa ler os objetos e listar cada bucket que espelha.
`GetObject` sozinho não permite o `ListObjects` utilizado pelo rclone.
Confirmar bucket, endpoint e identidade por hash, sem imprimir chaves, nomes
de objetos ou conteúdos. Reproduzir a negativa somente com leitura.

Uma conta de serviço pode ter política incorporada: consultar a conta efetiva
antes de modificar a política nomeada. Em 08/12, foi acrescentado somente
`s3:ListBucket` ao bucket de mídia nessa política incorporada, com consentimento
específico. `GetObject`, chave, validade e demais propriedades foram preservados.
O ajuste não concede escrita, exclusão ou outros buckets. A API compartilha
essa credencial e também pode listar o bucket após a alteração; uma futura
separação das credenciais exige procedimento próprio.

Validar um ciclo completo fora da janela do agendador e sob o mesmo usuário
do agente, sem iniciar um segundo daemon ou expor stderr de ferramentas com
credenciais. Antes do ciclo manual, confirmar que o agendado não está rodando;
o agente existente usa área de trabalho compartilhada, sem lock global.

O ciclo manual de 08/12 terminou com código 0, `localOk=true`, `remoteOk=true`,
`errors=[]` e `pendingRemoteSnapshots=0`, incluindo arquivos de pedidos e mídia
do chat. O agendamento foi preservado. Esse resultado comprova coleta e cópia
daquele ciclo, não restauração ou cumprimento de RPO/RTO. Restore continua
sujeito ao [runbook de recovery](../../ops/recovery/RUNBOOK.md), em ambiente
isolado, com chaves e ledger, sem sobrescrever a produção.

Referências: [Docker e firewalls](https://docs.docker.com/engine/network/packet-filtering-firewalls/),
[políticas RustFS](https://docs.rustfs.com/en/security-compliance/iam/policies),
[contas de serviço RustFS](https://docs.rustfs.com/en/security-compliance/iam/sts).
