import { BlockList, isIP } from "node:net";
import { z, httpExecutionRequestSchema, httpTargetUrlSchema, MAX_HTTP_ALLOWED_TARGETS } from "@flowforge/validation";
import { HTTP_DENIED_IPV4_CIDRS, HTTP_DENIED_IPV6_CIDRS } from "./non-public-ranges.js";

export const HTTP_TARGET_POLICY_ERROR_CODES = [
  "HTTP_POLICY_INVALID", "HTTP_REQUEST_UNSUPPORTED", "HTTP_TARGET_NOT_ALLOWED", "HTTP_DNS_INVALID",
  "HTTP_DNS_FAILED", "HTTP_DNS_TIMEOUT", "HTTP_DNS_ABORTED", "HTTP_ABORTED",
  "HTTP_DEADLINE_EXCEEDED", "HTTP_CONNECT_TIMEOUT", "HTTP_IDLE_TIMEOUT", "HTTP_HEADERS_TOO_LARGE",
  "HTTP_BODY_TOO_LARGE", "HTTP_TLS_FAILED", "HTTP_PEER_MISMATCH", "HTTP_CONNECTION_REJECTED",
  "HTTP_REDIRECT_BLOCKED", "HTTP_RESPONSE_INVALID",
] as const;
type PolicyErrorCode = typeof HTTP_TARGET_POLICY_ERROR_CODES[number];
export class HttpTargetPolicyError extends Error {
  constructor(readonly code: PolicyErrorCode) {
    super("HTTP target policy rejected the request.");
    this.name = "HttpTargetPolicyError";
  }
}
const reject = (code: PolicyErrorCode): never => { throw new HttpTargetPolicyError(code); };

function addCidr(list: BlockList, cidr: string): void {
  const parts = cidr.split("/");
  const address = parts[0]!;
  const family = isIP(address);
  if (parts.length !== 2 || !family || address.includes("%") || !/^\d+$/.test(parts[1]!)) return reject("HTTP_POLICY_INVALID");
  const prefix = Number(parts[1]);
  if (prefix < 0 || prefix > (family === 4 ? 32 : 128)) return reject("HTTP_POLICY_INVALID");
  list.addSubnet(address, prefix, family === 4 ? "ipv4" : "ipv6");
}
const nonPublic = new BlockList();
for (const cidr of [...HTTP_DENIED_IPV4_CIDRS, ...HTTP_DENIED_IPV6_CIDRS]) addCidr(nonPublic, cidr);
const globalV6 = new BlockList(); globalV6.addSubnet("2000::", 3, "ipv6");

export function isPublicHttpAddress(value: unknown): value is string {
  if (typeof value !== "string" || value.includes("%")) return false;
  const family = isIP(value);
  if (!family) return false;
  const type = family === 4 ? "ipv4" : "ipv6";
  return (family === 4 || globalV6.check(value, "ipv6")) && !nonPublic.check(value, type);
}

/** Per-connection resolver capability; transport supplies a bounded direct-DNS adapter. */
export interface HttpPolicyResolver {
  resolve4(hostname: string): Promise<string[]>;
  resolve6(hostname: string): Promise<string[]>;
  cancel(): void;
}
export interface HttpConnectionTarget {
  readonly address: string;
  readonly family: 4 | 6;
  readonly port: 80 | 443;
  readonly protocol: "http:" | "https:";
  readonly servername: string;
  readonly authority: string;
  readonly path: string;
  readonly autoSelectFamily: false;
  readonly followRedirects: false;
  readonly proxy: false;
  readonly rejectUnauthorized: true;
  /** Must succeed before HTTP bytes are released; accepts equivalent IPv6 spellings. */
  assertPeer(address: unknown): void;
}

type ResolverFactory = (options: Readonly<{ timeout: 2000; tries: 1 }>) => HttpPolicyResolver;
const configSchema = z.object({
  allowedTargets: z.array(httpTargetUrlSchema).max(MAX_HTTP_ALLOWED_TARGETS).default([]),
  blockedHostnames: z.array(z.string().min(1).max(253)).max(100).default([]),
  blockedCidrs: z.array(z.string().max(64)).max(100).default([]),
}).strict();

