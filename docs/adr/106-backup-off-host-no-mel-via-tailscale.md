# ADR 106 — Backup off-host no mel via Tailscale

Decisão do proprietário em 05/12/2026. Decide a
[RFC 023](../rfc/023-backup-externo-e-recuperacao-do-crm-e-n8n.md), que
propunha um bucket S3 externo. Mantém a política de custo incremental zero.
Rastreio: INT-3, T07.3, T06.3 (ledger),
[issue #3](https://github.com/romulosutil/crm-silmer/issues/3).

## Contexto

Em 05/12/2026 a produção tinha só o provedor `Local Disk`: dumps manuais do
CRM e do n8n no próprio disco da VPS, cópia semanal do volume do n8n também
local, e nenhum backup do banco e do volume da Evolution nem do RustFS. A
perda da VPS levava todos os dados e todas as cópias.

## Decisão

1. **Destino:** o mel, máquina do proprietário na tailnet, fora do provedor da
   VPS. O receptor é um `restic/rest-server` com `--append-only` e
   `--private-repos`, publicado só no IP da tailnet, porta 8000.
2. **Transporte:** um serviço `silmer-backup` no EasyPanel roda Tailscale em
   modo userspace com a tag `tag:silmer-backup`. A ACL da tailnet libera essa
   tag apenas para `mel:8000` e testa a negação de SSH e das demais portas.
   Não há SSH entre VPS e mel.
3. **Execução:** de hora em hora o agente faz `pg_dump` do CRM, do n8n e da
   Evolution com um papel `pg_read_all_data`, `tar` dos volumes do n8n e das
   instâncias da Evolution, espelha os buckets do CRM no RustFS com uma chave
   read-only, grava manifesto com SHA-256 e o ledger de exclusões, e cria um
   snapshot restic criptografado numa fila local. Em seguida copia a fila para
   o mel. Com o mel fora, a fila guarda até 72 horas e sobe quando ele volta.
4. **Retenção e integridade:** só o mel apaga: 48 horárias e 35 diárias,
   `prune` diário, `restic check` diário e leitura de 1/7 dos dados por semana.
   O restore confere o SHA-256 de cada artefato e objeto contra o manifesto.
5. **Alertas:** sem PII, via ntfy. O agente avisa falhas de etapa e de envio;
   o mel avisa se o último snapshot passar de 75 minutos, o que cobre a VPS
   fora do ar.
6. **Ledger de exclusões (T06.3):** só duas exclusões do CRM precisam ser
   reaplicadas depois de um restore: arquivo de arte removido ou substituído e
   usuário excluído pelo administrador. As demais são limpezas por TTL que se
   rearmam sozinhas sobre os dados restaurados. O agente registra chaves de
   objeto que sumiram do bucket e eventos `order.file.remove` e
   `identity.user.deleted` de `crm.audit_events`. O restore usa sempre o ledger
   do snapshot mais recente, qualquer que seja o ponto restaurado.
7. **Chaves:** a senha do restic, as chaves de criptografia do CRM, a
   `N8N_ENCRYPTION_KEY` e as credenciais da Evolution ficam em escrow fora do
   repositório e dos backups, com dois custodians: o proprietário e o sócio.

## Consequências

- O RPO de 1 hora vale enquanto o mel estiver ligado. Se a VPS for perdida
  com o mel fora, a perda vai até o último snapshot que chegou ao mel; o
  alerta de 75 minutos torna essa janela visível. Uma segunda cópia em nuvem
  (por exemplo B2) pode ser somada depois sem mudar o formato.
- Todas as cópias ficam num disco doméstico. Risco aceito pelo proprietário
  em troca do custo zero.
- A mídia transitória de `PRIVATE_MEDIA_ROOT` e o spool do chat ficam fora:
  são TTL de 7 dias e área de staging.
- O ledger por diferença de listagem só vê exclusões entre duas execuções.
  Uma exclusão feita depois do último snapshot pode voltar num restore; a
  janela é a mesma do RPO.
- A sessão do WhatsApp volta com o banco e o volume da Evolution, mas linhas
  pessoais de vendedores exigem novo pareamento, como já previsto.

Contrato operacional: [ops/backup/README.md](../../ops/backup/README.md).
