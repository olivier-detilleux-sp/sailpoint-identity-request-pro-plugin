import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeftRight,
  Check,
  Loader2,
  ShieldAlert,
  TriangleAlert,
  Undo2,
  X,
} from "lucide-react";
import { SailPointService } from "./services/sailpointService.ts";
import { describeApiError } from "./plugin/apiClient.ts";
import { useTranslation } from "./i18n.ts";
import type {
  AccessRequestStatus,
  Identity,
  IdentityAccessItem,
  SodCriterion,
  SodPolicyInfo,
} from "./types.ts";
import { useEscapeClose } from "./useEscapeClose.ts";

/** A separation-of-duties conflict: what the identity holds vs what is requested. */
export interface SodConflict {
  policyId: string;
  policy: string;
  left: SodCriterion[];
  right: SodCriterion[];
}

export interface SodInfo {
  policies: string[];
  conflicts: SodConflict[];
}

/** The SoD violation(s) detected for a request, or null when there is none. */
export const sodViolationOf = (req: AccessRequestStatus): SodInfo | null => {
  const result = req.sodViolationContext?.violationCheckResult;
  if (!result) return null;
  const policies = Array.from(
    new Set(
      (result.violatedPolicies || [])
        .map((p) => p?.name || "")
        .filter(Boolean),
    ),
  );
  const conflicts: SodConflict[] = (result.violationContexts || []).map((c) => ({
    policyId: c.policy?.id || "",
    policy: c.policy?.name || "",
    left: c.conflictingAccessCriteria?.leftCriteria?.criteriaList || [],
    right: c.conflictingAccessCriteria?.rightCriteria?.criteriaList || [],
  }));
  const named = conflicts.filter((c) => c.policy);
  conflicts.forEach((c) => {
    if (c.policy && !policies.includes(c.policy)) policies.push(c.policy);
  });
  if (policies.length === 0 && conflicts.length === 0) return null;
  return { policies, conflicts: named.length > 0 ? named : conflicts };
};

export const hasSodViolation = (req: AccessRequestStatus) =>
  !!sodViolationOf(req);

/**
 * Revocation of the conflicting access from the banner: parked for now (the
 * `revocable` flag read from the entitlement did not match what was expected).
 */
const SOD_REVOKE_ENABLED = false;

const LEVEL_STYLES: Record<string, string> = {
  CRITICAL: "bg-red-100 text-red-800 border-red-300",
  HIGH: "bg-orange-100 text-orange-800 border-orange-300",
  MEDIUM: "bg-amber-100 text-amber-800 border-amber-300",
  LOW: "bg-blue-100 text-blue-800 border-blue-300",
};

/** Severity of the policy (HIGH when the policy does not define one). */
const LevelBadge = ({ policy }: { policy: SodPolicyInfo }) => {
  const t = useTranslation();
  const level = (policy.level || "HIGH").toUpperCase();
  return (
    <span
      className={`inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full border whitespace-nowrap ${
        LEVEL_STYLES[level] || LEVEL_STYLES.HIGH
      }`}
    >
      {t("historyView.sodLevelLabel")} : {t(`historyView.sodLevel.${level}`)}
      {!policy.level && ` ${t("historyView.sodLevelDefault")}`}
    </span>
  );
};

