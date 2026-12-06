var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// node_modules/@lionrockjs/worker-cms-plugin/src/tenants.ts
var TENANT_KEY_PREFIX = "tenant:";
var CACHE_TTL_MS = 6e4;
var tenantCache = null;
function envFingerprint(env) {
  return [env.CMS_URL ?? "", env.PLUGIN_SECRET ?? "", env.SIGN_KEY ?? "", env.PUBLIC_BASE_URL ?? ""].join("\0");
}
__name(envFingerprint, "envFingerprint");
function clearTenantCache() {
  tenantCache = null;
}
__name(clearTenantCache, "clearTenantCache");
async function tenantRef(id) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, 16);
}
__name(tenantRef, "tenantRef");
async function resolveTenant(config, fallbackId, legacy = false) {
  const id = (config.id ?? fallbackId).trim().replace(/\/+$/, "");
  const secret = config.secret ?? "";
  if (!id || !secret) return null;
  return {
    id,
    cmsUrl: (config.cmsUrl ?? id).replace(/\/+$/, ""),
    secret,
    signKey: config.signKey || secret,
    publicBaseUrl: config.publicBaseUrl,
    vars: config.vars ?? {},
    ref: await tenantRef(id),
    ...legacy ? { legacy } : {}
  };
}
__name(resolveTenant, "resolveTenant");
function envFallbackConfig(env) {
  if (!env.PLUGIN_SECRET) return null;
  let origin = "";
  if (env.CMS_URL) {
    try {
      origin = new URL(env.CMS_URL).origin;
    } catch {
      origin = "";
    }
  }
  return {
    id: origin || "legacy",
    cmsUrl: env.CMS_URL ?? "",
    secret: env.PLUGIN_SECRET,
    signKey: env.SIGN_KEY,
    publicBaseUrl: env.PUBLIC_BASE_URL
  };
}
__name(envFallbackConfig, "envFallbackConfig");
async function loadRegistry(env) {
  const fingerprint = envFingerprint(env);
  if (tenantCache && tenantCache.expires > Date.now() && tenantCache.fingerprint === fingerprint && tenantCache.kv === env.TENANTS) {
    return tenantCache;
  }
  const byId = /* @__PURE__ */ new Map();
  const fallback = envFallbackConfig(env);
  if (fallback) {
    const tenant = await resolveTenant(fallback, fallback.id ?? "", true);
    if (tenant) byId.set(tenant.id, tenant);
  }
  if (env.TENANTS) {
    let cursor;
    do {
      const page = await env.TENANTS.list({ prefix: TENANT_KEY_PREFIX, cursor });
      for (const key of page.keys) {
        const raw = await env.TENANTS.get(key.name, "json").catch(() => null);
        if (!raw || typeof raw !== "object") continue;
        const tenant = await resolveTenant(raw, key.name.slice(TENANT_KEY_PREFIX.length));
        if (tenant) byId.set(tenant.id, tenant);
      }
      cursor = page.list_complete ? void 0 : page.cursor;
    } while (cursor);
  }
  const all = [...byId.values()];
  const byRef = new Map(all.map((tenant) => [tenant.ref, tenant]));
  tenantCache = { fingerprint, kv: env.TENANTS, byId, byRef, all, expires: Date.now() + CACHE_TTL_MS };
  return tenantCache;
}
__name(loadRegistry, "loadRegistry");
async function tenantById(env, id) {
  return (await loadRegistry(env)).byId.get(id.trim().replace(/\/+$/, "")) ?? null;
}
__name(tenantById, "tenantById");
async function soleTenant(env) {
  const { all } = await loadRegistry(env);
  return all.length === 1 ? all[0] : null;
}
__name(soleTenant, "soleTenant");
function timingSafeEqualStr(a, b) {
  const encoder = new TextEncoder();
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  if (aBytes.length !== bBytes.length) return false;
  let diff = 0;
  for (let i = 0; i < aBytes.length; i++) diff |= aBytes[i] ^ bBytes[i];
  return diff === 0;
}
__name(timingSafeEqualStr, "timingSafeEqualStr");
async function requireTenant(request, env) {
  const { all } = await loadRegistry(env);
  if (all.length === 0) {
    return new Response("server misconfigured", { status: 500, headers: { "cache-control": "no-store" } });
  }
  const claimed = (request.headers.get("x-cms-tenant") ?? "").trim();
  const tenant = claimed ? await tenantById(env, claimed) : await soleTenant(env);
  const presented = request.headers.get("x-plugin-secret") ?? "";
  if (!tenant || !presented || !timingSafeEqualStr(presented, tenant.secret)) {
    if (claimed) console.warn(`[cms-plugin] tenant auth failed for claimed tenant ${claimed}`);
    return new Response("forbidden", { status: 403, headers: { "cache-control": "no-store" } });
  }
  return tenant;
}
__name(requireTenant, "requireTenant");
function tenantClientEnv(env, tenant) {
  const overlay = {
    CMS_URL: tenant.cmsUrl,
    PLUGIN_SECRET: tenant.secret,
    SIGN_KEY: tenant.signKey,
    CMS_TENANT_ID: tenant.id,
    CMS_TENANT_REF: tenant.ref,
    ...tenant.legacy ? { CMS_TENANT_LEGACY: "1" } : {}
  };
  const publicBaseUrl = tenant.publicBaseUrl ?? env.PUBLIC_BASE_URL;
  return {
    ...env,
    ...overlay,
    ...publicBaseUrl ? { PUBLIC_BASE_URL: publicBaseUrl } : {},
    ...tenant.vars
  };
}
__name(tenantClientEnv, "tenantClientEnv");
var DEFAULT_MAX_TENANTS = 100;
var CLAIM_PATH = "/__cms/tenant/claim";
var MAX_ENROLL_BODY_BYTES = 4096;
var TICKET_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;
var ENROLL_WINDOW_MS = 6e4;
var ENROLL_MAX_PER_WINDOW = 30;
var enrollWindow = { start: 0, count: 0 };
function enrollThrottled() {
  const now = Date.now();
  if (now - enrollWindow.start > ENROLL_WINDOW_MS) enrollWindow = { start: now, count: 0 };
  enrollWindow.count += 1;
  return enrollWindow.count > ENROLL_MAX_PER_WINDOW;
}
__name(enrollThrottled, "enrollThrottled");
function isPrivateHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal")) return true;
  if (host === "::1" || host === "0.0.0.0") return true;
  if (/^::ffff:(?:7f[0-9a-f]{2}|a[0-9a-f]{2}|a9fe|c0a8|ac1[0-9a-f]|64[4-7][0-9a-f]):[0-9a-f]{1,4}$/i.test(host)) return true;
  if (/^f[cd][0-9a-f]{2}:/.test(host) || /^fe80:/.test(host)) return true;
  const parts = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (parts) {
    const a = Number(parts[1]);
    const b = Number(parts[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}
__name(isPrivateHost, "isPrivateHost");
function enrollOrigin(raw) {
  if (typeof raw !== "string" || raw.length > 512) return null;
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol === "http:") {
    return url.hostname === "localhost" || url.hostname === "127.0.0.1" ? url.origin : null;
  }
  if (url.protocol !== "https:") return null;
  if (isPrivateHost(url.hostname)) return null;
  return url.origin;
}
__name(enrollOrigin, "enrollOrigin");
function enrollError(code, status) {
  return Response.json({ ok: false, error: code }, { status, headers: { "cache-control": "no-store" } });
}
__name(enrollError, "enrollError");
function allowedOrigins(env, options) {
  const configured = options.allowOrigins ?? (env.TENANT_ENROLL_ORIGINS ?? "").split(",");
  return configured.map((value) => enrollOrigin(value) ?? "").filter(Boolean);
}
__name(allowedOrigins, "allowedOrigins");
async function readJsonBody(request) {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > MAX_ENROLL_BODY_BYTES) return null;
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_ENROLL_BODY_BYTES) {
        await reader.cancel("enrollment body too large");
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const text = new TextDecoder().decode(bytes);
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
__name(readJsonBody, "readJsonBody");
async function storedTenant(env, id) {
  if (!env.TENANTS) return null;
  const raw = await env.TENANTS.get(`${TENANT_KEY_PREFIX}${id}`, "json").catch(() => null);
  return raw && typeof raw === "object" ? raw : null;
}
__name(storedTenant, "storedTenant");
async function putTenant(env, config) {
  if (!env.TENANTS) throw new Error("TENANTS KV namespace is not bound");
  const id = config.id.trim().replace(/\/+$/, "");
  if (!id || !config.secret) throw new Error("a tenant needs an id and a secret");
  await env.TENANTS.put(`${TENANT_KEY_PREFIX}${id}`, JSON.stringify({ ...config, id }));
  clearTenantCache();
}
__name(putTenant, "putTenant");
async function deleteTenant(env, id) {
  if (!env.TENANTS) return;
  await env.TENANTS.delete(`${TENANT_KEY_PREFIX}${id.trim().replace(/\/+$/, "")}`);
  clearTenantCache();
}
__name(deleteTenant, "deleteTenant");
async function countTenantRecords(env) {
  if (!env.TENANTS) return 0;
  let cursor;
  let count = 0;
  do {
    const page = await env.TENANTS.list({ prefix: TENANT_KEY_PREFIX, cursor });
    count += page.keys.length;
    cursor = page.list_complete ? void 0 : page.cursor;
  } while (cursor);
  return count;
}
__name(countTenantRecords, "countTenantRecords");
async function claimTicket(origin, ticket, pluginId, options) {
  const doFetch = options.fetcher ?? globalThis.fetch;
  let response;
  try {
    response = await doFetch(`${origin}${CLAIM_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-plugin-id": pluginId },
      body: JSON.stringify({ ticket, plugin_id: pluginId }),
      // A redirect would let the named origin bounce the ticket somewhere the
      // plugin never vetted, so the claim must complete at the origin itself.
      redirect: "manual",
      signal: AbortSignal.timeout(options.timeoutMs ?? 1e4)
    });
  } catch (error) {
    console.warn("[cms-plugin] tenant claim callback failed:", error);
    return null;
  }
  if (!response.ok) {
    console.warn(`[cms-plugin] tenant claim rejected by ${origin} (${response.status})`);
    return null;
  }
  const body = await response.json().catch(() => null);
  if (!body || typeof body !== "object") return null;
  const secret = typeof body.secret === "string" ? body.secret : "";
  if (secret.length < 32) return null;
  const cmsUrl = typeof body.cms_url === "string" && body.cms_url ? body.cms_url : origin;
  let resolved;
  try {
    resolved = new URL(cmsUrl);
  } catch {
    return null;
  }
  if (resolved.origin !== origin) return null;
  if (typeof body.tenant === "string" && body.tenant && enrollOrigin(body.tenant) !== origin) return null;
  if (typeof body.plugin_id === "string" && body.plugin_id && body.plugin_id !== pluginId) return null;
  return { cmsUrl: resolved.href.replace(/\/+$/, ""), secret };
}
__name(claimTicket, "claimTicket");
async function handleTenantEnroll(request, env, options) {
  if (request.method !== "POST") return enrollError("method_not_allowed", 405);
  if (!env.TENANTS) return enrollError("enrollment_unavailable", 501);
  if (enrollThrottled()) return enrollError("rate_limited", 429);
  const body = await readJsonBody(request);
  if (!body) return enrollError("bad_request", 400);
  const origin = enrollOrigin(body.tenant);
  const ticket = typeof body.ticket === "string" ? body.ticket.trim() : "";
  const pluginId = typeof body.plugin_id === "string" ? body.plugin_id.trim() : "";
  if (!origin || !TICKET_PATTERN.test(ticket)) return enrollError("bad_request", 400);
  if (pluginId !== options.pluginId) return enrollError("enrollment_rejected", 403);
  const allowlist = allowedOrigins(env, options);
  if (allowlist.length && !allowlist.includes(origin)) {
    console.warn(`[cms-plugin] enrollment refused for non-allowlisted origin ${origin}`);
    return enrollError("enrollment_rejected", 403);
  }
  const claim = await claimTicket(origin, ticket, options.pluginId, options);
  if (!claim) return enrollError("enrollment_rejected", 403);
  const existing = await storedTenant(env, origin);
  if (existing && options.allowRotate === false) return enrollError("rotation_not_allowed", 409);
  if (!existing) {
    if (options.allowNew === false) return enrollError("new_tenants_not_allowed", 409);
    if (await countTenantRecords(env) >= (options.maxTenants ?? DEFAULT_MAX_TENANTS)) {
      return enrollError("tenant_limit_reached", 409);
    }
  }
  await putTenant(env, {
    ...existing ?? {},
    id: origin,
    cmsUrl: claim.cmsUrl,
    secret: claim.secret
  });
  const ref = await tenantRef(origin);
  console.log(`[cms-plugin] tenant ${existing ? "rotated" : "enrolled"}: ${origin}`);
  return Response.json(
    { ok: true, tenant: origin, ref, rotated: !!existing },
    { headers: { "cache-control": "no-store" } }
  );
}
__name(handleTenantEnroll, "handleTenantEnroll");
async function handleTenantRevoke(request, env, _options) {
  if (request.method !== "POST") return enrollError("method_not_allowed", 405);
  const tenant = await requireTenant(request, env);
  if (tenant instanceof Response) return tenant;
  if (tenant.legacy) return enrollError("legacy_tenant", 409);
  await deleteTenant(env, tenant.id);
  console.log(`[cms-plugin] tenant revoked: ${tenant.id}`);
  return Response.json({ ok: true, tenant: tenant.id }, { headers: { "cache-control": "no-store" } });
}
__name(handleTenantRevoke, "handleTenantRevoke");

// node_modules/@lionrockjs/worker-cms-plugin/src/index.ts
var CmsApiError = class extends Error {
  constructor(status, code, method = "", path = "", detail) {
    const target = method && path ? ` ${method} ${path}` : "";
    super(`CMS API${target} ${status}: ${code}`);
    this.status = status;
    this.code = code;
    this.method = method;
    this.path = path;
    this.detail = detail;
    this.name = "CmsApiError";
  }
  status;
  code;
  method;
  path;
  detail;
  static {
    __name(this, "CmsApiError");
  }
};
var CmsNotConfiguredError = class extends Error {
  static {
    __name(this, "CmsNotConfiguredError");
  }
  constructor(message = "CMS_URL and PLUGIN_SECRET must be set for the plugin to reach the CMS") {
    super(message);
    this.name = "CmsNotConfiguredError";
  }
};
var CmsClient = class {
  static {
    __name(this, "CmsClient");
  }
  base;
  secret;
  pluginId;
  fetcher;
  constructor(init, pluginId = "") {
    const options = "pluginId" in init ? init : { cmsUrl: init.CMS_URL, pluginSecret: init.PLUGIN_SECRET, pluginId };
    if (!options.cmsUrl || !options.pluginSecret) throw new CmsNotConfiguredError();
    if (!options.pluginId) throw new CmsNotConfiguredError("A plugin id is required for the CMS client");
    this.base = options.cmsUrl.replace(/\/+$/, "");
    this.secret = options.pluginSecret;
    this.pluginId = options.pluginId;
    const fetcher = "fetcher" in options && options.fetcher ? options.fetcher : void 0;
    this.fetcher = fetcher ? (input, init2) => fetcher.call(globalThis, input, init2) : (input, init2) => globalThis.fetch(input, init2);
  }
  /** Builds one authenticated request to the host's plugin API. */
  async call(method, path, body, actingUserId) {
    return this.fetcher(`${this.base}/__cms${path}`, {
      method,
      headers: {
        "x-plugin-secret": this.secret,
        "x-plugin-id": this.pluginId,
        ...actingUserId !== void 0 && actingUserId !== null ? { "x-acting-user-id": String(actingUserId) } : {},
        ...body !== void 0 ? { "content-type": "application/json" } : {}
      },
      body: body !== void 0 ? JSON.stringify(body) : void 0
    });
  }
  /** Parses a successful JSON response or throws a structured CmsApiError. */
  async json(res, method = "", path = "") {
    if (!res.ok) {
      const failure = await res.text().then((text) => {
        if (!text) return { code: "error", detail: void 0 };
        try {
          const body = JSON.parse(text);
          const code = typeof body.error === "string" && body.error ? body.error : "error";
          return { code, detail: body };
        } catch {
          return { code: text.replace(/\s+/g, " ").trim().slice(0, 160) || "error", detail: void 0 };
        }
      }).catch(() => ({ code: "error", detail: void 0 }));
      throw new CmsApiError(res.status, failure.code, method, path, failure.detail);
    }
    return res.json();
  }
  /**
   * Authenticated feature-route transport. Optional feature decorators use
   * this method without needing access to the client's constructor or fields.
   */
  async request(method, path, options = {}) {
    return this.json(
      await this.call(method, path, options.body, options.actingUserId),
      method,
      path
    );
  }
  async list(pageType, opts = {}) {
    const params = new URLSearchParams({ page_type: pageType });
    if (opts.parentId != null) params.set("page_id", String(opts.parentId));
    if (opts.pointer) {
      params.set("pointer_key", opts.pointer.key);
      if ("values" in opts.pointer) {
        params.set("pointer_values", opts.pointer.values.map(String).join(","));
      } else {
        params.set("pointer_value", String(opts.pointer.value));
      }
    }
    if (opts.q) params.set("q", opts.q);
    if (opts.limit != null) params.set("limit", String(opts.limit));
    if (opts.offset != null) params.set("offset", String(opts.offset));
    const path = `/pages?${params.toString()}`;
    return this.json(await this.call("GET", path), "GET", path);
  }
  async get(id) {
    const path = `/pages/${id}`;
    const { page } = await this.json(await this.call("GET", path), "GET", path);
    return page;
  }
  async create(input) {
    const { page } = await this.json(await this.call("POST", "/pages", input), "POST", "/pages");
    return page;
  }
  async update(id, input) {
    const path = `/pages/${id}`;
    const { page } = await this.json(await this.call("PUT", path, input), "PUT", path);
    return page;
  }
  async remove(id) {
    const path = `/pages/${id}`;
    await this.json(await this.call("DELETE", path), "DELETE", path);
  }
  async batchCreate(pages) {
    return this.json(await this.call("POST", "/pages/batch", { pages }), "POST", "/pages/batch");
  }
  async batchRemove(ids, batchSize = 100) {
    for (let i = 0; i < ids.length; i += batchSize) {
      const chunk = ids.slice(i, i + batchSize);
      await this.json(await this.call("DELETE", "/pages/batch", { ids: chunk }), "DELETE", "/pages/batch");
    }
  }
};
function attr(lect, key) {
  const v = lect[key];
  return v == null ? "" : String(v);
}
__name(attr, "attr");
function localized(lect, key, lang = "en") {
  const v = lect[key];
  if (v == null) return "";
  if (typeof v === "object" && !Array.isArray(v)) {
    const map = v;
    return String(map[lang] ?? Object.values(map)[0] ?? "");
  }
  return String(v);
}
__name(localized, "localized");
function items(lect, key) {
  const v = lect[key];
  return Array.isArray(v) ? v : [];
}
__name(items, "items");
function blocks(lect) {
  const v = lect._blocks;
  if (!Array.isArray(v)) return [];
  return [...v].sort(
    (a, b) => (Number(a._weight) || 0) - (Number(b._weight) || 0)
  );
}
__name(blocks, "blocks");
async function adminView(_views, title, template, data = {}, jsonOnly = false) {
  if (jsonOnly) return Response.json({ title, template, data });
  return clientViewResponse(title, `/templates/${template}.json`, data);
}
__name(adminView, "adminView");
function clientViewResponse(title, viewPath, data) {
  return Response.json(data, {
    headers: {
      "x-cms-chrome": "1",
      "x-cms-client-view": "1",
      "x-cms-view-path": viewPath,
      "x-cms-title": encodeURIComponent(title)
    }
  });
}
__name(clientViewResponse, "clientViewResponse");
function redirect(to, status = 302) {
  return new Response(null, {
    status,
    headers: { location: to, "cache-control": "no-store" }
  });
}
__name(redirect, "redirect");
async function serveViewAsset(views, assetPath, options = {}) {
  if (!assetPath.startsWith("/") || assetPath.includes("..")) return new Response("not found", { status: 404 });
  const fallbackAssetPath = options.bareLiquidSnippets && assetPath.endsWith(".liquid") && assetPath.indexOf("/", 1) === -1 ? `/snippets${assetPath}` : "";
  let response = await views.fetch(new URL(assetPath, "https://views.local"));
  if (!response.ok && fallbackAssetPath) {
    response = await views.fetch(new URL(fallbackAssetPath, "https://views.local"));
  }
  if (!response.ok) return new Response("not found", { status: 404 });
  const headers = new Headers(response.headers);
  if (assetPath.endsWith(".js")) {
    headers.set("content-type", "text/javascript; charset=utf-8");
  } else if (assetPath.endsWith(".json")) {
    headers.set("content-type", "application/json; charset=utf-8");
  } else if (assetPath.endsWith(".liquid")) {
    headers.set("content-type", "text/plain; charset=utf-8");
  }
  if (assetPath.startsWith("/assets/")) {
    headers.set("cache-control", options.assetsCacheControl ?? "public, max-age=86400");
  } else if (assetPath.endsWith(".json") || assetPath.endsWith(".liquid")) {
    headers.set("cache-control", options.templatesCacheControl ?? "no-store");
  } else {
    headers.set("cache-control", "no-store");
  }
  return new Response(response.body, { status: response.status, headers });
}
__name(serveViewAsset, "serveViewAsset");

// src/cms.ts
var PLUGIN_ID = "form";
var SUBMISSION_PAGE_TYPE = "form_submission";
function selectorFields(selector) {
  return "pointerKey" in selector ? { pointer_key: selector.pointerKey, pointer_value: selector.pointerValue } : { page_id: selector.parentPageId };
}
__name(selectorFields, "selectorFields");
var CmsClient2 = class extends CmsClient {
  static {
    __name(this, "CmsClient");
  }
  /** The base `call`/`json` are private, so the raw /__cms fetches below keep their own copy of the link config. */
  link;
  constructor(env) {
    super(env, PLUGIN_ID);
    this.link = { base: (env.CMS_URL ?? "").replace(/\/+$/, ""), secret: env.PLUGIN_SECRET ?? "" };
  }
  /** Authentication headers for this class's own raw /__cms fetches. */
  linkHeaders(extra = {}) {
    return {
      "x-plugin-secret": this.link.secret,
      "x-plugin-id": PLUGIN_ID,
      ...extra
    };
  }
  /**
   * One page plus whether it is currently live (CMS
   * `GET /pages/:id?include_live_status=1`). The base client's `get` omits the
   * flag, and the editor needs it: a form that is not in `live_pages` is
   * invisible to worker-form, so the editor must offer Publish rather than
   * Unpublish.
   */
  async getWithLiveStatus(id) {
    const path = `/pages/${id}?include_live_status=1`;
    const response = await globalThis.fetch(`${this.link.base}/__cms${path}`, { headers: this.linkHeaders() });
    if (!response.ok) {
      const code = await response.text().then((text) => text.trim().slice(0, 160) || "error").catch(() => "error");
      throw new CmsApiError(response.status, code, "GET", path);
    }
    const { page } = await response.json();
    return { ...page, isPublished: page.isPublished === true };
  }
  /**
   * Asks the host to pull live-only submission rows (published DB → draft
   * pages) NOW instead of waiting for its cron tick (CMS
   * `POST /__cms/ingest/submissions`). Idempotent and bounded per call; each
   * created page fires this plugin's `submission` hook.
   */
  async ingestSubmissions() {
    const response = await globalThis.fetch(`${this.link.base}/__cms/ingest/submissions`, {
      method: "POST",
      headers: this.linkHeaders()
    });
    if (!response.ok) {
      const code = await response.text().then((text) => text.trim().slice(0, 160) || "error").catch(() => "error");
      throw new CmsApiError(response.status, code, "POST", "/ingest/submissions");
    }
    return await response.json();
  }
  /**
   * Server-side bulk soft-delete of a related collection (CMS `DELETE
   * /pages/children`). Trashes the work in the CMS Worker — no child ids
   * stream back to the plugin — and repeats while the host reports more
   * remain. Returns the total trashed. Never bulk-delete a whole child
   * collection with batchRemove (per-page unpublish fanout hangs big sets).
   */
  async deleteChildren(selector, pageType) {
    let total = 0;
    for (; ; ) {
      const response = await globalThis.fetch(`${this.link.base}/__cms/pages/children`, {
        method: "DELETE",
        headers: this.linkHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ ...selectorFields(selector), page_type: pageType })
      });
      if (!response.ok) {
        const code = await response.text().then((text) => text.trim().slice(0, 160) || "error").catch(() => "error");
        throw new CmsApiError(response.status, code, "DELETE", "/pages/children");
      }
      const result = await response.json();
      total += result.trashed;
      if (result.done || result.trashed === 0) break;
    }
    return total;
  }
};

// src/fields.ts
var FIELD_PREFIX = "form-";
var ROW_SEPARATOR = "__";
var QUESTION_TYPES = [
  { value: "text", label: "Short answer" },
  { value: "textarea", label: "Paragraph" },
  { value: "radio", label: "Multiple choice" },
  { value: "checkboxes", label: "Checkboxes" },
  { value: "select", label: "Dropdown" },
  { value: "file", label: "File upload" },
  { value: "scale", label: "Linear scale" },
  { value: "rating", label: "Rating" },
  { value: "grid-radio", label: "Multiple choice grid" },
  { value: "grid-checkbox", label: "Checkbox grid" },
  { value: "date", label: "Date" },
  { value: "time", label: "Time" },
  { value: "email", label: "Email" },
  { value: "number", label: "Number" },
  { value: "url", label: "URL" },
  { value: "tel", label: "Phone" },
  { value: "checkbox", label: "Single checkbox" }
];
var CHOICE_TYPES = /* @__PURE__ */ new Set(["radio", "checkboxes", "select", "grid-radio", "grid-checkbox"]);
var GRID_TYPES = /* @__PURE__ */ new Set(["grid-radio", "grid-checkbox"]);
function formIsOpen(lect) {
  const status = attr(lect, "status").trim().toLowerCase();
  return status === "" || status === "open";
}
__name(formIsOpen, "formIsOpen");
function allFormFields(form, language = "mis") {
  const fields = [];
  const seen = /* @__PURE__ */ new Set();
  for (const block of blocks(form.lect)) {
    if (attr(block, "_type") !== "form-inputs") continue;
    for (const field of customInputFields(block, language)) {
      if (seen.has(field.name)) continue;
      seen.add(field.name);
      fields.push(field);
    }
  }
  return fields;
}
__name(allFormFields, "allFormFields");
function customInputFields(block, language) {
  return items(block, "custom_input").map((input) => {
    const label = localized(input, "label", language);
    const name = attr(input, "name") || slugify(label);
    const type = normalizeType(attr(input, "type"));
    const fieldName = `${FIELD_PREFIX}${slugify(name)}`;
    return {
      name: fieldName,
      label,
      type,
      required: truthy(attr(input, "required")),
      rows: GRID_TYPES.has(type) ? gridRows(input, fieldName, language) : []
    };
  }).filter((input) => input.label);
}
__name(customInputFields, "customInputFields");
function gridRows(input, fieldName, language) {
  const encoded = localized(input, "rows", language) || attr(input, "rows");
  return encoded.split(/[\n|]/).map((line) => line.trim()).filter(Boolean).map((label) => ({ label, name: `${fieldName}${ROW_SEPARATOR}${slugify(label)}` }));
}
__name(gridRows, "gridRows");
function answerColumns(form, language = "mis") {
  const columns = [];
  for (const field of allFormFields(form, language)) {
    if (GRID_TYPES.has(field.type) && field.rows.length) {
      for (const row of field.rows) {
        columns.push({ name: row.name, label: `${field.label} \u2014 ${row.label}`, isFile: false });
      }
      continue;
    }
    columns.push({ name: field.name, label: field.label, isFile: field.type === "file" });
  }
  return columns;
}
__name(answerColumns, "answerColumns");
function hasContactBlock(form) {
  return blocks(form.lect).some((block) => attr(block, "_type") === "form-contact");
}
__name(hasContactBlock, "hasContactBlock");
function normalizeType(type) {
  const normalized = type.trim().toLowerCase();
  return QUESTION_TYPES.some((option) => option.value === normalized) ? normalized : "text";
}
__name(normalizeType, "normalizeType");
function slugify(label) {
  return label.toLowerCase().replace(/[/()]/g, "").replace(/\s+/g, "-");
}
__name(slugify, "slugify");
function truthy(value) {
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "yes" || normalized === "true";
}
__name(truthy, "truthy");

// src/edit-view.ts
var LANGUAGES = [
  { value: "mis", label: "Default" },
  { value: "en", label: "EN" },
  { value: "zh-hant", label: "\u7E41" },
  { value: "zh-hans", label: "\u7B80" }
];
var DEFAULT_LANGUAGE = "mis";
var SCALE_DEFAULTS = { min: "1", max: "5" };
var RATING_DEFAULT_MAX = "5";
var ADD_BLOCK_OPTIONS = [
  { value: "form-inputs", label: "Questions" },
  { value: "form-contact", label: "Contact details" },
  { value: "paragraph", label: "Title & text" },
  { value: "picture", label: "Image" }
];
async function handleFormEditView(request, isPublished = null) {
  const ctx = await request.json().catch(() => null);
  if (!ctx || ctx.pageType !== "form") return new Response("not found", { status: 404 });
  const lect = parseLect(ctx.page.lect);
  const lang = LANGUAGES.some((option) => option.value === ctx.language) ? ctx.language : DEFAULT_LANGUAGE;
  const isEdit = ctx.mode === "edit";
  const status = attr(lect, "status").trim().toLowerCase() || "open";
  const title = isEdit ? `Edit ${ctx.page.name}` : "New form";
  return clientViewResponse(title, "/sections/form-edit.liquid", {
    title,
    action: ctx.action,
    backHref: ctx.backHref || "/admin/pages",
    isEdit,
    flash: ctx.flash ?? "",
    errors: ctx.errors ?? [],
    name: ctx.page.name,
    slug: ctx.page.slug,
    weight: ctx.page.weight,
    open: status !== "closed",
    language: lang,
    languageOptions: LANGUAGES.map((option) => ({ ...option, selected: option.value === lang })),
    // Header card fields.
    descriptionName: `.description|${lang}`,
    descriptionValue: locExact(lect, "description", lang),
    descriptionPlaceholder: lang !== DEFAULT_LANGUAGE ? locExact(lect, "description", DEFAULT_LANGUAGE) : "",
    // Blocks (display in weight order; field names keep the array index).
    blocks: editBlocks(lect, lang),
    addBlockOptions: ADD_BLOCK_OPTIONS,
    // Settings card.
    statusName: "@status",
    statusValue: status,
    buttonLabelName: `.button_label|${lang}`,
    buttonLabelValue: locExact(lect, "button_label", lang),
    thankyouHeadingName: `.thankyou_heading|${lang}`,
    thankyouHeadingValue: locExact(lect, "thankyou_heading", lang),
    thankyouBodyName: `.thankyou_body|${lang}`,
    thankyouBodyValue: locExact(lect, "thankyou_body", lang),
    featuredImageField: pageField("@featured_image", "Header image", attr(lect, "featured_image")),
    // Actions. Publish/Unpublish are the host's own routes: `action=publish`
    // rides the main form's save handler, while unpublish is a formaction POST
    // (formnovalidate, so a half-filled question can't block it). Both return
    // to this editor, so the pair of buttons flips after either one.
    deleteAction: isEdit ? `/admin/pages/${ctx.page.id}/delete` : "",
    published: isEdit && isPublished === true,
    unpublishAction: isEdit && isPublished === true ? `/admin/pages/${ctx.page.id}/unpublish?return_to=${encodeURIComponent(`/admin/pages/${ctx.page.id}/edit`)}` : ""
  });
}
__name(handleFormEditView, "handleFormEditView");
function editBlocks(lect, lang) {
  const raw = Array.isArray(lect._blocks) ? lect._blocks : [];
  const models = raw.map((block, index) => {
    const type = attr(block, "_type") || "form-inputs";
    const prefix = `#${index}`;
    const base = {
      index,
      type,
      prefix,
      typeFieldName: `${prefix}@_type`,
      weightName: `${prefix}@_weight`,
      weightId: fieldId(`${prefix}@_weight`),
      weightValue: Number(block._weight) || index,
      deleteAction: `block-delete:${index}`,
      titleName: `${prefix}.title|${lang}`,
      titleValue: locExact(block, "title", lang),
      bodyName: `${prefix}.body|${lang}`,
      bodyValue: locExact(block, "body", lang)
    };
    switch (type) {
      case "form-inputs": {
        const rows = items(block, "custom_input");
        const questions = rows.map((row, rowIndex) => ({ row, rowIndex, weight: itemWeight(row, rowIndex) })).sort((a, b) => a.weight - b.weight || a.rowIndex - b.rowIndex).map(({ row, rowIndex, weight }, displayIndex) => {
          const rowPrefix = `${prefix}.custom_input[${rowIndex}]`;
          const rowType = attr(row, "type") || "text";
          const isGrid = GRID_TYPES.has(rowType);
          return {
            rowIndex,
            label: `Question ${displayIndex + 1}`,
            labelName: `${rowPrefix}.label|${lang}`,
            labelValue: locExact(row, "label", lang),
            labelPlaceholder: lang !== DEFAULT_LANGUAGE ? locExact(row, "label", DEFAULT_LANGUAGE) : "Untitled question",
            typeName: `${rowPrefix}@type`,
            typeOptions: QUESTION_TYPES.map((option) => ({ ...option, selected: option.value === rowType })),
            isChoice: CHOICE_TYPES.has(rowType),
            isGrid,
            isScale: rowType === "scale",
            isRating: rowType === "rating",
            isFile: rowType === "file",
            // A grid's options are its COLUMNS; flat choice types just list options.
            optionsLabel: isGrid ? "Columns" : "Options",
            // Options and row labels are text respondents read, so they are
            // localized value fields (`.field|lang`) like the question label
            // — a translator switching language retranslates them too.
            optionsName: `${rowPrefix}.default_value|${lang}`,
            // Stored `value:label|value:label` (or legacy pipes) shown one
            // option per line; the public renderer accepts both encodings.
            optionsValue: linesOf(locExact(row, "default_value", lang)),
            rowsName: `${rowPrefix}.rows|${lang}`,
            rowsValue: linesOf(locExact(row, "rows", lang)),
            minName: `${rowPrefix}@min`,
            minValue: attr(row, "min") || SCALE_DEFAULTS.min,
            maxName: `${rowPrefix}@max`,
            maxValue: attr(row, "max") || (rowType === "rating" ? RATING_DEFAULT_MAX : SCALE_DEFAULTS.max),
            minLabelName: `${rowPrefix}.min_label|${lang}`,
            minLabelValue: locExact(row, "min_label", lang),
            maxLabelName: `${rowPrefix}.max_label|${lang}`,
            maxLabelValue: locExact(row, "max_label", lang),
            acceptName: `${rowPrefix}@accept`,
            acceptValue: attr(row, "accept"),
            maxSizeName: `${rowPrefix}@max_size`,
            maxSizeValue: attr(row, "max_size"),
            fieldNameName: `${rowPrefix}@name`,
            fieldNameValue: attr(row, "name"),
            requiredName: `${rowPrefix}@required`,
            requiredChecked: attr(row, "required").trim().toLowerCase() === "yes",
            weightId: fieldId(`${rowPrefix}@_weight`),
            weightName: `${rowPrefix}@_weight`,
            weightValue: weight,
            deleteAction: `block-item-delete:${index}|custom_input|${rowIndex}`,
            canDelete: rows.length > 1
          };
        });
        return {
          ...base,
          questions,
          addQuestionAction: `block-item-add:${index}|custom_input`
        };
      }
      case "form-contact":
        return {
          ...base,
          nameLabelName: `${prefix}.label_name|${lang}`,
          nameLabelValue: locExact(block, "label_name", lang),
          emailLabelName: `${prefix}.label_email|${lang}`,
          emailLabelValue: locExact(block, "label_email", lang),
          requireEmailName: `${prefix}@require_email`,
          requireEmailChecked: attr(block, "require_email").trim().toLowerCase() === "yes"
        };
      case "picture":
        return {
          ...base,
          pictureField: pageField(`${prefix}@picture`, "Image", attr(block, "picture")),
          captionName: `${prefix}.caption|${lang}`,
          captionValue: locExact(block, "caption", lang)
        };
      case "paragraph":
      default:
        return {
          ...base,
          subjectName: `${prefix}.subject|${lang}`,
          subjectValue: locExact(block, "subject", lang)
        };
    }
  });
  return models.sort((a, b) => Number(a.weightValue) - Number(b.weightValue));
}
__name(editBlocks, "editBlocks");
function pageField(inputName, label, value) {
  return { id: fieldId(inputName), inputName, label, value, placeholder: "", required: false };
}
__name(pageField, "pageField");
function parseLect(raw) {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
__name(parseLect, "parseLect");
function locExact(lect, key, lang) {
  const value = lect[key];
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const map = value;
    return map[lang] == null ? "" : String(map[lang]);
  }
  return value == null ? "" : String(value);
}
__name(locExact, "locExact");
function linesOf(value) {
  return value.split(/[\n|]/).map((part) => part.trim()).filter(Boolean).join("\n");
}
__name(linesOf, "linesOf");
function itemWeight(item, fallback) {
  const weight = Number(item._weight);
  return Number.isFinite(weight) ? weight : fallback;
}
__name(itemWeight, "itemWeight");
function fieldId(inputName) {
  return `field_${Array.from(inputName).map((char) => /^[A-Za-z0-9_-]$/.test(char) ? char : `_${char.charCodeAt(0).toString(16)}_`).join("")}`;
}
__name(fieldId, "fieldId");

// src/uploads.ts
function uploadFileName(key) {
  const base = key.split("/").pop() ?? key;
  return base.length > 37 ? base.slice(37) : base;
}
__name(uploadFileName, "uploadFileName");
function keyBelongsToForm(key, formId) {
  return key.startsWith(`form-${formId}/`) && !key.includes("..");
}
__name(keyBelongsToForm, "keyBelongsToForm");

// src/permissions.ts
var FULL_ACCESS = {
  canView: true,
  canEdit: true,
  canDelete: true,
  canExport: true
};
var NO_ACCESS = {
  canView: false,
  canEdit: false,
  canDelete: false,
  canExport: false
};
function formAdminAccessForRequest(request) {
  const roles = cmsUserRoles(request);
  const permissions = cmsUserPermissions(request);
  if (!roles.length) return { ...FULL_ACCESS };
  if (roles.includes("admin") || roles.includes("editor")) return { ...FULL_ACCESS };
  const canWrite = permissions.includes("form:write");
  const canView = canWrite || permissions.includes("form:view") || roles.includes("moderator");
  if (!canView) return { ...NO_ACCESS };
  return {
    canView: true,
    canEdit: canWrite,
    canDelete: canWrite,
    canExport: canWrite
  };
}
__name(formAdminAccessForRequest, "formAdminAccessForRequest");
function cmsUserRoles(request) {
  const raw = request.headers.get("x-cms-user");
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed.role !== "string") return [];
    return [...new Set(parsed.role.split(",").map((role) => role.trim().toLowerCase()).filter(Boolean))];
  } catch {
    return [];
  }
}
__name(cmsUserRoles, "cmsUserRoles");
function cmsUserPermissions(request) {
  const raw = request.headers.get("x-cms-user");
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed.permissions)) {
      return [...new Set(parsed.permissions.filter((permission) => typeof permission === "string").map((permission) => permission.trim().toLowerCase()).filter(Boolean))];
    }
    if (typeof parsed.permissions === "string") {
      return [...new Set(parsed.permissions.split(",").map((permission) => permission.trim().toLowerCase()).filter(Boolean))];
    }
    return [];
  } catch {
    return [];
  }
}
__name(cmsUserPermissions, "cmsUserPermissions");
function forbidden() {
  return new Response("Forbidden", { status: 403 });
}
__name(forbidden, "forbidden");

