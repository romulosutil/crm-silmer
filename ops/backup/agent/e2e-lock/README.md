# Native FD lock gate — OPS-BACKUP-LOCK-01

This is a local, synthetic Linux regression for the backup agent's kernel lock.
It does not restore production data, send alerts, deploy, contact the VPS or read
private configuration. It requires a matching local Docker daemon at
`unix:///var/run/docker.sock`, Python 3 and the normal build network access.

Run from any directory after placing this folder below `ops/backup/agent/`:

```bash
ops/backup/agent/e2e-lock/run.sh --isolated-local \
  --output /tmp/silmer-backup-native-evidence
```

An explicit `--context /path/to/ops/backup/agent` supports reviewing a scratch
copy. The context must contain Dockerfile and `src/cycle-lock.mjs`. The Dockerfile
is built without version/checksum overrides. No host npm installation is needed.
The optional output folder contains only source hashes, image identity,
versions, booleans, counts and cleanup status. `--export-image /path/new.tar` optionally saves the same local image for a subsequent Trivy scan; that archive is not telemetry, must not be uploaded as evidence, and must be removed by its caller after scanning.

The runner creates one image tag, an internal network and two labelled
containers with names ending in `qa-lock`. PostgreSQL uses a pinned image,
trust authentication solely on that private fixture network and tmpfs data.
No port is published. The agent uses a read-only root filesystem, tmpfs scratch,
no capabilities and no-new-privileges. It does not mount the Docker socket.
Cleanup checks each resource's unique owner label before removing it, and
records remaining owned container/network/volume counts in cleanup.json. A failed
Docker read produces `null` and a failing exit status; removal failures also fail
the gate. It
never runs prune or removes resources by a broad name prefix.

## What passes

For each executable `pg_dump`, `pg_restore`, `psql`, `restic`, `rclone` and `tar`:

1. A Node parent acquires the actual cycle lock helper and launches the real
   executable through the agent's `runCommand`, inheriting its lock as FD3.
2. The controller observes the executable via `/proc`, waits for it to remain
   active and compares FD3's inode/device with the lock file.
3. Another open file description fails to acquire the lock.
4. SIGKILL terminates only the Node parent. The tool must remain alive, keep the
   same FD3 and continue blocking the independent contender.
5. After terminating the tool, the contender must acquire the lock.

Workloads are bounded synthetic fixtures: pg_dump waits for a lock on a one-row
fixture table; psql executes a synthetic pg_sleep; pg_restore waits for its FIFO input; restic backs up an 8 MiB random file to a local repository with
upload throttling; rclone copies that file locally with bandwidth throttling;
tar waits for a FIFO archive consumer. These modes prove FD inheritance and
kernel-lock lifetime for those executables. They do not prove external S3,
Tailscale, WhatsApp, restore integrity, provider quotas or delivery of alerts.

A subprocess that closes inherited FD3 must fail this gate. A future tool that
forks independent descendants needs an additional descendant-lifetime scenario.
A machine without /proc or a mismatching daemon fails closed. Inspecting /proc
inside the private container requires no host PID namespace or ptrace grant.

The runner also compares SHA-256 values read from `/app` inside the built image
with the reviewed source manifest. A matching local image ID alone does not
prove source correspondence.

## Evidence and known scope

The final reviewed source passed all six cases locally on 15/12/2026. The runner
verified the source hashes inside the image and recorded zero remaining owned
containers, networks and volumes. Versions: PostgreSQL clients17.12,
restic0.20.0, rclone1.76.0 and GNUtar1.34. Download checksums were preserved.
The local image ID in the generated manifest is not a published registry digest
or production-release proof. Reproduce against the current commit before rollout.

The workflow uses the checkout/setup-node/Trivy/upload-artifact pins and scan
policy from the current CRM CI. It scans the same exported image archive with
`CRITICAL`, `ignore-unfixed:true`, `exit-code:1`. CI must validate the scan;
failure is not converted to skip. The archive is removed and excluded from the
uploaded evidence directory.

Rastreio: INT-3 / OPS-CHK-01 / T07.3. Recovery and alert-delivery gates stay open.
