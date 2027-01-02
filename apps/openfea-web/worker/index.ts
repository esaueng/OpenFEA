/// <reference types="./worker-configuration" />
import {
  BACKUP_DAILY_CAP_REACHED_CODE,
  commitDailyBackupBytes,
  parseDailyCapBytes,
  releaseDailyBackupBytes,
  reserveDailyBackupBytes,
  type ReserveResult
} from "./backupDailyQuota";
import { handleGlimpseUsage, handleGlimpseWorkspaceSession, countApi } from "./glimpse";

// The global daily backup byte ledger. Wrangler binds it as
// PROJECT_BACKUP_DAILY_QUOTA (migration tag v5-project-backup-daily-quota).
export { ProjectBackupDailyQuota } from "./backupDailyQuota";

// Local-first Cloudflare Worker: serves the built web app from Workers Static
// Assets with security headers and stores only explicitly approved,
// client-encrypted recovery backups. Simulations run entirely in the browser
// with OpenFEA Core (wasm meshing + local solver) — this Worker hosts no solver.
//
// The OpenCAE Core Cloud solve infrastructure (container Durable Object, R2 run
// artifacts, run tokens, /api/cloud-core/* orchestration) was retired in July
// 2026; see docs/cloud-retirement.md. Requests to the retired routes get an
// honest 410 so old clients and monitors fail loudly instead of hanging.

const jsonHeaders = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  ...securityHeaders()
};

const CLOUD_SOLVE_RETIRED_MESSAGE =
  "OpenCAE Core Cloud is retired (July 2026). Simulations run locally in your browser with OpenFEA Core; there is no cloud solve endpoint. See docs/cloud-retirement.md in the OpenFEA repository.";
const PROJECT_BACKUP_PREFIX = "project-backups/";
const PROJECT_BACKUP_MAX_BYTES = 95 * 1024 * 1024;
const PROJECT_BACKUP_RETENTION_DAYS = 30;
const BACKUP_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const BACKUP_TOKEN_PATTERN = /^[A-Za-z0-9_-]{40,64}$/u;

async function handleAppRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);

  if (url.pathname === "/healthz") {
    const headers = {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    };
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response(null, { status: 405, headers: { ...headers, allow: "GET, HEAD" } });
    }
    return new Response(
      request.method === "HEAD" ? null : JSON.stringify({ status: "ok", service: "openfea" }),
      { headers },
    );
  }

  if (url.pathname === "/health") {
    return Response.json(
      {
        ok: true,
        mode: "cloudflare-worker",
        service: "openfea-web",
        solverRuntime: "browser-openfea-core"
      },
      { headers: jsonHeaders }
    );
  }

  if (isRetiredCloudSolveRoute(url.pathname)) {
    return Response.json(
      {
        error: CLOUD_SOLVE_RETIRED_MESSAGE,
        retired: true,
        solverRuntime: "browser-openfea-core",
        route: url.pathname
      },
      { status: 410, headers: jsonHeaders }
    );
  }

  const backupId = projectBackupId(url.pathname);
  if (backupId) return handleProjectBackup(request, env, backupId);

  if (url.pathname.startsWith("/api/")) {
    return Response.json(
      {
        error: "The Cloudflare Worker serves the local-first web app only. Simulations run in the browser with OpenFEA Core."
      },
      { status: 404, headers: jsonHeaders }
    );
  }

  // Cloudflare's bot check in front of the app is answered with a form, so the
  // browser can keep the app page as the result of a POST and repeat that POST
  // when the tab reloads. Static assets answer it with 405. 303 makes the
  // browser ask for the same address with GET.
  if (request.method === "POST" && url.pathname === "/") {
    return withSecurityHeaders(new Response(null, {
      status: 303,
      headers: { location: `/${url.search}`, "cache-control": "no-store" }
    }));
  }

  return withSecurityHeaders(await env.ASSETS.fetch(request));
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === "/api/glimpse/usage") return handleGlimpseUsage(request, env);
    if (path === "/api/glimpse/workspace-session") return handleGlimpseWorkspaceSession(request, env);
    const started = performance.now();
    let status = 500;
    try {
      const response = await handleAppRequest(request, env);
      status = response.status;
      return response;
    } finally {
      // Only the live backup API measures service health. A missing backup
      // is a real lookup, unlike an unknown URL or a retired solver route.
      if (projectBackupId(path)) {
        ctx?.waitUntil(countApi(env, status, performance.now() - started));
      }
    }
  },

  // Inert queue handler for stale legacy Workers Builds consumers.
  async queue(): Promise<void> {
    return undefined;
  },

  // Daily sweep: request-time expiry only deletes a backup when it is read
  // after expiring, so backups that are never restored would linger forever.
  // This enforces the promised PROJECT_BACKUP_RETENTION_DAYS for them.
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(deleteExpiredProjectBackups(env));
  }
} satisfies ExportedHandler<Env>;

