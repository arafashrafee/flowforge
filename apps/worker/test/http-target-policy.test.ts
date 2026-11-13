import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { httpExecutionRequestSchema, httpAllowedTargetsEnvironmentSchema } from "@flowforge/validation";
import { HTTP_DENIED_IPV4_CIDRS, HTTP_DENIED_IPV6_CIDRS } from "../src/http/non-public-ranges.js";
import { createHttpTargetPolicy, isPublicHttpAddress, assertHttpResponseStatus,
  HttpTargetPolicyError, type HttpPolicyResolver, type HttpConnectionTarget } from "../src/http/target-policy.js";

const url = "https://api.example.com/health";
const request = (target = url) => ({ kind: "httpRequest", method: "GET", url: target, headers: [], body: "" });
const noData = () => Promise.reject(Object.assign(new Error("untrusted DNS detail"), { code: "ENODATA" }));
function resolver(v4: string[] = ["93.184.216.34"], v6: string[] = []): HttpPolicyResolver {
  return { resolve4: vi.fn(async () => v4), resolve6: vi.fn(async () => v6), cancel: vi.fn() };
}
const policy = () => createHttpTargetPolicy({ allowedTargets: [url] });
const code = (expected: string) => expect.objectContaining({ code: expected });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe("execution-only HTTP configuration", () => {
  it("accepts only static GET with empty legacy header/body fields and canonicalizes approved URLs", () => {
    expect(httpExecutionRequestSchema.parse(request("HTTPS://API.EXAMPLE.COM:443/health")).url).toBe(url);
    expect(httpExecutionRequestSchema.safeParse(request()).success).toBe(true);
    expect(httpExecutionRequestSchema.safeParse(request("https://bücher.example.org/")).success).toBe(true);
  });
  it.each([
    "http://user:pass@api.example.com/health", "http://@api.example.com/health", "https://api.example.com?", "https://api.example.com/#",
    "https://api.example.com/?token=secret", "https://api.example.com:444/health", "http://api.example.com:443/health",
    "https:///api.example.com/health", "https:////api.example.com/health", "https://api.example.com:/health",
    "ftp://api.example.com/health", "file:///etc/passwd", "https:api.example.com/health", "//api.example.com/health",
    "https://api.example.com\\@evil.com/health", " https://api.example.com/health", "https://api.example.com/\nhealth",
    "https://%61pi.example.com/health", "https://api.example.com./health", "https://api..example.com/health",
    "https://api.example.com/%zz", "https://api.example.com/%0d%0aHost:evil.com", "https://api.example.com/%5cadmin",
    "https://api.example.com/${token}", "https://api.example.com/%7B%7Btoken%7D%7D", "https://api.example.com:0/health",
    "http://127.1/", "http://2130706433/", "http://0x7f000001/", "http://0177.0.0.1/", "http://127%2e0%2e0%2e1/",
    "https://93.184.216.34/", "https://[::1]/", "https://[::ffff:127.0.0.1]/", "https://[fe80::1%25eth0]/",
    "https://localhost/", "http://metadata.google.internal/", "https://service.local/",
  ])("rejects hostile or unsupported URL %s", (target) => {
    expect(httpExecutionRequestSchema.safeParse(request(target)).success).toBe(false);
  });
  it.each([
    { method: "POST" }, { method: "HEAD" }, { body: "secret" }, { headers: [{ key: "Authorization", value: "secret" }] },
    { headers: [{ key: "Accept", value: "application/json" }] }, { proxy: "http://127.0.0.1" }, { redirect: "follow" },
    { redirect: "manual" }, { maxRedirects: 0 }, { agent: {} }, { dispatcher: {} }, { lookup: "override" },
    { socketPath: "/tmp/service.sock" }, { auth: "user:secret" }, { credentials: "include" }, { rejectUnauthorized: false },
    { credentialId: "secret-ref" }, { signal: {} }, { port: 443 }, { host: "localhost" },
  ])("rejects author-controlled options %j", (patch) => {
    expect(httpExecutionRequestSchema.safeParse({ ...request(), ...patch }).success).toBe(false);
  });
  it("bounds URLs in both characters and UTF-8 bytes and rejects unknown environment configuration", () => {
    expect(httpExecutionRequestSchema.safeParse(request(`https://api.example.com/${"é".repeat(1020)}`)).success).toBe(false);
    expect(httpAllowedTargetsEnvironmentSchema.parse(undefined)).toEqual([]);
    expect(httpAllowedTargetsEnvironmentSchema.parse(JSON.stringify([url]))).toEqual([url]);
    for (const value of ["", "not json", "null", "{}", JSON.stringify(Array(21).fill(url))]) {
      expect(httpAllowedTargetsEnvironmentSchema.safeParse(value).success).toBe(false);
    }
  });
});

