import { pluginConfig } from "../pluginConfig.ts";
import {
  AccessItem,
  AccessItemType,
  AccessModelMetadata,
  AccessItemDetails,
  ContentRef,
  MetadataField,
  MetadataFieldType,
  Identity,
  IdentityAccessItem,
  AccessRequestConfig,
  PublicIdentityConfig,
  PendingRequest,
  RoleAssignmentDetail,
  SailPointAccessItem,
  CurrentUser,
  AppItem,
  AppAccessProfile,
  IdentitySearchResult,
  IdentityAccount,
  IdentitySummary,
  RequestConfig,
  FormField,
  FormDefinitionView,
  FormInstanceRef,
  RequestListFilters,
  AccessRequestStatus,
  TeamFollowUp,
  TeamPendingItem,
  TeamPendingResult,
  SodPolicyInfo,
  ItsmTicket,
} from "../types";
import {
  describeApiError,
  getApis,
  postJson,
  requestJson,
  fetchImageBitmap,
} from "../plugin/apiClient";
import { isOrgAdmin, isPrivilegedUser, pluginBootstrap } from "../plugin/sdk";

/**
 * SailPoint data access for the UI plugin.
 *
 * Every call goes through the typed `sailpoint-api-client` with the plugin's
 * scoped token, so it runs with the logged-in user's rights:
 *  - everyone: requestable objects, entitlements, public identities, access
 *    requests, own request status, own pending approvals;
 *  - admins (ORG_ADMIN / ROLE_ADMIN / ROLE_SUBADMIN): additionally role and
 *    dimension details, identity search index, public-identity config, all
 *    pending approvals. The service degrades gracefully for other users.
 */

const PAGE_SIZE = 250;
/** Identities returned by one search (plugin setting `identityResultLimit`). */
export const identityResultLimit = () => pluginConfig.identityResultLimit;
/** Objects returned per access type by one catalog search (setting `accessResultLimit`). */
/** Catalog search outcome: `truncated` lists the access types with more results than read. */
export interface CatalogSearchResult {
  items: AccessItem[];
  truncated: AccessItemType[];
}
export const accessResultLimit = () => pluginConfig.accessResultLimit;

// Paging caps of POST /beta/requestable-objects/search (pages of CATALOG_PAGE_SIZE).
// Catalog: the first 1000 objects feed the list and its metadata filters.
const APPS_MAX_PAGES = 10;
const catalogMaxPages = () => Math.ceil(accessResultLimit() / 100);

/** Fields matched by the text query of the catalog search. */
const REQUESTABLE_SEARCH_FIELDS = [
  "name",
  "displayName",
  "description",
  "source.name",
  "apps.name",
  "accessModelMetadata.key",
  "accessModelMetadata.name",
  "accessModelMetadata.valueName",
  "accessModelMetadata.attributes.name",
  "accessModelMetadata.attributes.values.name",
  "accessModelMetadata.attributes.values.value",
  "privilegeLevel.effective",
  "entitlement.name",
  "entitlement.description",
  "owner.name",
  "owner.email",
  "owner.type",
  "accessProfiles.name",
];

/** Privilege level of a search document: `privilegeLevel` as a string or `{effective, ...}`. */
const docPrivilegeLevel = (doc: any): string | undefined => {
  const p = doc?.privilegeLevel;
  const value =
    typeof p === "string"
      ? p
      : p?.effective ?? p?.direct ?? p?.value ?? p?.level;
  return value ? String(value) : undefined;
};

const nameOf = (x: any): string | undefined =>
  typeof x === "string" ? x : x?.displayName || x?.name || undefined;

const countOf = (...candidates: any[]): number | undefined => {
  for (const c of candidates) {
    if (Array.isArray(c)) return c.length;
    if (typeof c === "number") return c;
  }
  return undefined;
};

const contentRefs = (list: any): ContentRef[] | undefined => {
  if (!Array.isArray(list)) return undefined;
  const refs = list
    .filter((x) => !(typeof x === "string" && /^[0-9a-f]{32}$/i.test(x)))
    .map((x) => ({
      name: nameOf(x) || x?.value || "",
      description: x?.description || undefined,
      source: nameOf(x?.source),
      attribute: x?.attribute,
      value: x?.value,
    }))
    .filter((r) => r.name);
  return refs.length > 0 ? refs : undefined;
};

/** Facts of a search document worth showing on its tile (all optional). */
const docDetails = (doc: any): AccessItemDetails => {
  const apps: string[] = (Array.isArray(doc?.apps) ? doc.apps : [])
    .map(nameOf)
    .filter(Boolean);
  const entitlements = contentRefs(doc?.entitlements);
  const accessProfiles = contentRefs(doc?.accessProfiles);
  return {
    entitlements,
    accessProfiles,
    owner: nameOf(doc?.owner),
    apps: apps.length > 0 ? apps : undefined,
    attribute: doc?.attribute,
    value: doc?.value,
    entitlementCount: countOf(doc?.entitlementCount, doc?.entitlements),
    accessProfileCount: countOf(doc?.accessProfileCount, doc?.accessProfiles),
    requestStatus: doc?.requestStatus,
    created: doc?.created,
    modified: doc?.modified,
  };
};

/** Kind of a search document, from its `_type` / `type` (index name or object type). */
const docKind = (
  doc: any,
): "ROLE" | "ACCESS_PROFILE" | "ENTITLEMENT" | "APP" | null => {
  const raw = String(doc?._type ?? doc?.type ?? doc?.objectType ?? "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");
  if (raw.includes("accessprofile")) return "ACCESS_PROFILE";
  if (raw.includes("role")) return "ROLE";
  if (raw.includes("entitlement")) return "ENTITLEMENT";
  if (raw === "app" || raw === "apps" || raw.includes("application")) return "APP";
  return null;
};
/** `accessRequestConfig` of a search document (comments, end date, form, approvals). */
const docRequestConfig = (doc: any): RequestConfig | undefined => {
  const c = doc?.accessRequestConfig;
  const comments = c?.requestCommentsRequired ?? doc?.requestCommentsRequired;
  const formDefinitionId = c?.formDefinitionId || doc?.formDefinitionId;
  if (!c && comments === undefined && !formDefinitionId) return undefined;
  const maxDuration = c?.maxPermittedAccessDuration;
  return {
    commentsRequired: !!comments,
    requireEndDate: !!(c?.requireEndDate ?? doc?.requireEndDate),
    reauthorizationRequired: !!c?.reauthorizationRequired,
    formDefinitionId: formDefinitionId || undefined,
    approvals: (Array.isArray(c?.approvalSchemes) ? c.approvalSchemes : [])
      .map((a: any) => a?.approverType)
      .filter(Boolean),
    maxDuration:
      maxDuration?.value && maxDuration?.timeUnit
        ? { value: Number(maxDuration.value), timeUnit: maxDuration.timeUnit }
        : undefined,
  };
};

/** Search document -> normalised item (null when the kind is not requestable). */
const docToItem = (d: any): SailPointAccessItem | null => {
  const kind = docKind(d);
  const type =
    kind === "ROLE"
      ? AccessItemType.ROLE
      : kind === "ENTITLEMENT"
        ? AccessItemType.ENTITLEMENT
        : kind === "ACCESS_PROFILE"
          ? AccessItemType.APPLICATION
          : null;
  if (!type || !d?.id) return null;
  return {
    id: d.id,
    name: d.displayName || d.name || "—",
    description: d.description || "",
    type,
    sourceName: d.source?.name || "SailPoint",
    attributes: d.attributes || {},
    accessModelMetadata: flattenAccessModelMetadata(d.accessModelMetadata),
    requestStatus: d.requestStatus,
    requestCommentsRequired: d.requestCommentsRequired,
    privilegeLevel: docPrivilegeLevel(d),
    details: docDetails(d),
    requestConfig: docRequestConfig(d),
  };
};