/** Removal request (comment mandatory) of the access already held. */
const SodRevokeDialog = ({
  identity,
  access,
  onClose,
}: {
  identity: { id: string; name: string };
  access: SodCriterion;
  onClose: () => void;
}) => {
  const t = useTranslation();
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; error?: string } | null>(
    null,
  );
  useEscapeClose(true, () => {
    if (!sending) onClose();
  });

  const send = async () => {
    setSending(true);
    try {
      const [res] = await SailPointService.requestRevocations(
        { id: identity.id, displayName: identity.name } as unknown as Identity,
        [
          {
            id: access.id,
            type: access.type,
            displayName: access.name,
            name: access.name,
          } as unknown as IdentityAccessItem,
        ],
        comment.trim(),
      );
      setResult({ ok: res.ok, error: res.error });
    } catch (e) {
      setResult({ ok: false, error: describeApiError(e) });
    } finally {
      setSending(false);
    }
  };

  const canSend = !sending && !result?.ok && !!comment.trim();
  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-slate-950/40 backdrop-blur-sm"
        onClick={sending ? undefined : onClose}
      />
      <div className="hz-card relative w-[520px] max-w-full bg-white shadow-2xl flex flex-col">
        <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h3 className="text-lg font-semibold text-slate-900">
              {t("historyView.sodRevokeTitle")}
            </h3>
            <p className="text-sm text-slate-500 mt-1">
              {t("historyView.sodRevokeIntro")}
            </p>
          </div>
          <button
            onClick={onClose}
            disabled={sending}
            className="p-2 hover:bg-slate-100 rounded-full text-slate-400 hover:text-slate-600 cursor-pointer"
          >
            <X size={20} />
          </button>
        </div>
        <div className="px-6 py-5 space-y-4">
          <div className="rounded-lg border border-slate-200 px-3 py-2 text-sm">
            <p className="font-semibold text-slate-800 break-words">
              {access.name || access.id}
            </p>
            <p className="text-xs text-slate-500 mt-0.5">{identity.name}</p>
          </div>
          {result && (
            <p
              className={`text-sm flex items-start gap-2 ${
                result.ok ? "text-emerald-700" : "text-red-600"
              }`}
            >
              {result.ok ? (
                <Check size={16} className="mt-0.5 shrink-0" />
              ) : (
                <TriangleAlert size={16} className="mt-0.5 shrink-0" />
              )}
              <span className="break-words">
                {result.ok
                  ? t("teamTracking.actionSent")
                  : `${t("teamTracking.resultFail")} ${result.error ?? ""}`}
              </span>
            </p>
          )}
          {!result?.ok && (
            <label className="block text-sm font-semibold text-slate-800">
              {t("teamTracking.extendComment")} *
              <textarea
                rows={3}
                value={comment}
                disabled={sending}
                onChange={(e) => setComment(e.target.value)}
                className="form-field w-full mt-2 py-2 px-3 text-sm font-normal text-slate-900 resize-none"
              />
            </label>
          )}
        </div>
        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex justify-end gap-3">
          <button onClick={onClose} disabled={sending} className="btn-secondary">
            {t(result?.ok ? "teamTracking.close" : "teamTracking.cancel")}
          </button>
          {!result?.ok && (
            <button
              onClick={send}
              disabled={!canSend}
              className="btn-primary disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {sending && <Loader2 size={16} className="animate-spin" />}
              {t(sending ? "teamTracking.sending" : "teamTracking.revokeAction")}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
};

/** The accesses of one side of a conflict, tagged "already held" / "requested". */
const SodSide = ({
  items,
  held,
  revocable,
  onRevoke,
}: {
  items: SodCriterion[];
  held: boolean;
  /** Revocable flag per access id (held side only). */
  revocable?: Record<string, boolean | null>;
  onRevoke?: (access: SodCriterion) => void;
}) => {
  const t = useTranslation();
  return (
    <div className="min-w-0">
      <div
        className={`text-[11px] font-semibold uppercase tracking-wide mb-2 ${
          held ? "text-slate-500" : "text-amber-700"
        }`}
      >
        {t(held ? "historyView.sodHeld" : "historyView.sodRequested")}
      </div>
      <ul className="space-y-2">
        {items.map((c, i) => {
          const flag = c.id ? revocable?.[c.id] : undefined;
          return (
            <li
              key={`${c.id || c.name}-${i}`}
              className={`rounded-lg border px-3 py-2 ${
                held
                  ? "bg-slate-50 border-slate-200"
                  : "bg-amber-100/60 border-amber-300"
              }`}
            >
              <span className="block text-sm font-semibold text-slate-900 break-words">
                {c.name || c.id}
              </span>
              {c.type && (
                <span className="block text-[11px] text-slate-500 mt-0.5">
                  {String(c.type).replace(/_/g, " ").toLowerCase()}
                </span>
              )}
              {held && onRevoke && flag !== undefined && (
                <div className="mt-2">
                  {flag === true ? (
                    <button
                      onClick={() => onRevoke(c)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 text-xs font-semibold cursor-pointer transition-colors"
                    >
                      <Undo2 size={13} />
                      {t("historyView.sodRevokeAction")}
                    </button>
                  ) : (
                    <span className="text-[11px] text-slate-500">
                      {t("historyView.sodNotRevocable")}
                    </span>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
};

/** Free text of the policy (advice, controls), keeping its line breaks. */
const AdviceBlock = ({ title, text }: { title: string; text: string }) => (
  <div className="rounded-lg border border-amber-200 bg-white px-3 py-2">
    <div className="text-xs font-semibold uppercase tracking-wide text-amber-700">
      {title}
    </div>
    <p className="mt-1 text-sm text-slate-800 whitespace-pre-wrap break-words">
      {text}
    </p>
  </div>
);

/** Prominent banner (top of the details panel): violated policies and conflicting accesses. */
export const SodViolationBanner = ({
  sod,
  identity,
}: {
  sod: SodInfo;
  identity: { id: string; name: string };
}) => {
  const t = useTranslation();
  const detailed = sod.conflicts.filter(
    (c) => c.left.length > 0 || c.right.length > 0,
  );
  const [policies, setPolicies] = useState<Record<string, SodPolicyInfo | null>>(
    {},
  );
  const [revocable, setRevocable] = useState<Record<string, boolean | null>>({});
  const [revoking, setRevoking] = useState<SodCriterion | null>(null);

  const policyKey = sod.conflicts.map((c) => c.policyId).join("|");
  const heldKey = sod.conflicts
    .flatMap((c) => c.left.filter((a) => a.existing))
    .map((a) => `${a.type}:${a.id}`)
    .join("|");

  useEffect(() => {
    let cancelled = false;
    const ids = Array.from(
      new Set(sod.conflicts.map((c) => c.policyId).filter(Boolean)),
    );
    ids.forEach((id) => {
      SailPointService.getSodPolicy(id).then((p) => {
        if (!cancelled) setPolicies((prev) => ({ ...prev, [id]: p }));
      });
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [policyKey]);

  useEffect(() => {
    if (!SOD_REVOKE_ENABLED) return;
    let cancelled = false;
    const held = new Map<string, SodCriterion>();
    sod.conflicts.forEach((c) =>
      c.left.forEach((a) => {
        if (a.existing && a.id && a.type) held.set(`${a.type}:${a.id}`, a);
      }),
    );
    held.forEach((a) => {
      SailPointService.isAccessRevocable(a.type!, a.id!).then((flag) => {
        if (!cancelled) setRevocable((prev) => ({ ...prev, [a.id!]: flag }));
      });
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [heldKey]);

  return (
    <div className="rounded-xl border-2 border-amber-300 bg-amber-50 overflow-hidden">
      <div className="flex items-center gap-3 px-4 py-3 bg-amber-100 border-b border-amber-300">
        <ShieldAlert size={22} className="text-amber-700 shrink-0" />
        <div className="min-w-0">
          <div className="text-sm font-bold text-amber-900">
            {t("historyView.sodBannerTitle")}
          </div>
          <div className="text-xs text-amber-800">
            {t("historyView.sodBannerHint")}
          </div>
        </div>
      </div>
      <div className="p-4 space-y-4">
        {detailed.length === 0 &&
          sod.policies.map((p) => (
            <div key={p} className="text-sm font-semibold text-amber-900">
              {t("historyView.sodPolicy")} : {p}
            </div>
          ))}
        {detailed.map((c, i) => {
          const info = c.policyId ? policies[c.policyId] : null;
          return (
            <div
              key={`${c.policy}-${i}`}
              className="rounded-lg border border-amber-200 bg-white p-3 space-y-3"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="text-sm font-semibold text-amber-900 flex items-start gap-2 min-w-0">
                  <TriangleAlert size={16} className="mt-0.5 shrink-0" />
                  <span className="break-words">
                    {t("historyView.sodPolicy")} : {c.policy}
                  </span>
                </div>
                {info && <LevelBadge policy={info} />}
              </div>
              {info?.description && (
                <p className="text-xs text-slate-600 break-words">
                  {info.description}
                </p>
              )}
              <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3">
                <SodSide
                  items={c.left}
                  held
                  revocable={revocable}
                  onRevoke={SOD_REVOKE_ENABLED ? setRevoking : undefined}
                />
                <ArrowLeftRight size={20} className="text-amber-600 shrink-0" />
                <SodSide items={c.right} held={false} />
              </div>
              {info?.correctionAdvice && (
                <AdviceBlock
                  title={t("historyView.sodRemediation")}
                  text={info.correctionAdvice}
                />
              )}
              {info?.compensatingControls && (
                <AdviceBlock
                  title={t("historyView.sodMitigation")}
                  text={info.compensatingControls}
                />
              )}
            </div>
          );
        })}
      </div>
      {revoking && (
        <SodRevokeDialog
          identity={identity}
          access={revoking}
          onClose={() => setRevoking(null)}
        />
      )}
    </div>
  );
};