// src/forms.ts
var ADMIN_BASE = `/admin/plugins/${PLUGIN_ID}`;
var SUBMISSIONS_PER_PAGE = 25;
var RECENT_SUBMISSIONS = 10;
async function handleFormsAdmin(request, cms, env, segments, url, jsonOnly, access) {
  if (segments[0] === "new") {
    if (!access.canEdit) return forbidden();
    if (request.method === "POST") return createFormFromForm(request, cms);
    return newFormView(env.VIEWS, jsonOnly);
  }
  const formId = segments[0] ? Number(segments[0]) : null;
  const sub = segments[1] ?? "";
  if (formId && sub === "status" && request.method === "POST") {
    if (!access.canEdit) return forbidden();
    return toggleFormStatus(request, cms, formId);
  }
  if (formId && sub === "pull" && request.method === "POST") {
    if (!access.canEdit) return forbidden();
    return pullSubmissions(cms, formId, url);
  }
  if (formId && sub === "submissions") {
    return submissionsView(cms, env, formId, url, jsonOnly, access);
  }
  if (formId && sub === "export") {
    if (!access.canExport) return forbidden();
    return exportSubmissions(cms, formId);
  }
  if (formId && sub === "files" && segments.length > 2) {
    return downloadFile(cms, env, formId, segments.slice(2).map(decodeURIComponent).join("/"));
  }
  if (formId && sub === "delete") {
    if (!access.canDelete) return forbidden();
    if (request.method === "POST") return deleteForm(cms, formId);
    return deleteFormView(cms, env.VIEWS, formId, jsonOnly);
  }
  if (formId) return formDashboard(cms, env, formId, url, jsonOnly, access);
  return formsList(cms, env.VIEWS, url, jsonOnly, access);
}
__name(handleFormsAdmin, "handleFormsAdmin");
function editHrefReturningTo(pageId, returnTo) {
  return `/admin/pages/${pageId}/edit?return_to=${encodeURIComponent(returnTo)}`;
}
__name(editHrefReturningTo, "editHrefReturningTo");
function withFlash(path, message) {
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}flash=${encodeURIComponent(message)}`;
}
__name(withFlash, "withFlash");
async function formsList(cms, views, url, jsonOnly, access) {
  const { pages } = await cms.list("form", { limit: 200 });
  return adminView(views, "Forms", "forms", {
    flash: url.searchParams.get("flash") ?? "",
    canEdit: access.canEdit,
    canDelete: access.canDelete,
    newFormHref: access.canEdit ? `${ADMIN_BASE}/forms/new` : "",
    forms: pages.map((form) => ({
      id: form.id,
      name: form.name,
      open: formIsOpen(form.lect),
      updated: (form.updated_at ?? "").replace("T", " ").slice(0, 16),
      dashboardHref: `${ADMIN_BASE}/forms/${form.id}`,
      editHref: access.canEdit ? editHrefReturningTo(form.id, `${ADMIN_BASE}/forms`) : "",
      deleteHref: access.canDelete ? `${ADMIN_BASE}/forms/${form.id}/delete` : ""
    }))
  }, jsonOnly);
}
__name(formsList, "formsList");
function newFormView(views, jsonOnly) {
  return adminView(views, "New form", "form-new", {
    backHref: `${ADMIN_BASE}/forms`,
    action: `${ADMIN_BASE}/forms/new`
  }, jsonOnly);
}
__name(newFormView, "newFormView");
async function createFormFromForm(request, cms) {
  const form = await request.formData();
  const name = String(form.get("name") ?? "").trim();
  if (!name) return redirect(`${ADMIN_BASE}/forms/new`);
  const suffix = crypto.getRandomValues(new Uint8Array(3)).reduce((out, byte) => out + byte.toString(16).padStart(2, "0"), "");
  const created = await cms.create({
    page_type: "form",
    name,
    slug: `${slugify(name) || "form"}-${suffix}`,
    lect: {
      _type: "form",
      name: { mis: name },
      status: "open",
      button_label: "Submit",
      thankyou_heading: "Thank you",
      thankyou_body: { mis: "Your response has been recorded." },
      // Starter blocks so the editor opens with a usable form: a contact
      // section plus one sample question (same block shapes the manifest
      // declares — the page editor takes over from here).
      _blocks: [
        {
          _id: "contact",
          _type: "form-contact",
          _weight: 1,
          title: { mis: "Your details" },
          label_name: { mis: "Name" },
          label_email: { mis: "Email" },
          require_email: "yes"
        },
        {
          _id: "questions",
          _type: "form-inputs",
          _weight: 2,
          title: { mis: "Questions" },
          custom_input: [
            { name: "question-1", type: "text", required: "no", label: { mis: "Sample question" }, default_value: "" }
          ]
        }
      ]
    }
  });
  return redirect(editHrefReturningTo(created.id, `${ADMIN_BASE}/forms/${created.id}`));
}
__name(createFormFromForm, "createFormFromForm");
async function formDashboard(cms, env, formId, url, jsonOnly, access) {
  const form = await cms.get(formId);
  if (form.page_type !== "form") return notFound();
  try {
    await cms.ingestSubmissions();
  } catch (error) {
    console.error("[form-builder] dashboard submission refresh failed", error);
  }
  const { pages: submissions, total } = await cms.list(SUBMISSION_PAGE_TYPE, { parentId: formId, limit: RECENT_SUBMISSIONS });
  const fields = allFormFields(form);
  const previewColumns = answerColumns(form).slice(0, 3);
  const open = formIsOpen(form.lect);
  return adminView(env.VIEWS, form.name, "form-dashboard", {
    flash: url.searchParams.get("flash") ?? "",
    formName: form.name,
    open,
    formsHref: `${ADMIN_BASE}/forms`,
    editHref: access.canEdit ? editHrefReturningTo(formId, `${ADMIN_BASE}/forms/${formId}`) : "",
    deleteHref: access.canDelete ? `${ADMIN_BASE}/forms/${formId}/delete` : "",
    statusAction: access.canEdit ? `${ADMIN_BASE}/forms/${formId}/status` : "",
    nextStatus: open ? "closed" : "open",
    statusLabel: open ? "Close form" : "Reopen form",
    publicUrl: publicFormUrl(env, form),
    hasContact: hasContactBlock(form),
    fields: fields.map((field) => ({
      label: field.label,
      name: field.name,
      type: field.type,
      required: field.required
    })),
    submissionsTotal: total,
    submissionsHref: `${ADMIN_BASE}/forms/${formId}/submissions`,
    exportHref: access.canExport && total > 0 ? `${ADMIN_BASE}/forms/${formId}/export` : "",
    pullAction: access.canEdit ? `${ADMIN_BASE}/forms/${formId}/pull` : "",
    recentSubmissions: submissions.map((submission) => submissionRow(submission, previewColumns, formId)),
    recentColumns: previewColumns.map((column) => column.label)
  }, jsonOnly);
}
__name(formDashboard, "formDashboard");
function publicFormUrl(env, form) {
  const base = (env.PUBLIC_BASE_URL ?? "").replace(/\/+$/, "");
  const ref = form.slug || String(form.id);
  return base ? `${base}/f/${ref}` : `/f/${ref}`;
}
__name(publicFormUrl, "publicFormUrl");
async function toggleFormStatus(request, cms, formId) {
  const form = await request.formData();
  const status = String(form.get("status") ?? "").trim().toLowerCase() === "closed" ? "closed" : "open";
  const page = await cms.get(formId);
  if (page.page_type !== "form") return notFound();
  await cms.update(formId, { lect: { status } });
  return redirect(withFlash(`${ADMIN_BASE}/forms/${formId}`, status === "closed" ? "Form closed." : "Form reopened."));
}
__name(toggleFormStatus, "toggleFormStatus");
async function pullSubmissions(cms, formId, url) {
  let created = 0;
  for (let pass = 0; pass < 5; pass += 1) {
    const result = await cms.ingestSubmissions();
    created += result.created;
    if (!result.more) break;
  }
  const back = url.searchParams.get("return_to") === "submissions" ? `${ADMIN_BASE}/forms/${formId}/submissions` : `${ADMIN_BASE}/forms/${formId}`;
  return redirect(withFlash(back, created ? `${created} new submission(s) pulled.` : "No new submissions."));
}
__name(pullSubmissions, "pullSubmissions");
function submissionAnswers(submission) {
  const value = submission.lect.answers;
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter((entry) => typeof entry[1] === "string")
  );
}
__name(submissionAnswers, "submissionAnswers");
function submissionRow(submission, columns, formId) {
  const answers = submissionAnswers(submission);
  return {
    id: submission.id,
    name: attr(submission.lect, "name") || submission.name,
    email: attr(submission.lect, "email"),
    submittedAt: attr(submission.lect, "submitted_at").replace("T", " ").slice(0, 16),
    values: columns.map((column) => {
      const value = answers[column.name] ?? "";
      if (!column.isFile || !value) return { text: value, href: "" };
      return { text: uploadFileName(value), href: fileHref(formId, value) };
    })
  };
}
__name(submissionRow, "submissionRow");
function submissionColumns(form, submissions) {
  const columns = answerColumns(form);
  const known = new Set(columns.map((column) => column.name));
  for (const submission of submissions) {
    for (const key of Object.keys(submissionAnswers(submission))) {
      if (known.has(key)) continue;
      known.add(key);
      columns.push({
        name: key,
        label: key.replace(/^form-/, "").replace(/__/g, " \u2014 ").replace(/[-_]/g, " "),
        isFile: false
      });
    }
  }
  return columns;
}
__name(submissionColumns, "submissionColumns");
function fileHref(formId, key) {
  return `${ADMIN_BASE}/forms/${formId}/files/${key.split("/").map(encodeURIComponent).join("/")}`;
}
__name(fileHref, "fileHref");
async function downloadFile(cms, env, formId, key) {
  const form = await cms.get(formId);
  if (form.page_type !== "form") return notFound();
  if (!env.UPLOADS || !keyBelongsToForm(key, formId)) return notFound();
  const object = await env.UPLOADS.get(key);
  if (!object) return notFound();
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("content-disposition", `attachment; filename="${uploadFileName(key).replace(/"/g, "")}"`);
  headers.set("cache-control", "private, no-store");
  headers.set("x-content-type-options", "nosniff");
  return new Response(object.body, { headers });
}
__name(downloadFile, "downloadFile");
async function submissionsView(cms, env, formId, url, jsonOnly, access) {
  const form = await cms.get(formId);
  if (form.page_type !== "form") return notFound();
  const { pages: submissions, total } = await cms.list(SUBMISSION_PAGE_TYPE, { parentId: formId, limit: 500 });
  const columns = submissionColumns(form, submissions);
  const totalPages = Math.max(1, Math.ceil(submissions.length / SUBMISSIONS_PER_PAGE));
  const page = Math.min(parsePositiveInt(url.searchParams.get("page")) ?? 1, totalPages);
  const start = (page - 1) * SUBMISSIONS_PER_PAGE;
  const paged = submissions.slice(start, start + SUBMISSIONS_PER_PAGE);
  return adminView(env.VIEWS, `Submissions \u2014 ${form.name}`, "form-submissions", {
    flash: url.searchParams.get("flash") ?? "",
    formName: form.name,
    backHref: `${ADMIN_BASE}/forms/${formId}`,
    exportHref: access.canExport && total > 0 ? `${ADMIN_BASE}/forms/${formId}/export` : "",
    pullAction: access.canEdit ? `${ADMIN_BASE}/forms/${formId}/pull?return_to=submissions` : "",
    columns: columns.map((column) => column.label),
    submissions: paged.map((submission) => submissionRow(submission, columns, formId)),
    total,
    page,
    totalPages,
    rangeStart: submissions.length > 0 ? start + 1 : 0,
    rangeEnd: Math.min(start + SUBMISSIONS_PER_PAGE, submissions.length),
    prevHref: page > 1 ? submissionsPageHref(formId, page - 1) : "",
    nextHref: page < totalPages ? submissionsPageHref(formId, page + 1) : ""
  }, jsonOnly);
}
__name(submissionsView, "submissionsView");
function submissionsPageHref(formId, page) {
  return page <= 1 ? `${ADMIN_BASE}/forms/${formId}/submissions` : `${ADMIN_BASE}/forms/${formId}/submissions?page=${page}`;
}
__name(submissionsPageHref, "submissionsPageHref");
function parsePositiveInt(value) {
  if (!value || !/^\d+$/.test(value)) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}