/** Escape a word for a Lucene query (outside quotes). */
const luceneWord = (value: string) =>
  value.replace(/([+\-!(){}[\]^"~*?:\\/&|])/g, "\\$1");
/** Quoted Lucene phrase. */
const luceneQuoted = (value: string) =>
  `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/**
 * Lucene query (queryType SAILPOINT) of the catalog search: every word of the
 * term must be found in one of the catalog fields, the selected metadata values
 * must match (OR inside an attribute, AND between attributes) and, for access
 * profiles, the ones that belong to an application are left out. `undefined`
 * when nothing needs it (the plain text query is then used).
 */
const catalogLuceneQuery = (
  term: string,
  opts: { excludeApps?: boolean; metadata?: Record<string, string[]> },
): string | undefined => {
  const clauses: string[] = [];
  if (opts.excludeApps) clauses.push("NOT _exists_:apps");
  term
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .forEach((word) => {
      clauses.push(
        `(${REQUESTABLE_SEARCH_FIELDS.map((f) => `${f}:*${luceneWord(word)}*`).join(" OR ")})`,
      );
    });
  Object.entries(opts.metadata ?? {}).forEach(([name, values]) => {
    if (values.length === 0) return;
    clauses.push(
      `(accessModelMetadata.name:${luceneQuoted(name)} AND (${values
        .map((v) => `accessModelMetadata.value:${luceneQuoted(v)}`)
        .join(" OR ")}))`,
    );
  });
  return clauses.length > 0 ? clauses.join(" AND ") : undefined;
};

const CATALOG_PAGE_SIZE = 100;
const MAX_TEAM_SCAN_PAGES = 8;
/** Fields of the public-identities v2 search that are not useful for free text. */
const NON_SEARCHABLE_FIELDS = new Set([
  "identityState",
  "cloudLifecycleState",
  "manager.id",
]);
const CORE_SEARCH_FIELDS = ["id", "name", "displayName", "email"];
// Documented limits of POST /access-requests when entitlements are requested.
const MAX_ENTITLEMENTS_PER_REQUEST = 25;
const MAX_IDENTITIES_WITH_ENTITLEMENTS = 10;

/** Escape a value for the SailPoint V3 `filters` query syntax (double-quoted strings). */
const filterValue = (value: string) =>
  value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

/** Keep only characters that are safe inside an unquoted Lucene search term. */
const luceneTerm = (value: string) =>
  value.replace(/[^\p{L}\p{N}._@-]/gu, "").trim();

// "Send reminder" interactive workflow (launcher -> interactive process -> workflow
// reading `$.trigger.config.recipient`). Tenant specific: override at build time
// with VITE_REMINDER_LAUNCHER_ID / VITE_REMINDER_WORKFLOW_ID.
const REMINDER_LAUNCHER_ID =
  (import.meta as any).env?.VITE_REMINDER_LAUNCHER_ID ||
  "a68d5feb-4109-42b7-b252-3dfe693c60ff";
const REMINDER_WORKFLOW_ID =
  (import.meta as any).env?.VITE_REMINDER_WORKFLOW_ID ||
  "fd2303e9-76db-4ca9-b442-1ad3bfe92fa4";

/** Parameters of the reminder e-mail (fields of the "Send Reminder" form). */
export interface ReminderParams {
  recipientId: string;
  approverName: string;
  senderName: string;
  /** Free text of the sender (may be empty). */
  comment: string;
  requestedFor: string;
  requester: string;
  accessName: string;
  accessType: string;
  submitted: string;
  requestId: string;
}
export type ReminderStep = "launching" | "waitingForm" | "submittingForm" | "workflow";

/** The e-mail action renders its body as a template: `$` and `#` must not reach it raw. */
const mailText = (v: string) =>
  String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/\$/g, "&#36;")
    .replace(/#/g, "&#35;");

/** Form data of the "Send Reminder" form (keys = form element keys). */
const reminderFormData = (
  p: ReminderParams,
  apiBaseUrl: string,
): Record<string, string> => {
  // API host (x.api.identitynow...) -> UI host, for the link to the approvals.
  const uiBase = apiBaseUrl.replace(".api.", ".");
  return {
    recipient: p.recipientId,
    comment: mailText(p.comment.trim()).replace(/\r?\n/g, "<br/>"),
    approverName: mailText(p.approverName),
    senderName: mailText(p.senderName),
    requestedFor: mailText(p.requestedFor),
    requester: mailText(p.requester),
    accessName: mailText(p.accessName),
    accessType: mailText(p.accessType),
    submitted: mailText(p.submitted),
    requestId: mailText(p.requestId),
    approvalsUrl: `${uiBase.replace(/\/$/, "")}/ui/d/approvals/access-request/requested-items`,
  };
};

/** Keys of the `clientMetadata` that groups the requests of one submission. */
export const BATCH_ID_KEY = "irpBatchId";
export const BATCH_SIZE_KEY = "irpBatchItems";
const newBatchId = () =>
  globalThis.crypto?.randomUUID?.() ??
  `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}`;

const currentUserId = () => pluginBootstrap.context?.user.id ?? "me";

/** Total number of matches from the `X-Total-Count` header, when exposed. */
const readTotalCount = (headers: unknown): number | undefined => {
  const raw = (headers as any)?.["x-total-count"];
  const n = Number(raw);
  return raw !== undefined && Number.isFinite(n) ? n : undefined;
};

/** Search-index field for a public identity attribute key. */
const identityIndexField = (key: string) =>
  key === "manager" ? "manager.name" : `attributes.${key.replace(/[^\w.-]/g, "")}`;

/** Escape a value for a double-quoted Lucene phrase. */
const lucenePhrase = (value: string) =>
  value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

/**
 * Flatten ISC accessModelMetadata into one entry per value. Accepts
 * `{ attributes: [{key, name, values: [...]}] }`, the bare attributes array, and
 * the flat `[{key, name, value, valueName}]` form of search documents.
 */
const flattenAccessModelMetadata = (meta: any): AccessModelMetadata[] => {
  const attributes: any[] = Array.isArray(meta?.attributes)
    ? meta.attributes
    : Array.isArray(meta)
      ? meta
      : [];
  return attributes.flatMap((attr) => {
    if (Array.isArray(attr?.values)) {
      return attr.values.map((v: any) => ({
        key: attr.key,
        name: attr.name || attr.key,
        type: attr.type,
        multiselect: attr.multiselect,
        value: v.value,
        valueName: v.name || v.valueName || v.value,
      }));
    }
    if (attr?.value !== undefined || attr?.valueName !== undefined) {
      return [
        {
          key: attr.key,
          name: attr.name || attr.key,
          type: attr.type,
          multiselect: attr.multiselect,
          value: attr.value ?? attr.valueName,
          valueName: attr.valueName || attr.value,
        },
      ];
    }
    return [];
  });
};

/** PublicIdentity.attributes is `[{key, name, value}]`; the UI works on a flat map. */
const flattenAttributes = (attrs: any): Record<string, any> => {
  const flat: Record<string, any> = {};
  if (Array.isArray(attrs)) {
    attrs.forEach((a) => {
      if (a?.key) flat[a.key] = a.value;
    });
  } else if (attrs && typeof attrs === "object") {
    Object.assign(flat, attrs);
  }
  return flat;
};

const mapPublicIdentity = (i: any): Identity => {
  const attributes = flattenAttributes(i.attributes);
  if (i.manager?.name && !attributes.manager) {
    attributes.manager = i.manager.name;
  }
  return {
    id: i.id,
    name: i.alias || i.name,
    displayName: i.name || i.alias,
    email: i.email || "",
    emailAddress: i.email || "",
    attributes,
  };
};

/** Document of POST /beta/identities/search -> identity with status, counters, access and accounts. */
const mapIdentityDoc = (i: any): Identity => {
  const attributes = flattenAttributes(i.attributes);
  if (i.manager?.name && !attributes.manager) {
    attributes.manager = i.manager.name;
  }
  const num = (v: unknown) => (typeof v === "number" ? v : undefined);
  const summary: IdentitySummary = {
    status: i.status || undefined,
    inactive: !!i.inactive,
    isManager: !!i.isManager,
    manager: i.manager?.id ? { id: i.manager.id, name: i.manager.name } : undefined,
    identityProfile: i.identityProfile?.name || undefined,
    jobTitle: attributes.jobTitle || undefined,
    department: attributes.department || undefined,
    location: attributes.location || attributes.city || undefined,
    accessCount: num(i.accessCount),
    entitlementCount: num(i.entitlementCount),
    roleCount: num(i.roleCount),
    accessProfileCount: num(i.accessProfileCount),
    accountCount: num(i.accountCount),
    apps: (Array.isArray(i.apps) ? i.apps : []).map((a: any) => ({
      id: a.id,
      name: a.name,
      source: a.source?.name,
    })),
    synced: i.synced || undefined,
  };
  const hasAccess = Array.isArray(i.access);
  return {
    id: i.id,
    name: i.name,
    displayName: i.displayName || i.name,
    firstName: i.firstName || "",
    lastName: i.lastName || "",
    email: i.email || i.emailAddress || "",
    emailAddress: i.email || i.emailAddress || "",
    attributes,
    summary,
    access: hasAccess
      ? i.access.map((a: any) => ({
          ...a,
          name: a.name || a.displayName,
          displayName: a.displayName || a.name,
          type: String(a.type || "").toUpperCase(),
        }))
      : undefined,
    accounts: Array.isArray(i.accounts)
      ? (i.accounts as IdentityAccount[])
      : undefined,
  };
};

/** Does the identity match the free text (name, e-mail, any attribute value)? */
const identityMatches = (identity: Identity, query: string) => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = [
    identity.displayName,
    identity.name,
    identity.email,
    ...Object.values(identity.attributes || {}).map((v) =>
      typeof v === "string" ? v : "",
    ),
  ]
    .join(" ")
    .toLowerCase();
  return words.every((w) => haystack.includes(w));
};

// ---- Application icons (GET /ums/icons-public/application/{id}) ------------
// One lookup per application, cached, a few at a time; the UI keeps its
// generated avatar when there is no custom icon.
const iconCache = new Map<string, Promise<ImageBitmap | null>>();
let iconsInFlight = 0;
const iconQueue: Array<() => void> = [];
const ICON_CONCURRENCY = 6;

const runIconSlot = async <T>(task: () => Promise<T>): Promise<T> => {
  if (iconsInFlight >= ICON_CONCURRENCY) {
    await new Promise<void>((resolve) => iconQueue.push(resolve));
  }
  iconsInFlight++;
  try {
    return await task();
  } finally {
    iconsInFlight--;
    iconQueue.shift()?.();
  }
};

export class SailPointService {
  /**
   * Transforms a raw item into the application's AccessItem.
   * This is where the "Dynamic Metadata" logic lives.
   */
  static transformSearchResult(raw: SailPointAccessItem): AccessItem {
    const metadataFields: MetadataField[] = [];
    const attrs = raw.attributes || {};
    const modelMetadata = raw.accessModelMetadata || [];

    // 1. Check for specific metadata flags
    if (attrs.requires_scope) {
      metadataFields.push({
        id: "scope",
        label: "Périmètre d'accès",
        type: MetadataFieldType.SELECT,
        options: attrs.scope_options?.split(",") || ["Global"],
        required: true,
        description: "Defined by the 'requires_scope' attribute of the object.",
      });
    }

    if (attrs.max_limit_required) {
      metadataFields.push({
        id: "limit",
        label: "Montant maximal d'approbation",
        type: MetadataFieldType.NUMBER,
        required: true,
        placeholder: `Défaut: ${attrs.default_limit || "0"}`,
        description: 'Défini par l\'attribut "max_limit_required".',
      });
    }

    if (attrs.free_text_allowed) {
      metadataFields.push({
        id: "justification_extra",
        label: attrs.free_text_label || "Additional Information",
        type: MetadataFieldType.TEXT,
        required: false,
        placeholder: "Saisissez vos commentaires ici...",
      });
    }

    // 2. Check for advanced dynamic form JSON (if present)
    if (attrs.dynamic_form_fields) {
      try {
        const fields = JSON.parse(attrs.dynamic_form_fields);
        fields.forEach((f: any) => {
          metadataFields.push({
            id: f.id,
            label: f.label,
            type: f.type as MetadataFieldType,
            required: f.required,
            placeholder: f.placeholder,
            options: f.options,
          });
        });
      } catch (e) {
        console.error("Failed to parse dynamic_form_fields", e);
      }
    }

    // Risk = privilege level of the object: search `privilegeLevel`, else a
    // "privilege" metadata attribute / object attribute. Unknown stays undefined.
    const privilegeMetadata = modelMetadata.find((m) =>
      /privilege/i.test(m.key || m.name || ""),
    );
    const displayRisk =
      raw.privilegeLevel ||
      privilegeMetadata?.valueName ||
      privilegeMetadata?.value ||
      (typeof attrs.privilegeLevel === "string" ? attrs.privilegeLevel : undefined);

    return {
      id: raw.id,
      name: raw.name,
      description: raw.description,
      type: raw.type as AccessItemType,
      source: raw.sourceName,
      risk: displayRisk,
      details: raw.details,
      requestConfig: raw.requestConfig,
      dimensional: raw.dimensional,
      metadataFields,
      rawAttributes: {
        ...attrs,
        requestStatus: raw.requestStatus,
        requestCommentsRequired: raw.requestCommentsRequired,
      },
      accessModelMetadata: modelMetadata,
      dimensionSchema: raw.dimensionSchema,
      dimensionRefs: raw.dimensionRefs,
    };
  }

  // ---------------------------------------------------------------------------
  // Roles & dimensions (ORG_ADMIN / ROLE_ADMIN / ROLE_SUBADMIN only)
  // ---------------------------------------------------------------------------

  static async getDimensionDetail(
    roleId: string,
    dimensionId: string,
  ): Promise<any> {
    if (!isPrivilegedUser()) {
      throw new Error("Dimension details require a role administrator.");
    }
    const { dimensions } = await getApis();
    const { data } = await dimensions.getDimensionV1({ roleId, dimensionId });
    return data;
  }

  static async getRoleDetail(roleId: string): Promise<any> {
    // Role details are not readable by regular users: the UI then simply shows
    // the role as non-dimensional.
    if (!isPrivilegedUser()) return {};
    const { roles } = await getApis();
    const { data } = await roles.getRoleV1({ id: roleId });
    return data;
  }

  // ---------------------------------------------------------------------------
  // Configuration
  // ---------------------------------------------------------------------------

  static async getAccessRequestConfig(): Promise<AccessRequestConfig> {
    const { accessRequests } = await getApis();
    try {
      // v2 is experimental: the installed SDK method takes no header parameter, so
      // it is sent through the axios options (without it ISC answers 400).
      const { data } = await accessRequests.getAccessRequestConfigV2({
        headers: { "X-SailPoint-Experimental": "true" },
      });
      return data as unknown as AccessRequestConfig;
    } catch (e) {
      console.warn("Access request config v2 failed, trying v1", e);
    }
    try {
      // v1 is deprecated but still served and not experimental.
      const { data } = await accessRequests.getAccessRequestConfigV1();
      return data as unknown as AccessRequestConfig;
    } catch (e) {
      console.warn("Could not fetch access request config, using defaults", e);
      return {
        requestOnBehalfOfConfig: {
          allowRequestOnBehalfOfAnyoneByAnyone: false,
          allowRequestOnBehalfOfEmployeeByManager: false,
        },
      };
    }
  }

  /**
   * Public identity attributes. GET /public-identities/v2/visible-attributes is
   * open to every user: the configured attributes are the picker filters, and
   * default + configured keys are the fields the free-text search covers.
   * Falls back to the (ORG_ADMIN) configuration or to one identity's attributes.
   */
  static async getPublicIdentityConfig(): Promise<PublicIdentityConfig> {
    try {
      const { data } = await requestJson<{
        defaultAttributes?: Array<{ key: string; name?: string }>;
        configuredAttributes?: Array<{ key: string; name?: string }>;
      }>("GET", "/public-identities/v2/visible-attributes", {
        experimental: true,
      });
      const configured = (data?.configuredAttributes || []).filter((a) => a?.key);
      const defaults = (data?.defaultAttributes || []).filter((a) => a?.key);
      // Default keys are root fields of the document (displayName, email,
      // manager.displayName...); configured attributes live under
      // `attributes.` (a bare `department` matches nothing). The manager is a
      // root object, already covered by the manager.* default fields.
      const configuredKeys = configured
        .map((a) => a.key)
        .filter((k) => k !== "manager" && !NON_SEARCHABLE_FIELDS.has(k));
      const searchFields = Array.from(
        new Set([
          ...defaults.map((a) => a.key).filter((k) => !NON_SEARCHABLE_FIELDS.has(k)),
          ...configuredKeys.map((k) => `attributes.${k.replace(/[^\w.-]/g, "")}`),
        ]),
      );
      SailPointService.publicSearchFields = searchFields;
      SailPointService.publicSearchAttributeKeys = configuredKeys;
      return {
        attributes: configured.map((a) => ({ key: a.key, name: a.name || a.key })),
        searchFields,
      };
    } catch (e) {
      console.warn("Visible attributes unavailable, using legacy configuration", e);
    }
    try {
      const { publicIdentitiesConfig, publicIdentities } = await getApis();
      if (isOrgAdmin()) {
        const { data } = await publicIdentitiesConfig.getPublicIdentityConfigV1();
        return data as PublicIdentityConfig;
      }
      const { data } = await publicIdentities.getPublicIdentitiesV1({
        limit: 1,
        addCoreFilters: true,
      });
      const first: any = data?.[0];
      const attributes = ((first?.attributes as any[]) || [])
        .filter((a) => a?.key)
        .map((a) => ({ key: a.key as string, name: (a.name || a.key) as string }));
      return { attributes };
    } catch (e) {
      console.warn("Could not fetch public identity config", e);
      return { attributes: [] };
    }
  }

  // ---- Public identities v2 search (POST /public-identities/v2/search) -----
  //
  // Available to every user. Field keys must come from visible-attributes; the
  // root query set is an AND whose first entry is the ACTIVE gate.

  private static publicSearchFields: string[] = [];
  /** Configured (public) attribute keys the free text also covers (index search). */
  private static publicSearchAttributeKeys: string[] = [];
  private static publicSearchV2Unavailable = false;

  private static textEntry(
    fields: string[],
    terms: string[],
    opts: { matchAny: boolean; contains: boolean },
  ) {
    return {
      queryType: "TEXT",
      textQuery: { fields, terms, strict: true, ...opts },
    };
  }

  private static buildPublicSearchBody(
    query: string,
    managerId: string | null,
    filters: Record<string, string[]>,
    fields: string[],
  ) {
    const entries: any[] = [
      SailPointService.textEntry(["attributes.identityState.exact"], ["ACTIVE"], {
        matchAny: false,
        contains: false,
      }),
    ];
    if (managerId) {
      entries.push({
        queryType: "COMPOSITE",
        querySet: {
          matchAny: true,
          entries: [
            SailPointService.textEntry(["manager.id"], [managerId], {
              matchAny: false,
              contains: false,
            }),
            SailPointService.textEntry(["id"], [managerId], {
              matchAny: false,
              contains: false,
            }),
          ],
        },
      });
    }
    // One entry per word: every word must match one of the searchable fields.
    query
      .split(/\s+/)
      .filter(Boolean)
      .forEach((word) =>
        entries.push(
          SailPointService.textEntry(fields, [word], {
            matchAny: true,
            contains: true,
          }),
        ),
      );
    Object.entries(filters).forEach(([key, values]) => {
      if (values.length === 0) return;
      entries.push(
        SailPointService.textEntry(
          [
            key === "manager"
              ? "manager.displayName.exact"
              : `attributes.${key.replace(/[^\w.-]/g, "")}.exact`,
          ],
          values,
          { matchAny: true, contains: false },
        ),
      );
    });
    return {
      indices: ["identities"],
      queryType: "COMPOSITE",
      includeNested: false,
      querySet: { matchAny: false, entries },
      sort: ["displayName.exact"],
    };
  }

  private static mapPublicIdentityV2(i: any): Identity {
    const attributes = flattenAttributes(i.attributes);
    if (i.manager?.displayName && !attributes.manager) {
      attributes.manager = i.manager.displayName;
    }
    return {
      id: i.id,
      name: i.name || i.displayName,
      displayName: i.displayName || i.name,
      email: i.email || "",
      emailAddress: i.email || "",
      attributes,
    };
  }

  /** One page of identities from the v2 search; throws when the API is not usable. */
  private static async searchPublicIdentitiesV2(
    query: string,
    managerId: string | null,
    filters: Record<string, string[]>,
  ): Promise<IdentitySearchResult> {
    const allFields =
      SailPointService.publicSearchFields.length > 0
        ? SailPointService.publicSearchFields
        : CORE_SEARCH_FIELDS;
    const run = (fields: string[]) =>
      postJson<any[]>(
        "/public-identities/v2/search",
        SailPointService.buildPublicSearchBody(query, managerId, filters, fields),
        { limit: identityResultLimit(), offset: 0, count: true },
        true,
      );
    let res;
    try {
      res = await run(allFields);
    } catch (e) {
      // A field the tenant does not index: retry on the core fields only.
      if ((e as any)?.response?.status === 400 && allFields !== CORE_SEARCH_FIELDS) {
        res = await run(CORE_SEARCH_FIELDS);
      } else {
        throw e;
      }
    }
    return {
      identities: (res.data || []).map(SailPointService.mapPublicIdentityV2),
      total: res.total,
    };
  }

  // ---------------------------------------------------------------------------
  // Beneficiaries
  // ---------------------------------------------------------------------------

  /** Free-text filter for GET /public-identities (fields: firstname, lastname, alias, email; ops eq/sw). */
  private static buildPublicIdentityFilter(query: string): string | undefined {
    const words = query.split(/\s+/).filter(Boolean).map(filterValue);
    if (words.length === 0) return undefined;
    if (words.length === 1) {
      const w = words[0];
      return `firstname sw "${w}" or lastname sw "${w}" or alias sw "${w}" or email sw "${w}"`;
    }
    // "first last" typed in either order
    const first = words[0];
    const rest = words.slice(1).join(" ");
    return `(firstname sw "${first}" and lastname sw "${rest}") or (firstname sw "${rest}" and lastname sw "${first}")`;
  }

  // ---- Identity search index (POST /search, POST /search/aggregate) -------
  //
  // Needs the `sp:search:read` scope and, depending on the tenant, a role that
  // may query the index: standard users can get a 401/403. The first denial is
  // remembered so the plugin stops trying and falls back to the public-identity
  // API (first page only, filters applied locally).

  private static searchIndexDenied = false;

  private static noteSearchError(error: unknown): void {
    const status = (error as any)?.response?.status;
    if (status === 401 || status === 403) {
      SailPointService.searchIndexDenied = true;
      console.warn(
        "Identity search index is not available for this user; falling back to the public-identity API.",
      );
    }
  }

  /** Lucene query on the identities index: text, team scope and attribute filters. */
  private static buildIdentityLucene(opts: {
    query: string;
    managerId?: string | null;
    filters?: Record<string, string[]>;
    /** Filter key to leave out (facet of that very attribute). */
    skipKey?: string;
  }): string {
    const words = opts.query.split(/\s+/).map(luceneTerm).filter(Boolean);
    const clauses = ["attributes.identityState:ACTIVE"];
    if (opts.managerId) {
      const id = luceneTerm(opts.managerId);
      clauses.push(`(manager.id:${id} OR id:${id})`);
    }
    // Every word must match one of the searchable fields: names, e-mail, manager
    // and all the configured public attributes (department, title...). The
    // index wildcards are case-insensitive.
    const attributeFields = SailPointService.publicSearchAttributeKeys
      .map((k) => `attributes.${k.replace(/[^\w.-]/g, "")}`)
      .filter((f) => f.length > "attributes.".length);
    words.forEach((w) => {
      const alternatives = [
        `attributes.firstname:${w}*`,
        `attributes.lastname:${w}*`,
        `attributes.displayName:${w}*`,
        `attributes.email:${w}*`,
        `manager.displayName:*${w}*`,
        ...attributeFields.map((f) => `${f}:*${w}*`),
      ];
      clauses.push(`(${Array.from(new Set(alternatives)).join(" OR ")})`);
    });
    Object.entries(opts.filters || {}).forEach(([key, values]) => {
      if (key === opts.skipKey || values.length === 0) return;
      // `.exact` = whole-value match (a plain phrase also matches partial words).
      const field = `${identityIndexField(key)}.exact`;
      clauses.push(
        `(${values.map((v) => `${field}:"${lucenePhrase(v)}"`).join(" OR ")})`,
      );
    });
    return clauses.join(" AND ");
  }

  /** One page of identities from the search index. */
  private static async searchIdentityIndex(opts: {
    query: string;
    managerId?: string | null;
    filters?: Record<string, string[]>;
  }): Promise<IdentitySearchResult> {
    const { search } = await getApis();
    const res = await search.searchPostV1({
      search: {
        indices: ["identities"],
        query: { query: SailPointService.buildIdentityLucene(opts) },
        sort: ["displayName"],
        includeNested: false,
      },
      limit: identityResultLimit(),
      count: true,
    });

    const identities = (res.data as any[]).map((i) => {
      const attributes = flattenAttributes(i.attributes);
      if (i.manager?.name && !attributes.manager) {
        attributes.manager = i.manager.name;
      }
      return {
        id: i.id,
        name: i.name,
        displayName: i.displayName || i.name,
        firstName: i.firstName || "",
        lastName: i.lastName || "",
        email: i.email || i.emailAddress || "",
        emailAddress: i.email || i.emailAddress || "",
        attributes,
      } as Identity;
    });
    return { identities, total: readTotalCount(res.headers) };
  }

  /**
   * Direct reports for a regular user. GET /public-identities cannot filter on
   * the manager, so the first pages are scanned and filtered client-side: exact
   * for small and medium tenants, best-effort beyond MAX_TEAM_SCAN_PAGES pages.
   */
  private static async searchTeamAsUser(
    query: string,
    managerId: string,
  ): Promise<Identity[]> {
    const { publicIdentities } = await getApis();
    const filters = SailPointService.buildPublicIdentityFilter(query);
    const team: Identity[] = [];

    for (let page = 0; page < MAX_TEAM_SCAN_PAGES; page++) {
      const { data } = await publicIdentities.getPublicIdentitiesV1({
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
        addCoreFilters: true,
        sorters: "name",
        filters,
      });
      (data || []).forEach((i: any) => {
        if (i.manager?.id === managerId || i.id === managerId) {
          team.push(mapPublicIdentity(i));
        }
      });
      if ((data || []).length < PAGE_SIZE) return team;
    }
    console.warn(
      `Team search stopped after ${MAX_TEAM_SCAN_PAGES * PAGE_SIZE} identities; the list may be incomplete.`,
    );
    return team;
  }

  // ---------------------------------------------------------------------------
  // Identities search (self / manager views): POST /beta/identities/search
  // Undocumented, open to the end user: returns status, counters, access and
  // accounts of the identities the caller may see (self and direct reports).
  // ---------------------------------------------------------------------------

  private static identitiesApiDenied = false;
  private static teamCache: {
    userId: string;
    at: number;
    identities: Identity[];
  } | null = null;
  private static teamListViaPost = false;

  private static noteIdentitiesApiError(e: unknown) {
    const status = (e as any)?.response?.status;
    if (status === 401 || status === 403) {
      SailPointService.identitiesApiDenied = true;
    }
  }

  /** Identities by search query (Lucene), with their access and accounts. */
  private static async identitiesSearch(
    query: string,
    opts: {
      limit?: number;
      offset?: number;
      role?: string;
      nested?: boolean;
    } = {},
  ): Promise<{ docs: any[]; total?: number }> {
    const { data, total } = await postJson<any[]>(
      "/beta/identities/search",
      {
        indices: ["identities"],
        query: { query },
        sort: ["displayName"],
        includeNested: opts.nested ?? true,
      },
      {
        limit: opts.limit ?? 50,
        offset: opts.offset ?? 0,
        count: true,
        ...(opts.role ? { role: opts.role } : {}),
      },
    );
    return { docs: Array.isArray(data) ? data : [], total };
  }

  private static summaryCache = new Map<string, IdentitySummary | null>();
  private static summaryFailures = 0;

  /**
   * Status and counters of identities (tiles of the "all users" list), 50 ids
   * per call. `onUpdate` receives each batch as it arrives. Identities the
   * caller may not read are simply absent (no details shown); the loading
   * stops by itself when the API is refused or keeps failing.
   */
  static async loadIdentitySummaries(
    ids: string[],
    onUpdate: (found: Record<string, IdentitySummary>) => void,
    isCancelled: () => boolean = () => false,
  ): Promise<void> {
    const cache = SailPointService.summaryCache;
    const known: Record<string, IdentitySummary> = {};
    ids.forEach((id) => {
      const hit = cache.get(id);
      if (hit) known[id] = hit;
    });
    if (Object.keys(known).length > 0) onUpdate(known);

    const todo = ids.filter((id) => !cache.has(id));
    const CHUNK = 50;
    const chunks: string[][] = [];
    for (let i = 0; i < todo.length; i += CHUNK) chunks.push(todo.slice(i, i + CHUNK));

    let next = 0;
    const worker = async () => {
      while (next < chunks.length) {
        if (
          isCancelled() ||
          SailPointService.identitiesApiDenied ||
          SailPointService.summaryFailures >= 2
        ) {
          return;
        }
        const chunk = chunks[next++];
        try {
          const { docs } = await SailPointService.identitiesSearch(
            chunk.map((id) => `id:${luceneTerm(id)}`).join(" OR "),
            { limit: chunk.length, nested: false },
          );
          const found: Record<string, IdentitySummary> = {};
          docs.forEach((d) => {
            const summary = mapIdentityDoc(d).summary;
            if (d?.id && summary) {
              cache.set(d.id, summary);
              found[d.id] = summary;
            }
          });
          // Not returned = not readable by this user: remember it.
          chunk.forEach((id) => {
            if (!cache.has(id)) cache.set(id, null);
          });
          if (Object.keys(found).length > 0 && !isCancelled()) onUpdate(found);
        } catch (e) {
          SailPointService.summaryFailures++;
          SailPointService.noteIdentitiesApiError(e);
          console.warn("identities/search details unavailable", e);
        }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
  }

  /** Direct reports of the caller (`role=MANAGER`), all pages. */
  private static async listDirectReports(): Promise<any[]> {
    const limit = 50;
    const docs: any[] = [];
    for (let page = 0; page < 10; page++) {
      const offset = page * limit;
      let batch: any[];
      let total: number | undefined;
      if (!SailPointService.teamListViaPost) {
        try {
          const res = await requestJson<any[]>("GET", "/beta/identities/search", {
            query: { count: true, limit, offset, role: "MANAGER" },
          });
          batch = Array.isArray(res.data) ? res.data : [];
          total = res.total;
        } catch (e) {
          const status = (e as any)?.response?.status;
          if (status !== 404 && status !== 405 && status !== 400) throw e;
          SailPointService.teamListViaPost = true;
          page--; // retry this page through POST
          continue;
        }
      } else {
        const res = await SailPointService.identitiesSearch("*", {
          limit,
          offset,
          role: "MANAGER",
        });
        batch = res.docs;
        total = res.total;
      }
      docs.push(...batch);
      if (batch.length < limit || (total !== undefined && docs.length >= total)) {
        break;
      }
    }
    return docs;
  }

  /**
   * "My team": the caller first, then the direct reports, all with their
   * status, counters, access and accounts. `null` when the API is not usable
   * (the caller then falls back to the other search APIs).
   */
  private static async getTeamIdentities(me: string): Promise<Identity[] | null> {
    if (SailPointService.identitiesApiDenied) return null;
    const cached = SailPointService.teamCache;
    if (cached && cached.userId === me && Date.now() - cached.at < 120_000) {
      return cached.identities;
    }
    try {
      const [self, reports] = await Promise.all([
        SailPointService.identitiesSearch(`id:${luceneTerm(me)}`, { limit: 1 }),
        SailPointService.listDirectReports(),
      ]);
      const identities = [...self.docs, ...reports]
        .filter((d, idx, all) => d?.id && all.findIndex((x) => x.id === d.id) === idx)
        .map(mapIdentityDoc);
      // The caller always comes first.
      identities.sort(
        (a, b) =>
          Number(b.id === me) - Number(a.id === me) ||
          a.displayName.localeCompare(b.displayName),
      );
      SailPointService.teamCache = { userId: me, at: Date.now(), identities };
      return identities;
    } catch (e) {
      SailPointService.noteIdentitiesApiError(e);
      console.warn("identities/search unavailable for the team view", e);
      return null;
    }
  }

  /**
   * One page (`identityResultLimit` identities) of beneficiaries. Attribute filters and the admin team view
   * go through the search index so they apply to the whole population; without
   * index access the public-identity API is used and the caller filters the page.
   */
  static async searchIdentities(
    query: string,
    isTeamView: boolean,
    currentUser: CurrentUser | null,
    filters: Record<string, string[]> = {},
  ): Promise<IdentitySearchResult> {
    const cleanQuery = query.trim();
    const me = currentUser?.id || currentUserId();
    const hasFilters = Object.values(filters).some((v) => v.length > 0);

    // Self / manager view: one call returns the caller and the direct reports
    // with their details; text and attribute filters are applied here.
    if (isTeamView) {
      const team = await SailPointService.getTeamIdentities(me);
      if (team) {
        const shown = team.filter(
          (i) =>
            identityMatches(i, cleanQuery) &&
            Object.entries(filters).every(
              ([key, values]) =>
                values.length === 0 ||
                values.includes(String(i.attributes?.[key] ?? "")),
            ),
        );
        return { identities: shown, total: shown.length };
      }
    }

    // Preferred path, open to every user: text and filters are applied server-side.
    if (!SailPointService.publicSearchV2Unavailable) {
      try {
        return await SailPointService.searchPublicIdentitiesV2(
          cleanQuery,
          isTeamView ? me : null,
          filters,
        );
      } catch (e) {
        const status = (e as any)?.response?.status;
        if (status === 404 || status === 403 || status === 401) {
          SailPointService.publicSearchV2Unavailable = true;
        }
        console.warn("Public identities v2 search failed, falling back", e);
      }
    }

    if (
      !SailPointService.searchIndexDenied &&
      (hasFilters || (isTeamView && isOrgAdmin()))
    ) {
      try {
        return await SailPointService.searchIdentityIndex({
          query: cleanQuery,
          managerId: isTeamView ? me : null,
          filters,
        });
      } catch (e) {
        SailPointService.noteSearchError(e);
        console.warn("Identity search index query failed, falling back", e);
      }
    }

    if (isTeamView) {
      const team = await SailPointService.searchTeamAsUser(cleanQuery, me);
      return { identities: team, total: team.length };
    }

    const { publicIdentities } = await getApis();
    const res = await publicIdentities.getPublicIdentitiesV1({
      // This legacy endpoint serves 250 identities at most.
      limit: Math.min(identityResultLimit(), 250),
      count: true,
      addCoreFilters: true,
      sorters: "name",
      filters: SailPointService.buildPublicIdentityFilter(cleanQuery),
    });
    return {
      identities: (res.data || []).map(mapPublicIdentity),
      total: readTotalCount(res.headers),
    };
  }

  /**
   * Identity with the access it already holds, for the details panel.
   *
   * `POST /beta/identities/search` (`{ query: { query: "id:<id>" }, includeNested:
   * true }`) returns everything: roles, access profiles, entitlements, accounts
   * and counters, to any user allowed to see the identity. When it is refused
   * (or fails), no detail is shown: only what the public identities API gives
   * (name, attributes), with every access kind flagged as restricted.
   */
  static async getIdentityWithAccess(identityId: string): Promise<Identity> {
    // Always tried, whatever happened to the other identities/search calls (the
    // list and team views): their refusals say nothing about this identity.
    let accessError = "";
    try {
      const { data } = await postJson<any[]>("/beta/identities/search", {
        query: { query: `id:${luceneTerm(identityId)}` },
        includeNested: true,
      });
      const doc = Array.isArray(data) ? data[0] : undefined;
      if (doc) return mapIdentityDoc(doc);
      accessError = "no result";
    } catch (e) {
      accessError = describeApiError(e);
      console.warn(
        "identities/search not available for these details, using public identities",
        e,
      );
    }

    const { publicIdentities } = await getApis();
    const { data } = await publicIdentities.getPublicIdentitiesV1({
      filters: `id eq "${filterValue(identityId)}"`,
      limit: 1,
    });
    const pub: any = data?.[0];
    if (!pub) throw new Error("Identity not found");
    return {
      ...mapPublicIdentity(pub),
      access: [],
      accessRestricted: {
        ROLE: true,
        ACCESS_PROFILE: true,
        ENTITLEMENT: true,
      },
      accessError,
    };
  }


  static async getIdentityRoleAssignments(
    identityId: string,
    roleId: string,
  ): Promise<any[]> {
    const { identities } = await getApis();
    const { data } = await identities.getRoleAssignmentsV1({
      identityId,
      roleId,
    });
    return Array.isArray(data) ? data : [];
  }

  static async getRoleAssignmentDetails(
    identityId: string,
    assignmentId: string,
  ): Promise<RoleAssignmentDetail> {
    const { identities } = await getApis();
    const { data } = await identities.getRoleAssignmentV1({
      identityId,
      assignmentId,
    });
    return data as unknown as RoleAssignmentDetail;
  }

  // ---------------------------------------------------------------------------
  // Catalog
  // ---------------------------------------------------------------------------

  /**
   * Catalog search through POST /beta/requestable-objects/search (the endpoint
   * of the ISC access request UI). Pages of 100, `count=true` for the total.
   */
  private static async requestableSearch(
    indices: string[],
    term: string,
    maxPages: number,
    opts: {
      /** Search these fields for the exact term instead of the catalog fields. */
      exactFields?: string[];
      /** Identity the access is searched for (`regarding-identity-id`). */
      regardingIdentityId?: string;
      /** Search-index filters (e.g. `apps.id`), as in the request center. */
      filters?: Record<string, { type: "TERMS"; terms: string[] }>;
      /** Lucene query (queryType SAILPOINT) used instead of the text query. */
      luceneQuery?: string;
      /** Called with the total of the search and the number of documents read. */
      onTotal?: (total: number | undefined, read: number) => void;
    } = {},
  ): Promise<any[]> {
    const text = term.trim();
    const body = {
      ...(opts.luceneQuery
        ? { queryType: "SAILPOINT", query: { query: opts.luceneQuery } }
        : {
            queryType: "TEXT",
            textQuery: {
              terms: [text || "*"],
              fields: opts.exactFields ?? REQUESTABLE_SEARCH_FIELDS,
              matchAny: true,
              contains: !opts.exactFields,
              strict: true,
            },
          }),
      indices,
      sort: ["-_score", "name"],
      includeNested: true,
      ...(opts.filters ? { filters: opts.filters } : {}),
    };
    const fetchPage = async (page: number) => {
      const { data, total } = await postJson<any>(
        "/beta/requestable-objects/search",
        body,
        {
          offset: page * CATALOG_PAGE_SIZE,
          limit: CATALOG_PAGE_SIZE,
          count: true,
          ...(opts.regardingIdentityId
            ? { "regarding-identity-id": opts.regardingIdentityId }
            : {}),
        },
      );
      const batch: any[] = Array.isArray(data)
        ? data
        : data?.items || data?.results || data?.data || [];
      return { batch, total };
    };

    // First page gives the total; the other pages are then read in parallel.
    const first = await fetchPage(0);
    const docs: any[] = [...first.batch];
    const done = () => {
      opts.onTotal?.(first.total, docs.length);
      return docs;
    };
    if (first.batch.length < CATALOG_PAGE_SIZE || maxPages <= 1) return done();
    if (first.total !== undefined) {
      const pages = Math.min(maxPages, Math.ceil(first.total / CATALOG_PAGE_SIZE));
      const rest = await Promise.all(
        Array.from({ length: Math.max(0, pages - 1) }, (_, i) =>
          fetchPage(i + 1),
        ),
      );
      rest.forEach((r) => docs.push(...r.batch));
      return done();
    }
    for (let page = 1; page < maxPages; page++) {
      const { batch } = await fetchPage(page);
      docs.push(...batch);
      if (batch.length < CATALOG_PAGE_SIZE) break;
    }
    return done();
  }

  /** One requestable object (with its request configuration), by id. */
  static async getRequestableById(
    id: string,
    type: AccessItemType,
  ): Promise<AccessItem | null> {
    const index =
      type === AccessItemType.ROLE
        ? "roles"
        : type === AccessItemType.ENTITLEMENT
          ? "entitlements"
          : "accessprofiles";
    const { data } = await postJson<any>(
      "/beta/requestable-objects/search",
      {
        queryType: "TEXT",
        textQuery: {
          terms: [id],
          fields: ["id"],
          matchAny: true,
          contains: false,
          strict: true,
        },
        indices: [index],
        includeNested: true,
      },
      { limit: 2 },
    );
    const docs: any[] = Array.isArray(data)
      ? data
      : data?.items || data?.results || [];
    const doc = docs.find((d) => d?.id === id);
    const item = doc ? docToItem(doc) : null;
    return item ? SailPointService.transformSearchResult(item) : null;
  }

  /**
   * Content of an access profile (its entitlements) or of a role (access
   * profiles and entitlements). Reserved to administrators: `null` when the
   * API refuses the call.
   */
  static async getAccessItemContent(
    id: string,
    type: AccessItemType,
  ): Promise<{ entitlements: ContentRef[]; accessProfiles: ContentRef[] } | null> {
    try {
      if (type === AccessItemType.APPLICATION) {
        const { data } = await requestJson<any[]>(
          "GET",
          `/v2026/access-profiles/${encodeURIComponent(id)}/entitlements`,
          { query: { limit: 250 } },
        );
        return {
          accessProfiles: [],
          entitlements: (Array.isArray(data) ? data : []).map((e: any) => ({
            id: e.id,
            name: e.name || e.value || e.id,
            description: e.description,
            source: e.source?.name,
            attribute: e.attribute,
            value: e.value,
          })),
        };
      }
      if (type === AccessItemType.ROLE) {
        const { data } = await requestJson<any>(
          "GET",
          `/v2026/roles/${encodeURIComponent(id)}`,
        );
        const refs = (list: any): ContentRef[] =>
          (Array.isArray(list) ? list : []).map((x: any) => ({
            id: x.id,
            name: x.name || x.id,
          }));
        return {
          accessProfiles: refs(data?.accessProfiles),
          entitlements: refs(data?.entitlements),
        };
      }
    } catch (e) {
      console.warn("Access item content is not available for this user", e);
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Custom forms attached to roles / access profiles
  // ---------------------------------------------------------------------------

  /** Form elements (definition or instance) flattened into what the panel renders. */
  private static mapFormElements(elements: any[]): FormField[] {
    const fields: FormField[] = [];
    const walk = (list: any[]) => {
      (list || []).forEach((el) => {
        const cfg = el?.config || {};
        const type = String(el?.elementType || "TEXT").toUpperCase();
        const nested = cfg.formElements || el.formElements;
        if (type === "SECTION" || type === "COLUMN_SET") {
          if (cfg.label && cfg.showLabel && type === "SECTION") {
            fields.push({ key: el.id, type: "SECTION", label: cfg.label });
          }
          if (Array.isArray(nested)) walk(nested);
          if (Array.isArray(cfg.columns)) {
            cfg.columns.forEach((c: any) => walk(c?.formElements || []));
          }
          return;
        }
        if (type === "IMAGE" || type === "HIDDEN") return;
        if (type === "DESCRIPTION") {
          fields.push({
            key: el.id,
            type,
            label: cfg.label || cfg.text || "",
          });
          return;
        }
        const options: any[] = cfg.dataSource?.config?.options || [];
        fields.push({
          key: el.key || el.id,
          type,
          label: cfg.label || el.key || el.id,
          required:
            !!cfg.required ||
            (el.validations || []).some(
              (v: any) => v?.validationType === "REQUIRED",
            ),
          helpText: cfg.helpText,
          placeholder: cfg.placeholder,
          options: options.map((o) => ({
            label: String(o.label ?? o.value),
            value: String(o.value),
          })),
          multiple: cfg.maximum !== undefined ? Number(cfg.maximum) > 1 : false,
          defaultValue: cfg.default,
        });
      });
    };
    walk(elements);
    return fields;
  }

  /**
   * What the object needs to be requested (form, end date, max duration):
   * the call the request center makes first (`POST /v3/requestable-objects/
   * access-request-requirements`, undocumented). Null when it is not available.
   */
  static async getAccessRequestRequirements(
    id: string,
    type: AccessItemType,
  ): Promise<Partial<RequestConfig> | null> {
    try {
      const { data } = await postJson<any>(
        "/v3/requestable-objects/access-request-requirements",
        { id, type },
      );
      const d = data?.maxPermittedAccessDuration;
      return {
        formDefinitionId: data?.formDefinitionId || undefined,
        requireEndDate: !!data?.requireEndDate,
        maxDuration:
          d?.value && d?.timeUnit
            ? { value: Number(d.value), timeUnit: String(d.timeUnit) }
            : undefined,
      };
    } catch (e) {
      console.warn("access-request-requirements not available", e);
      return null;
    }
  }

  /**
   * Creates the form instance of an object being requested, as the request
   * center does (`POST /sp-forms/form-instances`, `createdBy = ACCESS_REQUEST`).
   * The public `/v2026/form-instances` route is ORG_ADMIN-only: it is only the
   * fallback when the UI route is refused or unknown.
   */
  static async createFormInstance(
    formDefinitionId: string,
    sourceId?: string,
  ): Promise<FormInstanceRef> {
    const me = currentUserId();
    const expire = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
    const create = async (base: string, body: Record<string, unknown>) => {
      const { data: instance } = await postJson<any>(base, body);
      if (!instance?.id) throw new Error("The form instance was not created.");
      return { id: instance.id as string, base };
    };
    try {
      return await create("/sp-forms/form-instances", {
        formDefinitionId,
        expire,
        recipients: [{ type: "IDENTITY", id: me }],
        createdBy: { type: "ACCESS_REQUEST", id: me },
        standAloneForm: false,
        formElements: [],
        formConditions: [],
      });
    } catch (e) {
      const status = (e as any)?.response?.status;
      if (![401, 403, 404, 405].includes(status)) throw e;
      console.warn("sp-forms/form-instances refused, using /v2026/form-instances", e);
      return create("/v2026/form-instances", {
        formDefinitionId,
        createdBy: {
          type: "SOURCE",
          id: sourceId || "00000000-0000-0000-0000-000000000000",
        },
        expire,
        recipients: [{ type: "IDENTITY", id: me }],
        standAloneForm: false,
        formInput: {},
      });
    }
  }

  /** The form to display: the elements of a form instance (`GET .../form-instances/{id}`). */
  static async getFormInstanceView(
    instance: FormInstanceRef,
  ): Promise<FormDefinitionView & { formData?: Record<string, any> }> {
    const { data } = await requestJson<any>(
      "GET",
      `${instance.base}/${encodeURIComponent(instance.id)}`,
    );
    return {
      id: data?.formDefinitionId || instance.id,
      name: data?.name || data?.formName || "",
      description: data?.description,
      fields: SailPointService.mapFormElements(data?.formElements || []),
      formData: data?.formData || undefined,
    };
  }

  /**
   * Submits the answers on a form instance (UI route: internal bulk submit;
   * public route: JSON-patch) and returns the `formInstanceId` expected by
   * POST /access-requests.
   */
  private static async submitFormInstance(
    instance: FormInstanceRef,
    data: Record<string, unknown>,
  ): Promise<string> {
    if (instance.base === "/sp-forms/form-instances") {
      await postJson("/sp-forms/internal/form-instances/bulk-submit", {
        formsInstances: [
          { id: instance.id, state: "SUBMITTED", formData: data },
        ],
      });
    } else {
      await requestJson(
        "PATCH",
        `${instance.base}/${encodeURIComponent(instance.id)}`,
        {
          body: [
            { op: "replace", path: "/formData", value: data },
            { op: "replace", path: "/state", value: "SUBMITTED" },
          ],
        },
      );
    }
    return instance.id;
  }

  /**
   * Requestable access: new search endpoint, legacy APIs when it is not usable.
   * `metadata` (attribute name -> selected values) is applied by the search
   * itself, so that it reaches objects beyond the paging cap of the catalog.
   */
  static async searchItems(
    query: string,
    metadata: Record<string, string[]> = {},
  ): Promise<CatalogSearchResult> {
    try {
      // One search per index: a single multi-index search is capped (1000
      // documents) and, on big catalogs, would be filled by one kind only.
      // Access profiles of applications are left out by the query itself
      // (they are requested from the applications).
      const term = query.trim();
      const lucene = (excludeApps = false) =>
        catalogLuceneQuery(term, { excludeApps, metadata });
      // Types whose search has more results than were read (cap reached).
      const truncated: AccessItemType[] = [];
      const noteTotal = (type: AccessItemType) => (
        total: number | undefined,
        read: number,
      ) => {
        if (total !== undefined && total > read) truncated.push(type);
      };
      const searches = await Promise.allSettled([
        SailPointService.requestableSearch(["roles"], term, catalogMaxPages(), {
          luceneQuery: lucene(),
          onTotal: noteTotal(AccessItemType.ROLE),
        }),
        SailPointService.requestableSearch(
          ["accessprofiles"],
          term,
          catalogMaxPages(),
          {
            luceneQuery: lucene(true),
            onTotal: noteTotal(AccessItemType.APPLICATION),
          },
        ),
        SailPointService.requestableSearch(
          ["entitlements"],
          term,
          catalogMaxPages(),
          {
            luceneQuery: lucene(),
            onTotal: noteTotal(AccessItemType.ENTITLEMENT),
          },
        ),
      ]);
      if (searches.every((s) => s.status === "rejected")) {
        throw (searches[0] as PromiseRejectedResult).reason;
      }
      searches.forEach((s) => {
        if (s.status === "rejected") {
          console.warn("requestable-objects/search: one index failed", s.reason);
        }
      });
      const docs = searches.flatMap((s) =>
        s.status === "fulfilled" ? s.value : [],
      );
      const items: SailPointAccessItem[] = [];
      docs.forEach((d) => {
        const item = docToItem(d);
        if (item) items.push(item);
      });
      if (docs.length > 0 && items.length === 0) {
        console.warn("Unrecognized requestable-objects/search document", docs[0]);
        throw new Error("Unrecognized search response");
      }
      const seen = new Set<string>();
      return {
        items: items
          .filter((item) => !seen.has(item.id) && !!seen.add(item.id))
          .map((item) => SailPointService.transformSearchResult(item)),
        truncated,
      };
    } catch (e) {
      console.warn("requestable-objects/search failed, using legacy APIs", e);
      return {
        items: await SailPointService.searchItemsLegacy(query),
        truncated: [],
      };
    }
  }

  /**
   * Requestable access for the current user:
   *  - roles and access profiles: GET /requestable-objects (`term` = partial match on name/description);
   *  - entitlements: GET /entitlements restricted to `requestable eq true` and the user's segments
   *    (the requestable-objects API does not list entitlements; `name` only supports `sw`).
   * Errors are surfaced to the caller: there is deliberately no mock fallback.
   */
  private static async searchItemsLegacy(query: string): Promise<AccessItem[]> {
    const { requestableObjects, entitlements } = await getApis();
    const term = query.trim();

    const [objectsRes, entitlementsRes] = await Promise.allSettled([
      requestableObjects.listRequestableObjectsV1({
        identityId: "me",
        term: term || undefined,
        types: ["ROLE", "ACCESS_PROFILE"],
        limit: CATALOG_PAGE_SIZE,
      }),
      entitlements.listEntitlementsV1({
        segmentedForIdentity: currentUserId(),
        filters: term
          ? `requestable eq true and name sw "${filterValue(term)}"`
          : "requestable eq true",
        sorters: "name",
        limit: CATALOG_PAGE_SIZE,
      }),
    ]);

    if (objectsRes.status === "rejected" && entitlementsRes.status === "rejected") {
      throw objectsRes.reason;
    }
    if (objectsRes.status === "rejected") {
      console.warn("Requestable objects unavailable", objectsRes.reason);
    }
    if (entitlementsRes.status === "rejected") {
      console.warn("Requestable entitlements unavailable", entitlementsRes.reason);
    }

    const items: SailPointAccessItem[] = [];

    if (objectsRes.status === "fulfilled") {
      (objectsRes.value.data || []).forEach((o) => {
        items.push({
          id: o.id as string,
          name: o.name || "—",
          description: o.description || "",
          type:
            o.type === "ROLE"
              ? AccessItemType.ROLE
              : AccessItemType.APPLICATION,
          sourceName: "SailPoint",
          requestStatus: o.requestStatus,
          requestCommentsRequired: o.requestCommentsRequired,
        });
      });
    }

    if (entitlementsRes.status === "fulfilled") {
      (entitlementsRes.value.data || []).forEach((e) => {
        items.push({
          id: e.id as string,
          name: e.name || e.value || "—",
          description: e.description || "",
          type: AccessItemType.ENTITLEMENT,
          sourceName: e.source?.name || "SailPoint",
          attributes: (e.attributes as Record<string, any>) || {},
          accessModelMetadata: flattenAccessModelMetadata(e.accessModelMetadata),
        });
      });
    }

    const seen = new Set<string>();
    return items
      .filter((item) => {
        if (!item.id || seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
      })
      .map((item) => SailPointService.transformSearchResult(item));
  }

  // ---------------------------------------------------------------------------
  // Applications (source apps)
  // ---------------------------------------------------------------------------

  /** Custom icon URL of an application, or null when it has none / is not readable. */
  /**
   * Icon of an application, like the ISC request center: the public endpoint
   * `/ums/icons-public/application/{id}` answers 302 with the image. Returned as
   * a bitmap (drawn on a canvas, see `fetchImageBitmap`); `null` when the
   * application only has the default icon or when the lookup fails, the UI then
   * shows its colored initials.
   */
  static getApplicationIcon(appId: string): Promise<ImageBitmap | null> {
    let cached = iconCache.get(appId);
    if (!cached) {
      const path = `/ums/icons-public/application/${encodeURIComponent(appId)}`;
      cached = runIconSlot(async () => {
        try {
          return await fetchImageBitmap(path);
        } catch (e) {
          console.warn("Application icon lookup failed", e);
          return null;
        }
      });
      iconCache.set(appId, cached);
    }
    return cached;
  }

  /** Applications: POST /beta/requestable-objects/search on the `apps` index. */
  static async listApplications(): Promise<AppItem[]> {
    try {
      const docs = await SailPointService.requestableSearch(
        ["apps"],
        "",
        APPS_MAX_PAGES,
      );
      const seen = new Set<string>();
      return docs
        .filter((d) => d?.id && !seen.has(d.id) && !!seen.add(d.id))
        .map((d) => ({
          id: d.id as string,
          name: d.displayName || d.name || "—",
          description: d.description || "",
          sourceId: d.source?.id ?? d.accountSource?.id,
          sourceName: d.source?.name ?? d.accountSource?.name,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch (e) {
      console.warn("requestable-objects/search (apps) failed, using legacy APIs", e);
      return SailPointService.listApplicationsLegacy();
    }
  }

  /**
   * Applications the user can request access to (experimental Apps API):
   *  - everyone: GET /source-apps/v1 ("available for access request");
   *  - ORG_ADMIN: also GET /source-apps/v1/all, keeping the apps that are enabled and
   *    open to access request (the "available" list can be empty for an admin).
   * Needs the `idn:app-roles:read` scope.
   */
  private static async listApplicationsLegacy(): Promise<AppItem[]> {
    const { apps } = await getApis();
    const toItem = (a: any): AppItem => ({
      id: a.id as string,
      name: a.name || "—",
      description: a.description || "",
      sourceId: a.accountSource?.id,
      sourceName: a.accountSource?.name,
    });

    const calls: Promise<AppItem[]>[] = [
      apps
        .listAvailableSourceAppsV1({
          limit: PAGE_SIZE,
          sorters: "name",
          xSailPointExperimental: "true",
        })
        .then((res) => (res.data || []).map(toItem)),
    ];
    if (isOrgAdmin()) {
      calls.push(
        apps
          .listAllSourceAppV1({
            limit: PAGE_SIZE,
            sorters: "name",
            xSailPointExperimental: "true",
          })
          .then((res) =>
            (res.data || [])
              .filter(
                (a: any) =>
                  a.enabled && a.provisionRequestEnabled && a.appCenterEnabled,
              )
              .map(toItem),
          ),
      );
    }

    const results = await Promise.allSettled(calls);
    if (results.every((r) => r.status === "rejected")) {
      throw (results[0] as PromiseRejectedResult).reason;
    }
    results.forEach((r) => {
      if (r.status === "rejected") {
        console.warn("Applications list unavailable", r.reason);
      }
    });

    const seen = new Set<string>();
    return results
      .flatMap((r) => (r.status === "fulfilled" ? r.value : []))
      .filter((app) => {
        if (!app.id || seen.has(app.id)) return false;
        seen.add(app.id);
        return true;
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Access profiles of an application. The source-apps API is ORG_ADMIN-only;
   * the request center reads them through the requestable-objects search
   * (`apps.id`), `regarding-identity-id` being the logged-in identity, which is
   * open to every user and returns only what he may request.
   */
  static async listAppAccessProfiles(
    appId: string,
    term = "",
  ): Promise<AppAccessProfile[]> {
    try {
      const docs = await SailPointService.requestableSearch(
        ["accessprofiles"],
        term,
        APPS_MAX_PAGES,
        {
          regardingIdentityId: currentUserId(),
          filters: { "apps.id": { type: "TERMS", terms: [appId] } },
        },
      );
      const seen = new Set<string>();
      return docs
        .filter(
          (d) =>
            d?.id &&
            d.requestable !== false &&
            d.enabled !== false &&
            !seen.has(d.id) &&
            !!seen.add(d.id),
        )
        .map((d) => ({
          id: d.id as string,
          name: d.name || "—",
          description: d.description || "",
          sourceName: d.source?.name,
          accessModelMetadata: flattenAccessModelMetadata(d.accessModelMetadata),
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch (e) {
      console.warn(
        "requestable-objects/search (app access profiles) failed, using the source-apps API",
        e,
      );
      const all = await SailPointService.listAppAccessProfilesLegacy(appId);
      const q = term.trim().toLowerCase();
      return q
        ? all.filter((p) =>
            `${p.name} ${p.description}`.toLowerCase().includes(q),
          )
        : all;
    }
  }

  private static async listAppAccessProfilesLegacy(
    appId: string,
  ): Promise<AppAccessProfile[]> {
    const { apps } = await getApis();
    const { data } = await apps.listAccessProfilesForSourceAppV1({
      id: appId,
      limit: PAGE_SIZE,
      xSailPointExperimental: "true",
    });
    return (data || [])
      .filter((p) => p.requestable !== false && !p.disabled)
      .map((p) => ({
        id: p.id as string,
        name: p.name || "—",
        description: p.description || "",
        sourceName: p.sourceName,
        // Not part of the documented schema: kept when the tenant returns it.
        accessModelMetadata: flattenAccessModelMetadata(
          (p as any).accessModelMetadata,
        ),
      }));
  }


  // ---------------------------------------------------------------------------
  // Requests
  // ---------------------------------------------------------------------------

  /**
   * POST /access-requests (asynchronous: a 202 only means "queued").
   * Returns the tracking info, including `existingRequests` for duplicates.
   */
  static async submitAccessRequests(
    identities: Identity[],
    cart: PendingRequest[],
  ) {
    const entitlementCount = cart.filter(
      (r) => r.item.type === AccessItemType.ENTITLEMENT,
    ).length;
    if (entitlementCount > MAX_ENTITLEMENTS_PER_REQUEST) {
      throw new Error(
        `At most ${MAX_ENTITLEMENTS_PER_REQUEST} entitlements can be requested at once.`,
      );
    }
    if (
      entitlementCount > 0 &&
      identities.length > MAX_IDENTITIES_WITH_ENTITLEMENTS
    ) {
      throw new Error(
        `Entitlements can be requested for at most ${MAX_IDENTITIES_WITH_ENTITLEMENTS} identities at once.`,
      );
    }

    // ISC splits the request into one per access and per person. This id,
    // shared by all of them, lets the tracking show them together again. It is
    // set on each item too: only item metadata is returned by
    // /access-request-status (request metadata only by /account-activities).
    const clientMetadata = {
      [BATCH_ID_KEY]: newBatchId(),
      [BATCH_SIZE_KEY]: String(cart.length),
    };

    const requestedItems = await Promise.all(cart.map(async (req) => {
      const item = req.item;
      const isRole = item.type === AccessItemType.ROLE;

      const baseItem: Record<string, any> = {
        id: item.id,
        type: item.type,
      };

      // Dimension choices for dynamic roles.
      // NOTE: `accessRequestContext` is not described by the current
      // POST /access-requests/v1 schema; validate it on your tenant.
      if (isRole && item.dimensional) {
        const contextAttributes: any[] = [];
        Object.entries(req.values).forEach(([key, val]) => {
          if (key.startsWith("dim_")) {
            contextAttributes.push({
              attribute: key.replace("dim_", ""),
              value: Array.isArray(val) ? val : [String(val)],
            });
          }
        });
        if (contextAttributes.length > 0) {
          baseItem.accessRequestContext = { contextAttributes };
        }
      }

      if (req.values.comment) {
        baseItem.comment = req.values.comment;
      }

      if (req.values.endDate) {
        const removeDate = new Date(req.values.endDate);
        if (removeDate.getTime() <= Date.now()) {
          throw new Error("The end date must be in the future.");
        }
        baseItem.removeDate = removeDate.toISOString();
      }

      if (pluginConfig.startDate && req.values.startDate) {
        const startDate = new Date(req.values.startDate);
        // A date in the past means "as soon as possible": do not send it.
        if (startDate.getTime() > Date.now()) {
          baseItem.startDate = startDate.toISOString();
        }
      }

      // Custom form attached to the object: the answers are submitted as a
      // form instance whose id is carried by the requested item.
      const formDefinitionId = item.requestConfig?.formDefinitionId;
      if (formDefinitionId) {
        // The instance was created when the form was opened; a new one is made
        // when it is missing or no longer accepts answers (expired).
        const answers = req.values.form || {};
        // Only an instance created for this very form can be reused.
        const existing: FormInstanceRef | undefined =
          req.values.formInstanceFor === formDefinitionId
            ? req.values.formInstance
            : undefined;
        try {
          if (!existing) throw new Error("no form instance");
          baseItem.formInstanceId = await SailPointService.submitFormInstance(
            existing,
            answers,
          );
        } catch (e) {
          if (existing) console.warn("Form instance not usable, creating a new one", e);
          const fresh = await SailPointService.createFormInstance(formDefinitionId);
          baseItem.formInstanceId = await SailPointService.submitFormInstance(
            fresh,
            answers,
          );
        }
      }

      baseItem.clientMetadata = clientMetadata;
      return baseItem;
    }));

    const { accessRequests } = await getApis();
    const { data } = await accessRequests.createAccessRequestV1({
      accessRequest: {
        requestedFor: identities.map((i) => i.id),
        requestType: "GRANT_ACCESS",
        requestedItems: requestedItems as any,
        clientMetadata,
      },
    });
    return data;
  }

  /** Own access requests (listing other users' requests needs ORG_ADMIN). */
  static async getAccessRequestStatus(
    f: RequestListFilters = { scope: "regarding" },
  ): Promise<any[]> {
    const { accessRequests } = await getApis();
    // requested-for / requested-by and regarding-identity are mutually exclusive.
    const filterParts: string[] = [];
    if (f.createdFrom) {
      filterParts.push(`created ge ${f.createdFrom}T00:00:00.000Z`);
    }
    if (f.createdTo) {
      filterParts.push(`created le ${f.createdTo}T23:59:59.999Z`);
    }
    const { data } = await accessRequests.listAccessRequestStatusV1({
      ...(f.scope === "requestedFor"
        ? { requestedFor: "me" }
        : f.scope === "requestedBy"
          ? { requestedBy: "me" }
          : { regardingIdentity: "me" }),
      ...(filterParts.length > 0 ? { filters: filterParts.join(" and ") } : {}),
      sorters: "-created",
      limit: PAGE_SIZE,
    });
    const list = data as any[];
    if (list.some((r) => !r.clientMetadata)) {
      await SailPointService.addRequestMetadata(list, f, filterParts);
    }
    return list;
  }

  /**
   * Requests sent with metadata at request level only (earlier versions of the
   * plugin) carry it in /account-activities, not in /access-request-status: it
   * is copied from there (activity `name` = access request id). Best effort.
   */
  private static async addRequestMetadata(
    list: any[],
    f: RequestListFilters,
    filterParts: string[],
  ) {
    try {
      const { data } = await requestJson<any[]>("GET", "/v2026/account-activities", {
        query: {
          ...(f.scope === "requestedFor"
            ? { "requested-for": "me" }
            : f.scope === "requestedBy"
              ? { "requested-by": "me" }
              : { "regarding-identity": "me" }),
          ...(filterParts.length > 0 ? { filters: filterParts.join(" and ") } : {}),
          sorters: "-created",
          limit: PAGE_SIZE,
        },
      });
      const byRequest = new Map<string, Record<string, string>>();
      (Array.isArray(data) ? data : []).forEach((a: any) => {
        if (a?.name && a.clientMetadata && Object.keys(a.clientMetadata).length) {
          byRequest.set(a.name, a.clientMetadata);
        }
      });
      list.forEach((r) => {
        if (!r.clientMetadata && byRequest.has(r.accessRequestId)) {
          r.clientMetadata = byRequest.get(r.accessRequestId);
        }
      });
    } catch (e) {
      console.warn("Request metadata not available from account activities", e);
    }
  }

  /**
   * Sends a reminder to an approver through the "Send Reminder" interactive
   * workflow, whose e-mail template lives in the workflow. Same sequence as the
   * ISC UI: launch the launcher (-> interactiveProcessId), wait for the FORM
   * block of the process, submit that form instance with the parameters of the
   * mail (recipient, comment, request details...), then read the COMPLETE block
   * to know whether the workflow succeeded. The caller needs the entitlement
   * that lets him launch it.
   */
  static async sendApprovalReminder(
    params: ReminderParams,
    onLaunched?: (processId: string) => void,
  ): Promise<string> {
    const { data: launched } = await postJson<{ interactiveProcessId?: string }>(
      `/beta/launchers/${encodeURIComponent(REMINDER_LAUNCHER_ID)}/launch`,
      {},
    );
    const processId = launched?.interactiveProcessId;
    if (!processId) throw new Error("The reminder could not be launched.");
    onLaunched?.(processId);

    const fail = (e: unknown, step: ReminderStep): never => {
      throw Object.assign(e instanceof Error ? e : new Error(String(e)), {
        processId,
        step,
      });
    };
    const blocksPath = `/beta/interactive-processes/${encodeURIComponent(processId)}/blocks`;
    const readBlocks = async (after?: string): Promise<any[]> => {
      const { data } = await requestJson<any>("GET", blocksPath, {
        query: after ? { filters: `created gt ${after}` } : {},
      });
      return Array.isArray(data?.items) ? data.items : [];
    };
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

    // 1. The workflow creates the form asynchronously: wait for its block.
    let formBlock: any;
    for (const delay of [0, 500, 1000, 1500, 2000, 3000, 4000]) {
      if (delay) await sleep(delay);
      try {
        formBlock = (await readBlocks()).find(
          (b) => b?.type === "FORM" && b?.config?.formInstanceId,
        );
      } catch (e) {
        // The process itself may not be readable yet right after the launch.
        if ((e as any)?.response?.status !== 404) return fail(e, "waitingForm");
      }
      if (formBlock) break;
    }
    if (!formBlock) {
      return fail(new Error("The workflow did not provide its form."), "waitingForm");
    }

    // 2. Submit the form: its fields are the parameters of the e-mail template.
    const apiBase = String((await window.sailpointConfig?.())?.baseurl ?? "");
    try {
      await requestJson(
        "PATCH",
        `/sp-forms/form-instances/${encodeURIComponent(formBlock.config.formInstanceId)}`,
        {
          body: [
            { op: "replace", path: "/state", value: "SUBMITTED" },
            {
              op: "replace",
              path: "/formData",
              value: reminderFormData(params, apiBase),
            },
          ],
        },
      );
    } catch (e) {
      return fail(e, "submittingForm");
    }

    // 3. Outcome of the workflow (COMPLETE block); no answer in time = sent.
    for (const delay of [500, 1000, 1500, 2000, 3000]) {
      await sleep(delay);
      try {
        const done = (await readBlocks(formBlock.created)).find(
          (b) => b?.type === "COMPLETE",
        );
        if (done) {
          const category = String(done.config?.category || "");
          if (category && category !== "SUCCESS") {
            return fail(
              new Error(`The workflow ended with ${category}.`),
              "workflow",
            );
          }
          break;
        }
      } catch {
        // Reading the outcome is best effort: the form was submitted.
        break;
      }
    }
    return processId;
  }

  // ---------------------------------------------------------------------------
  // Team follow-up ("Mon équipe" tracking page)
  // ---------------------------------------------------------------------------

  /**
   * The direct reports with their access (status, roles, access profiles,
   * entitlements with their end date). `force` bypasses the 2-minute cache.
   */
  static async getTeamForFollowUp(
    currentUser: CurrentUser | null,
    force = false,
  ): Promise<TeamFollowUp> {
    const me = currentUser?.id || currentUserId();
    if (force) SailPointService.teamCache = null;
    const team = await SailPointService.getTeamIdentities(me);
    if (team) {
      return {
        me,
        members: team.filter((i) => i.id !== me),
        hasAccessData: team.some((i) => !!i.access),
      };
    }
    const res = await SailPointService.searchIdentities("", true, currentUser);
    return {
      me,
      members: res.identities.filter((i) => i.id !== me),
      hasAccessData: res.identities.some((i) => !!i.access),
    };
  }

  private static teamAccessCache = new Map<
    string,
    { at: number; access: IdentityAccessItem[] }
  >();

  /**
   * Access (roles, access profiles, entitlements, with their end date) of the
   * team members, one `POST /beta/identities/search` per member
   * (`{ query: { query: "id:<id>" }, includeNested: true }`), a few at a time.
   * `onMember` receives each member as soon as it is read; a member the caller
   * may not read is simply not reported. Stops by itself when the API refuses.
   */
  static async loadTeamAccess(
    ids: string[],
    onMember: (id: string, access: IdentityAccessItem[]) => void,
    isCancelled: () => boolean = () => false,
    force = false,
  ): Promise<{ failed: number }> {
    const cache = SailPointService.teamAccessCache;
    if (force) ids.forEach((id) => cache.delete(id));
    const todo: string[] = [];
    ids.forEach((id) => {
      const hit = cache.get(id);
      if (hit && Date.now() - hit.at < 120_000) onMember(id, hit.access);
      else todo.push(id);
    });

    let next = 0;
    let failed = 0;
    let denied = false;
    const worker = async () => {
      while (next < todo.length && !denied && !isCancelled()) {
        const id = todo[next++];
        try {
          const { data } = await postJson<any[]>("/beta/identities/search", {
            query: { query: `id:${luceneTerm(id)}` },
            includeNested: true,
          });
          const doc = Array.isArray(data) ? data[0] : undefined;
          const access = doc ? mapIdentityDoc(doc).access : undefined;
          if (!access) {
            failed++;
            continue;
          }
          cache.set(id, { at: Date.now(), access });
          if (!isCancelled()) onMember(id, access);
        } catch (e) {
          failed++;
          const status = (e as any)?.response?.status;
          if (status === 401 || status === 403) denied = true;
          console.warn("identities/search: access of a team member unavailable", e);
        }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    return { failed: failed + (denied ? todo.length - next : 0) };
  }

  /** Minimal requestable item for an access already known on an identity. */
  private static accessToItem(access: IdentityAccessItem): AccessItem {
    return {
      id: access.id,
      name: access.displayName || access.name,
      description: access.description || "",
      type: access.type as unknown as AccessItemType,
      source: access.source?.name || "",
      metadataFields: [],
    };
  }

  /**
   * Requests the removal (REVOKE_ACCESS, comment mandatory) of accesses held by
   * a team member. One request per access: a revoke request concerns a single
   * identity and, for entitlements, a single entitlement. Access granted through
   * a role or a birthright rule cannot be revoked this way.
   */
  static async requestRevocations(
    member: Identity,
    accesses: IdentityAccessItem[],
    comment: string,
  ): Promise<{ access: IdentityAccessItem; ok: boolean; error?: string }[]> {
    const { accessRequests } = await getApis();
    const results: { access: IdentityAccessItem; ok: boolean; error?: string }[] = [];
    for (const access of accesses) {
      try {
        await accessRequests.createAccessRequestV1({
          accessRequest: {
            requestedFor: [member.id],
            requestType: "REVOKE_ACCESS",
            requestedItems: [{ id: access.id, type: access.type, comment }] as any,
          },
        });
        results.push({ access, ok: true });
      } catch (e) {
        results.push({ access, ok: false, error: describeApiError(e) });
      }
    }
    return results;
  }

  private static ticketCache = new Map<string, Promise<ItsmTicket[]>>();

  /**
   * ITSM / ServiceDesk tickets linked to an access request (found in the
   * `accountactivities` search index by `trackingNumber`).
   */
  static getRequestTickets(accessRequestId: string): Promise<ItsmTicket[]> {
    if (!accessRequestId) return Promise.resolve([]);
    const cache = SailPointService.ticketCache;
    let hit = cache.get(accessRequestId);
    if (!hit) {
      const launcherId = pluginConfig.ticketLookupLauncherId;
      hit = launcherId
        ? SailPointService.lookupTicketsViaWorkflow(launcherId, accessRequestId)
        : postJson<any[]>(
            "/v3/search",
            {
              query: { query: `trackingNumber:"${luceneTerm(accessRequestId)}"` },
              indices: ["accountactivities"],
              sort: ["-modified"],
            },
            { limit: 10 },
          )
            .then(({ data }) => {
              const seen = new Set<string>();
              const tickets: ItsmTicket[] = [];
              for (const act of Array.isArray(data) ? data : []) {
                for (const ar of act.accountRequests || []) {
                  const id = ar?.result?.ticketId;
                  if (!id || seen.has(id)) continue;
                  seen.add(id);
                  tickets.push({
                    ticketId: String(id),
                    status: ar?.result?.status || null,
                    targetName: ar?.provisioningTarget?.name || null,
                    sourceName: ar?.source?.name || null,
                  });
                }
              }
              return tickets;
            })
            .catch((e) => {
              console.warn("accountactivities search unavailable", e);
              return [];
            });
      cache.set(accessRequestId, hit);
    }
    return hit;
  }

  /**
   * Retrieves ITSM ticket info via an interactive workflow (same launcher ->
   * form -> blocks sequence as `sendApprovalReminder`). The workflow returns
   * `ticketId|status|targetName|sourceName` in an Interactive Message block.
   */
  private static async lookupTicketsViaWorkflow(
    launcherId: string,
    accessRequestId: string,
  ): Promise<ItsmTicket[]> {
    try {
      const { data: launched } = await postJson<{ interactiveProcessId?: string }>(
        `/beta/launchers/${encodeURIComponent(launcherId)}/launch`,
        {},
      );
      const processId = launched?.interactiveProcessId;
      if (!processId) return [];

      const blocksPath = `/beta/interactive-processes/${encodeURIComponent(processId)}/blocks`;
      const readBlocks = async (after?: string): Promise<any[]> => {
        const { data } = await requestJson<any>("GET", blocksPath, {
          query: after ? { filters: `created gt ${after}` } : {},
        });
        return Array.isArray(data?.items) ? data.items : [];
      };
      const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

      let formBlock: any;
      for (const delay of [0, 500, 1000, 1500, 2000, 3000]) {
        if (delay) await sleep(delay);
        try {
          formBlock = (await readBlocks()).find(
            (b) => b?.type === "FORM" && b?.config?.formInstanceId,
          );
        } catch (e) {
          if ((e as any)?.response?.status !== 404) return [];
        }
        if (formBlock) break;
      }
      if (!formBlock) return [];

      await requestJson(
        "PATCH",
        `/sp-forms/form-instances/${encodeURIComponent(formBlock.config.formInstanceId)}`,
        {
          body: [
            { op: "replace", path: "/state", value: "SUBMITTED" },
            {
              op: "replace",
              path: "/formData",
              value: { accessRequestId: luceneTerm(accessRequestId) },
            },
          ],
        },
      );

      let messageText = "";
      for (const delay of [500, 1000, 1500, 2000, 3000, 4000]) {
        await sleep(delay);
        const blocks = await readBlocks(formBlock.created);
        const msg = blocks.find(
          (b) =>
            (b?.type === "OUTPUT" || b?.type === "MESSAGE") &&
            typeof (b?.data?.message ?? b?.config?.message) === "string",
        );
        if (msg) {
          messageText = String(msg.data?.message ?? msg.config?.message);
          break;
        }
        const done = blocks.find((b) => b?.type === "COMPLETE");
        if (done) {
          const fallback = done?.data?.message ?? done?.config?.message;
          if (typeof fallback === "string") {
            messageText = fallback;
          }
          break;
        }
      }

      const plainText = messageText.replace(/<[^>]*>/g, "").trim();
      const clean = (v?: string) => {
        const s = (v ?? "").trim();
        if (!s || s === "null" || s === "<no value>" || s.startsWith("{{")) {
          return null;
        }
        return s;
      };
      const [rawId, rawStatus, rawTarget, rawSource] = plainText.split("|");
      const ticketId = clean(rawId);
      if (!ticketId) return [];
      return [
        {
          ticketId,
          status: clean(rawStatus),
          targetName: clean(rawTarget),
          sourceName: clean(rawSource),
        },
      ];
    } catch (e) {
      console.warn("Ticket lookup interactive workflow unavailable", e);
      return [];
    }
  }

  private static sodPolicyCache = new Map<string, Promise<SodPolicyInfo | null>>();

  /**
   * Severity, remediation advice and mitigating controls of a SoD policy
   * (`GET /v3/sod-policies/{id}`). `null` when the caller may not read it.
   */
  static getSodPolicy(id: string): Promise<SodPolicyInfo | null> {
    const cache = SailPointService.sodPolicyCache;
    let hit = cache.get(id);
    if (!hit) {
      hit = requestJson<any>("GET", `/v3/sod-policies/${encodeURIComponent(id)}`)
        .then(({ data }) =>
          data && typeof data === "object"
            ? {
                id,
                name: data.name,
                description: data.description || null,
                level: data.level || null,
                correctionAdvice: data.correctionAdvice || null,
                compensatingControls: data.compensatingControls || null,
              }
            : null,
        )
        .catch((e) => {
          console.warn("sod-policies: policy unavailable", e);
          return null;
        });
      cache.set(id, hit);
    }
    return hit;
  }

  private static revocableCache = new Map<string, Promise<boolean | null>>();

  /**
   * Whether an access can be removed through a REVOKE_ACCESS request: its
   * `revocable` flag (entitlement, access profile or role). `null` when the
   * flag is unset or unreadable.
   */
  static isAccessRevocable(type: string, id: string): Promise<boolean | null> {
    const path =
      type === "ENTITLEMENT"
        ? `/beta/entitlements/${id}`
        : type === "ACCESS_PROFILE"
          ? `/v3/access-profiles/${id}`
          : type === "ROLE"
            ? `/v3/roles/${id}`
            : null;
    if (!path) return Promise.resolve(null);
    const cache = SailPointService.revocableCache;
    let hit = cache.get(`${type}:${id}`);
    if (!hit) {
      hit = requestJson<any>("GET", path)
        .then(({ data }) =>
          typeof data?.revocable === "boolean" ? data.revocable : null,
        )
        .catch((e) => {
          console.warn("revocable flag unavailable", e);
          return null;
        });
      cache.set(`${type}:${id}`, hit);
    }
    return hit;
  }

  /** Requests accesses the team member does not hold yet (one request per access). */
  static async requestGrants(
    member: Identity,
    accesses: IdentityAccessItem[],
    comment: string,
  ): Promise<{ access: IdentityAccessItem; ok: boolean; error?: string }[]> {
    const results: { access: IdentityAccessItem; ok: boolean; error?: string }[] = [];
    for (const access of accesses) {
      try {
        await SailPointService.submitAccessRequests(
          [member],
          [{ item: SailPointService.accessToItem(access), values: { comment } }],
        );
        results.push({ access, ok: true });
      } catch (e) {
        results.push({ access, ok: false, error: describeApiError(e) });
      }
    }
    return results;
  }

  /**
   * Extension of accesses: a GRANT_ACCESS request carrying a new `removeDate`
   * alters the sunset date of an assignment the identity already holds. One
   * request per member (chunks of 25 items), so a refusal only concerns him.
   */
  static async requestExtensions(
    entries: { member: Identity; access: IdentityAccessItem; endDate: string }[],
    comment: string,
  ): Promise<
    { member: Identity; count: number; ok: boolean; duplicates: number; error?: string }[]
  > {
    const byMember = new Map<string, typeof entries>();
    entries.forEach((e) => {
      const list = byMember.get(e.member.id) ?? [];
      list.push(e);
      byMember.set(e.member.id, list);
    });
    const results: Awaited<ReturnType<typeof SailPointService.requestExtensions>> = [];
    for (const list of byMember.values()) {
      const member = list[0].member;
      let duplicates = 0;
      let error: string | undefined;
      for (let i = 0; i < list.length && !error; i += MAX_ENTITLEMENTS_PER_REQUEST) {
        const chunk = list.slice(i, i + MAX_ENTITLEMENTS_PER_REQUEST);
        try {
          const res = await SailPointService.submitAccessRequests(
            [member],
            chunk.map(({ access, endDate }) => ({
              item: SailPointService.accessToItem(access),
              values: { comment, endDate },
            })),
          );
          duplicates += res?.existingRequests?.length ?? 0;
        } catch (e) {
          error = describeApiError(e);
        }
      }
      results.push({ member, count: list.length, ok: !error, duplicates, error });
    }
    return results;
  }

  /**
   * Requests concerning the team that are still in progress:
   *  - approvals waiting for the current user (`owner-id=me`, allowed for every user);
   *  - requests made by the current user (`requested-by=me`, `EXECUTING`).
   * Requests made by other people and waiting for someone else cannot be
   * listed without ORG_ADMIN. Each source fails independently.
   */
  static async listTeamPending(teamIds: string[]): Promise<TeamPendingResult> {
    const team = new Set(teamIds);
    const { accessRequests, approvals } = await getApis();
    const [approvalsRes, requestsRes] = await Promise.allSettled([
      approvals.listPendingApprovalsV1({
        ownerId: "me",
        sorters: "-created",
        limit: PAGE_SIZE,
      }),
      accessRequests.listAccessRequestStatusV1({
        requestedBy: "me",
        requestState: "EXECUTING",
        sorters: "-created",
        limit: PAGE_SIZE,
      }),
    ]);

    const items: TeamPendingItem[] = [];
    const seen = new Set<string>();

    if (approvalsRes.status === "fulfilled") {
      for (const a of (approvalsRes.value.data as any[]) || []) {
        const target = a?.requestedFor;
        if (!target?.id || !team.has(target.id)) continue;
        const key = `${a.accessRequestId}:${a.requestedObject?.id ?? a.id}`;
        seen.add(key);
        items.push({
          key: `approval:${a.id}`,
          accessRequestId: a.accessRequestId,
          name: a.requestedObject?.name || a.name || "",
          type: String(a.requestedObject?.type || ""),
          requestType: a.requestType,
          requestedFor: { id: target.id, name: target.name },
          requester: a.requester?.name,
          created: a.requestCreated || a.created,
          kind: "approval",
          sodViolations:
            a.sodViolationContext?.violationCheckResult?.violatedPolicies
              ?.length || 0,
          privileged: !!a.privileged && a.privileged !== "NONE",
          startDate: a.startDate,
          removeDate: a.removeDate,
        });
      }
    } else {
      console.warn("Pending approvals unavailable", approvalsRes.reason);
    }

    if (requestsRes.status === "fulfilled") {
      for (const r of (requestsRes.value.data as any[]) || []) {
        const target = r?.requestedFor;
        if (!target?.id || !team.has(target.id)) continue;
        const key = `${r.accessRequestId}:${r.id}`;
        // An approval already shown (waiting for the user) wins.
        if (seen.has(key)) continue;
        const waiting = (r.approvalDetails || []).find(
          (d: any) => d?.status === "PENDING",
        );
        items.push({
          key: `request:${r.accessRequestId}`,
          accessRequestId: r.accessRequestId,
          name: r.name,
          type: String(r.type || ""),
          requestType: r.requestType,
          requestedFor: { id: target.id, name: target.name },
          requester: r.requester?.name,
          created: r.created,
          kind: "request",
          waitingFor:
            waiting?.currentOwner?.name ||
            waiting?.currentOwners?.[0]?.name ||
            undefined,
          startDate: r.startDate,
          removeDate: r.removeDate,
          cancelable: !!r.cancelable,
          request: r as AccessRequestStatus,
        });
      }
    } else {
      console.warn("Own requests unavailable", requestsRes.reason);
    }

    items.sort(
      (a, b) => new Date(b.created).getTime() - new Date(a.created).getTime(),
    );
    return {
      items,
      approvalsFailed: approvalsRes.status === "rejected",
      requestsFailed: requestsRes.status === "rejected",
    };
  }

  /**
   * Cancels a pending access request (POST /access-requests/cancel): allowed to
   * ORG_ADMIN and to the user who submitted it, until the end of the approval
   * step. The API wants the account activity id (identityRequestId) while the
   * status API exposes the access request id: the activity id is read first and
   * the other id is the fallback when the API refuses the first one.
   */
  static async cancelAccessRequest(
    accessRequestId: string,
    comment: string,
  ): Promise<void> {
    const { accessRequests } = await getApis();
    const candidates: string[] = [];
    try {
      const { data } = await requestJson<any>(
        "GET",
        `/v3/account-activities/${encodeURIComponent(accessRequestId)}`,
      );
      if (data?.id) candidates.push(String(data.id));
    } catch (e) {
      console.warn("Account activity of the request not readable", e);
    }
    if (!candidates.includes(accessRequestId)) candidates.push(accessRequestId);

    let lastError: unknown;
    for (const accountActivityId of candidates) {
      try {
        await accessRequests.cancelAccessRequestV1({
          cancelAccessRequest: { accountActivityId, comment },
        });
        return;
      } catch (e) {
        lastError = e;
        const status = (e as any)?.response?.status;
        // Only an unknown / invalid id is worth another try with the other id.
        if (status !== 400 && status !== 404) break;
      }
    }
    throw lastError;
  }

  /** Re-reads a single access request (up-to-date state, phases, approvals). */
  static async getAccessRequestStatusById(
    accessRequestId: string,
  ): Promise<any | undefined> {
    const { accessRequests } = await getApis();
    const { data } = await accessRequests.listAccessRequestStatusV1({
      regardingIdentity: "me",
      filters: `accessRequestId eq "${filterValue(accessRequestId)}"`,
      limit: 1,
    });
    return (data as any[])[0];
  }

  /**
   * Pending approval details. ORG_ADMIN sees any approval; other users only
   * approvals they own (`owner-id=me`), otherwise `undefined` is returned and
   * the UI relies on the approval info already present in the request status.
   */
  static async getPendingApprovalDetails(approvalId: string): Promise<any> {
    const { approvals } = await getApis();
    const { data } = await approvals.listPendingApprovalsV1({
      ownerId: isOrgAdmin() ? undefined : "me",
      filters: `id eq "${filterValue(approvalId)}"`,
      limit: 1,
    });
    return (data as any[])[0];
  }
}
