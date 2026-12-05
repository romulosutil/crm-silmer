# Backup off-host do CRM Silmer — INT-3 / T07.3

Decisão: [ADR 106](../../docs/adr/106-backup-off-host-no-mel-via-tailscale.md).
Origem: [RFC 023](../../docs/rfc/023-backup-externo-e-recuperacao-do-crm-e-n8n.md),
[issue #3](https://github.com/romulosutil/crm-silmer/issues/3),
[gate](../recovery/drill-gate.json) e [runbook](../recovery/RUNBOOK.md).

## Visão geral

```text
VPS (EasyPanel)                                   mel (Tailscale)
┌────────────────────────────┐   tailnet, só     ┌───────────────────────────┐
│ silmer-backup (agente)     │   tcp:8000        │ rest-server --append-only │
│  pg_dump ×3, tar ×2,       │ ───────────────▶  │ /srv/silmer-backup/rest   │
│  rclone dos buckets,       │  restic copy      │ timers: forget/prune,     │
│  manifesto + ledger        │                   │ check e frescor (alerta)  │
│  fila local = repo restic  │                   └───────────────────────────┘
└────────────────────────────┘
```

- O agente roda de hora em hora (minuto `BACKUP_MINUTE`, padrão `5`), grava um
  snapshot no **repositório local de fila** (`/state/queue-repo`) e depois
  executa `restic copy` para o repositório no mel. Se o mel estiver fora, os
  snapshots ficam na fila e sobem na próxima execução bem-sucedida.
- O rest-server do mel roda com `--append-only` e `--private-repos`: a
  credencial da VPS só lê e acrescenta; não apaga nem reescreve.
- Retenção, `prune` e `check` rodam só no mel, com acesso direto ao disco.
- A VPS alcança apenas `100.68.136.88:8000` (tag `tag:silmer-backup`; ACL da
  tailnet com teste de negação para SSH e demais portas).

## Fontes cobertas

| Fonte                                          | Artefato no snapshot                 | Forma                                   |
| ---------------------------------------------- | ------------------------------------ | --------------------------------------- |
| `espectro-mvp/silmer-postgres` (PG 17)         | `dumps/crm.dump`                     | `pg_dump -Fc`, papel `pg_read_all_data` |
| `schedule/n8n-db` (PG 17)                      | `dumps/n8n.dump`                     | `pg_dump -Fc`                           |
| `schedule/silmer-evolution-db` (PG 16)         | `dumps/evolution.dump`               | `pg_dump -Fc`                           |
| volume `schedule/n8n` `data`                   | `volumes/n8n-data.tar`               | `tar` ordenado, somente leitura         |
| volume `schedule/silmer-evolution` `instances` | `volumes/evolution-instances.tar`    | `tar` ordenado, somente leitura         |
| RustFS `crm-silmer-arquivos`                   | `/state/mirror/crm-silmer-arquivos/` | `rclone sync`, credencial read-only     |
| RustFS bucket da mídia do chat                 | `/state/mirror/<bucket>/`            | idem                                    |
| ledger de exclusões                            | `ledger/deletions.ndjson`            | cumulativo, ver abaixo                  |
| manifesto                                      | `manifest.json`, `buckets/*.sha256`  | ver abaixo                              |

Fora do backup, por desenho: chaves e segredos (vão para o escrow), mídia
transitória em `/tmp/crm-silmer-media` e spool `/var/lib/crm-chat-media`
(TTL e staging; ver ADR 106).

## Layout do snapshot

Cada execução produz **um** snapshot restic com dois caminhos:

```text
/state/work/current/               # caminho fixo, para o restic deduplicar entre execuções
  manifest.json
  dumps/{crm,n8n,evolution}.dump
  volumes/{n8n-data,evolution-instances}.tar
  buckets/<bucket>.sha256          # "<sha256>  <key>" ordenado por key
  ledger/deletions.ndjson
/state/mirror/<bucket>/<key>       # espelho dos objetos
```

Tags restic: `silmer`, `run:<runId>`, `schema:1`. Host: `silmer-vps`.
`runId` = horário UTC de início no formato `YYYYMMDDTHHMMSSZ`.

## `manifest.json` (schema 1)

```json
{
  "schemaVersion": 1,
  "runId": "20261205T180500Z",
  "startedAt": "2026-12-05T18:05:00.000Z",
  "finishedAt": "2026-12-05T18:07:12.000Z",
  "consistencyPoint": "2026-12-05T18:05:01.000Z",
  "artifacts": [
    {
      "path": "dumps/crm.dump",
      "kind": "pg_dump",
      "source": "crm",
      "bytes": 123,
      "sha256": "…",
      "tocEntries": 456
    }
  ],
  "buckets": [
    {
      "name": "crm-silmer-arquivos",
      "objects": 10,
      "bytes": 999,
      "listSha256": "…",
      "hashFile": "buckets/crm-silmer-arquivos.sha256"
    }
  ],
  "ledger": { "entries": 3, "sha256": "…", "oldestAt": "…" },
  "tools": { "pg_dump": "17.x", "restic": "0.x", "rclone": "1.x" }
}
```

- `consistencyPoint` = instante em que o dump do CRM começou; é o ponto usado
  para medir RPO.
- `listSha256` = SHA-256 do conteúdo de `hashFile`.
- O manifesto e os logs nunca contêm valores de linhas, nomes de clientes,
  telefones, URLs com credencial ou segredos. Chaves de objeto são caminhos
  opacos (`orders/<uuid>/<uuid>`); mesmo assim os **logs** só mostram contagens.

## Ledger de exclusões (`deletions.ndjson`)

Requisito: `deletion_tombstones` (T06.3; EASYPANEL-TOPOLOGY §10). Mapa das
exclusões do CRM: só duas precisam de ledger; as demais são limpezas por TTL
que se rearmam sozinhas depois do restore (ADR 106).

Uma linha JSON por exclusão, append-only, sem PII:

```json
{"v":1,"kind":"object","bucket":"crm-silmer-arquivos","key":"orders/<uuid>/<uuid>","detectedAt":"…","runId":"…"}
{"v":1,"kind":"order_file","orderId":"<uuid>","fileId":"<uuid>","deletedAt":"…","runId":"…"}
{"v":1,"kind":"user","userId":"<uuid>","deletedAt":"…","runId":"…"}
```

- `object`: chave que estava no espelho na execução anterior e sumiu do bucket
  (cobre remoção e substituição de arte final, e limpeza de rascunhos do chat).
- `order_file`: `crm.audit_events` com `action='order.file.remove'`
  (`target_id`=pedido, `version`=arquivo) desde a marca d'água anterior.
- `user`: `crm.audit_events` com `action='identity.user.deleted'`.
- Entradas com mais de 40 dias são descartadas (cobre a cópia diária mais
  antiga, 35 dias).
- No restore, o ledger vem **sempre do snapshot mais recente**, qualquer que
  seja o ponto restaurado; a reaplicação é idempotente (404/linha inexistente
  contam como sucesso).

## Variáveis do agente

| Variável                                             | Uso                                                       |
| ---------------------------------------------------- | --------------------------------------------------------- |
| `CRM_DATABASE_URL`                                   | papel `silmer_backup` com `pg_read_all_data`              |
| `N8N_DATABASE_URL`                                   | idem no `n8n-db`                                          |
| `EVOLUTION_DATABASE_URL`                             | idem no `silmer-evolution-db`                             |
| `N8N_DATA_DIR`                                       | bind read-only do volume do n8n (padrão `/sources/n8n`)   |
| `EVOLUTION_INSTANCES_DIR`                            | bind read-only (padrão `/sources/evolution-instances`)    |
| `RUSTFS_ENDPOINT`                                    | `http://schedule_rustfs:9000` (rede interna)              |
| `RUSTFS_ACCESS_KEY_ID` / `RUSTFS_SECRET_ACCESS_KEY`  | chave read-only dos buckets do CRM                        |
| `RUSTFS_MEDIA_BUCKETS`                               | buckets que usam o segundo par (mídia do chat)            |
| `RUSTFS_MEDIA_ACCESS_KEY_ID` / `…_SECRET_ACCESS_KEY` | segundo par, quando a credencial do bucket é outra        |
| `BACKUP_BUCKETS`                                     | lista separada por vírgula                                |
| `RESTIC_PASSWORD`                                    | senha dos repositórios (escrow, dois custodians)          |
| `RESTIC_REMOTE_REPOSITORY`                           | `rest:http://<user>:<senha>@100.68.136.88:8000/<user>/`   |
| `TS_AUTHKEY`                                         | auth key da tag `tag:silmer-backup` (só no primeiro boot) |
| `ALERT_NTFY_URL`                                     | tópico ntfy; mensagem sem PII                             |
| `BACKUP_MINUTE`                                      | minuto da execução horária (padrão `5`)                   |
| `LOCAL_KEEP_HOURLY`                                  | snapshots mantidos na fila local (padrão `72`)            |

Estado persistente em `/state` (volume): `tailscale/`, `queue-repo/`,
`mirror/`, `ledger/`, `status.json`.

## `status.json`

```json
{
  "lastRunId": "…",
  "lastLocalSuccessAt": "…",
  "lastRemoteSuccessAt": "…",
  "pendingRemoteSnapshots": 0,
  "lastError": null,
  "consecutiveFailures": 0
}
```

`lastError` guarda apenas um código (`PG_DUMP_FAILED:crm`, `REMOTE_UNREACHABLE`,
`BUCKET_SYNC_FAILED`, …), nunca a mensagem bruta do erro.

Bucket que falha não derruba o ciclo: ele fica fora daquele snapshot (o
manifesto lista só os buckets copiados), o índice anterior é mantido para a
detecção de exclusões na próxima cópia boa, e bancos, volumes e demais buckets
seguem para o mel. O ciclo sai com `2` e alerta `BUCKET_SYNC_FAILED:<bucket>`.
O log `step.failed` traz um `reason` fixo (`ACCESS_DENIED`, `NO_SUCH_BUCKET`,
`INVALID_ACCESS_KEY`, `SIGNATURE_MISMATCH`, `DNS`, `CONNECT`, `TIMEOUT`, `TLS`
ou `UNKNOWN`) derivado do stderr, sem repetir a mensagem.

## Alertas

- Agente: qualquer etapa falha → ntfy com título `Silmer backup: <código>`.
  Falha só no envio ao mel → alerta `REMOTE_UNREACHABLE` uma vez por hora,
  enquanto a fila crescer.
- mel (timer de 15 min): último snapshot com mais de 75 min, rest-server fora
  ou `check` com erro → ntfy. Este é o alarme que funciona com a VPS fora.

## Ativação inicial (05/12/2026)

Primeira ativação aprovada pelo proprietário com as credenciais já usadas
pelos apps (dono dos bancos e chaves do RustFS da API e da mídia do chat),
copiadas no próprio EasyPanel sem passar por terceiros. Pendência rastreada:
trocar por papel `pg_read_all_data` em cada banco e chaves read-only no
RustFS.