// Independent integer arithmetic checks inclusive CIDR endpoints, not the
// production net.BlockList implementation. No network or address lookup.
function boundaryAddress(cidr: string, last: boolean): string {
  const [base, rawPrefix] = cidr.split("/");
  const ipv6 = base!.includes(":");
  const bits = ipv6 ? 128n : 32n;
  let value: bigint;
  if (ipv6) {
    const [left, right = ""] = base!.split("::");
    const head = left ? left.split(":") : [];
    const tail = right ? right.split(":") : [];
    const groups = [...head, ...Array(8 - head.length - tail.length).fill("0"), ...tail];
    value = groups.reduce((acc, group) => (acc << 16n) + BigInt(`0x${group}`), 0n);
  } else value = base!.split(".").reduce((acc, octet) => (acc << 8n) + BigInt(octet), 0n);
  const hostBits = bits - BigInt(rawPrefix!);
  value = ((value >> hostBits) << hostBits) + (last ? (1n << hostBits) - 1n : 0n);
  return Array.from({ length: ipv6 ? 8 : 4 }, (_, index) => {
    const width = ipv6 ? 16n : 8n;
    return ((value >> (BigInt((ipv6 ? 7 : 3) - index) * width)) & ((1n << width) - 1n)).toString(ipv6 ? 16 : 10);
  }).join(ipv6 ? ":" : ".");
}

describe("public address classification", () => {
  it.each([...HTTP_DENIED_IPV4_CIDRS, ...HTTP_DENIED_IPV6_CIDRS])("denies both inclusive endpoints of %s", (cidr) => {
    expect(isPublicHttpAddress(boundaryAddress(cidr, false))).toBe(false);
    expect(isPublicHttpAddress(boundaryAddress(cidr, true))).toBe(false);
  });
  it.each(["9.255.255.255", "11.0.0.0", "100.63.255.255", "100.128.0.0", "126.255.255.255", "128.0.0.0", "169.253.255.255", "169.255.0.0",
    "172.15.255.255", "172.32.0.0", "192.167.255.255", "192.169.0.0", "198.17.255.255", "198.20.0.0", "223.255.255.255", "168.63.129.15", "168.63.129.17",
    "2000:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "2001:200::", "2001:db7:ffff:ffff:ffff:ffff:ffff:ffff", "2001:db9::", "2003::", "3ffe:ffff:ffff:ffff:ffff:ffff:ffff:ffff"])("does not overrun public range neighbor %s", (address) => {
    expect(isPublicHttpAddress(address)).toBe(true);
  });
  it.each(["1.1.1.1", "8.8.8.8", "93.184.216.34", "2606:4700:4700::1111", "2001:4860:4860::8888"])("permits ordinary public unicast %s", (address) => {
    expect(isPublicHttpAddress(address)).toBe(true);
  });
  it.each([
    "0.0.0.0", "10.0.0.1", "100.100.100.200", "127.0.0.1", "169.254.169.254", "169.254.170.2", "172.16.1.1", "192.168.1.1",
    "192.0.0.9", "192.0.2.1", "192.31.196.1", "192.52.193.1", "192.88.99.2", "192.175.48.1", "198.18.0.1", "198.51.100.1", "203.0.113.1",
    "224.0.0.1", "240.0.0.1", "255.255.255.255", "168.63.129.16", "::", "::1", "::ffff:93.184.216.34", "::93.184.216.34",
    "64:ff9b::a9fe:a9fe", "64:ff9b:1::1", "100::1", "100:0:0:1::1", "2001::1", "2001:1::1", "2001:2::1", "2001:3::1", "2001:4:112::1",
    "2001:10::1", "2001:20::1", "2001:30::1", "2001:db8::1", "2002:7f00:1::", "2620:4f:8000::1", "3fff::1", "5f00::1",
    "fc00::1", "fd00:ec2::254", "fe80::1", "fec0::1", "ff02::1", "fe80::1%eth0", "not-an-ip", "127.1", "0x7f000001", "2130706433", "1.1.1.1 ", "[::1]",
  ])("denies non-public, special or ambiguous address %s", (address) => {
    expect(isPublicHttpAddress(address)).toBe(false);
  });
  it("rejects missing and non-string answers without throwing raw type errors", () => {
    for (const value of [null, undefined, 4, {}, []]) expect(isPublicHttpAddress(value)).toBe(false);
  });
});

