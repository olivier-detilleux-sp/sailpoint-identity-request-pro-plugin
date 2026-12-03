import { Configuration } from "sailpoint-api-client/configuration";
import { AppsApi } from "sailpoint-api-client/apps/api";
import { AccessRequestsApi } from "sailpoint-api-client/access_requests/api";
import { AccessRequestApprovalsApi } from "sailpoint-api-client/access_request_approvals/api";
import { DimensionsApi } from "sailpoint-api-client/dimensions/api";
import { EntitlementsApi } from "sailpoint-api-client/entitlements/api";
import { IdentitiesApi } from "sailpoint-api-client/identities/api";
import { PublicIdentitiesApi } from "sailpoint-api-client/public_identities/api";
import { PublicIdentitiesConfigApi } from "sailpoint-api-client/public_identities_config/api";
import { RequestableObjectsApi } from "sailpoint-api-client/requestable_objects/api";
import { RolesApi } from "sailpoint-api-client/roles/api";
import { SearchApi } from "sailpoint-api-client/search/api";
import { ready } from "./sdk";

/**
 * Typed SailPoint API clients bound to the plugin's scoped token.
 *
 * `Configuration.autoconfigure()` reads `window.sailpointConfig()`, which the
 * UI plugin SDK registers after the handshake: it provides the tenant base URL
 * and a fresh access token on every request. We therefore wait for `ready`
 * first and build the clients once.
 *
 * Only partition sub-paths are imported to keep the bundle small.
 */
export interface Apis {
  apps: AppsApi;
  accessRequests: AccessRequestsApi;
  approvals: AccessRequestApprovalsApi;
  dimensions: DimensionsApi;
  entitlements: EntitlementsApi;
  identities: IdentitiesApi;
  publicIdentities: PublicIdentitiesApi;
  publicIdentitiesConfig: PublicIdentitiesConfigApi;
  requestableObjects: RequestableObjectsApi;
  roles: RolesApi;
  search: SearchApi;
}

let apisPromise: Promise<Apis> | null = null;

export function getApis(): Promise<Apis> {
  if (!apisPromise) {
    apisPromise = (async () => {
      await ready;
      const config = await Configuration.autoconfigure();
      // Required by the SDK for calls sent with the X-SailPoint-Experimental header
      // (Apps, ui-plugins, access-request-config v2): without it the SDK throws
      // "You are using Experimental APIs..." before any request leaves the plugin.
      config.experimental = true;
      return {
        apps: new AppsApi(config),
        accessRequests: new AccessRequestsApi(config),
        approvals: new AccessRequestApprovalsApi(config),
        dimensions: new DimensionsApi(config),
        entitlements: new EntitlementsApi(config),
        identities: new IdentitiesApi(config),
        publicIdentities: new PublicIdentitiesApi(config),
        publicIdentitiesConfig: new PublicIdentitiesConfigApi(config),
        requestableObjects: new RequestableObjectsApi(config),
        roles: new RolesApi(config),
        search: new SearchApi(config),
      };
    })().catch((error) => {
      // Allow a retry on the next call instead of caching the failure.
      apisPromise = null;
      throw error;
    });
  }
  return apisPromise;
}

/** Human-readable message from an ISC error (axios error with ErrorResponseDto body). */
export function describeApiError(error: unknown): string {
  const e = error as {
    response?: {
      status?: number;
      data?: {
        detailCode?: string;
        messages?: Array<{ text?: string }>;
        message?: string;
      };
    };
    message?: string;
  };
  const data = e?.response?.data;
  const text =
    data?.messages
      ?.map((m) => m.text)
      .filter(Boolean)
      .join(" ") ||
    data?.message ||
    data?.detailCode ||
    e?.message ||
    "Unknown error";
  const status = e?.response?.status;
  return status ? `${text} (HTTP ${status})` : text;
}

/**
 * Call an endpoint the typed SDK does not cover (e.g. /beta/requestable-objects/search,
 * /public-identities/v2/*), with the plugin's scoped token. The error mimics an axios
 * error so that `describeApiError` and the `response.status` checks keep working.
 */
export async function requestJson<T = unknown>(
  method: "GET" | "POST" | "PUT" | "PATCH",
  path: string,
  options: {
    body?: unknown;
    query?: Record<string, string | number | boolean>;
    experimental?: boolean;
  } = {},
): Promise<{ data: T; total?: number }> {
  await ready;
  const cfg = await window.sailpointConfig?.();
  if (!cfg?.baseurl || !cfg.accessToken) {
    throw new Error("The SailPoint session is not available.");
  }
  const qs = new URLSearchParams(
    Object.entries(options.query ?? {}).map(([k, v]) => [k, String(v)]),
  ).toString();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${cfg.accessToken}`,
    Accept: "application/json",
  };
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  if (options.experimental) headers["X-SailPoint-Experimental"] = "true";
  const res = await fetch(
    `${cfg.baseurl.replace(/\/$/, "")}${path}${qs ? `?${qs}` : ""}`,
    {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    },
  );
  const text = await res.text();
  let data: any = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* keep raw text */
  }
  if (!res.ok) {
    throw Object.assign(new Error(`HTTP ${res.status}`), {
      response: { status: res.status, data },
    });
  }
  const total = Number(res.headers.get("X-Total-Count"));
  return {
    data: data as T,
    total:
      Number.isFinite(total) && res.headers.has("X-Total-Count")
        ? total
        : undefined,
  };
}

/** POST helper (see `requestJson`). */
export function postJson<T = unknown>(
  path: string,
  body: unknown,
  query: Record<string, string | number | boolean> = {},
  experimental = false,
) {
  return requestJson<T>("POST", path, { body, query, experimental });
}

/**
 * Image behind a public endpoint that answers with a redirect (e.g.
 * `/ums/icons-public/application/{id}` -> 302 + image). The plugin CSP is
 * `img-src 'self'` (the manifest cannot extend it), so the picture cannot be
 * used as an <img> source: it is downloaded (`connect-src` allows the API host,
 * CORS is open on the public assets) and returned as a bitmap to draw on a
 * <canvas>. No credentials are sent. `null` when there is no custom image
 * (the tenant's default icon lives under `/icon-defaults/`) or on failure.
 */
export async function fetchImageBitmap(
  path: string,
): Promise<ImageBitmap | null> {
  await ready;
  const cfg = await window.sailpointConfig?.();
  if (!cfg?.baseurl) throw new Error("The SailPoint session is not available.");
  const res = await fetch(`${cfg.baseurl.replace(/\/$/, "")}${path}`, {
    method: "GET",
    credentials: "omit",
  });
  if (!res.ok || res.url.includes("/icon-defaults/")) return null;
  return createImageBitmap(await res.blob());
}
