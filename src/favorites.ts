import type { AccessRequestStatus } from "./types.ts";
import { getPreference, setPreference } from "./plugin/preferences.ts";

/**
 * Favorite requests of the tracking page, kept in the browser (per user).
 * A favorite stores a light snapshot of what is needed to send the request again
 * (access, dates, form answers, dimensions), so it stays available even when the
 * original request is no longer in the list.
 */
export interface Favorite {
  /** `req:<accessRequestId>` for a single request, `batch:<id>` for a global request. */
  key: string;
  kind: "single" | "batch";
  /** Name chosen by the user (optional). */
  name?: string;
  saved: string;
  requests: AccessRequestStatus[];
}

const storageKey = (userId?: string | null) =>
  `favorites:${userId || "anonymous"}`;

export const singleFavoriteKey = (accessRequestId: string) =>
  `req:${accessRequestId}`;
export const batchFavoriteKey = (batchId: string) => `batch:${batchId}`;

export const loadFavorites = (userId?: string | null): Favorite[] => {
  try {
    const raw = getPreference(storageKey(userId));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter(
          (f) => f && typeof f.key === "string" && Array.isArray(f.requests),
        )
      : [];
  } catch {
    return [];
  }
};

export const saveFavorites = (
  userId: string | null | undefined,
  favorites: Favorite[],
) => setPreference(storageKey(userId), JSON.stringify(favorites));

/** Keeps only what is needed to replay a request. */
export const slimRequest = (r: AccessRequestStatus): AccessRequestStatus => ({
  accessRequestId: r.accessRequestId,
  name: r.name,
  type: r.type,
  id: r.id,
  state: r.state,
  created: r.created,
  modified: r.modified,
  requester: r.requester,
  requestedFor: r.requestedFor,
  requestType: r.requestType,
  description: r.description ?? null,
  startDate: r.startDate ?? null,
  removeDate: r.removeDate ?? null,
  accessRequestContext: r.accessRequestContext
    ? {
        contextAttributes: (r.accessRequestContext.contextAttributes || []).map(
          (a) => ({ attribute: a.attribute, value: a.value }),
        ),
      }
    : undefined,
  form: r.form
    ? {
        formDefinitionId: r.form.formDefinitionId ?? null,
        formData: r.form.formData ?? null,
        formElements: r.form.formElements ?? null,
      }
    : null,
  requesterComment: r.requesterComment?.comment
    ? { comment: r.requesterComment.comment }
    : null,
  accessRequestPhases: [],
  approvalDetails: [],
  manualWorkItemDetails: null,
  cancelledRequestDetails: null,
  errorMessages: null,
});
