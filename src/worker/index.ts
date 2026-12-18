import type { BatchItem, StudioStateResponse } from "../shared/types";
import { isAiConfigured } from "./ai/selector";
import {
  clearSessionCookie,
  createSessionCookie,
  resolveAuth,
  timingSafeStringEqual,
} from "./auth";
import { getSiteConfig, listSites } from "./site-registry";
import { SiteStudioDO, type WorkerEnv } from "./studio-do";

export { SiteStudioDO };

function jsonResponse(data: unknown, status = 200, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(extraHeaders);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  return new Response(JSON.stringify(data), { status, headers });
}

function errorResponse(message: string, status = 400): Response {
  return jsonResponse({ error: message }, status);
}

/**
 * Rewrites HTML preview so styles.css & /assets/* load through /preview/<slug>/
 * while keeping absolute https:// URLs and #hash anchors untouched.
 */
function preparePreviewHtml(html: string, slug: string, revisionId: number): string {
  const baseTag = `<base href="/preview/${encodeURIComponent(slug)}/">`;
  let out = html;

  // Ensure relative /styles.css points cleanly to this revision's stylesheet with cache-busting rev query
  out = out.replace(
    /href=["']\/?styles\.css(?:\?[^"']*)?["']/i,
    `href="/preview/${encodeURIComponent(slug)}/styles.css?rev=${revisionId}"`
  );

  // Rewrite root-relative /assets/ paths so they proxy through /preview/<slug>/assets/
  out = out.replace(
    /(src|poster|href|data-full)=["']\/assets\//gi,
    `$1="/preview/${encodeURIComponent(slug)}/assets/`
  );

  if (/<head[\s>]/i.test(out) && !/<base\s/i.test(out)) {
    out = out.replace(/<head([^>]*)>/i, `<head$1>\n  ${baseTag}`);
  }
  return out;
}

async function handlePreviewRequest(
  request: Request,
  env: WorkerEnv,
  url: URL
): Promise<Response> {
  const auth = await resolveAuth(request, env);
  if (!auth.authenticated) {
    return new Response("Sign in to FleetStudio to view site previews.", { status: 401 });
  }

  // Expected paths:
  // /preview/<slug> or /preview/<slug>/
  // /preview/<slug>/styles.css
  // /preview/<slug>/assets/<...>
  const trimmed = url.pathname.replace(/^\/preview\//, "");
  const slashIdx = trimmed.indexOf("/");
  const slug = slashIdx === -1 ? trimmed : trimmed.slice(0, slashIdx);
  const rest = slashIdx === -1 ? "" : trimmed.slice(slashIdx + 1);

  const site = getSiteConfig(slug);
  if (!site) {
    return new Response(`Unknown site preview: ${slug}`, { status: 404 });
  }

  // Proxy static media assets transparently from the live Cloudflare origin
  if (rest.startsWith("assets/")) {
    const upstreamUrl = `${site.liveOrigin}/${rest}`;
    const upstream = await fetch(upstreamUrl, {
      cf: { cacheTtl: 3600, cacheEverything: true },
    });
    const headers = new Headers(upstream.headers);
    headers.set("Cache-Control", "public, max-age=3600");
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers,
    });
  }

  const stub = env.SITE_STUDIO.getByName(site.slug);
  await stub.ensureInitialized(site.slug);

  const revParam = url.searchParams.get("rev");
  const requestedRev = revParam && /^\d+$/.test(revParam) ? Number(revParam) : undefined;
  const preview = await stub.getActivePreview(requestedRev);
  if (!preview) {
    return new Response("No preview revision available yet.", { status: 404 });
  }

  if (rest === "styles.css") {
    return new Response(preview.css, {
      status: 200,
      headers: {
        "Content-Type": "text/css; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex, nofollow, noarchive",
      },
    });
  }

  if (rest === "" || rest === "index.html") {
    const html = preparePreviewHtml(preview.html, site.slug, preview.revisionId);
    return new Response(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex, nofollow, noarchive",
        "X-Frame-Options": "SAMEORIGIN",
      },
    });
  }

  return new Response("Preview resource not found.", { status: 404 });
}