__name(parsePositiveInt, "parsePositiveInt");
async function exportSubmissions(cms, formId) {
  const form = await cms.get(formId);
  if (form.page_type !== "form") return notFound();
  const { pages: submissions } = await cms.list(SUBMISSION_PAGE_TYPE, { parentId: formId, limit: 500 });
  const columns = submissionColumns(form, submissions);
  const headers = ["name", "email", "submitted_at", "language", ...columns.map((column) => column.label)];
  const rows = submissions.map((submission) => {
    const answers = submissionAnswers(submission);
    return [
      attr(submission.lect, "name") || submission.name,
      attr(submission.lect, "email"),
      attr(submission.lect, "submitted_at"),
      attr(submission.lect, "language"),
      // File answers export as their original filename — the raw R2 key is an
      // internal storage detail, and the file itself is admin-only anyway.
      ...columns.map((column) => {
        const value = answers[column.name] ?? "";
        return column.isFile && value ? uploadFileName(value) : value;
      })
    ];
  });
  const csv = [headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
  return new Response("\uFEFF" + csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="form-${formId}-submissions.csv"`,
      "cache-control": "no-store"
    }
  });
}
__name(exportSubmissions, "exportSubmissions");
function csvCell(value) {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}
__name(csvCell, "csvCell");
async function deleteFormView(cms, views, formId, jsonOnly) {
  const form = await cms.get(formId);
  if (form.page_type !== "form") return notFound();
  const { total } = await cms.list(SUBMISSION_PAGE_TYPE, { parentId: formId, limit: 1 });
  return adminView(views, `Delete \u2014 ${form.name}`, "form-delete", {
    formName: form.name,
    backHref: `${ADMIN_BASE}/forms/${formId}`,
    action: `${ADMIN_BASE}/forms/${formId}/delete`,
    submissionCount: total
  }, jsonOnly);
}
__name(deleteFormView, "deleteFormView");
async function deleteForm(cms, formId) {
  const form = await cms.get(formId);
  if (form.page_type !== "form") return notFound();
  await cms.deleteChildren({ parentPageId: formId }, SUBMISSION_PAGE_TYPE);
  await cms.remove(formId);
  return redirect(withFlash(`${ADMIN_BASE}/forms`, "Form deleted."));
}
__name(deleteForm, "deleteForm");
function notFound() {
  return new Response("not found", { status: 404 });
}
__name(notFound, "notFound");

// src/manifest.json
var manifest_default = {
  id: "form",
  name: "Form Builder",
  version: "0.1.0",
  i18n: false,
  autoTenant: true,
  hooks: ["submission"],
  autoPublishTypes: ["form"],
  editViews: ["form"],
  assets: [
    { path: "/assets/editor-scroll.js", label: "Form editor scroll restoration and drag reorder" }
  ],
  nav: [
    { label: "Forms", href: "forms", roles: ["admin", "editor", "moderator"] }
  ],
  permissions: [
    { value: "form:view", label: "Forms: view forms and submissions" },
    { value: "form:write", label: "Forms: create, edit and delete forms" }
  ],
  limits: [
    { key: "max_forms", label: "Maximum forms", description: "Total number of forms.", page_type: "form", scope: "total" },
    { key: "max_submissions_per_form", label: "Submissions per form", description: "Ingested submissions kept for a single form.", page_type: "form_submission", scope: "per_parent" }
  ],
  contentTypes: {
    blueprint: {
      form: [
        "@status",
        "@button_label",
        "@featured_image:picture",
        "name:text/title",
        "description:textarea",
        "thankyou_heading:text",
        "thankyou_body:richtext/md"
      ],
      form_submission: [
        "@form_id",
        "@name",
        "@email",
        "@language",
        "@submitted_at"
      ]
    },
    blocks: {
      paragraph: ["subject", "body:richtext/md"],
      picture: ["@picture:picture", "caption", "@width", "@align"],
      "form-contact": ["title", "body:richtext/md", "label_name", "label_email", "@require_email:boolean"],
      "form-inputs": [
        "title",
        "body:richtext/md",
        {
          custom_input: [
            "@name",
            "@required:boolean",
            "@type",
            "@min",
            "@max",
            "@accept",
            "@max_size",
            "label",
            "default_value",
            "rows",
            "min_label",
            "max_label"
          ]
        }
      ]
    },
    blockLists: {
      form: ["paragraph", "picture", "form-contact", "form-inputs"]
    }
  }
};

// src/index.ts
var index_default = {
  async fetch(request, baseEnv) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/__plugin/tenants/enroll") {
      return handleTenantEnroll(request, baseEnv, { pluginId: manifest_default.id });
    }
    if (path === "/__plugin/tenants/revoke") {
      return handleTenantRevoke(request, baseEnv);
    }
    let env = baseEnv;
    const secretRequired = path.startsWith("/__plugin/hooks/") || path.startsWith("/__plugin/admin") || path === "/__plugin/edit";
    if (secretRequired) {
      const tenant = await requireTenant(request, baseEnv);
      if (tenant instanceof Response) return tenant;
      env = tenantClientEnv(baseEnv, tenant);
    }
    if (path === "/__plugin/manifest") {
      return Response.json({
        ...manifest_default,
        ...baseEnv.CF_VERSION_METADATA ? { workerVersion: baseEnv.CF_VERSION_METADATA } : {}
      });
    }
    if (path.startsWith("/__plugin/views/")) {
      const assetPath = path.slice("/__plugin/views".length) || "/";
      return serveViewAsset(env.VIEWS, assetPath);
    }
    if (path.startsWith("/assets/")) {
      return serveViewAsset(env.VIEWS, path);
    }
    if (path.startsWith("/__plugin/hooks/")) {
      const hookEvent = path.split("/").pop();
      const payload = await request.json().catch(() => ({}));
      const pages = Array.isArray(payload.pages) ? payload.pages : payload.page !== void 0 ? [payload.page] : [];
      console.log(`[form-builder] hook ${hookEvent}: ${pages.length} page(s)`);
      return new Response("ok");
    }
    if (path === "/__plugin/edit" && request.method === "POST") {
      const access = formAdminAccessForRequest(request);
      if (!access.canEdit) return forbidden();
      const pageId = pageIdFromContext(await request.clone().json().catch(() => null));
      const published = pageId === null ? null : await livePublishState(env, pageId);
      return handleFormEditView(request, published);
    }
    if (path.startsWith("/__plugin/admin")) {
      return handleAdmin(request, env, url);
    }
    return new Response("not found", { status: 404 });
  }
};
function pageIdFromContext(context) {
  if (!context || typeof context !== "object") return null;
  const page = context.page;
  const id = Number(page?.id);
  return Number.isFinite(id) && id > 0 ? id : null;
}
__name(pageIdFromContext, "pageIdFromContext");
async function livePublishState(env, pageId) {
  try {
    const cms = new CmsClient2(env);
    return (await cms.getWithLiveStatus(pageId)).isPublished;
  } catch (error) {
    console.error("[form-builder] live publish state unavailable", error);
    return null;
  }
}
__name(livePublishState, "livePublishState");
function wantsJson(url) {
  const json = url.searchParams.get("json")?.trim().toLowerCase();
  const format = url.searchParams.get("format")?.trim().toLowerCase();
  return format === "json" || url.searchParams.has("json") && json !== "0" && json !== "false";
}
__name(wantsJson, "wantsJson");
function errorPanel(views, message, showConfig = false, jsonOnly = false) {
  return adminView(views, "Error", "error", { message, showConfig }, jsonOnly);
}
__name(errorPanel, "errorPanel");
async function handleAdmin(request, env, url) {
  const rest = url.pathname.replace(/^\/__plugin\/admin\/?/, "");
  const segments = rest.split("/").filter(Boolean);
  const section = segments[0] || "forms";
  const jsonOnly = wantsJson(url);
  if (section === "assets") {
    return serveViewAsset(env.VIEWS, `/assets/${segments.slice(1).join("/")}`);
  }
  if (section === "views") {
    const viewPath = `/${segments.slice(1).join("/")}`;
    if (viewPath.startsWith("/snippets/pagefield/")) {
      return redirect(`/admin/views${viewPath}${url.search}`);
    }
    return serveViewAsset(env.VIEWS, viewPath, { bareLiquidSnippets: true });
  }
  let cms;
  try {
    cms = new CmsClient2(env);
  } catch (error) {
    if (error instanceof CmsNotConfiguredError) return errorPanel(env.VIEWS, error.message, true, jsonOnly);
    throw error;
  }
  const access = formAdminAccessForRequest(request);
  if (!access.canView) return forbidden();
  try {
    return await handleFormsAdmin(request, cms, env, segments.slice(1), url, jsonOnly, access);
  } catch (error) {
    if (error instanceof CmsApiError) {
      if (error.code === "limit_exceeded") {
        return errorPanel(
          env.VIEWS,
          "A configured limit has been reached, so nothing was created. Remove existing items, or ask an administrator to raise the limit under Plugins \u2192 Limits.",
          false,
          jsonOnly
        );
      }
      const target = error.method && error.path ? ` ${error.method} ${error.path}` : "";
      return errorPanel(env.VIEWS, `CMS responded${target} ${error.status} (${error.code}).`, false, jsonOnly);
    }
    throw error;
  }
}
__name(handleAdmin, "handleAdmin");
export {
  index_default as default
};
//# sourceMappingURL=index.js.map
