#!/bin/sh
# Linux host rules for the FlowForge egress executor network (operator-run, root).
#
# Docker bridges NAT containers to the internet but also let them reach the
# host and every private network the host can route to. These rules make the
# executor's outbound bridge public-internet-only at the packet level, so even
# a compromised executor process cannot reach PostgreSQL, Redis, the web app,
# cloud metadata or the LAN. Application-level checks remain in place.
#
# Usage:  sudo EGRESS_OUT_SUBNET=172.31.250.0/24 ops/egress/host-firewall.sh [apply|remove]
# Idempotent: rules carry a comment tag and are replaced on each apply.
# Uses iptables' DOCKER-USER chain, which Docker evaluates before its own rules.
# Not effective on Docker Desktop (macOS/Windows), whose VM networking differs.
set -eu

SUBNET="${EGRESS_OUT_SUBNET:-172.31.250.0/24}"
TAG="flowforge-egress"
ACTION="${1:-apply}"

DENY_V4="0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12
192.0.0.0/24 192.0.2.0/24 192.88.99.0/24 192.168.0.0/16 198.18.0.0/15 198.51.100.0/24
203.0.113.0/24 224.0.0.0/4 240.0.0.0/4 168.63.129.16/32"

if [ "$(id -u)" -ne 0 ]; then echo "run as root" >&2; exit 1; fi
command -v iptables >/dev/null || { echo "iptables not found" >&2; exit 1; }

remove_tagged() {
  chain="$1"
  iptables -S "$chain" 2>/dev/null | grep -- "--comment $TAG" | sed 's/^-A /-D /' | while read -r rule; do
    # shellcheck disable=SC2086
    iptables $rule
  done
}

remove_tagged DOCKER-USER
remove_tagged INPUT
if [ "$ACTION" = "remove" ]; then echo "removed $TAG rules"; exit 0; fi

iptables -N DOCKER-USER 2>/dev/null || true
# Forwarded traffic from the executor: replies allowed, private/special ranges dropped.
for cidr in $DENY_V4; do
  iptables -I DOCKER-USER -s "$SUBNET" -d "$cidr" -m comment --comment "$TAG" -j DROP
done
iptables -I DOCKER-USER -s "$SUBNET" -m conntrack --ctstate ESTABLISHED,RELATED -m comment --comment "$TAG" -j RETURN
# Traffic addressed to the host itself (bridge gateway, published ports): drop
# everything new from the executor subnet. Replies to the host's own
# connections into the executor (worker → executor) still pass.
iptables -I INPUT -s "$SUBNET" -m conntrack --ctstate NEW -m comment --comment "$TAG" -j DROP

# egress-out is IPv4-only (no enable_ipv6 in docker-compose.egress.yml), so the
# executor has no IPv6 route to filter. Re-review these rules before enabling IPv6.
echo "applied $TAG rules for $SUBNET"
