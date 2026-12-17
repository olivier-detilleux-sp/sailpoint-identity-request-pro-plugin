import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertTriangle,
  Ban,
  CalendarClock,
  Check,
  Clock,
  X,
  ArrowLeft,
  Hourglass,
  Info,
  Loader2,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Users,
} from "lucide-react";
import { SailPointService } from "./services/sailpointService.ts";
import { describeApiError } from "./plugin/apiClient.ts";
import { useTranslation } from "./i18n.ts";
import { pluginConfig } from "./pluginConfig.ts";
import {
  CancelRequestsDialog,
  ReminderDialog,
  pendingApprovers,
  type ReminderTarget,
} from "./RequestActions.tsx";
import type {
  CurrentUser,
  Identity,
  IdentityAccessItem,
  AccessRequestStatus,
  TeamPendingItem,
  TeamFollowUp,
  TeamPendingResult,
} from "./types.ts";
import { useEscapeClose } from "./useEscapeClose.ts";

const DAY = 24 * 60 * 60 * 1000;
/** Peer comparison needs a minimum team to mean something. */
const MIN_PEERS = 4;
/** An access held by less than this share of the team is a gap. */
const RARE_SHARE = 0.2;
/** An access held by at least this share of the team (but not all) is common. */
const COMMON_SHARE = 0.75;
const HORIZONS = [30, 60, 90];

type Tab = "PENDING" | "EXPIRING" | "GAPS";

interface ExpiringItem {
  key: string;
  member: Identity;
  access: IdentityAccessItem;
  removeDate: Date;
  days: number;
}

interface GapItem {
  key: string;
  member: Identity;
  access: IdentityAccessItem;
  holders: number;
  teamSize: number;
}

const TYPE_KEYS: Record<string, string> = {
  ROLE: "historyView.typeRole",
  ACCESS_PROFILE: "historyView.typeAccessProfile",
  ENTITLEMENT: "historyView.typeEntitlement",
};

/** Accesses held directly or through a role / access profile (not derived entitlements). */
const isComparable = (a: IdentityAccessItem) =>
  a.type !== "ENTITLEMENT" || a.standalone !== false;

const computeExpiring = (
  members: Identity[],
  horizonDays: number,
): ExpiringItem[] => {
  const now = Date.now();
  const out: ExpiringItem[] = [];
  members.forEach((member) =>
    (member.access || []).forEach((access) => {
      if (!access.removeDate) return;
      const removeDate = new Date(access.removeDate);
      const time = removeDate.getTime();
      if (Number.isNaN(time)) return;
      const days = Math.ceil((time - now) / DAY);
      if (days < 0 || days > horizonDays) return;
      out.push({
        key: `${member.id}:${access.type}:${access.id}`,
        member,
        access,
        removeDate,
        days,
      });
    }),
  );
  return out.sort((a, b) => a.days - b.days);
};

/** Common access of the team that a member does not hold. */
interface MissingItem {
  key: string;
  member: Identity;
  access: IdentityAccessItem;
  holders: number;
  teamSize: number;
}

/** What sets one member apart: extra access, and common access he lacks. */
interface MemberGap {
  member: Identity;
  extra: GapItem[];
  missing: MissingItem[];
}

/** One access of the matrix: who holds it, and why it made it there. */
interface MatrixRow {
  key: string;
  access: IdentityAccessItem;
  holders: number;
  held: Set<string>;
  kind: "extra" | "common";
}

const MATRIX_MAX_ROWS = 80;

/** Peer comparison: access that is rare in the team, and access that is common. */
const computeGaps = (
  members: Identity[],
): {
  perMember: MemberGap[];
  rows: MatrixRow[];
  columns: Identity[];
  peers: number;
} => {
  const withAccess = members.filter((m) => !!m.access);
  const peers = withAccess.length;
  if (peers < MIN_PEERS) return { perMember: [], rows: [], columns: [], peers };

  const keyOf = (a: IdentityAccessItem) => `${a.type}:${a.id}`;
  const holders = new Map<string, Set<string>>();
  const known = new Map<string, IdentityAccessItem>();
  withAccess.forEach((m) =>
    (m.access || []).filter(isComparable).forEach((a) => {
      const set = holders.get(keyOf(a)) ?? new Set<string>();
      set.add(m.id);
      holders.set(keyOf(a), set);
      if (!known.has(keyOf(a))) known.set(keyOf(a), a);
    }),
  );
  const isExtra = (count: number) =>
    !(count > 1 && count / peers >= RARE_SHARE);
  const isCommon = (count: number) =>
    count < peers && count / peers >= COMMON_SHARE;

  const perMember: MemberGap[] = withAccess.map((member) => {
    const mine = new Set((member.access || []).filter(isComparable).map(keyOf));
    const extra: GapItem[] = [];
    mine.forEach((k) => {
      const count = holders.get(k)?.size ?? 0;
      if (!isExtra(count)) return;
      extra.push({
        key: `${member.id}:${k}`,
        member,
        access: known.get(k) as IdentityAccessItem,
        holders: count,
        teamSize: peers,
      });
    });
    const missing: MissingItem[] = [];
    holders.forEach((set, k) => {
      if (mine.has(k) || !isCommon(set.size)) return;
      missing.push({
        key: `${member.id}:${k}`,
        member,
        access: known.get(k) as IdentityAccessItem,
        holders: set.size,
        teamSize: peers,
      });
    });
    const byAccess = (
      a: { access: IdentityAccessItem; holders: number },
      b: { access: IdentityAccessItem; holders: number },
    ) =>
      Number(!!b.access.privileged) - Number(!!a.access.privileged) ||
      a.holders - b.holders ||
      a.access.displayName.localeCompare(b.access.displayName);
    extra.sort(byAccess);
    missing.sort((a, b) => -byAccess(a, b));
    return { member, extra, missing };
  });
  perMember.sort(
    (a, b) =>
      b.extra.length + b.missing.length - (a.extra.length + a.missing.length) ||
      a.member.displayName.localeCompare(b.member.displayName),
  );

  const rows: MatrixRow[] = [];
  holders.forEach((set, k) => {
    const access = known.get(k) as IdentityAccessItem;
    if (isExtra(set.size)) {
      rows.push({ key: k, access, holders: set.size, held: set, kind: "extra" });
    } else if (isCommon(set.size)) {
      rows.push({ key: k, access, holders: set.size, held: set, kind: "common" });
    }
  });
  rows.sort(
    (a, b) =>
      Number(a.kind === "common") - Number(b.kind === "common") ||
      Number(!!b.access.privileged) - Number(!!a.access.privileged) ||
      (a.kind === "extra" ? a.holders - b.holders : b.holders - a.holders) ||
      a.access.displayName.localeCompare(b.access.displayName),
  );
  const columns = [...withAccess].sort((a, b) =>
    a.displayName.localeCompare(b.displayName),
  );
  return { perMember, rows: rows.slice(0, MATRIX_MAX_ROWS), columns, peers };
};

