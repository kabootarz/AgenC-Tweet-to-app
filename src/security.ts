import type { Context, MiddlewareHandler } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { bodyLimit } from "hono/body-limit";
import { getConnInfo } from "@hono/node-server/conninfo";

/** X embeds the player card in an iframe from these origins; nobody else may frame our pages. */
export const FRAME_ANCESTORS = ["'self'", "https://twitter.com", "https://*.twitter.com", "https://x.com", "https://*.x.com"];

export function securityHeaders(): MiddlewareHandler {
  return secureHeaders({
    // X-Frame-Options would block the X player card; frame-ancestors below is the precise control.
    xFrameOptions: false,
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:"],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'self'"],
      frameAncestors: FRAME_ANCESTORS,
    },
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: "same-origin-allow-popups",
    referrerPolicy: "no-referrer",
    strictTransportSecurity: "max-age=31536000; includeSubDomains",
  });
}

export const limitBody = (maxBytes = 16 * 1024): MiddlewareHandler =>
  bodyLimit({ maxSize: maxBytes, onError: (c) => c.json({ error: "Request too large" }, 413) });

/**
 * Client key for rate limiting. Only when TRUST_PROXY=true (we sit behind
 * exactly one reverse proxy we control, e.g. Caddy) do we read headers: the
 * real client is the RIGHTMOST X-Forwarded-For hop, the one our proxy
 * appended; anything to its left is client-supplied. Otherwise we use the
 * socket address, which cannot be spoofed.
 */
export function clientKey(c: Context, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = c.req.header("x-forwarded-for");
    const last = xff?.split(",").map((s) => s.trim()).filter(Boolean).at(-1);
    if (last) return last;
  }
  try {
    return getConnInfo(c).remote.address ?? "unknown";
  } catch {
    return "unknown";
  }
}

/** Fixed-window, in-memory rate limiter (one process). */
export function rateLimit(opts: { name: string; max: number; windowMs: number; trustProxy: boolean }): MiddlewareHandler {
  const hits = new Map<string, { count: number; resetAt: number }>();
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
  }, opts.windowMs).unref();

  return async (c, next) => {
    const key = clientKey(c, opts.trustProxy);
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + opts.windowMs });
    } else if (++entry.count > opts.max) {
      c.header("Retry-After", String(Math.ceil((entry.resetAt - now) / 1000)));
      return c.json({ error: "Too many requests. Please wait a moment." }, 429);
    }
    await next();
  };
}
