import { verifyAccess } from "./auth.ts";
import { dictionaryStatus, openDictionary, publishDictionary, saveDictionary } from "./dictionary.ts";
import {
  deleteJournal,
  journalCatalogData,
  journalYearData,
  journalYears,
  saveJournal,
} from "./journal.ts";
import type { Env } from "./types.ts";
import { HttpError, jsonResponse, readJsonObject } from "./utils.ts";

type ApiScope = "main" | "dictionary";

function secureResponse(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Strict-Transport-Security", "max-age=31536000");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "same-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function authoringStatus(env: Env, scope: ApiScope): Promise<Response> {
  let journalError: string | null = null;
  let dictionaryError: string | null = null;
  let dictionaryPending = false;
  let dictionaryPendingCount = 0;
  if (scope === "main") {
    try {
      await journalYears(env);
    } catch (error) {
      journalError = error instanceof Error ? error.message : "Journal data could not be loaded.";
    }
  } else {
    try {
      const status = await dictionaryStatus(env);
      dictionaryPending = status.pending;
      dictionaryPendingCount = status.pendingCount;
    } catch (error) {
      dictionaryError = error instanceof Error ? error.message : "Dictionary data could not be loaded.";
    }
  }
  return jsonResponse({
    journalError,
    dictionaryError,
    publishing: {
      enabled: true,
      state: "ready",
      message: "Cloud publishing is ready.",
      branch: env.GITHUB_BRANCH,
      dictionaryPending,
      dictionaryPendingCount,
    },
  });
}

export function endpointAllowed(scope: ApiScope, pathname: string): boolean {
  if (pathname === "/api/session" || pathname === "/api/authoring/status") return true;
  return scope === "main"
    ? pathname.startsWith("/api/journal/")
    : pathname.startsWith("/api/dictionary/");
}

export function isPublicDataPath(pathname: string): boolean {
  return pathname === "/data/journal/catalog"
    || /^\/data\/journal\/year\/\d{4}$/.test(pathname);
}

export function sessionResponse(url: URL): Response {
  const returnPath = url.searchParams.get("return");
  if (returnPath) {
    const target = new URL(returnPath, url.origin);
    if (!returnPath.startsWith("/") || target.origin !== url.origin) {
      throw new HttpError(400, "The login return path is invalid.");
    }
    return Response.redirect(target.toString(), 302);
  }
  return jsonResponse({ authenticated: true, canEdit: true });
}

async function authoringApi(request: Request, env: Env, url: URL, scope: ApiScope): Promise<Response> {
  if (!endpointAllowed(scope, url.pathname)) throw new HttpError(404, "Unknown authoring endpoint.");
  if (request.method === "GET" && url.pathname === "/api/session") return sessionResponse(url);
  if (request.method === "GET" && url.pathname === "/api/authoring/status") return authoringStatus(env, scope);
  if (request.method !== "POST") throw new HttpError(405, "This authoring endpoint requires POST.");
  const origin = request.headers.get("origin");
  if (origin !== url.origin) throw new HttpError(403, "The authoring request origin was rejected.");
  const payload = await readJsonObject(request);
  const actions: Record<string, (targetEnv: Env, value: Record<string, unknown>) => Promise<unknown>> = {
    "/api/journal/save": saveJournal,
    "/api/journal/delete": deleteJournal,
    "/api/dictionary/open": openDictionary,
    "/api/dictionary/save": saveDictionary,
    "/api/dictionary/publish": publishDictionary,
  };
  const action = actions[url.pathname];
  if (!action) throw new HttpError(404, "Unknown authoring endpoint.");
  return jsonResponse(await action(env, payload));
}

async function handlePublicApi(request: Request, env: Env, url: URL, scope: ApiScope): Promise<Response> {
  await verifyAccess(request, env);
  return authoringApi(request, env, url, scope);
}

async function publicData(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method !== "GET") throw new HttpError(405, "Public data is read-only.");
  if (url.pathname === "/data/journal/catalog") return jsonResponse(await journalCatalogData(env));
  const journalYear = url.pathname.match(/^\/data\/journal\/year\/(\d{4})$/);
  if (journalYear) return jsonResponse(await journalYearData(env, journalYear[1]));
  throw new HttpError(404, "Published data was not found.");
}

async function publicMedia(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    throw new HttpError(405, "Published media is read-only.");
  }
  if (!/^\/journals\/\d{4}\/[A-Za-z0-9._-]+$/.test(url.pathname)) {
    throw new HttpError(404, "Published media was not found.");
  }
  const object = request.method === "HEAD"
    ? await env.CONTENT.head(`published${url.pathname}`)
    : await env.CONTENT.get(`published${url.pathname}`);
  if (!object) throw new HttpError(404, "Published media was not found.");
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("ETag", object.httpEtag);
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  headers.set("X-Content-Type-Options", "nosniff");
  const body = request.method === "HEAD" ? null : (object as R2ObjectBody).body;
  return new Response(body, { headers });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.protocol === "http:") {
      url.protocol = "https:";
      return Response.redirect(url.toString(), 308);
    }
    try {
      if (url.hostname === new URL(env.MEDIA_ORIGIN).hostname) {
        return secureResponse(await publicMedia(request, env, url));
      }
      if (url.hostname === new URL(env.PUBLIC_SITE_ORIGIN).hostname && isPublicDataPath(url.pathname)) {
        return secureResponse(await publicData(request, env, url));
      }
      if (url.hostname === new URL(env.PUBLIC_SITE_ORIGIN).hostname && url.pathname.startsWith("/api/")) {
        return secureResponse(await handlePublicApi(request, env, url, "main"));
      }
      if (url.hostname === new URL(env.DICTIONARY_ORIGIN).hostname && url.pathname.startsWith("/api/")) {
        return secureResponse(await handlePublicApi(request, env, url, "dictionary"));
      }
      throw new HttpError(404, "Unknown hostname.");
    } catch (error) {
      const jsonPath = url.pathname.startsWith("/api/") || isPublicDataPath(url.pathname);
      if (error instanceof HttpError) {
        if (jsonPath) return secureResponse(jsonResponse({ error: error.message }, error.status));
        return secureResponse(new Response(error.message, {
          status: error.status,
          headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
        }));
      }
      console.error(error);
      if (jsonPath) {
        return secureResponse(jsonResponse({ error: "The authoring backend encountered an unexpected error." }, 500));
      }
      return secureResponse(new Response("The authoring backend encountered an unexpected error.", { status: 500 }));
    }
  },
} satisfies ExportedHandler<Env>;