const initialsOf = (name: string) =>
  name
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join("");

type Tone = "slate" | "amber" | "blue" | "red" | "emerald";
const TONES: Record<Tone, string> = {
  slate: "bg-slate-100 text-slate-700 border-slate-200",
  amber: "bg-amber-50 text-amber-700 border-amber-200",
  blue: "bg-blue-50 text-blue-700 border-blue-200",
  red: "bg-red-50 text-red-700 border-red-200",
  emerald: "bg-emerald-50 text-emerald-700 border-emerald-200",
};

const Pill = ({ tone, children }: { tone: Tone; children: React.ReactNode }) => (
  <span
    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-xs font-medium ${TONES[tone]}`}
  >
    {children}
  </span>
);

const Avatar = ({ name }: { name: string }) => (
  <div className="w-9 h-9 rounded-lg bg-slate-100 border border-slate-200/80 text-slate-700 flex items-center justify-center text-xs font-semibold shrink-0">
    {initialsOf(name)}
  </div>
);

const Empty = ({ text }: { text: string }) => (
  <div className="text-center py-14">
    <div className="w-12 h-12 bg-slate-50 border border-slate-200 rounded-full flex items-center justify-center text-slate-400 mx-auto mb-3">
      <Info size={22} />
    </div>
    <p className="text-slate-500 text-sm">{text}</p>
  </div>
);

const Notice = ({ text }: { text: string }) => (
  <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 text-amber-800 text-xs px-3 py-2">
    <AlertTriangle size={14} className="mt-px shrink-0" />
    <span>{text}</span>
  </div>
);

interface TeamTrackingViewProps {
  currentUser: CurrentUser | null;
  /** Leaves the page for the plugin dashboard. */
  onBack: () => void;
  /** Side panel with the details of one request (provided by the app). */
  renderRequestPanel: (args: {
    accessRequestId: string;
    initial?: AccessRequestStatus;
    onClose: () => void;
    onChanged: () => void;
  }) => ReactNode;
}

/**
 * Manager follow-up page: requests in progress for the direct reports, accesses
 * about to expire and accesses that set a member apart from the team.
 * Everything is read with the manager's own rights (no ORG_ADMIN needed).
 */
export const TeamTrackingView = ({
  currentUser,
  onBack,
  renderRequestPanel,
}: TeamTrackingViewProps) => {
  const t = useTranslation();
  const [tab, setTab] = useState<Tab>("PENDING");
  const [memberId, setMemberId] = useState("");
  const [memberSearch, setMemberSearch] = useState("");
  const [horizon, setHorizon] = useState(30);
  const [team, setTeam] = useState<TeamFollowUp | null>(null);
  const [pending, setPending] = useState<TeamPendingResult | null>(null);
  const [loadingTeam, setLoadingTeam] = useState(true);
  const [loadingPending, setLoadingPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Access of each member, read one by one (POST /beta/identities/search).
  const [accessMap, setAccessMap] = useState<
    Record<string, IdentityAccessItem[]>
  >({});
  const [loadingAccess, setLoadingAccess] = useState(false);
  const [accessFailed, setAccessFailed] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [detail, setDetail] = useState<ExpiringItem | null>(null);
  const [extendItems, setExtendItems] = useState<ExpiringItem[] | null>(null);
  // Pending requests: selection (keys of the requests made by the user),
  // opened request, and the reminder / cancellation dialogs.
  const [pendingSelected, setPendingSelected] = useState<Set<string>>(new Set());
  const [openPending, setOpenPending] = useState<TeamPendingItem | null>(null);
  const [remindTargets, setRemindTargets] = useState<ReminderTarget[] | null>(
    null,
  );
  const [cancelTargets, setCancelTargets] = useState<TeamPendingItem[] | null>(
    null,
  );
  const runRef = useRef(0);

  const load = useCallback(
    async (force: boolean) => {
      const run = ++runRef.current;
      setLoadingTeam(true);
      setError(null);
      setAccessMap({});
      setAccessFailed(0);
      setSelected(new Set());
      try {
        const loaded = await SailPointService.getTeamForFollowUp(
          currentUser,
          force,
        );
        if (run !== runRef.current) return;
        setTeam(loaded);
        setLoadingTeam(false);
        if (loaded.members.length === 0) {
          setPending({ items: [], approvalsFailed: false, requestsFailed: false });
          return;
        }
        const ids = loaded.members.map((m) => m.id);
        const accessTask = (async () => {
          setLoadingAccess(true);
          try {
            const { failed } = await SailPointService.loadTeamAccess(
              ids,
              (id, access) => {
                if (run === runRef.current) {
                  setAccessMap((cur) => ({ ...cur, [id]: access }));
                }
              },
              () => run !== runRef.current,
              force,
            );
            if (run === runRef.current) setAccessFailed(failed);
          } finally {
            if (run === runRef.current) setLoadingAccess(false);
          }
        })();
        const pendingTask = (async () => {
          setLoadingPending(true);
          try {
            const result = await SailPointService.listTeamPending(ids);
            if (run === runRef.current) setPending(result);
          } finally {
            if (run === runRef.current) setLoadingPending(false);
          }
        })();
        await Promise.all([accessTask, pendingTask]);
      } catch (e) {
        if (run === runRef.current) setError(describeApiError(e));
      } finally {
        if (run === runRef.current) setLoadingTeam(false);
      }
    },
    [currentUser],
  );

  /** Re-reads the pending requests only (after a cancellation / reminder). */
  const reloadPending = useCallback(async () => {
    const ids = (team?.members ?? []).map((m) => m.id);
    if (ids.length === 0) return;
    setLoadingPending(true);
    try {
      setPending(await SailPointService.listTeamPending(ids));
      setPendingSelected(new Set());
    } finally {
      setLoadingPending(false);
    }
  }, [team]);

  useEffect(() => {
    load(false);
  }, [load]);

  const members = useMemo(
    () => (team?.members ?? []).map((m) => ({ ...m, access: accessMap[m.id] })),
    [team, accessMap],
  );
  const scoped = useMemo(
    () => (memberId ? members.filter((m) => m.id === memberId) : members),
    [members, memberId],
  );

  const pendingItems = useMemo(
    () =>
      (pending?.items ?? []).filter(
        (i) => !memberId || i.requestedFor.id === memberId,
      ),
    [pending, memberId],
  );
  // Only requests made by the user can be cancelled or reminded; those waiting
  // for his own decision (approvals) are listed for information.
  const selectablePending = pendingItems.filter((i) => !!i.request);
  const selectedPending = selectablePending.filter((i) =>
    pendingSelected.has(i.key),
  );
  const allPendingSelected =
    selectablePending.length > 0 &&
    selectedPending.length === selectablePending.length;
  const remindableSelected: ReminderTarget[] = pluginConfig.features.reminder
    ? selectedPending.flatMap((i) => {
        const approvers = i.request ? pendingApprovers(i.request) : [];
        return i.request && approvers.length > 0
          ? [{ request: i.request, approvers }]
          : [];
      })
    : [];
  const cancellableSelected = selectedPending.filter((i) => i.cancelable);
  const togglePending = (key: string) =>
    setPendingSelected((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const expiring = useMemo(
    () => computeExpiring(scoped, horizon),
    [scoped, horizon],
  );
  // The comparison always uses the whole team, the filter only narrows the list.
  const gapsAll = useMemo(() => computeGaps(members), [members]);
  const gapCards = useMemo(
    () =>
      gapsAll.perMember.filter(
        (g) =>
          (!memberId || g.member.id === memberId) &&
          g.extra.length + g.missing.length > 0,
      ),
    [gapsAll, memberId],
  );
  const gapCount = gapCards.reduce(
    (n, g) => n + g.extra.length + g.missing.length,
    0,
  );
  const [gapView, setGapView] = useState<"cards" | "matrix">("cards");
  const [gapAction, setGapAction] = useState<{
    kind: "revoke" | "request";
    member: Identity;
    access: IdentityAccessItem;
  } | null>(null);

  const busy = loadingTeam || loadingPending || loadingAccess;
  const accessLoaded = Object.keys(accessMap).length;
  const accessUnavailable =
    !!team && members.length > 0 && !loadingAccess && accessLoaded === 0;
  const counts: Record<Tab, number | null> = {
    PENDING: loadingPending || !pending ? null : pendingItems.length,
    EXPIRING: accessLoaded > 0 ? expiring.length : null,
    GAPS: accessLoaded > 0 && !loadingAccess ? gapCount : null,
  };

  const selectedItems = expiring.filter((i) => selected.has(i.key));
  const allSelected =
    expiring.length > 0 && selectedItems.length === expiring.length;
  const toggleItem = (key: string) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const tabs: {
    id: Tab;
    icon: React.ReactNode;
    title: string;
    hint: string;
  }[] = [
    {
      id: "PENDING",
      icon: <Hourglass size={16} />,
      title: t("teamTracking.tabPending"),
      hint: t("teamTracking.tabPendingHint"),
    },
    {
      id: "EXPIRING",
      icon: <CalendarClock size={16} />,
      title: t("teamTracking.tabExpiring"),
      hint: t("teamTracking.tabExpiringHint", horizon),
    },
    {
      id: "GAPS",
      icon: <ShieldAlert size={16} />,
      title: t("teamTracking.tabGaps"),
      hint: t("teamTracking.tabGapsHint"),
    },
  ];

  const activeTab = tabs.find((item) => item.id === tab) ?? tabs[0];
  const selectedMember = members.find((m) => m.id === memberId) ?? null;
  const filteredMembers = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    if (!q) return members;
    return members.filter(
      (m) =>
        m.displayName.toLowerCase().includes(q) ||
        (m.name || "").toLowerCase().includes(q) ||
        (m.email || "").toLowerCase().includes(q),
    );
  }, [members, memberSearch]);

  // Per-member badge count for the currently active tab (shown discreetly in the sidebar).
  const memberTabCount = useMemo(() => {
    const map = new Map<string, number>();
    if (tab === "PENDING") {
      for (const item of pending?.items ?? []) {
        map.set(item.requestedFor.id, (map.get(item.requestedFor.id) ?? 0) + 1);
      }
    } else if (tab === "EXPIRING") {
      for (const item of computeExpiring(members, horizon)) {
        map.set(item.member.id, (map.get(item.member.id) ?? 0) + 1);
      }
    } else {
      for (const g of gapsAll.perMember) {
        const n = g.extra.length + g.missing.length;
        if (n > 0) map.set(g.member.id, n);
      }
    }
    return map;
  }, [tab, pending, members, horizon, gapsAll]);

  const typeLabel = (type: string) =>
    TYPE_KEYS[type] ? t(TYPE_KEYS[type]) : type;
  const fmt = (d: string | Date) => new Date(d).toLocaleDateString();

  return (
    <div className="flex flex-col md:flex-row min-h-screen w-full">
      {/* Left sidebar modeled on ISC MyTeam (app-my-team-sidebar) */}
      <aside className="w-full md:w-[280px] lg:w-[300px] shrink-0 bg-white border-b md:border-b-0 md:border-r border-slate-200 flex flex-col">
        <div className="p-6 pb-4 border-b border-slate-200 space-y-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 flex items-center gap-2">
              {t("teamTracking.title")}
              {busy && <Loader2 size={14} className="animate-spin text-slate-400" />}
            </h2>
            {team && (
              <p className="text-xs font-semibold text-slate-500 mt-1">
                {t("teamTracking.teamSize", members.length)}
              </p>
            )}
          </div>
          <div className="relative">
            <Search
              size={14}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
            />
            <input
              type="text"
              value={memberSearch}
              onChange={(e) => setMemberSearch(e.target.value)}
              placeholder={t("teamTracking.searchTeam")}
              aria-label={t("teamTracking.searchTeam")}
              className="form-field w-full py-1.5 pl-8 pr-8 text-sm text-slate-900"
            />
            {memberSearch && (
              <button
                type="button"
                onClick={() => setMemberSearch("")}
                aria-label={t("app.clearSearch")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X size={14} />
              </button>
            )}
          </div>
        </div>

        <div
          role="list"
          className="flex-1 overflow-y-auto custom-scrollbar divide-y divide-slate-100 max-h-64 md:max-h-none"
        >
          <button
            type="button"
            role="listitem"
            onClick={() => setMemberId("")}
            className={`w-full text-left px-5 py-3 flex items-center justify-between gap-2 transition-colors cursor-pointer border-l-[3px] ${
              memberId === ""
                ? "border-l-action bg-indigo-50/50 text-action font-semibold"
                : "border-l-transparent text-slate-800 hover:bg-slate-50 font-medium"
            }`}
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <Users size={15} className="shrink-0 opacity-75" />
              <span className="text-sm truncate">{t("teamTracking.allMembers")}</span>
            </span>
          </button>

          {filteredMembers.map((m) => {
            const active = memberId === m.id;
            const badge = memberTabCount.get(m.id) ?? 0;
            return (
              <button
                key={m.id}
                type="button"
                role="listitem"
                onClick={() => setMemberId(m.id)}
                className={`w-full text-left px-5 py-3 flex items-center justify-between gap-2 transition-colors cursor-pointer border-l-[3px] ${
                  active
                    ? "border-l-action bg-indigo-50/50 text-action font-semibold"
                    : "border-l-transparent text-slate-800 hover:bg-slate-50"
                }`}
              >
                <div className="min-w-0">
                  <div className="text-sm truncate">{m.displayName}</div>
                  {m.email && (
                    <div className="text-xs text-slate-400 font-normal truncate mt-0.5">
                      {m.email}
                    </div>
                  )}
                </div>
                {badge > 0 && (
                  <span
                    className={`shrink-0 text-[11px] font-medium tabular-nums px-1.5 py-0.5 rounded ${
                      active
                        ? "bg-action/10 text-action"
                        : "bg-slate-100 text-slate-600"
                    }`}
                  >
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </aside>

      {/* Main content area */}
      <div className="flex-1 min-w-0 px-6 lg:px-9 py-6 space-y-6">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-base font-semibold text-action hover:underline cursor-pointer"
        >
          <ArrowLeft size={16} />
          {t("teamTracking.backToDashboard")}
        </button>
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-2xl font-semibold text-slate-900 tracking-tight truncate">
              {selectedMember
                ? selectedMember.displayName
                : t("teamTracking.allMembers")}
            </h2>
            <p className="text-slate-500 text-sm mt-1">
              {selectedMember?.email || t("teamTracking.subtitle")}
            </p>
          </div>
          <button
            onClick={() => load(true)}
            title={t("teamTracking.refresh")}
            className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-300 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900 transition-colors cursor-pointer shrink-0"
          >
            <RefreshCw
              size={15}
              className={busy ? "animate-spin text-action" : ""}
            />
          </button>
        </div>

        {error && (
          <Notice text={`${t("teamTracking.loadError")} ${error}`} />
        )}
        {accessUnavailable && <Notice text={t("teamTracking.accessUnavailable")} />}
        {!loadingAccess && !accessUnavailable && accessFailed > 0 && (
          <Notice text={t("teamTracking.accessPartial", accessFailed)} />
        )}
        {loadingAccess && (
          <p className="text-xs text-slate-500 flex items-center gap-2">
            <Loader2 size={12} className="animate-spin text-slate-400" />
            {t("teamTracking.accessProgress", accessLoaded, members.length)}
          </p>
        )}

        {/* Horizon-style action tiles: eyebrow + value + subheader on the left, monochrome square icon on the right */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {tabs.map((item) => {
            const active = tab === item.id;
            const count = counts[item.id];
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className="hz-card p-4 text-left cursor-pointer transition-colors relative overflow-hidden hover:border-slate-300"
              >
                {active && (
                  <span className="absolute inset-x-0 bottom-0 h-0.5 bg-action" />
                )}
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-normal text-slate-500 truncate">
                      {item.title}
                    </div>
                    <div className="text-2xl font-medium text-slate-900 tabular-nums mt-1 leading-tight">
                      {count === null ? "–" : count}
                    </div>
                    <div className="text-xs text-slate-500 mt-1.5 truncate">
                      {item.hint}
                    </div>
                  </div>
                  <div className="w-9 h-9 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
                    {item.icon}
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        <div className="hz-card overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-base font-semibold text-slate-900">
              {activeTab.title}
            </h3>
            {tab === "EXPIRING" && (
              <div className="flex items-center gap-2">
                <Clock size={15} className="text-slate-400" />
                <select
                  value={horizon}
                  onChange={(e) => setHorizon(Number(e.target.value))}
                  className="form-field py-1.5 px-3 text-sm text-slate-900"
                  aria-label={t("teamTracking.horizon")}
                >
                  {HORIZONS.map((d) => (
                    <option key={d} value={d}>
                      {t("teamTracking.horizonDays", d)}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          <div className="p-6 space-y-5">

        {loadingTeam && !team ? (
          <div className="space-y-2">
            {[0, 1, 2, 3].map((i) => (
              <div
                key={i}
                className="h-16 bg-white border border-slate-100 rounded animate-pulse"
              />
            ))}
          </div>
        ) : team && members.length === 0 ? (
          <Empty text={t("teamTracking.noTeam")} />
        ) : tab === "PENDING" ? (
          <div className="space-y-3">
            {pending?.approvalsFailed && (
              <Notice text={t("teamTracking.approvalsFailed")} />
            )}
            {pending?.requestsFailed && (
              <Notice text={t("teamTracking.requestsFailed")} />
            )}
            {loadingPending && !pending ? (
              <div className="h-16 bg-white border border-slate-100 rounded animate-pulse" />
            ) : pendingItems.length === 0 ? (
              <Empty text={t("teamTracking.noPending")} />
            ) : (
              <div className="space-y-3">
                {selectablePending.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-lg px-4 py-2.5">
                    <label className="flex items-center gap-3 text-sm font-semibold text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allPendingSelected}
                        onChange={() =>
                          setPendingSelected(
                            allPendingSelected
                              ? new Set()
                              : new Set(selectablePending.map((i) => i.key)),
                          )
                        }
                      />
                      {t("teamTracking.selectAll", selectablePending.length)}
                    </label>
                    <div className="flex flex-wrap items-center gap-3">
                      {selectedPending.length > 0 && (
                        <span className="text-xs text-slate-500">
                          {t("teamTracking.selectedCount", selectedPending.length)}
                        </span>
                      )}
                      {pluginConfig.features.reminder && (
                        <button
                          onClick={() => setRemindTargets(remindableSelected)}
                          disabled={remindableSelected.length === 0}
                          className="btn-primary disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          <Send size={16} />
                          {t(
                            "teamTracking.remindSelection",
                            remindableSelected.length,
                          )}
                        </button>
                      )}
                      <button
                        onClick={() => setCancelTargets(cancellableSelected)}
                        disabled={cancellableSelected.length === 0}
                        className="btn-secondary !text-red-600 !border-red-200 hover:!bg-red-50 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <Ban size={16} />
                        {t(
                          "teamTracking.cancelSelection",
                          cancellableSelected.length,
                        )}
                      </button>
                    </div>
                  </div>
                )}
                <div className="divide-y divide-slate-200/80">
                  {pendingItems.map((item) => {
                    const selectable = !!item.request;
                    const approvers = item.request
                      ? pendingApprovers(item.request)
                      : [];
                    return (
                      <div
                        key={item.key}
                        className={`py-3 px-3 rounded-lg flex items-center gap-4 justify-between transition-colors ${
                          pendingSelected.has(item.key)
                            ? "bg-indigo-50/50"
                            : "hover:bg-slate-50"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={pendingSelected.has(item.key)}
                          disabled={!selectable}
                          title={
                            selectable
                              ? undefined
                              : t("teamTracking.notActionable")
                          }
                          onChange={() => togglePending(item.key)}
                          aria-label={item.name}
                        />
                        <button
                          onClick={() => setOpenPending(item)}
                          className="flex items-center gap-4 min-w-0 flex-1 text-left cursor-pointer"
                        >
                          <Avatar name={item.requestedFor.name} />
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-slate-800 truncate">
                              {item.name}
                            </p>
                            <p className="text-xs text-slate-500 mt-0.5">
                              {typeLabel(item.type)}
                              {" · "}
                              {t("historyView.for")}{" "}
                              <span className="font-semibold text-slate-800">
                                {item.requestedFor.name}
                              </span>
                              {item.requester && (
                                <>
                                  {" · "}
                                  {t("teamTracking.requestedBy", item.requester)}
                                </>
                              )}
                            </p>
                          </div>
                        </button>
                        <div className="flex flex-col items-end gap-1 shrink-0">
                          <div className="flex flex-wrap justify-end gap-1.5">
                            {item.requestType === "REVOKE_ACCESS" && (
                              <Pill tone="slate">{t("teamTracking.revoke")}</Pill>
                            )}
                            {!!item.sodViolations && (
                              <Pill tone="red">
                                {t("teamTracking.sod", item.sodViolations)}
                              </Pill>
                            )}
                            {item.privileged && (
                              <Pill tone="red">{t("teamTracking.privileged")}</Pill>
                            )}
                            {item.kind === "approval" ? (
                              <Pill tone="amber">
                                {t("teamTracking.kindApproval")}
                              </Pill>
                            ) : (
                              <Pill tone="blue">
                                {item.waitingFor
                                  ? t("teamTracking.waitingFor", item.waitingFor)
                                  : t("teamTracking.kindRequest")}
                              </Pill>
                            )}
                          </div>
                          <p className="text-xs text-slate-400">
                            {t("historyView.submittedOn")} {fmt(item.created)}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
            <p className="text-[11px] text-slate-400">
              {t("teamTracking.pendingScopeNote")}
            </p>
          </div>
        ) : accessUnavailable ? (
          <Empty text={t("teamTracking.accessUnavailable")} />
        ) : tab === "EXPIRING" ? (
          expiring.length === 0 ? (
            loadingAccess ? (
              <div className="h-16 bg-white border border-slate-100 rounded animate-pulse" />
            ) : (
              <Empty text={t("teamTracking.noExpiring", horizon)} />
            )
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-lg px-4 py-2.5">
                <label className="flex items-center gap-3 text-sm font-semibold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={() =>
                      setSelected(
                        allSelected
                          ? new Set()
                          : new Set(expiring.map((i) => i.key)),
                      )
                    }
                  />
                  {t("teamTracking.selectAll", expiring.length)}
                </label>
                <div className="flex items-center gap-3">
                  {selectedItems.length > 0 && (
                    <span className="text-xs text-slate-500">
                      {t("teamTracking.selectedCount", selectedItems.length)}
                    </span>
                  )}
                  <button
                    onClick={() => setExtendItems(selectedItems)}
                    disabled={selectedItems.length === 0}
                    className="btn-primary disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <CalendarClock size={16} />
                    {t("teamTracking.extendSelection", selectedItems.length)}
                  </button>
                </div>
              </div>
              <div className="divide-y divide-slate-200/80">
                {expiring.map((item) => (
                  <div
                    key={item.key}
                    className={`py-3 px-3 rounded-lg flex items-center gap-4 justify-between transition-colors ${
                      selected.has(item.key)
                        ? "bg-indigo-50/50"
                        : "hover:bg-slate-50"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={selected.has(item.key)}
                      onChange={() => toggleItem(item.key)}
                      aria-label={item.access.displayName}
                    />
                    <button
                      onClick={() => setDetail(item)}
                      className="flex items-center gap-4 min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <Avatar name={item.member.displayName} />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-800 truncate">
                          {item.access.displayName}
                        </p>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {typeLabel(item.access.type)}
                          {item.access.source?.name &&
                            ` · ${item.access.source.name}`}
                          {" · "}
                          <span className="font-semibold text-slate-800">
                            {item.member.displayName}
                          </span>
                        </p>
                      </div>
                    </button>
                    <div className="flex items-center gap-4 shrink-0">
                      <div className="flex flex-col items-end gap-1">
                        <Pill
                          tone={
                            item.days <= 7
                              ? "red"
                              : item.days <= 30
                                ? "amber"
                                : "slate"
                          }
                        >
                          {item.days === 0
                            ? t("teamTracking.expiresToday")
                            : t("teamTracking.expiresIn", item.days)}
                        </Pill>
                        <p className="text-xs text-slate-400">
                          {t("historyView.endsOn")} {fmt(item.removeDate)}
                        </p>
                      </div>
                      <button
                        onClick={() => setExtendItems([item])}
                        className="btn-secondary"
                      >
                        {t("teamTracking.extend")}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )
        ) : loadingAccess ? (
          <div className="h-16 bg-white border border-slate-100 rounded animate-pulse" />
        ) : gapsAll.peers < MIN_PEERS ? (
          <Empty text={t("teamTracking.gapsTooSmall", MIN_PEERS, gapsAll.peers)} />
        ) : gapCards.length === 0 ? (
          <Empty text={t("teamTracking.noGaps")} />
        ) : (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <p className="text-[11px] text-slate-400">
                {t(
                  "teamTracking.gapsExplain",
                  Math.round(RARE_SHARE * 100),
                  Math.round(COMMON_SHARE * 100),
                )}
              </p>
              <div className="inline-flex rounded-lg bg-slate-100 p-0.5 border border-slate-200 shrink-0">
                {(["cards", "matrix"] as const).map((v) => (
                  <button
                    key={v}
                    onClick={() => setGapView(v)}
                    className={`px-3 py-1 text-xs font-medium rounded-md cursor-pointer transition-colors ${
                      gapView === v
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    {t(v === "cards" ? "teamTracking.viewCards" : "teamTracking.viewMatrix")}
                  </button>
                ))}
              </div>
            </div>
            {gapView === "cards" ? (
              <div className="space-y-4">
                {gapCards.map((g) => (
                  <GapCard
                    key={g.member.id}
                    gap={g}
                    typeLabel={typeLabel}
                    onAction={(kind, access) =>
                      setGapAction({ kind, member: g.member, access })
                    }
                  />
                ))}
              </div>
            ) : (
              <GapMatrix
                rows={gapsAll.rows}
                columns={gapsAll.columns}
                typeLabel={typeLabel}
              />
            )}
          </div>
        )}
        </div>
      </div>
      </div>

      <AccessDetailDrawer
        item={detail}
        typeLabel={typeLabel}
        onClose={() => setDetail(null)}
        onExtend={(item) => {
          setDetail(null);
          setExtendItems([item]);
        }}
      />
      {gapAction && (
        <GapActionDialog
          action={gapAction}
          onClose={() => setGapAction(null)}
        />
      )}
      {openPending &&
        renderRequestPanel({
          accessRequestId: openPending.accessRequestId,
          initial: openPending.request,
          onClose: () => setOpenPending(null),
          onChanged: () => {
            reloadPending();
          },
        })}
      {remindTargets && remindTargets.length > 0 && (
        <ReminderDialog
          targets={remindTargets}
          onClose={() => setRemindTargets(null)}
        />
      )}
      {cancelTargets && cancelTargets.length > 0 && (
        <CancelRequestsDialog
          targets={cancelTargets.map((i) => ({
            accessRequestId: i.accessRequestId,
            name: i.name,
            requestedFor: i.requestedFor.name,
          }))}
          onClose={() => setCancelTargets(null)}
          onDone={(ids) => {
            if (ids.length > 0) reloadPending();
          }}
        />
      )}
      {extendItems && (
        <ExtendDialog
          items={extendItems}
          onClose={() => setExtendItems(null)}
          onDone={(doneKeys) =>
            setSelected((cur) => {
              const next = new Set(cur);
              doneKeys.forEach((k) => next.delete(k));
              return next;
            })
          }
        />
      )}
    </div>
  );
};

