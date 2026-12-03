import { useState } from "react";
import { createPortal } from "react-dom";
import { Ban, Check, Loader2, Send, X } from "lucide-react";
import { SailPointService } from "./services/sailpointService.ts";
import { describeApiError } from "./plugin/apiClient.ts";
import { usePlugin } from "./plugin/PluginProvider.tsx";
import { useTranslation } from "./i18n.ts";
import { AccessItemType, type AccessRequestStatus } from "./types.ts";
import { useEscapeClose } from "./useEscapeClose.ts";

/** Last reminder sent per request + approver (this session only). */
const reminderSentAt = new Map<string, number>();

export interface ReminderApprover {
  id: string;
  name: string;
}

/** Individual approvers currently expected to decide (groups cannot be e-mailed). */
export const pendingApprovers = (req: AccessRequestStatus): ReminderApprover[] => {
  if (req.state !== "EXECUTING") return [];
  const found = new Map<string, ReminderApprover>();
  (req.approvalDetails || []).forEach((appr) => {
    if (appr.status !== "PENDING") return;
    const owners = [
      ...(((appr.currentOwners as any[]) || []) as any[]),
      appr.currentOwner,
    ];
    owners.forEach((o: any) => {
      if (o?.id && (o.type || "IDENTITY") === "IDENTITY") {
        found.set(o.id, { id: o.id, name: o.name || o.id });
      }
    });
  });
  return [...found.values()];
};

/** Can the current user cancel this request (still before the end of approval)? */
export const canCancelRequest = (
  req: AccessRequestStatus,
  userId: string | undefined,
  isAdmin: boolean,
): boolean =>
  !!req.cancelable &&
  req.state === "EXECUTING" &&
  (isAdmin || (!!userId && req.requester?.id === userId));

export interface ReminderTarget {
  request: AccessRequestStatus;
  approvers: ReminderApprover[];
}

type SendResult = {
  ok: boolean;
  error?: string;
  processId?: string;
  step?: string;
};

/**
 * Confirmation dialog: sends a reminder to the approvers who still have to
 * decide, for one request or for several (one e-mail per request + approver).
 */
