/**
 * Reviewed 2026-11-13 against IANA registries last updated 2025-10-09:
 * https://www.iana.org/assignments/iana-ipv4-special-registry
 * https://www.iana.org/assignments/iana-ipv6-special-registry
 * Parent ranges deliberately include globally reachable exceptions (fail closed).
 * IPv6 outside 2000::/3 is denied independently, including mapped/compatible,
 * NAT64, ULA, link/site-local, multicast and future allocations.
 * Add multicast/reserved IPv4 and Azure's platform VIP independently of IANA.
 * Review registry changes before each HTTP enablement/release; update boundary
 * tests with the policy. No registry download occurs in a request or worker.
 */
export const HTTP_DENIED_IPV4_CIDRS = [
  "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8",
  "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24",
  "192.31.196.0/24", "192.52.193.0/24", "192.88.99.0/24", "192.168.0.0/16",
  "192.175.48.0/24", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24",
  "224.0.0.0/4", "240.0.0.0/4", "168.63.129.16/32",
] as const;
export const HTTP_DENIED_IPV6_CIDRS = [
  "2001::/23", "2001:db8::/32", "2002::/16", "2620:4f:8000::/48", "3fff::/20",
] as const;