const FieldRow = ({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) => (
  <div>
    <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
      {label}
    </dt>
    <dd className="text-sm text-slate-800 mt-0.5 break-words">{children}</dd>
  </div>
);

/** Right-hand panel with everything known about one expiring access. */
const AccessDetailDrawer = ({
  item,
  typeLabel,
  onClose,
  onExtend,
}: {
  item: ExpiringItem | null;
  typeLabel: (type: string) => string;
  onClose: () => void;
  onExtend: (item: ExpiringItem) => void;
}) => {
  const t = useTranslation();
  useEscapeClose(!!item, onClose);
  const fmt = (d?: string | Date | null) =>
    d ? new Date(d).toLocaleDateString() : "";
  return createPortal(
    <AnimatePresence>
      {item && (
        <>
          <motion.div
            key="detail-overlay"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 bg-slate-900/40 z-[70]"
          />
          <motion.aside
            key="detail-drawer"
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "spring", damping: 28, stiffness: 260 }}
            className="fixed top-0 right-0 bottom-0 w-[480px] max-w-full bg-white shadow-2xl z-[71] flex flex-col"
          >
            <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="text-xs text-slate-500">
                  {t("teamTracking.detailTitle")}
                </p>
                <h3 className="text-lg font-semibold text-slate-900 break-words">
                  {item.access.displayName}
                </h3>
                <div className="flex flex-wrap gap-1.5 mt-2">
                  <Pill tone="slate">{typeLabel(item.access.type)}</Pill>
                  {item.access.privileged && (
                    <Pill tone="red">{t("teamTracking.privileged")}</Pill>
                  )}
                  <Pill
                    tone={
                      item.days <= 7 ? "red" : item.days <= 30 ? "amber" : "slate"
                    }
                  >
                    {item.days === 0
                      ? t("teamTracking.expiresToday")
                      : t("teamTracking.expiresIn", item.days)}
                  </Pill>
                </div>
              </div>
              <button
                onClick={onClose}
                className="p-2 hover:bg-slate-100 rounded-full text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X size={20} />
              </button>
            </div>
            <dl className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
              <FieldRow label={t("teamTracking.fieldMember")}>
                <span className="flex items-center gap-2">
                  <Avatar name={item.member.displayName} />
                  {item.member.displayName}
                </span>
              </FieldRow>
              <FieldRow label={t("teamTracking.fieldEnd")}>
                {fmt(item.removeDate)}
              </FieldRow>
              {item.access.startDate && (
                <FieldRow label={t("teamTracking.fieldStart")}>
                  {fmt(item.access.startDate)}
                </FieldRow>
              )}
              <FieldRow label={t("teamTracking.fieldDescription")}>
                {item.access.description || (
                  <span className="text-slate-400">
                    {t("teamTracking.noDescription")}
                  </span>
                )}
              </FieldRow>
              {item.access.source?.name && (
                <FieldRow label={t("teamTracking.fieldSource")}>
                  {item.access.source.name}
                </FieldRow>
              )}
              {(item.access.attribute || item.access.value) && (
                <FieldRow label={t("teamTracking.fieldEntitlement")}>
                  {[item.access.attribute, item.access.value]
                    .filter(Boolean)
                    .join(" = ")}
                </FieldRow>
              )}
              {(item.access.owner?.displayName || item.access.owner?.name) && (
                <FieldRow label={t("teamTracking.fieldOwner")}>
                  {item.access.owner?.displayName || item.access.owner?.name}
                </FieldRow>
              )}
            </dl>
            <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex justify-end gap-3">
              <button onClick={onClose} className="btn-secondary">
                {t("teamTracking.close")}
              </button>
              <button onClick={() => onExtend(item)} className="btn-primary">
                <CalendarClock size={16} />
                {t("teamTracking.extend")}
              </button>
            </div>
          </motion.aside>
        </>
      )}
    </AnimatePresence>,
    document.body,
  );
};

