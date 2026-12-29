import dns from "node:dns/promises";
import net from "node:net";

/**
 * QAT-HIGH-006: Shared DNS-resolved SSRF & redirect guard for all outbound HTTP calls.
 * - Requires HTTPS in production (optional HTTP allowed only when allowHttpInDev is true and NODE_ENV !== "production").
 * - Rejects localhost, *.local, *.internal, *.home.arpa, metadata.google.internal.
 * - Blocks IPv4 loopback/RFC1918/link-local/CGNAT/reserved and IPv6 loopback/ULA/link-local/multicast/v4-mapped.
 * - Fails CLOSED on DNS resolution errors or empty DNS answers.
 * - Enforces redirect: "manual" (rejecting 3xx redirects) and AbortSignal.timeout.
 */

export function isForbiddenIpv4(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8, 10/8, 127/8
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 169 && b === 254) return true; // link-local / cloud metadata 169.254/16
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
  if (a === 192 && b === 168) return true; // 192.168/16
  if (a === 192 && b === 0 && parts[2] === 2) return true; // TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a >= 224) return true; // multicast & reserved
  return false;
}

export function isForbiddenIp(ip: string): boolean {
  const clean = String(ip || "").trim().toLowerCase();
  const ver = net.isIP(clean);
  if (ver === 4) return isForbiddenIpv4(clean);
  if (ver === 6) {
    if (clean === "::1" || clean === "::" || clean === "0:0:0:0:0:0:0:1" || clean === "0:0:0:0:0:0:0:0") {
      return true;
    }
    if (
      clean.startsWith("fe8") ||
      clean.startsWith("fe9") ||
      clean.startsWith("fea") ||
      clean.startsWith("feb") ||
      clean.startsWith("fc") ||
      clean.startsWith("fd") ||
      clean.startsWith("ff")
    ) {
      return true;
    }
    if (clean.startsWith("::ffff:")) {
      const mapped = clean.slice(7);
      if (net.isIP(mapped) === 4) return isForbiddenIpv4(mapped);
      // Hex form ::ffff:7f00:0001
      const hexParts = mapped.split(":");
      if (hexParts.length === 2) {
        const hi = Number.parseInt(hexParts[0], 16);
        const lo = Number.parseInt(hexParts[1], 16);
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
          return isForbiddenIpv4(ipv4);
        }
      }
      return true;
    }
    return false;
  }
  return true;
}

export async function validateOutboundUrl(
  rawUrl: string,
  options?: { allowHttpInDev?: boolean; resolveDns?: boolean }
): Promise<
  | { ok: true; url: string; resolvedAddresses: string[] }
  | { ok: false; error: string; code: string }
> {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed || trimmed.length > 512) {
    return { ok: false, code: "SSRF_INVALID_URL", error: "Invalid outbound URL." };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, code: "SSRF_INVALID_URL", error: "Invalid URL format." };
  }

  const allowHttp = Boolean(options?.allowHttpInDev && process.env.NODE_ENV !== "production");
  if (parsed.protocol !== "https:" && !(allowHttp && parsed.protocol === "http:")) {
    return {
      ok: false,
      code: "SSRF_HTTPS_REQUIRED",
      error: "SSRF guardrail: outbound requests must use https://.",
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      code: "SSRF_CREDENTIALS_IN_URL",
      error: "SSRF guardrail: embedded URL credentials are not allowed.",
    };
  }

  const host = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (
    !host ||
    host === "localhost" ||
    host === "localhost.localdomain" ||
    host === "metadata.google.internal" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa")
  ) {
    return {
      ok: false,
      code: "SSRF_FORBIDDEN_HOST",
      error: "SSRF guardrail: localhost and private hosts are forbidden.",
    };
  }

  if (net.isIP(host)) {
    if (isForbiddenIp(host)) {
      return {
        ok: false,
        code: "SSRF_FORBIDDEN_IP",
        error: "SSRF guardrail: private/loopback/link-local IP targets are forbidden.",
      };
    }
    return { ok: true, url: parsed.toString(), resolvedAddresses: [host] };
  }

  if (options?.resolveDns === false) {
    return { ok: true, url: parsed.toString(), resolvedAddresses: [] };
  }

  try {
    const records = await dns.lookup(host, { all: true });
    if (!Array.isArray(records) || records.length === 0) {
      return {
        ok: false,
        code: "SSRF_DNS_EMPTY",
        error: "SSRF guardrail: hostname did not resolve to any IP address.",
      };
    }
    for (const rec of records) {
      if (isForbiddenIp(rec.address)) {
        return {
          ok: false,
          code: "SSRF_FORBIDDEN_RESOLVED_IP",
          error: "SSRF guardrail: hostname resolved to a private/loopback/link-local IP.",
        };
      }
    }
    return {
      ok: true,
      url: parsed.toString(),
      resolvedAddresses: records.map((r) => r.address),
    };
  } catch {
    return {
      ok: false,
      code: "SSRF_DNS_LOOKUP_FAILED",
      error: "SSRF guardrail: DNS resolution failed (fail closed).",
    };
  }
}

export async function safeOutboundFetch(
  rawUrl: string,
  init: RequestInit = {},
  options?: { timeoutMs?: number; allowHttpInDev?: boolean }
): Promise<Response> {
  const check = await validateOutboundUrl(rawUrl, {
    allowHttpInDev: options?.allowHttpInDev,
    resolveDns: true,
  });
  if (!check.ok) {
    throw new Error(`${check.code}: ${check.error}`);
  }
  const timeoutMs = options?.timeoutMs ?? 8000;
  const res = await fetch(check.url, {
    ...init,
    redirect: "manual",
    signal: init.signal ?? AbortSignal.timeout(timeoutMs),
  });
  if (res.status >= 300 && res.status < 400) {
    throw new Error(`SSRF_REDIRECT_BLOCKED: Outbound redirect (${res.status}) rejected for security.`);
  }
  return res;
}