describe("connection-scoped target policy (no actual DNS or sockets)", () => {
  it("fails closed by default and compares exact canonical targets, not prefixes", async () => {
    const factory = vi.fn(() => resolver());
    const connect = vi.fn();
    await expect(createHttpTargetPolicy().withConnectionTarget(request(), factory, connect)).rejects.toThrow(code("HTTP_TARGET_NOT_ALLOWED"));
    for (const target of ["https://api.example.com.evil.org/health", "https://evilapi.example.com/health", "https://api.example.com/admin", "http://api.example.com/health"]) {
      await expect(policy().withConnectionTarget(request(target), factory, connect)).rejects.toThrow(code("HTTP_TARGET_NOT_ALLOWED"));
    }
    expect(factory).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });
  it("normalizes IDNs and allows HTTP:80 only when exactly approved", async () => {
    const allowed = ["https://bücher.example.org/", "http://api.example.com/health"];
    const p = createHttpTargetPolicy({ allowedTargets: allowed });
    const seen: HttpConnectionTarget[] = [];
    for (const target of ["https://xn--bcher-kva.example.org/", "http://api.example.com:80/health"]) {
      await p.withConnectionTarget(request(target), () => resolver(), async (pin) => { seen.push(pin); });
    }
    expect(seen.map((pin) => pin.servername)).toEqual(["xn--bcher-kva.example.org", "api.example.com"]);
    expect(seen.map((pin) => pin.port)).toEqual([443, 80]);
  });
  it("pins one IP, retains hostname identity, and checks the peer in binary form", async () => {
    const dns = resolver([], ["2606:4700:4700::1111"]);
    const factory = vi.fn(() => dns);
    const result = await policy().withConnectionTarget(request(), factory, async (pin) => {
      expect(pin).toMatchObject({ address: "2606:4700:4700::1111", family: 6, servername: "api.example.com", authority: "api.example.com", path: "/health", port: 443,
        autoSelectFamily: false, followRedirects: false, proxy: false, rejectUnauthorized: true });
      expect(Object.isFrozen(pin)).toBe(true);
      pin.assertPeer("2606:4700:4700:0:0:0:0:1111");
      expect(() => pin.assertPeer("::1")).toThrow(code("HTTP_PEER_MISMATCH"));
      return "connected";
    });
    expect(result).toBe("connected");
    expect(factory).toHaveBeenCalledWith({ timeout: 2000, tries: 1 });
    expect(dns.resolve4).toHaveBeenCalledWith("api.example.com.");
    expect(dns.resolve6).toHaveBeenCalledWith("api.example.com.");
    expect(dns.cancel).toHaveBeenCalledOnce();
  });
  it("rejects mixed families and DNS aliases resolving to internal addresses before the connector", async () => {
    const connect = vi.fn();
    for (const dns of [resolver(["93.184.216.34", "127.0.0.1"]), resolver(["93.184.216.34"], ["fd00::1"]), resolver(["169.254.169.254"]), resolver(["alias.example.com"])]) {
      await expect(policy().withConnectionTarget(request(), () => dns, connect)).rejects.toThrow(code("HTTP_DNS_INVALID"));
      expect(dns.cancel).toHaveBeenCalledOnce();
    }
    expect(connect).not.toHaveBeenCalled();
  });
  it("resolves afresh for each connection and cannot rebind through a fallback lookup", async () => {
    const connect = vi.fn(async (pin: HttpConnectionTarget) => { pin.assertPeer("93.184.216.34"); });
    const p = policy();
    await p.withConnectionTarget(request(), () => resolver(), connect);
    await expect(p.withConnectionTarget(request(), () => resolver(["127.0.0.1"]), connect)).rejects.toThrow(code("HTTP_DNS_INVALID"));
    expect(connect).toHaveBeenCalledOnce();
    const pin = connect.mock.calls[0]![0];
    expect(() => pin.assertPeer("127.0.0.1")).toThrow(code("HTTP_PEER_MISMATCH"));
  });
  it.each(["ENOTFOUND", "NXDOMAIN", "ETIMEOUT", "SERVFAIL", "EAI_AGAIN", "ECANCELLED"])("fails closed on DNS error %s", async (errorCode) => {
    const dns = resolver();
    dns.resolve6 = async () => { throw Object.assign(new Error("secret DNS detail"), { code: errorCode }); };
    const connect = vi.fn();
    await expect(policy().withConnectionTarget(request(), () => dns, connect)).rejects.toThrow(code("HTTP_DNS_FAILED"));
    expect(connect).not.toHaveBeenCalled();
  });
  it.each([
    ["reject", "throw"], ["throw", "reject"], ["throw", "throw"], ["reject", "reject"],
  ])("contains IPv4 %s / IPv6 %s failures in a real Node process", (v4Mode, v6Mode) => {
    const script = `
      import { createHttpTargetPolicy } from './src/http/target-policy.ts';
      const url = 'https://api.example.com/health';
      const calls = { ipv4: 0, ipv6: 0, cancelled: 0, connected: 0 };
      const fail = (family, mode) => {
        calls[family]++;
        const error = new Error('DNS_RAW_SECRET_SENTINEL_' + family);
        if (mode === 'throw') throw error;
        return Promise.reject(error);
      };
      let outcome, errorText, hasCause;
      try {
        await createHttpTargetPolicy({ allowedTargets: [url] }).withConnectionTarget(
          { kind: 'httpRequest', method: 'GET', url, headers: [], body: '' },
          () => ({
            resolve4: () => fail('ipv4', ${JSON.stringify(v4Mode)}),
            resolve6: () => fail('ipv6', ${JSON.stringify(v6Mode)}),
            cancel() { calls.cancelled++; },
          }),
          async () => { calls.connected++; },
        );
      } catch (error) {
        outcome = error.code; errorText = String(error) + JSON.stringify(error);
        hasCause = 'cause' in error;
      }
      // Do not install an unhandledRejection listener: an orphan promise must
      // crash the child and fail the test, rather than being hidden by Vitest.
      await new Promise((resolve) => setImmediate(resolve));
      console.log(JSON.stringify({ outcome, errorText, hasCause, calls }));
    `;
    const child = spawnSync(process.execPath, ["--unhandled-rejections=strict", "--import", "tsx", "--input-type=module", "--eval", script], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, TSX_DISABLE_CACHE: "1" },
      encoding: "utf8", timeout: 10000,
    });
    expect(child.error).toBeUndefined();
    expect(child.signal).toBeNull();
    expect(child.status).toBe(0);
    expect(child.stderr).not.toMatch(/DNS_RAW_SECRET_SENTINEL|UnhandledPromiseRejection|unhandled rejection/i);
    const result = JSON.parse(child.stdout) as { outcome: string; errorText: string; hasCause: boolean; calls: Record<string, number> };
    expect(result).toMatchObject({ outcome: "HTTP_DNS_FAILED", hasCause: false,
      calls: { ipv4: 1, ipv6: 1, cancelled: 1, connected: 0 } });
    expect(result.errorText).not.toContain("DNS_RAW_SECRET_SENTINEL");
  });
  it("allows one ENODATA family but rejects empty, invalid-family and excessive answers", async () => {
    const dns = resolver(); dns.resolve6 = noData;
    expect(await policy().withConnectionTarget(request(), () => dns, async () => true)).toBe(true);
    for (const bad of [resolver([], []), resolver(["::1"]), resolver([], ["1.1.1.1"]), resolver(Array(17).fill("1.1.1.1"))]) {
      await expect(policy().withConnectionTarget(request(), () => bad, vi.fn())).rejects.toThrow(code("HTTP_DNS_INVALID"));
    }
  });
  it("cancels bounded DNS on timeout and never connects after late resolution", async () => {
    vi.useFakeTimers();
    let finish!: (value: string[]) => void;
    const dns = resolver(); dns.resolve4 = () => new Promise((resolve) => { finish = resolve; });
    const connect = vi.fn();
    const pending = policy().withConnectionTarget(request(), () => dns, connect);
    const assertion = expect(pending).rejects.toThrow(code("HTTP_DNS_TIMEOUT"));
    await vi.advanceTimersByTimeAsync(2000); await assertion;
    finish(["93.184.216.34"]); await Promise.resolve();
    expect(dns.cancel).toHaveBeenCalledOnce(); expect(connect).not.toHaveBeenCalled();
  });
  it("cancels DNS on abort, including an already-aborted signal", async () => {
    const dns = resolver(); dns.resolve4 = () => new Promise(() => {});
    const controller = new AbortController();
    const connect = vi.fn();
    const pending = policy().withConnectionTarget(request(), () => dns, connect, controller.signal);
    const assertion = expect(pending).rejects.toThrow(code("HTTP_DNS_ABORTED"));
    controller.abort(); await assertion;
    expect(dns.cancel).toHaveBeenCalledOnce();
    const factory = vi.fn(() => resolver());
    await expect(policy().withConnectionTarget(request(), factory, connect, controller.signal)).rejects.toThrow(code("HTTP_DNS_ABORTED"));
    expect(factory).not.toHaveBeenCalled(); expect(connect).not.toHaveBeenCalled();
  });
  it("does not start a DNS wait if the resolver factory aborts ownership", async () => {
    const controller = new AbortController();
    const dns = resolver();
    const connect = vi.fn();
    await expect(policy().withConnectionTarget(request(), () => { controller.abort(); return dns; }, connect, controller.signal))
      .rejects.toThrow(code("HTTP_DNS_ABORTED"));
    expect(dns.resolve4).not.toHaveBeenCalled(); expect(dns.resolve6).not.toHaveBeenCalled();
    expect(dns.cancel).toHaveBeenCalledOnce(); expect(connect).not.toHaveBeenCalled();
  });
  it("cancels before deferred DNS calls without invoking either family", async () => {
    const dns = resolver();
    const controller = new AbortController();
    const connect = vi.fn();
    const pending = policy().withConnectionTarget(request(), () => dns, connect, controller.signal);
    const assertion = expect(pending).rejects.toThrow(code("HTTP_DNS_ABORTED"));
    controller.abort(); await assertion;
    expect(dns.resolve4).not.toHaveBeenCalled(); expect(dns.resolve6).not.toHaveBeenCalled();
    expect(dns.cancel).toHaveBeenCalledOnce(); expect(connect).not.toHaveBeenCalled();
  });
  it("does not start the second family when the first invocation aborts", async () => {
    const dns = resolver();
    const controller = new AbortController();
    dns.resolve4 = vi.fn(() => { controller.abort(); return Promise.resolve(["93.184.216.34"]); });
    const connect = vi.fn();
    await expect(policy().withConnectionTarget(request(), () => dns, connect, controller.signal))
      .rejects.toThrow(code("HTTP_DNS_ABORTED"));
    expect(dns.resolve4).toHaveBeenCalledOnce(); expect(dns.resolve6).not.toHaveBeenCalled();
    expect(dns.cancel).toHaveBeenCalledOnce(); expect(connect).not.toHaveBeenCalled();
  });
  it("applies operator deny lists without allowing overrides of reserved ranges", async () => {
    const p = createHttpTargetPolicy({ allowedTargets: [url], blockedHostnames: ["example.com"], blockedCidrs: ["93.184.216.0/24"] });
    await expect(p.withConnectionTarget(request(), () => resolver(), vi.fn())).rejects.toThrow(code("HTTP_TARGET_NOT_ALLOWED"));
    const p2 = createHttpTargetPolicy({ allowedTargets: [url], blockedCidrs: ["93.184.216.0/24"] });
    await expect(p2.withConnectionTarget(request(), () => resolver(), vi.fn())).rejects.toThrow(code("HTTP_DNS_INVALID"));
    for (const options of [{ allowedTargets: ["http://127.1/"] }, { blockedCidrs: ["bad/4"] }, { blockedCidrs: ["1.1.1.1/33"] }, { allowedTargets: Array(21).fill(url) }, { allowPrivate: true }]) {
      expect(() => createHttpTargetPolicy(options)).toThrow(code("HTTP_POLICY_INVALID"));
    }
  });
  it("ignores proxy variables and exposes no overrideable redirect, socket or TLS options", async () => {
    for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "NODE_USE_ENV_PROXY"]) vi.stubEnv(key, "http://127.0.0.1:8080");
    await policy().withConnectionTarget(request(), () => resolver(), async (pin) => {
      expect(pin.proxy).toBe(false); expect(pin.followRedirects).toBe(false); expect(pin.rejectUnauthorized).toBe(true);
      expect(pin).not.toHaveProperty("lookup"); expect(pin).not.toHaveProperty("socketPath"); expect(pin).not.toHaveProperty("agent");
    });
  });
  it("fails closed for invalid resolver data, factory failures and connector failures", async () => {
    const connect = vi.fn();
    const invalidFactory = () => { throw new Error("secret factory config"); };
    await expect(policy().withConnectionTarget(request(), invalidFactory, connect)).rejects.toThrow(code("HTTP_DNS_FAILED"));
    for (const answer of [null, undefined, {}, "93.184.216.34", [4], ["93.184.216.34", null]]) {
      const dns = resolver();
      dns.resolve4 = async () => answer as string[];
      await expect(policy().withConnectionTarget(request(), () => dns, connect)).rejects.toThrow(code("HTTP_DNS_INVALID"));
    }
    const tooMany = resolver(Array(9).fill("93.184.216.34"), Array(8).fill("2606:4700::1111"));
    await expect(policy().withConnectionTarget(request(), () => tooMany, connect)).rejects.toThrow(code("HTTP_DNS_INVALID"));
    expect(connect).not.toHaveBeenCalled();
    await expect(policy().withConnectionTarget(request(), () => resolver(), async () => { throw new Error("secret connection detail"); })).rejects.toThrow(code("HTTP_CONNECTION_REJECTED"));
  });
  it("takes immutable copies of operator targets and rejects peer substitution", async () => {
    const allowed = [url];
    const blocked = ["93.184.215.0/24"];
    const p = createHttpTargetPolicy({ allowedTargets: allowed, blockedCidrs: blocked });
    allowed.push("https://evil.example.com/"); blocked.length = 0;
    await expect(p.withConnectionTarget(request("https://evil.example.com/"), () => resolver(), vi.fn())).rejects.toThrow(code("HTTP_TARGET_NOT_ALLOWED"));
    await expect(p.withConnectionTarget(request(), () => resolver(["93.184.215.1"]), vi.fn())).rejects.toThrow(code("HTTP_DNS_INVALID"));
    await p.withConnectionTarget(request(), () => resolver(), async (pin) => {
      for (const peer of ["93.184.216.35", "::ffff:93.184.216.34", undefined]) expect(() => pin.assertPeer(peer)).toThrow(code("HTTP_PEER_MISMATCH"));
    });
  });
  it("does not expose URL, credentials or resolver exception details through errors", async () => {
    const dns = resolver(); dns.resolve4 = async () => { throw new Error("secret-token hostname private-ip"); };
    const operations = [() => policy().withConnectionTarget(request("https://user:secret-token@api.example.com/?secret-token"), () => dns, vi.fn()),
      () => policy().withConnectionTarget(request(), () => dns, vi.fn())];
    for (const operation of operations) {
      try { await operation(); throw new Error("expected rejection"); } catch (error) {
        expect(error).toBeInstanceOf(HttpTargetPolicyError);
        expect(String(error) + JSON.stringify(error)).not.toMatch(/secret-token|private-ip|api\.example|user:/);
        expect(error).not.toHaveProperty("cause");
      }
    }
  });
  it.each([301, 302, 303, 304, 307, 308])("rejects redirect status %s without following Location", (status) => {
    expect(() => assertHttpResponseStatus(status)).toThrow(code("HTTP_REDIRECT_BLOCKED"));
  });
  it.each([101, 199, 600, NaN, "200", null])("rejects unsupported response status %s", (status) => {
    expect(() => assertHttpResponseStatus(status)).toThrow(code("HTTP_RESPONSE_INVALID"));
  });
  it.each([200, 204, 400, 429, 500, 599])("accepts final non-redirect status %s without implying retry", (status) => {
    expect(() => assertHttpResponseStatus(status)).not.toThrow();
  });
});