export const ReminderDialog = ({
  targets,
  onClose,
}: {
  targets: ReminderTarget[];
  onClose: () => void;
}) => {
  const t = useTranslation();
  useEscapeClose(true, () => {
    if (!sending) onClose();
  });
  const keyOf = (r: AccessRequestStatus, approverId: string) =>
    `${r.accessRequestId}:${approverId}`;
  const [selected, setSelected] = useState<string[]>(
    targets.flatMap((tg) => tg.approvers.map((a) => keyOf(tg.request, a.id))),
  );
  const [sending, setSending] = useState(false);
  const [results, setResults] = useState<Record<string, SendResult>>({});
  const [, force] = useState(0);
  const [comment, setComment] = useState("");
  const { user } = usePlugin();
  const many = targets.length > 1;
  const typeTextOf = (request: AccessRequestStatus) =>
    request.type === AccessItemType.ROLE
      ? t("app.typeRole")
      : request.type === AccessItemType.ENTITLEMENT
        ? t("app.typeEntitlement")
        : t("app.typeAccessProfile");

  const send = async () => {
    setSending(true);
    const next: Record<string, SendResult> = {};
    for (const tg of targets) {
      const { request } = tg;
      for (const a of tg.approvers.filter((x) =>
        selected.includes(keyOf(request, x.id)),
      )) {
        const key = keyOf(request, a.id);
        try {
          const processId = await SailPointService.sendApprovalReminder(
            {
              recipientId: a.id,
              approverName: a.name,
              senderName: user?.displayName || user?.name || "",
              comment,
              requestedFor: request.requestedFor?.name || "",
              requester: request.requester?.name || "",
              accessName: request.name,
              accessType: typeTextOf(request),
              submitted: new Date(request.created).toLocaleDateString(),
              requestId: request.accessRequestId,
            },
            (id) => {
              // Shown as soon as the launcher answers, even if the next call fails.
              next[key] = { ok: false, processId: id, step: "waitingForm" };
              setResults({ ...next });
            },
          );
          reminderSentAt.set(key, Date.now());
          next[key] = { ok: true, processId };
        } catch (e) {
          next[key] = {
            ok: false,
            error: describeApiError(e),
            processId: (e as any)?.processId ?? next[key]?.processId,
            step:
              (e as any)?.step ??
              (next[key]?.processId ? "waitingForm" : "launching"),
          };
        }
        setResults({ ...next });
      }
    }
    setSending(false);
    force((n) => n + 1);
    // Everything went through: briefly show the confirmation, then close.
    // On any failure the dialog stays open so the error can be read.
    if (Object.values(next).every((r) => r.ok)) {
      setTimeout(onClose, 1200);
    }
  };

  const done = Object.keys(results).length > 0 && !sending;
  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-slate-950/40 backdrop-blur-sm"
        onClick={sending ? undefined : onClose}
      />
      <div className="hz-card relative w-[520px] max-w-full max-h-[90vh] bg-white shadow-2xl flex flex-col">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-base font-semibold text-slate-900">
            {t("reminder.title")}
          </h3>
          <button
            onClick={onClose}
            disabled={sending}
            className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>
        <div className="px-6 py-5 space-y-4 overflow-y-auto">
          <p className="text-sm text-slate-600">
            {many
              ? t("reminder.introMany", targets.length)
              : t("reminder.intro", targets[0]?.request.name)}
          </p>
          <div className="space-y-4">
            {targets.map(({ request, approvers }) => (
              <div key={request.accessRequestId}>
                {many && (
                  <p className="text-xs font-semibold text-slate-800 mb-1.5">
                    {request.name}
                    <span className="font-normal text-slate-500">
                      {" · "}
                      {request.requestedFor?.name}
                    </span>
                  </p>
                )}
                <ul className="space-y-2">
                  {approvers.map((a) => {
                    const key = keyOf(request, a.id);
                    const res = results[key];
                    const last = reminderSentAt.get(key);
                    return (
                      <li key={key} className="text-sm">
                        <label className="flex items-center gap-3 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={selected.includes(key)}
                            disabled={sending}
                            onChange={(e) =>
                              setSelected((cur) =>
                                e.target.checked
                                  ? [...cur, key]
                                  : cur.filter((k) => k !== key),
                              )
                            }
                          />
                          <span className="font-semibold text-slate-800">
                            {a.name}
                          </span>
                          {res?.ok && (
                            <span className="text-emerald-600 text-xs font-semibold flex items-center gap-1">
                              <Check size={14} /> {t("reminder.sent")}
                            </span>
                          )}
                        </label>
                        {!res && last && (
                          <p className="text-xs text-amber-700 ml-7">
                            {t(
                              "reminder.lastSent",
                              new Date(last).toLocaleTimeString(),
                            )}
                          </p>
                        )}
                        {res && !res.ok && res.error && (
                          <p className="text-xs text-red-600 ml-7 break-words">
                            {t("reminder.failed")} {res.error}
                            {res.step &&
                              ` (${t(
                                res.step === "launching"
                                  ? "reminder.stepLaunch"
                                  : res.step === "submittingForm"
                                    ? "reminder.stepConfigure"
                                    : res.step === "workflow"
                                      ? "reminder.stepWorkflow"
                                      : "reminder.stepWaitingForm",
                              )})`}
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
          <label className="block text-sm font-semibold text-slate-800">
            {t("reminder.commentLabel")}
            <textarea
              rows={3}
              value={comment}
              disabled={sending || done}
              onChange={(e) => setComment(e.target.value)}
              placeholder={t("reminder.commentPlaceholder")}
              className="form-field w-full mt-2 py-2 px-3 text-sm font-normal text-slate-900 resize-none"
            />
          </label>
        </div>
        <div className="px-6 py-4 border-t border-slate-200 flex justify-end gap-3">
          <button onClick={onClose} disabled={sending} className="btn-secondary">
            {t(done ? "reRequest.close" : "reRequest.cancel")}
          </button>
          {!done && (
            <button
              onClick={send}
              disabled={sending || selected.length === 0}
              className="btn-primary"
            >
              {sending ? (
                <Loader2 size={16} className="animate-spin" />
              ) : (
                <Send size={16} />
              )}
              {t(sending ? "reminder.sending" : "reminder.send")}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
};

export interface CancelTarget {
  accessRequestId: string;
  name: string;
  requestedFor?: string;
}

/** Confirmation dialog: cancels pending access requests (a comment is mandatory). */
export const CancelRequestsDialog = ({
  targets,
  onClose,
  onDone,
}: {
  targets: CancelTarget[];
  onClose: () => void;
  /** Ids of the requests that were cancelled (called once, when the run ends). */
  onDone: (cancelledIds: string[]) => void;
}) => {
  const t = useTranslation();
  useEscapeClose(true, () => {
    if (!running) onClose();
  });
  const [comment, setComment] = useState("");
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<
    Record<string, { ok: boolean; error?: string }>
  >({});
  const many = targets.length > 1;
  const finished =
    Object.keys(results).length === targets.length && !running;

  const run = async () => {
    setRunning(true);
    const next: Record<string, { ok: boolean; error?: string }> = {};
    for (const tg of targets) {
      try {
        await SailPointService.cancelAccessRequest(
          tg.accessRequestId,
          comment.trim(),
        );
        next[tg.accessRequestId] = { ok: true };
      } catch (e) {
        next[tg.accessRequestId] = { ok: false, error: describeApiError(e) };
      }
      setResults({ ...next });
    }
    setRunning(false);
    const cancelled = Object.entries(next)
      .filter(([, r]) => r.ok)
      .map(([id]) => id);
    onDone(cancelled);
    if (cancelled.length === targets.length) setTimeout(onClose, 1200);
  };

  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-slate-950/40 backdrop-blur-sm"
        onClick={running ? undefined : onClose}
      />
      <div className="hz-card relative w-[520px] max-w-full max-h-[90vh] bg-white shadow-2xl flex flex-col">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-base font-semibold text-slate-900">
            {t(many ? "cancelRequest.titleMany" : "cancelRequest.title")}
          </h3>
          <button
            onClick={onClose}
            disabled={running}
            className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>
        <div className="px-6 py-5 space-y-4 overflow-y-auto">
          <p className="text-sm text-slate-600">
            {many
              ? t("cancelRequest.introMany", targets.length)
              : t("cancelRequest.intro", targets[0]?.name)}
          </p>
          <ul className="space-y-1.5">
            {targets.map((tg) => {
              const res = results[tg.accessRequestId];
              return (
                <li key={tg.accessRequestId} className="text-sm">
                  <span className="font-semibold text-slate-800">{tg.name}</span>
                  {tg.requestedFor && (
                    <span className="text-slate-500"> · {tg.requestedFor}</span>
                  )}
                  {res?.ok && (
                    <span className="ml-2 text-emerald-600 text-xs font-semibold inline-flex items-center gap-1">
                      <Check size={14} /> {t("cancelRequest.cancelled")}
                    </span>
                  )}
                  {res && !res.ok && (
                    <p className="text-xs text-red-600 break-words">
                      {t("cancelRequest.failed")} {res.error}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
          <label className="block text-sm font-semibold text-slate-800">
            {t("cancelRequest.commentLabel")}
            <textarea
              rows={3}
              value={comment}
              disabled={running || finished}
              onChange={(e) => setComment(e.target.value)}
              placeholder={t("cancelRequest.commentPlaceholder")}
              className="form-field w-full mt-2 py-2 px-3 text-sm font-normal text-slate-900 resize-none"
            />
          </label>
        </div>
        <div className="px-6 py-4 border-t border-slate-200 flex justify-end gap-3">
          <button onClick={onClose} disabled={running} className="btn-secondary">
            {t(finished ? "reRequest.close" : "cancelRequest.keep")}
          </button>
          {!finished && (
            <button
              onClick={run}
              disabled={running || comment.trim().length === 0}
              className="btn-primary !bg-red-600 hover:!bg-red-700 disabled:opacity-50"
            >
              {running ? (
                <Loader2 size={16} className="animate-spin" />
              ) : (
                <Ban size={16} />
              )}
              {t(
                running
                  ? "cancelRequest.cancelling"
                  : many
                    ? "cancelRequest.confirmMany"
                    : "cancelRequest.confirm",
                targets.length,
              )}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
};
