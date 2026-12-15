# syntax=docker/dockerfile:1
#
# Off-host backup agent (INT-3 / T07.3). Contract: ops/backup/README.md.
# Build context: ops/backup/agent
#   docker build -t silmer-backup-agent ops/backup/agent
#
# Every downloaded binary is pinned by version AND SHA-256, copied on
# 2026-12-05 from the official checksum files (restic SHA256SUMS, rclone
# SHA256SUMS, pkgs.tailscale.com .sha256). To bump a tool, change version and
# checksum together; the guard below rejects anything that is not 64 hex.

ARG NODE_IMAGE=node:24.20.0-bookworm-slim@sha256:ba849c60be29959425b8734d57b8b4b7d56f98edd9504c9af091d5281095a71e

FROM ${NODE_IMAGE} AS fetch

ARG TARGETARCH=amd64
ARG RESTIC_VERSION=0.20.0
ARG RESTIC_SHA256=0ccd9fa7885074a24603b051e01bf9bd8b5e45d6a1791e9d9887e9e9372107f7
ARG RCLONE_VERSION=1.76.0
ARG RCLONE_SHA256=b00f00b3266c3764413afe599d3ec316f6f43b3e0ea8a0bc1d186d2133e46df7
ARG TAILSCALE_VERSION=1.106.4
ARG TAILSCALE_SHA256=b2ed0c7b6109669d690ceef57e9112a0fc24f45c5cafacdc2ae999a91d1050f1
# PGDG archive signing key (ACCC4CF8), verified by full fingerprint.
ARG PGDG_KEY_FINGERPRINT=B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8

SHELL ["/bin/bash", "-euo", "pipefail", "-c"]

RUN if [ "${TARGETARCH}" != "amd64" ]; then \
      echo "only linux/amd64 checksums are pinned" >&2; exit 1; \
    fi; \
    for pair in "RESTIC_SHA256=${RESTIC_SHA256}" "RCLONE_SHA256=${RCLONE_SHA256}" "TAILSCALE_SHA256=${TAILSCALE_SHA256}"; do \
      if ! grep -Eq '^[0-9a-f]{64}$' <<<"${pair#*=}"; then \
        echo "build arg ${pair%%=*} must be the official 64-hex SHA-256" >&2; exit 1; \
      fi; \
    done

RUN apt-get update \
  && apt-get install -y --no-install-recommends bzip2 ca-certificates curl gnupg unzip \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /fetch
RUN mkdir -p /out/bin /out/keyrings \
  && curl -fsSLo restic.bz2 "https://github.com/restic/restic/releases/download/v${RESTIC_VERSION}/restic_${RESTIC_VERSION}_linux_amd64.bz2" \
  && echo "${RESTIC_SHA256}  restic.bz2" | sha256sum -c - \
  && bunzip2 restic.bz2 \
  && install -m 0755 restic /out/bin/restic \
  && curl -fsSLo rclone.zip "https://downloads.rclone.org/v${RCLONE_VERSION}/rclone-v${RCLONE_VERSION}-linux-amd64.zip" \
  && echo "${RCLONE_SHA256}  rclone.zip" | sha256sum -c - \
  && unzip -q rclone.zip \
  && install -m 0755 "rclone-v${RCLONE_VERSION}-linux-amd64/rclone" /out/bin/rclone \
  && curl -fsSLo tailscale.tgz "https://pkgs.tailscale.com/stable/tailscale_${TAILSCALE_VERSION}_amd64.tgz" \
  && echo "${TAILSCALE_SHA256}  tailscale.tgz" | sha256sum -c - \
  && tar -xzf tailscale.tgz \
  && install -m 0755 "tailscale_${TAILSCALE_VERSION}_amd64/tailscale" /out/bin/tailscale \
  && install -m 0755 "tailscale_${TAILSCALE_VERSION}_amd64/tailscaled" /out/bin/tailscaled \
  && curl -fsSLo pgdg.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc \
  && test "$(gpg --show-keys --with-colons pgdg.asc | awk -F: '$1 == "fpr" { print $10; exit }')" = "${PGDG_KEY_FINGERPRINT}" \
  && gpg --dearmor -o /out/keyrings/pgdg.gpg pgdg.asc

FROM ${NODE_IMAGE}

# pg_dump 17 dumps both the PG 17 and the PG 16 servers. Debian packages
# follow the repository convention (docker/runtime.Dockerfile): major pinned
# by package name plus a minimum-version assertion, because PGDG removes
# superseded patch releases from the main pool.
ARG POSTGRESQL_CLIENT_MIN_VERSION=17.0

COPY --from=fetch /out/keyrings/pgdg.gpg /usr/share/keyrings/pgdg.gpg
# ca-certificates first: the PGDG source is HTTPS and the slim base has no CAs.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && echo "deb [signed-by=/usr/share/keyrings/pgdg.gpg] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" \
    > /etc/apt/sources.list.d/pgdg.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends postgresql-client-17 tar tini \
  && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' postgresql-client-17)" ge "${POSTGRESQL_CLIENT_MIN_VERSION}" \
  && rm -rf /var/lib/apt/lists/*

COPY --from=fetch /out/bin/ /usr/local/bin/

ENV PATH=/usr/lib/postgresql/17/bin:/usr/local/bin:/usr/local/sbin:/usr/sbin:/usr/bin:/sbin:/bin \
    BACKUP_STATE_DIR=/state \
    BACKUP_APP_DIR=/app \
    HOME=/home/node \
    NODE_ENV=production

RUN pg_dump --version | grep -Eq ' 17\.' \
  && restic version >/dev/null \
  && rclone version >/dev/null \
  && tailscale version >/dev/null \
  && mkdir -p /state /sources/n8n /sources/evolution-instances \
  && chown node:node /state /sources/n8n /sources/evolution-instances \
  && chmod 0700 /state

WORKDIR /app
COPY src/ /app/
RUN chmod 0755 /app/entrypoint.sh && chmod 0644 /app/*.mjs

# tailscaled runs in userspace-networking mode, so no root and no TUN device.
# The image starts as root only so entrypoint.sh can chown the /state bind
# (EasyPanel creates it root-owned); it then drops to `node` with setpriv.
RUN command -v setpriv >/dev/null && command -v flock >/dev/null
VOLUME ["/state"]

ENTRYPOINT ["/usr/bin/tini", "-g", "--", "/app/entrypoint.sh"]