async function handleProjectBackup(request: Request, env: Env, backupId: string): Promise<Response> {
  if (!env.PROJECT_BACKUPS || !env.PROJECT_BACKUP_RATE_LIMITER) {
    return backupJson({ error: "Encrypted cloud recovery is unavailable on this deployment." }, 503);
  }
  if (!BACKUP_ID_PATTERN.test(backupId)) return backupJson({ error: "Invalid cloud backup id." }, 400);
  const token = request.headers.get("x-opencae-backup-token") ?? "";
  if (!BACKUP_TOKEN_PATTERN.test(token)) return backupJson({ error: "Cloud backup authorization is missing or invalid." }, 401);
  const key = `${PROJECT_BACKUP_PREFIX}${backupId}`;

  if (request.method === "PUT") {
    const actor = request.headers.get("cf-connecting-ip") ?? "unknown";
    const rateLimit = await env.PROJECT_BACKUP_RATE_LIMITER.limit({ key: actor });
    if (!rateLimit.success) return backupJson({ error: "Cloud backup rate limit exceeded. Save a local project file and try again later." }, 429);
    const contentLength = Number(request.headers.get("content-length"));
    // An integral Content-Length is required: it is the size reserved against
    // the daily cap below.
    if (!Number.isSafeInteger(contentLength) || contentLength <= 12 || contentLength > PROJECT_BACKUP_MAX_BYTES) {
      return backupJson({ error: "Encrypted cloud backups must be between 13 bytes and 95 MiB. Save this project to a local file instead." }, 413);
    }
    if (!request.body) return backupJson({ error: "Cloud backup body is missing." }, 400);
    // The daily cap is global across clients. Misconfiguration fails closed
    // for uploads only; existing backups stay restorable and deletable.
    const dailyCap = parseDailyCapBytes(env.PROJECT_BACKUP_DAILY_CAP_BYTES);
    if (!env.PROJECT_BACKUP_DAILY_QUOTA || !dailyCap.ok) {
      if (!dailyCap.ok) console.error(`Encrypted backup uploads disabled: ${dailyCap.reason}`);
      return backupJson({ error: "Encrypted cloud recovery is unavailable on this deployment." }, 503);
    }
    const tokenHash = await sha256Hex(token);
    const existing = await env.PROJECT_BACKUPS.head(key);
    if (existing && !constantTimeEqual(existing.customMetadata?.tokenHash ?? "", tokenHash)) {
      return backupJson({ error: "Cloud backup authorization failed." }, 403);
    }
    // Reserve the declared size before streaming so concurrent uploads cannot
    // overshoot the cap together; the stream below never exceeds it.
    let reservation: ReserveResult;
    try {
      reservation = await reserveDailyBackupBytes(env.PROJECT_BACKUP_DAILY_QUOTA, contentLength, dailyCap.capBytes);
    } catch {
      return backupJson({ error: "Encrypted cloud recovery is temporarily unavailable. Save this project to a local file instead." }, 503);
    }
    if (!reservation.ok) return dailyCapReachedResponse(reservation.retryAfterSeconds, reservation.resetsAt);
    const reservationId = reservation.reservationId;
    let committed = false;
    try {
      const expiresAt = new Date(Date.now() + PROJECT_BACKUP_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
      // The content-length header is client-claimed, so enforce the size cap on
      // the stored bytes too: count the stream, then verify with head(). The
      // stream may not exceed the declared (and reserved) length either.
      let storedBytes = 0;
      const countingBody = request.body.pipeThrough(new TransformStream({
        transform(chunk, controller) {
          storedBytes += chunk.byteLength;
          if (storedBytes > PROJECT_BACKUP_MAX_BYTES || storedBytes > contentLength) {
            controller.error(new Error("Backup exceeds its declared length or the 95 MiB cap."));
            return;
          }
          controller.enqueue(chunk);
        }
      }));
      try {
        await env.PROJECT_BACKUPS.put(key, countingBody, {
          httpMetadata: { contentType: "application/octet-stream" },
          customMetadata: {
            tokenHash,
            expiresAt,
            runId: sanitizeMetadata(request.headers.get("x-opencae-run-id"))
          }
        });
      } catch {
        await env.PROJECT_BACKUPS.delete(key).catch(() => undefined);
        return backupJson({ error: "Encrypted cloud backups must be between 13 bytes and 95 MiB. Save this project to a local file instead." }, 413);
      }
      const stored = await env.PROJECT_BACKUPS.head(key);
      if (!stored || stored.size > PROJECT_BACKUP_MAX_BYTES || stored.size > contentLength || stored.size <= 12) {
        await env.PROJECT_BACKUPS.delete(key).catch(() => undefined);
        return backupJson({ error: "Encrypted cloud backups must be between 13 bytes and 95 MiB. Save this project to a local file instead." }, 413);
      }
      // The object is stored; a failed commit leaves the full reservation
      // counted until UTC midnight, which only errs toward refusing earlier.
      committed = true;
      await commitDailyBackupBytes(env.PROJECT_BACKUP_DAILY_QUOTA, reservationId, stored.size).catch(() => undefined);
      return backupJson({ backupId, expiresAt }, 201);
    } finally {
      // Every path that did not store the backup returns its reserved bytes.
      if (!committed) await releaseDailyBackupBytes(env.PROJECT_BACKUP_DAILY_QUOTA, reservationId).catch(() => undefined);
    }
  }

  const object = await env.PROJECT_BACKUPS.get(key);
  if (!object) return backupJson({ error: "Cloud backup was not found." }, 404);
  if (!constantTimeEqual(object.customMetadata?.tokenHash ?? "", await sha256Hex(token))) {
    return backupJson({ error: "Cloud backup authorization failed." }, 403);
  }
  if (isBackupExpired(object.customMetadata?.expiresAt, Date.now())) {
    await env.PROJECT_BACKUPS.delete(key);
    return backupJson({ error: "Cloud backup has expired." }, 410);
  }
  if (request.method === "DELETE") {
    await env.PROJECT_BACKUPS.delete(key);
    return new Response(null, { status: 204, headers: securityHeaders() });
  }
  if (request.method !== "GET") return backupJson({ error: "Method not allowed." }, 405);
  return new Response(object.body, {
    headers: {
      "content-type": "application/octet-stream",
      "cache-control": "private, no-store",
      "content-length": String(object.size),
      ...securityHeaders()
    }
  });
}

function projectBackupId(pathname: string): string | null {
  const match = pathname.match(/^\/api\/project-backups\/([^/]+)$/u);
  return match?.[1] ?? null;
}

function isBackupExpired(expiresAt: string | undefined, now: number): boolean {
  const parsed = Date.parse(expiresAt ?? "");
  return !Number.isFinite(parsed) || parsed <= now;
}

async function deleteExpiredProjectBackups(env: Env): Promise<void> {
  if (!env.PROJECT_BACKUPS) return;
  const now = Date.now();
  let cursor: string | undefined;
  do {
    const page = await env.PROJECT_BACKUPS.list({
      prefix: PROJECT_BACKUP_PREFIX,
      include: ["customMetadata"],
      ...(cursor ? { cursor } : {})
    });
    const expiredKeys = page.objects
      .filter((object) => isBackupExpired(object.customMetadata?.expiresAt, now))
      .map((object) => object.key);
    if (expiredKeys.length > 0) await env.PROJECT_BACKUPS.delete(expiredKeys);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

function dailyCapReachedResponse(retryAfterSeconds: number, resetsAt: string): Response {
  return Response.json(
    {
      error: "The shared daily limit for encrypted cloud recovery backups has been reached. Save this project to a local file; cloud recovery reopens after 00:00 UTC.",
      code: BACKUP_DAILY_CAP_REACHED_CODE,
      retryAfterSeconds,
      resetsAt
    },
    { status: 507, headers: { ...jsonHeaders, "retry-after": String(retryAfterSeconds) } }
  );
}

function backupJson(body: Record<string, unknown>, status: number): Response {
  return Response.json(body, { status, headers: jsonHeaders });
}

function sanitizeMetadata(value: string | null): string {
  return value?.startsWith("run-local-") ? value.slice(0, 128) : "";
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return mismatch === 0;
}

// The retired cloud solve surface: /api/cloud-core/* (run creation, start,
// events, results, cancel, health) and its legacy /api/cloud-fea/* alias.
function isRetiredCloudSolveRoute(pathname: string): boolean {
  return pathname === "/api/cloud-core" ||
    pathname.startsWith("/api/cloud-core/") ||
    pathname === "/api/cloud-fea" ||
    pathname.startsWith("/api/cloud-fea/");
}

function withSecurityHeaders(response: Response): Response {
  const secured = new Response(response.body, response);
  if (secured.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() === "text/html") {
    const cacheControl = secured.headers.get("cache-control") ?? "public, max-age=0, must-revalidate";
    if (!cacheControl.split(",").some((directive) => directive.trim().toLowerCase() === "no-transform")) {
      secured.headers.set("cache-control", `${cacheControl}, no-transform`);
    }
  }
  for (const [key, value] of Object.entries(securityHeaders())) {
    secured.headers.set(key, value);
  }
  return secured;
}

function securityHeaders(): Record<string, string> {
  return {
    "content-security-policy": [
      "default-src 'self'",
      // occt-import-js uses Emscripten embind's Function-based method caller
      // generation during STEP import; without unsafe-eval uploaded STEP
      // previews fail under the deployed CSP.
      "script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "connect-src 'self' https://glimpse.esau.app/t/event",
      "worker-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'"
    ].join("; "),
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
    "strict-transport-security": "max-age=63072000; includeSubDomains; preload",
    "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()"
  };
}