async function handleApiRequest(request: Request, env: WorkerEnv, url: URL): Promise<Response> {
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const isHttps = url.protocol === "https:";

  // Public auth status & health endpoint
  if (path === "/api/health" && method === "GET") {
    const auth = await resolveAuth(request, env);
    return jsonResponse({
      ok: true,
      app: env.APP_NAME ?? "FleetStudio",
      aiConfigured: isAiConfigured(env),
      authMode: auth.mode,
      authenticated: auth.authenticated,
      userLabel: auth.userLabel,
      defaultModel: env.DEFAULT_MODEL ?? "gemini-2.5-flash",
    });
  }

  // Passcode login endpoint (case-insensitive constant-time match)
  if (path === "/api/auth/login" && method === "POST") {
    const expected = env.FLEET_ACCESS_CODE?.trim().toLowerCase();
    if (!expected) {
      return jsonResponse({ ok: true, mode: "open-dev" });
    }
    let body: { passcode?: string };
    try {
      body = (await request.json()) as { passcode?: string };
    } catch {
      return errorResponse("Invalid JSON body.", 400);
    }
    const candidate = typeof body.passcode === "string" ? body.passcode.trim().toLowerCase() : "";
    if (!candidate || !(await timingSafeStringEqual(candidate, expected))) {
      return errorResponse("Incorrect studio access code.", 401);
    }
    const cookie = await createSessionCookie(expected, isHttps);
    return jsonResponse({ ok: true, mode: "passcode" }, 200, { "Set-Cookie": cookie });
  }

  if (path === "/api/auth/logout" && method === "POST") {
    return jsonResponse({ ok: true }, 200, { "Set-Cookie": clearSessionCookie(isHttps) });
  }

  // All remaining /api/* routes require authentication
  const auth = await resolveAuth(request, env);
  if (!auth.authenticated) {
    return errorResponse("Authentication required.", 401);
  }

  if (path === "/api/sites" && method === "GET") {
    return jsonResponse({ sites: listSites() });
  }

  // Match /api/sites/:slug(/<action>)
  const match = path.match(/^\/api\/sites\/([a-z0-9-]+)(?:\/([a-z0-9-]+))?$/);
  if (!match) {
    return errorResponse("API route not found.", 404);
  }

  const slug = match[1];
  const action = match[2] ?? "state";
  const site = getSiteConfig(slug);
  if (!site) {
    return errorResponse(`Site "${slug}" is not registered in FleetStudio.`, 404);
  }

  const stub = env.SITE_STUDIO.getByName(site.slug);

  try {
    if (action === "state" && method === "GET") {
      const snap = await stub.ensureInitialized(site.slug);
      const response: StudioStateResponse = {
        site,
        aiConfigured: isAiConfigured(env),
        authMode: auth.mode,
        userLabel: auth.userLabel,
        activeRevisionId: snap.activeRevisionId,
        previewUrl: `/preview/${site.slug}/?rev=${snap.activeRevisionId ?? 0}`,
        messages: snap.messages,
        batch: snap.batch,
        revisions: snap.revisions,
        cost: snap.cost,
      };
      return jsonResponse(response);
    }

    if (action === "sync" && method === "POST") {
      const revision = await stub.syncFromLive(site.slug);
      return jsonResponse({ ok: true, revision });
    }

    if (action === "chat" && method === "POST") {
      const body = (await request.json()) as { message?: string; model?: string };
      const snap = await stub.sendChat(site.slug, body.message ?? "", body.model);
      return jsonResponse({
        ok: true,
        activeRevisionId: snap.activeRevisionId,
        previewUrl: `/preview/${site.slug}/?rev=${snap.activeRevisionId ?? 0}`,
        messages: snap.messages,
        batch: snap.batch,
        revisions: snap.revisions,
        cost: snap.cost,
      });
    }

    if (action === "batch" && method === "PUT") {
      const body = (await request.json()) as { batch?: BatchItem[] };
      const snap = await stub.updateBatch(body.batch ?? []);
      return jsonResponse({ ok: true, batch: snap.batch });
    }

    if (action === "build" && method === "POST") {
      const body = (await request.json().catch(() => ({}))) as { model?: string };
      const built = await stub.buildPreview(site.slug, body.model);
      const snap = await stub.getSnapshot();
      return jsonResponse({
        ok: true,
        built,
        activeRevisionId: snap.activeRevisionId,
        previewUrl: `/preview/${site.slug}/?rev=${snap.activeRevisionId ?? 0}`,
        messages: snap.messages,
        batch: snap.batch,
        revisions: snap.revisions,
        cost: snap.cost,
      });
    }

    if (action === "activate" && method === "POST") {
      const body = (await request.json()) as { revisionId?: number };
      if (typeof body.revisionId !== "number" || !Number.isInteger(body.revisionId)) {
        return errorResponse("Valid numeric revisionId is required.", 400);
      }
      const snap = await stub.activateRevision(body.revisionId);
      return jsonResponse({
        ok: true,
        activeRevisionId: snap.activeRevisionId,
        previewUrl: `/preview/${site.slug}/?rev=${snap.activeRevisionId ?? 0}`,
        revisions: snap.revisions,
      });
    }

    if (action === "approve" && method === "POST") {
      const body = (await request.json().catch(() => ({}))) as { revisionId?: number };
      const snap = await stub.approveRevisionForPublish(body.revisionId);
      return jsonResponse({
        ok: true,
        activeRevisionId: snap.activeRevisionId,
        revisions: snap.revisions,
      });
    }

    if (action === "export" && method === "GET") {
      const revParam = url.searchParams.get("rev");
      const requestedRev = revParam && /^\d+$/.test(revParam) ? Number(revParam) : undefined;
      const preview = await stub.getActivePreview(requestedRev);
      if (!preview) {
        return errorResponse("No revision available to export.", 404);
      }
      return jsonResponse({
        site: site.slug,
        domain: site.domain,
        workerName: site.workerName,
        revisionId: preview.revisionId,
        approvedForPublish: preview.approvedForPublish,
        createdAt: preview.createdAt,
        files: {
          "index.html": preview.html,
          "styles.css": preview.css,
        },
      });
    }

    if (action === "reset" && method === "POST") {
      const snap = await stub.resetSession();
      return jsonResponse({ ok: true, messages: snap.messages, batch: snap.batch, cost: snap.cost });
    }

    return errorResponse("Unsupported API action or method.", 405);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unexpected studio error.";
    console.error(JSON.stringify({ event: "api_error", slug, action, message }));
    return errorResponse(message, 400);
  }
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/api/")) {
      return handleApiRequest(request, env, url);
    }

    if (url.pathname.startsWith("/preview/")) {
      return handlePreviewRequest(request, env, url);
    }

    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<WorkerEnv>;
