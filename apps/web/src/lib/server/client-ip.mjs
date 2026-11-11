import { AsyncLocalStorage } from "node:async_hooks";
import { isIP, SocketAddress } from "node:net";

const proxyClientIpHeader = "x-flowforge-client-ip";

// The unbundled HTTP server and Next's server bundles share this request context.
const contextKey = Symbol.for("flowforge.auth.clientIp");
/** @type {AsyncLocalStorage<string>} */
const clientIpContext = (globalThis[contextKey] ??= new AsyncLocalStorage());

/** @param {string | string[] | undefined} value */
function normalizeIp(value) {
  if (typeof value !== "string") return null;
  const ip = value.trim();
  if (ip.includes("%")) return null;
  const family = isIP(ip);
  if (family === 4) return ip;
  if (family !== 6) return null;
  const address = new SocketAddress({ address: ip, family: "ipv6" }).address;
  return address.startsWith("::ffff:") ? address.slice("::ffff:".length) : address;
}

/** @param {{TRUST_PROXY?: string, TRUSTED_PROXY_IPS?: string}} env */
export function createClientIpResolver(env) {
  const { TRUST_PROXY: trustProxy = "false", TRUSTED_PROXY_IPS: proxyIps } = env;
  if (trustProxy !== "true" && trustProxy !== "false") {
    throw new Error("TRUST_PROXY must be true or false.");
  }
  const trusted = trustProxy === "true";
  const allowedPeers = new Set(trusted ? (proxyIps ?? "").split(",").map(normalizeIp) : []);
  if (trusted && allowedPeers.has(null)) {
    throw new Error("TRUST_PROXY=true requires TRUSTED_PROXY_IPS with exact proxy IP addresses.");
  }

  /**
   * @param {string | undefined} remoteAddress
   * @param {import("node:http").IncomingHttpHeaders} headers
   */
  return (remoteAddress, headers) => {
    const peer = normalizeIp(remoteAddress);
    if (!trusted) return peer;
    if (!peer || !allowedPeers.has(peer)) return null;
    return normalizeIp(headers[proxyClientIpHeader]);
  };
}

/**
 * @template T
 * @param {string} ip
 * @param {() => T} handle
 */
export function runWithClientIp(ip, handle) {
  return clientIpContext.run(ip, handle);
}

export function getRequestClientIp() {
  const ip = clientIpContext.getStore();
  if (!ip) throw new Error("Auth requires the FlowForge HTTP server request context.");
  return ip;
}