const EXTEND_CHOICES = [30, 60, 90, 180, 365];

const dayInput = (d: Date) => d.toISOString().slice(0, 10);

/** Extension request for one or many expiring accesses (one request per member). */
const ExtendDialog = ({
  items,
  onClose,
  onDone,
}: {
  items: ExpiringItem[];
  onClose: () => void;
  onDone: (doneKeys: string[]) => void;
}) => {
  const t = useTranslation();
  useEscapeClose(true, () => {
    if (!sending) onClose();
  });
  const [mode, setMode] = useState<"days" | "date">("days");
  const [days, setDays] = useState(90);
  const [date, setDate] = useState("");
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  const [results, setResults] = useState<
    | {
        member: Identity;
        count: number;
        ok: boolean;
        duplicates: number;
        error?: string;
      }[]
    | null
  >(null);

  // New end date of each access; those that would not be extended are skipped.
  const plan = useMemo(
    () =>
      items.map((item) => {
        const target =
          mode === "days"
            ? new Date(item.removeDate.getTime() + days * DAY)
            : date
              ? new Date(`${date}T23:59:59Z`)
              : null;
        const valid =
          !!target &&
          target.getTime() > Date.now() &&
          target.getTime() > item.removeDate.getTime();
        return { item, target, valid };
      }),
    [items, mode, days, date],
  );
  const valid = plan.filter((p) => p.valid);
  const skipped = plan.length - valid.length;
  const canSend = valid.length > 0 && !!comment.trim() && !sending && !results;
  const minDate = dayInput(new Date(Date.now() + DAY));

  const send = async () => {
    setSending(true);
    try {
      const res = await SailPointService.requestExtensions(
        valid.map((p) => ({
          member: p.item.member,
          access: p.item.access,
          endDate: (p.target as Date).toISOString(),
        })),
        comment.trim(),
      );
      setResults(res);
      const okMembers = new Set(
        res.filter((r) => r.ok).map((r) => r.member.id),
      );
      onDone(
        valid.filter((p) => okMembers.has(p.item.member.id)).map((p) => p.item.key),
      );
    } catch (e) {
      setResults([
        {
          member: valid[0].item.member,
          count: valid.length,
          ok: false,
          duplicates: 0,
          error: describeApiError(e),
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  const fmt = (d: Date) => d.toLocaleDateString();

  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-slate-950/40 backdrop-blur-sm"
        onClick={sending ? undefined : onClose}
      />
      <div className="hz-card relative w-[640px] max-w-full max-h-[90vh] bg-white shadow-2xl flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h3 className="text-lg font-semibold text-slate-900">
              {t("teamTracking.extendTitle")}
            </h3>
            <p className="text-sm text-slate-500 mt-1">
              {t("teamTracking.extendIntro")}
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

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {results ? (
            <div className="space-y-3">
              {results.map((r) => (
                <div key={r.member.id} className="text-sm">
                  <p className="flex items-center gap-2 font-semibold text-slate-800">
                    {r.ok ? (
                      <Check size={16} className="text-emerald-600" />
                    ) : (
                      <AlertTriangle size={16} className="text-red-600" />
                    )}
                    {r.member.displayName}
                    <span className="text-xs font-normal text-slate-500">
                      ({r.count})
                    </span>
                    <span
                      className={`text-xs ${r.ok ? "text-emerald-600" : "text-red-600"}`}
                    >
                      {r.ok ? t("teamTracking.resultOk") : t("teamTracking.resultFail")}
                    </span>
                  </p>
                  {r.error && (
                    <p className="text-xs text-red-600 ml-6 break-words">
                      {r.error}
                    </p>
                  )}
                  {r.duplicates > 0 && (
                    <p className="text-xs text-amber-700 ml-6">
                      {t("teamTracking.duplicatesNote", r.duplicates)}
                    </p>
                  )}
                </div>
              ))}
              <p className="text-xs text-slate-500">
                {t("teamTracking.resultNote")}
              </p>
            </div>
          ) : (
            <>
              <p className="text-sm font-semibold text-slate-800">
                {t("teamTracking.extendCount", items.length, new Set(items.map((i) => i.member.id)).size)}
              </p>

              <div className="space-y-3">
                <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                  <input
                    type="radio"
                    checked={mode === "days"}
                    onChange={() => setMode("days")}
                  />
                  {t("teamTracking.modeDays")}
                </label>
                {mode === "days" && (
                  <div className="ml-6 flex items-center gap-2 text-sm text-slate-700">
                    {t("teamTracking.extendBy")}
                    <select
                      value={days}
                      onChange={(e) => setDays(Number(e.target.value))}
                      className="form-field py-2 px-3 text-sm text-slate-900"
                    >
                      {EXTEND_CHOICES.map((d) => (
                        <option key={d} value={d}>
                          {t("teamTracking.horizonDays", d)}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                  <input
                    type="radio"
                    checked={mode === "date"}
                    onChange={() => setMode("date")}
                  />
                  {t("teamTracking.modeDate")}
                </label>
                {mode === "date" && (
                  <div className="ml-6 flex items-center gap-2 text-sm text-slate-700">
                    {t("teamTracking.extendUntil")}
                    <input
                      type="date"
                      value={date}
                      min={minDate}
                      onChange={(e) => setDate(e.target.value)}
                      className="form-field py-2 px-3 text-sm text-slate-900"
                    />
                  </div>
                )}
              </div>

              <ul className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-48 overflow-y-auto">
                {plan.map(({ item, target, valid: ok }) => (
                  <li
                    key={item.key}
                    className="px-3 py-2 text-xs flex items-center justify-between gap-3"
                  >
                    <span className="min-w-0 truncate">
                      <span className="font-semibold text-slate-800">
                        {item.access.displayName}
                      </span>
                      <span className="text-slate-500">
                        {" · "}
                        {item.member.displayName}
                      </span>
                    </span>
                    <span
                      className={`shrink-0 ${ok ? "text-slate-600" : "text-slate-300"}`}
                    >
                      {fmt(item.removeDate)} →{" "}
                      {target ? fmt(target) : "–"}
                    </span>
                  </li>
                ))}
              </ul>
              {skipped > 0 && (mode === "days" || !!date) && (
                <p className="text-xs text-amber-700">
                  {t("teamTracking.skipped", skipped)}
                </p>
              )}

              <label className="block text-sm font-semibold text-slate-800">
                {t("teamTracking.extendComment")}
                <textarea
                  rows={3}
                  value={comment}
                  disabled={sending}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder={t("teamTracking.extendCommentPlaceholder")}
                  className="form-field w-full mt-2 py-2 px-3 text-sm font-normal text-slate-900 resize-none"
                />
              </label>
            </>
          )}
        </div>

        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex justify-end gap-3">
          <button onClick={onClose} disabled={sending} className="btn-secondary">
            {t(results ? "teamTracking.close" : "teamTracking.cancel")}
          </button>
          {!results && (
            <button
              onClick={send}
              disabled={!canSend}
              className="btn-primary disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {sending ? (
                <Loader2 size={16} className="animate-spin" />
              ) : (
                <CalendarClock size={16} />
              )}
              {sending
                ? t("teamTracking.sending")
                : t("teamTracking.sendRequests", valid.length)}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
};

const GAP_LIMIT = 6;

/** One member: his extra access on the left, the team's common access he lacks on the right. */
const GapCard = ({
  gap,
  typeLabel,
  onAction,
}: {
  gap: MemberGap;
  typeLabel: (type: string) => string;
  onAction: (kind: "revoke" | "request", access: IdentityAccessItem) => void;
}) => {
  const t = useTranslation();
  const [showAll, setShowAll] = useState(false);

  const column = (
    kind: "extra" | "missing",
    items: (GapItem | MissingItem)[],
  ) => {
    const shown = showAll ? items : items.slice(0, GAP_LIMIT);
    return (
      <div className="min-w-0">
        <h4 className="text-xs font-semibold text-slate-700 mb-2.5 flex items-center gap-2">
          <span>
            {t(kind === "extra" ? "teamTracking.extraTitle" : "teamTracking.missingTitle")}
          </span>
          <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[11px] font-medium tabular-nums">
            {items.length}
          </span>
        </h4>
        {items.length === 0 ? (
          <p className="text-xs text-slate-400">
            {t(kind === "extra" ? "teamTracking.noExtra" : "teamTracking.noMissing")}
          </p>
        ) : (
          <ul className="space-y-2">
            {shown.map((item) => (
              <li
                key={item.key}
                className="rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-2.5 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-900 truncate">
                    {item.access.displayName}
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-1.5">
                    <span>
                      {typeLabel(item.access.type)}
                      {item.access.source?.name && ` · ${item.access.source.name}`}
                    </span>
                    {item.access.privileged && (
                      <Pill tone="red">{t("teamTracking.privileged")}</Pill>
                    )}
                    <Pill tone="slate">
                      {t("teamTracking.heldBy", item.holders, item.teamSize)}
                    </Pill>
                  </p>
                </div>
                <button
                  onClick={() =>
                    onAction(kind === "extra" ? "revoke" : "request", item.access)
                  }
                  className={`shrink-0 px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer transition-colors ${
                    kind === "extra"
                      ? "border-slate-300 text-slate-700 hover:border-red-300 hover:text-red-600 hover:bg-red-50"
                      : "border-slate-300 text-slate-700 hover:border-action hover:text-action hover:bg-indigo-50"
                  }`}
                >
                  {t(kind === "extra" ? "teamTracking.revokeAction" : "teamTracking.requestAction")}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  };

  const overflow =
    gap.extra.length > GAP_LIMIT || gap.missing.length > GAP_LIMIT;
  return (
    <div className="border border-slate-200 rounded-xl overflow-hidden">
      <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <Avatar name={gap.member.displayName} />
          <p className="text-sm font-semibold text-slate-900 truncate">
            {gap.member.displayName}
          </p>
        </div>
        <div className="flex gap-1.5 shrink-0">
          <Pill tone="slate">
            +{gap.extra.length} {t("teamTracking.extraShort")}
          </Pill>
          <Pill tone="amber">
            −{gap.missing.length} {t("teamTracking.missingShort")}
          </Pill>
        </div>
      </div>
      <div className="p-4 grid grid-cols-1 lg:grid-cols-2 gap-5">
        {column("extra", gap.extra)}
        {column("missing", gap.missing)}
      </div>
      {overflow && (
        <div className="px-4 pb-3 -mt-1">
          <button
            onClick={() => setShowAll((v) => !v)}
            className="text-xs font-semibold text-action hover:underline cursor-pointer"
          >
            {showAll
              ? t("teamTracking.showLess")
              : t("teamTracking.showAll", gap.extra.length + gap.missing.length)}
          </button>
        </div>
      )}
    </div>
  );
};

/** Accesses (rows) x members (columns): who holds what, with the atypical cells highlighted. */
const GapMatrix = ({
  rows,
  columns,
  typeLabel,
}: {
  rows: MatrixRow[];
  columns: Identity[];
  typeLabel: (type: string) => string;
}) => {
  const t = useTranslation();
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-500">
        <span className="flex items-center gap-1.5">
          <span className="w-3 h-3 rounded-full bg-action" />
          {t("teamTracking.legendExtra")}
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-3 h-3 rounded-full border-2 border-amber-500" />
          {t("teamTracking.legendMissing")}
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-3 h-3 rounded-full bg-slate-300" />
          {t("teamTracking.legendHeld")}
        </span>
      </div>
      <div className="overflow-x-auto border border-slate-200 rounded-lg">
        <table className="text-xs border-collapse min-w-full">
          <thead>
            <tr className="bg-slate-50">
              <th className="sticky left-0 z-10 bg-slate-50 text-left px-3 py-2 min-w-[260px]" />
              {columns.map((c) => (
                <th key={c.id} className="px-1.5 py-2" title={c.displayName}>
                  <div className="w-8 h-8 rounded-lg bg-slate-100 border border-slate-200/80 text-slate-700 flex items-center justify-center text-[11px] font-semibold mx-auto">
                    {initialsOf(c.displayName)}
                  </div>
                </th>
              ))}
              <th className="px-3 py-2 text-slate-500 font-medium">
                {t("teamTracking.matrixHolders")}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className="border-t border-slate-100 hover:bg-slate-50/60">
                <td className="sticky left-0 z-10 bg-white px-3 py-2 max-w-[300px]">
                  <p className="font-medium text-slate-900 truncate">
                    {row.access.displayName}
                  </p>
                  <p className="text-slate-500 truncate">
                    {typeLabel(row.access.type)}
                    {row.access.source?.name && ` · ${row.access.source.name}`}
                    {row.access.privileged && (
                      <span className="text-red-600 font-medium">
                        {" · "}
                        {t("teamTracking.privileged")}
                      </span>
                    )}
                  </p>
                </td>
                {columns.map((c) => {
                  const held = row.held.has(c.id);
                  return (
                    <td key={c.id} className="px-1.5 py-2 text-center">
                      <span
                        title={c.displayName}
                        className={`inline-block w-3.5 h-3.5 rounded-full ${
                          held
                            ? row.kind === "extra"
                              ? "bg-action"
                              : "bg-slate-300"
                            : row.kind === "common"
                              ? "border-2 border-amber-500"
                              : "bg-slate-100"
                        }`}
                      />
                    </td>
                  );
                })}
                <td className="px-3 py-2 text-center text-slate-500 font-semibold">
                  {row.holders}/{columns.length}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length >= MATRIX_MAX_ROWS && (
        <p className="text-xs text-slate-500">
          {t("teamTracking.matrixTruncated", MATRIX_MAX_ROWS)}
        </p>
      )}
    </div>
  );
};

/** Removal request (comment mandatory) or request of a missing common access. */
const GapActionDialog = ({
  action,
  onClose,
}: {
  action: { kind: "revoke" | "request"; member: Identity; access: IdentityAccessItem };
  onClose: () => void;
}) => {
  const t = useTranslation();
  useEscapeClose(true, () => {
    if (!sending) onClose();
  });
  const isRevoke = action.kind === "revoke";
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; error?: string } | null>(
    null,
  );

  const send = async () => {
    setSending(true);
    try {
      const [res] = isRevoke
        ? await SailPointService.requestRevocations(
            action.member,
            [action.access],
            comment.trim(),
          )
        : await SailPointService.requestGrants(
            action.member,
            [action.access],
            comment.trim(),
          );
      setResult({ ok: res.ok, error: res.error });
    } catch (e) {
      setResult({ ok: false, error: describeApiError(e) });
    } finally {
      setSending(false);
    }
  };

  const canSend = !sending && !result?.ok && (!isRevoke || !!comment.trim());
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
              {t(isRevoke ? "teamTracking.revokeTitle" : "teamTracking.requestTitle")}
            </h3>
            <p className="text-sm text-slate-500 mt-1">
              {t(isRevoke ? "teamTracking.revokeIntro" : "teamTracking.requestIntro")}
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
            <p className="font-semibold text-slate-800">{action.access.displayName}</p>
            <p className="text-xs text-slate-500 mt-0.5">
              {action.member.displayName}
              {action.access.source?.name && ` · ${action.access.source.name}`}
            </p>
          </div>
          {result ? (
            <p
              className={`text-sm flex items-start gap-2 ${
                result.ok ? "text-emerald-700" : "text-red-600"
              }`}
            >
              {result.ok ? (
                <Check size={16} className="mt-0.5 shrink-0" />
              ) : (
                <AlertTriangle size={16} className="mt-0.5 shrink-0" />
              )}
              <span className="break-words">
                {result.ok
                  ? t("teamTracking.actionSent")
                  : `${t("teamTracking.resultFail")} ${result.error ?? ""}`}
              </span>
            </p>
          ) : null}
          {!result?.ok && (
            <label className="block text-sm font-semibold text-slate-800">
              {t("teamTracking.extendComment")}
              {isRevoke ? " *" : ""}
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
              {t(
                sending
                  ? "teamTracking.sending"
                  : isRevoke
                    ? "teamTracking.revokeAction"
                    : "teamTracking.requestAction",
              )}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
};