async function connectionAnswers(resolver: HttpPolicyResolver, hostname: string, signal?: AbortSignal): Promise<string[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    if (signal?.aborted) return reject("HTTP_DNS_ABORTED");
    const interrupted = new Promise<never>((_, fail) => {
      onAbort = () => fail(new HttpTargetPolicyError("HTTP_DNS_ABORTED"));
      signal?.addEventListener("abort", onAbort, { once: true });
      timer = setTimeout(() => fail(new HttpTargetPolicyError("HTTP_DNS_TIMEOUT")), 2000);
    });
    const results = await Promise.race([
      // Absolute names avoid search suffixes. No OS lookup, cache, address-family fallback or retry.
      // Attach settlement handlers before either adapter runs: a synchronous
      // throw must not orphan the other family's rejected promise.
      Promise.allSettled([
        Promise.resolve().then(() => {
          if (signal?.aborted) return reject("HTTP_DNS_ABORTED");
          return resolver.resolve4(`${hostname}.`);
        }),
        Promise.resolve().then(() => {
          if (signal?.aborted) return reject("HTTP_DNS_ABORTED");
          return resolver.resolve6(`${hostname}.`);
        }),
      ]), interrupted,
    ]);
    const addresses: string[] = [];
    for (let index = 0; index < results.length; index += 1) {
      const result = results[index]!;
      if (result.status === "rejected") {
        if (result.reason && typeof result.reason === "object" && result.reason.code === "ENODATA") continue;
        return reject("HTTP_DNS_FAILED");
      }
      if (!Array.isArray(result.value) || result.value.length > 16) return reject("HTTP_DNS_INVALID");
      for (const address of result.value) {
        if (!isPublicHttpAddress(address) || isIP(address) !== (index === 0 ? 4 : 6)) return reject("HTTP_DNS_INVALID");
        addresses.push(address);
      }
    }
    if (addresses.length === 0 || addresses.length > 16) return reject("HTTP_DNS_INVALID");
    return addresses;
  } catch (error) {
    if (error instanceof HttpTargetPolicyError) throw error;
    return reject("HTTP_DNS_FAILED");
  } finally {
    if (timer) clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
    try { resolver.cancel(); } catch { reject("HTTP_DNS_FAILED"); }
  }
}

/**
 * Policy only, not connected to the runner. secure-request.ts implements the
 * separate trusted DNS/socket capability; arbitrary callbacks are not safe clients.
 * The connector must open a fresh literal-IP socket immediately in this scope,
 * never fetch by servername, re-resolve, reuse a pool, use a proxy, or follow a
 * redirect. It must call assertPeer before sending and enforce TLS identity and
 * total/transport timeouts. These are transport acceptance gates, not promises
 * that this policy-only module has already implemented a secure HTTP client.
 */
export function createHttpTargetPolicy(rawOptions: unknown = {}) {
  const parsed = configSchema.safeParse(rawOptions);
  if (!parsed.success) return reject("HTTP_POLICY_INVALID");
  const allowed = new Set(parsed.data.allowedTargets);
  const denied = new BlockList();
  for (const cidr of parsed.data.blockedCidrs) addCidr(denied, cidr);
  const blockedHosts = parsed.data.blockedHostnames.map((host) => {
    if (!/^[a-z\d.-]+$/i.test(host) || host.endsWith(".") || host.split(".").some((label) => !/^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label))) return reject("HTTP_POLICY_INVALID");
    return host.toLowerCase();
  });
  const authorizeRequest = (rawRequest: unknown) => {
    const request = httpExecutionRequestSchema.safeParse(rawRequest);
    if (!request.success) return reject("HTTP_REQUEST_UNSUPPORTED");
    const target = new URL(request.data.url);
    if (!allowed.has(target.href) || blockedHosts.some((host) => target.hostname === host || target.hostname.endsWith(`.${host}`))) return reject("HTTP_TARGET_NOT_ALLOWED");
    return request.data;
  };
  return Object.freeze({
    authorizeRequest,
    async withConnectionTarget<T>(rawRequest: unknown, createResolver: ResolverFactory,
      connector: (target: HttpConnectionTarget) => Promise<T>, signal?: AbortSignal): Promise<T> {
      const request = authorizeRequest(rawRequest);
      const target = new URL(request.url);
      if (signal?.aborted) return reject("HTTP_DNS_ABORTED");
      let resolver: HttpPolicyResolver;
      try { resolver = createResolver(Object.freeze({ timeout: 2000, tries: 1 })); }
      catch { return reject("HTTP_DNS_FAILED"); }
      const addresses = await connectionAnswers(resolver, target.hostname, signal);
      // Reject the entire RR set, even if the chosen first address would be safe.
      if (addresses.some((address) => denied.check(address, isIP(address) === 4 ? "ipv4" : "ipv6"))) return reject("HTTP_DNS_INVALID");
      if (signal?.aborted) return reject("HTTP_DNS_ABORTED");
      const address = addresses[0]!;
      const family = isIP(address) as 4 | 6;
      const exactPeer = new BlockList(); exactPeer.addAddress(address, family === 4 ? "ipv4" : "ipv6");
      const pin: HttpConnectionTarget = Object.freeze({
        address, family, protocol: target.protocol as "http:" | "https:",
        port: target.protocol === "https:" ? 443 : 80, servername: target.hostname,
        authority: target.host, path: target.pathname,
        autoSelectFamily: false, followRedirects: false, proxy: false, rejectUnauthorized: true,
        assertPeer(peer: unknown) {
          if (!isPublicHttpAddress(peer) || isIP(peer) !== family ||
            !exactPeer.check(peer, family === 4 ? "ipv4" : "ipv6")) return reject("HTTP_PEER_MISMATCH");
        },
      });
      try { return await connector(pin); }
      catch (error) {
        if (error instanceof HttpTargetPolicyError) throw error;
        return reject("HTTP_CONNECTION_REJECTED");
      }
    },
  });
}

/** Pure response policy only; no redirect destination is interpreted or fetched. */
export function assertHttpResponseStatus(status: unknown): asserts status is number {
  if (typeof status !== "number" || !Number.isInteger(status) || status < 200 || status > 599) return reject("HTTP_RESPONSE_INVALID");
  if (status >= 300 && status <= 399) return reject("HTTP_REDIRECT_BLOCKED");
}
