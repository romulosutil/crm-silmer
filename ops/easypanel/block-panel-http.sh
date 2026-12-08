#!/bin/sh
# T00.7 / OPS-CHK-01: close direct public HTTP without changing Docker rules.
# Public interface verified on the target VPS; override only after checking it.
set -eu

task_public_interface="${PANEL_PUBLIC_INTERFACE:-eth0}"

for task_firewall in /usr/sbin/iptables /usr/sbin/ip6tables; do
  "$task_firewall" -w 5 -t raw -C PREROUTING \
    -i "$task_public_interface" -p tcp --dport 3000 \
    -m comment --comment silmer-panel-https-only -j DROP 2>/dev/null ||
    "$task_firewall" -w 5 -t raw -I PREROUTING 1 \
      -i "$task_public_interface" -p tcp --dport 3000 \
      -m comment --comment silmer-panel-https-only -j DROP
done
