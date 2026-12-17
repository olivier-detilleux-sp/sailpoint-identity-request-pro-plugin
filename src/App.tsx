import {
  sodViolationOf,
  hasSodViolation,
  SodViolationBanner,
} from "./SodViolation.tsx";
import {
  useState,
  useEffect,
  useRef,
  Key,
  ReactNode,
  Fragment,
} from "react";
import {
  Search,
  Shield,
  Pencil,
  ShoppingCart,
  X,
  ChevronRight,
  ChevronDown,
  Info,
  CheckCircle2,
  Zap,
  Loader2,
  Plus,
  Check,
  XCircle,
  Users,
  Filter,
  ArrowRight,
  Clock,
  Home,
  Package,
  Trash2,
  RefreshCw,
  Send,
  ShieldCheck,
  UserCheck,
  Flag,
  Ban,
  Layers,
  Star,
  TriangleAlert,
  ShieldAlert,
  ArrowLeftRight,
  LayoutGrid,
  List,
} from "lucide-react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "motion/react";
import {
  AccessItem,
  AccessItemType,
  PendingRequest,
  MetadataFieldType,
  AccessRequestConfig,
  PublicIdentityConfig,
  Identity,
  IdentityAccessItem,
  RoleAssignmentDetail,
  IdentityAccount,
  AccessRequestStatus,
  ItsmTicket,
  RequestListFilters,
  AppItem,
  AppAccessProfile,
  AccessModelMetadata,
  ContentRef,
  FormDefinitionView,
  FormInstanceRef,
} from "./types.ts";
import { getPreference, setPreference } from "./plugin/preferences.ts";
import { useEscapeClose } from "./useEscapeClose.ts";
import {
  SailPointService,
  BATCH_ID_KEY,
  BATCH_SIZE_KEY,
  identityResultLimit,
  accessResultLimit,
} from "./services/sailpointService.ts";
import { pluginConfig } from "./pluginConfig.ts";
import {
  Favorite,
  loadFavorites,
  saveFavorites,
  slimRequest,
  singleFavoriteKey,
  batchFavoriteKey,
} from "./favorites.ts";
import { isOrgAdmin } from "./plugin/sdk.ts";
import { TeamTrackingView } from "./TeamTracking.tsx";
import { usePlugin } from "./plugin/PluginProvider.tsx";
import { describeApiError } from "./plugin/apiClient.ts";
import {
  ReminderDialog,
  CancelRequestsDialog,
  pendingApprovers,
  canCancelRequest,
  type CancelTarget,
} from "./RequestActions.tsx";
import getBrowserLocale, {
  LocaleContext,
  getTranslator,
  useTranslation,
} from "./i18n.ts";

const ITEMS_PAGE = 60;

type ViewState =
  | "DASHBOARD"
  | "SELECT_BENEFICIARIES"
  | "SELECT_ACCESS"
  | "TRACK_REQUESTS"
  | "TEAM_TRACKING";

// Recursive function to extract all possible values for each attribute from the membership criteria
const extractValuesFromCriteria = (
  criteria: any,
  result: Record<string, Set<string>> = {},
) => {
  if (!criteria) {
    return result;
  }

  // Case: It's an EQUALS operation on an identity attribute
  if (
    criteria.operation === "EQUALS" &&
    criteria.key?.property?.startsWith("attribute.")
  ) {
    const attrName = criteria.key.property.replace("attribute.", "");
    if (!result[attrName]) result[attrName] = new Set();
    if (criteria.stringValue) {
      result[attrName].add(criteria.stringValue);
    }
  }

  // Recurse into children
  if (criteria.children && Array.isArray(criteria.children)) {
    criteria.children.forEach((child: any) =>
      extractValuesFromCriteria(child, result),
    );
  }

  return result;
};

/**
 * Application icon without any external asset (the plugin CSP only allows
 * `img-src 'self'`): initials on a color derived from the application name, so
 * the same application always gets the same color.
 */
const avatarHue = (name: string) => {
  let hue = 0;
  for (let i = 0; i < name.length; i++) {
    hue = (hue * 31 + name.charCodeAt(i)) % 360;
  }
  return hue;
};

const SourceAvatar = ({
  name,
  size = 40,
}: {
  name: string;
  size?: number;
}) => {
  const initials =
    name
      .split(/[\s\-_.]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((word) => word[0])
      .join("")
      .toUpperCase() || "?";
  return (
    <div
      className="shrink-0 rounded-xl flex items-center justify-center font-semibold text-white shadow-sm"
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * 0.38),
        backgroundColor: `hsl(${avatarHue(name)} 55% 42%)`,
      }}
      aria-hidden="true"
    >
      {initials}
    </div>
  );
};

/**
 * Application avatar: the tenant's custom icon when there is one, else initials.
 * The picture is drawn on a canvas because the plugin CSP (`img-src 'self'`)
 * blocks external <img> sources.
 */
const AppAvatar = ({
  appId,
  name,
  size = 40,
}: {
  appId: string;
  name: string;
  size?: number;
}) => {
  const [icon, setIcon] = useState<ImageBitmap | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let cancelled = false;
    setIcon(null);
    SailPointService.getApplicationIcon(appId).then((bitmap) => {
      if (!cancelled) setIcon(bitmap);
    });
    return () => {
      cancelled = true;
    };
  }, [appId]);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!icon || !canvas) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(size * ratio);
    canvas.height = Math.round(size * ratio);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.imageSmoothingQuality = "high";
    // The pictures come with a transparent margin: crop to the visible part so
    // it fills the whole tile.
    let sx = 0;
    let sy = 0;
    let sw = icon.width;
    let sh = icon.height;
    try {
      const probe = document.createElement("canvas");
      probe.width = icon.width;
      probe.height = icon.height;
      const pctx = probe.getContext("2d", { willReadFrequently: true });
      if (pctx) {
        pctx.drawImage(icon, 0, 0);
        const { data } = pctx.getImageData(0, 0, icon.width, icon.height);
        let minX = icon.width;
        let minY = icon.height;
        let maxX = -1;
        let maxY = -1;
        for (let y = 0; y < icon.height; y++) {
          for (let x = 0; x < icon.width; x++) {
            if (data[(y * icon.width + x) * 4 + 3] > 16) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        if (maxX >= minX && maxY >= minY) {
          sx = minX;
          sy = minY;
          sw = maxX - minX + 1;
          sh = maxY - minY + 1;
        }
      }
    } catch {
      /* keep the whole picture */
    }
    // Cover the square (the crop is nearly square already).
    const scale = Math.max(canvas.width / sw, canvas.height / sh);
    const w = sw * scale;
    const h = sh * scale;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(
      icon,
      sx,
      sy,
      sw,
      sh,
      (canvas.width - w) / 2,
      (canvas.height - h) / 2,
      w,
      h,
    );
  }, [icon, size]);
  if (!icon) return <SourceAvatar name={name} size={size} />;
  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="shrink-0 rounded-xl"
      style={{ width: size, height: size }}
    />
  );
};

/**
 * Building blocks shared by the two steps of a request (beneficiaries, catalog)
 * so that both pages look and behave the same:
 *   header   : steps (where am I / go back) + my requests + cart
 *   toolbar  : [mode switch] [search] [For: ... + step action]
 *   content  : [filters] [tiles grid]
 */

/** Mode switch of the toolbars: the Horizon quick filter (ISC list pages). */
function SegmentedSwitch<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string; badge?: number }[];
  onChange: (value: T) => void;
}) {
  return (
    <div
      role="tablist"
      className="inline-flex items-center gap-4 p-1 bg-white border border-slate-300 rounded-lg"
    >
      {options.map((o) => {
        const active = value === o.value;
        return (
          <button
            key={o.value}
            role="tab"
            aria-selected={active}
            onClick={() => onChange(o.value)}
            className={`h-9 px-3 rounded-md text-sm font-medium whitespace-nowrap flex items-center gap-1.5 cursor-pointer transition-[background-color,box-shadow] duration-200 focus-visible:outline focus-visible:outline-1 focus-visible:outline-action ${
              active
                ? "bg-action text-white"
                : "bg-white text-slate-500 hover:bg-slate-50 hover:shadow-[1px_4px_12px_#212b361a]"
            }`}
          >
            {o.label}
            {o.badge !== undefined && o.badge > 0 && (
              <span className="min-w-6 px-1.5 rounded border border-slate-300 text-sm font-semibold leading-6 text-center shadow-[inset_0_1px_5px_1px_rgb(0_0_0/0.03)]">
                {o.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

type ViewMode = "tiles" | "list";

const ViewModeToggle = ({
  value,
  onChange,
}: {
  value: ViewMode;
  onChange: (next: ViewMode) => void;
}) => {
  const t = useTranslation();
  return (
    <div
      role="group"
      className="inline-flex items-center p-0.5 bg-white border border-slate-300 rounded-lg"
    >
      <button
        type="button"
        onClick={() => onChange("tiles")}
        title={t("beneficiarySelection.viewTiles")}
        aria-label={t("beneficiarySelection.viewTiles")}
        aria-pressed={value === "tiles"}
        className={`h-8 px-2.5 rounded-md text-sm font-medium flex items-center gap-1.5 cursor-pointer transition-colors ${
          value === "tiles"
            ? "bg-action text-white"
            : "text-slate-600 hover:bg-slate-50 hover:text-slate-800"
        }`}
      >
        <LayoutGrid size={15} />
        <span className="hidden sm:inline">{t("beneficiarySelection.viewTiles")}</span>
      </button>
      <button
        type="button"
        onClick={() => onChange("list")}
        title={t("beneficiarySelection.viewList")}
        aria-label={t("beneficiarySelection.viewList")}
        aria-pressed={value === "list"}
        className={`h-8 px-2.5 rounded-md text-sm font-medium flex items-center gap-1.5 cursor-pointer transition-colors ${
          value === "list"
            ? "bg-action text-white"
            : "text-slate-600 hover:bg-slate-50 hover:text-slate-800"
        }`}
      >
        <List size={15} />
        <span className="hidden sm:inline">{t("beneficiarySelection.viewList")}</span>
      </button>
    </div>
  );
};

/** The "x" of a search field: empties it (hidden while the field is empty). */
const ClearSearchButton = ({
  value,
  onClear,
  className = "",
  size = 14,
}: {
  value: string;
  onClear: () => void;
  className?: string;
  size?: number;
}) => {
  const t = useTranslation();
  if (!value) return null;
  return (
    <button
      type="button"
      onClick={onClear}
      title={t("app.clearSearch")}
      aria-label={t("app.clearSearch")}
      className={`p-1 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer ${className}`}
    >
      <X size={size} />
    </button>
  );
};

/** Escape empties a search field. */
const clearOnEscape =
  (value: string, onClear: () => void) =>
  (e: { key: string; stopPropagation: () => void }) => {
    if (e.key === "Escape" && value) {
      e.stopPropagation();
      onClear();
    }
  };

/** Search field of the toolbars: the Horizon search bar. */
const ToolbarSearch = ({
  value,
  onChange,
  placeholder,
  loading,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  loading?: boolean;
}) => (
  <div className="form-field flex items-center h-[46px] px-4">
    <Search size={16} className="shrink-0 mr-3 text-slate-900" />
    <input
      type="text"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={clearOnEscape(value, () => onChange(""))}
      placeholder={placeholder}
      className="flex-1 min-w-0 bg-transparent outline-none text-base text-slate-900 placeholder:text-slate-500"
    />
    {loading && (
      <Loader2 size={16} className="shrink-0 ml-2 animate-spin text-action" />
    )}
    <ClearSearchButton
      value={value}
      onClear={() => onChange("")}
      className="shrink-0 ml-1 -mr-1"
      size={16}
    />
  </div>
);

/** Collapsible sidebar filter group: a title that folds its values away. */
const FilterGroup = ({
  title,
  count = 0,
  defaultOpen = true,
  children,
}: {
  title: string;
  count?: number;
  defaultOpen?: boolean;
  children: ReactNode;
}) => {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-2 px-2 mb-3 text-left text-sm font-semibold text-slate-800 hover:text-action cursor-pointer transition-colors"
      >
        <span className="flex items-center gap-2 min-w-0">
          <span className="truncate">{title}</span>
          {!open && count > 0 && (
            <span className="shrink-0 min-w-5 px-1.5 rounded bg-indigo-50 text-action text-xs font-semibold text-center">
              {count}
            </span>
          )}
        </span>
        <ChevronDown
          size={16}
          className={`shrink-0 text-slate-500 transition-transform duration-200 ${open ? "" : "-rotate-90"}`}
        />
      </button>
      {open && children}
    </div>
  );
};

/** One entitlement of a content list (name, description, technical value / DN). */
const EntitlementRow = ({ entry }: { entry: ContentRef }) => (
  <li className="flex gap-3 px-3 py-2.5">
    <Shield size={14} className="mt-0.5 shrink-0 text-slate-400" />
    <div className="min-w-0 flex-1 space-y-0.5">
      <p className="text-sm font-semibold text-slate-800 break-words">
        {entry.name}
      </p>
      {entry.description && (
        <p className="text-xs text-slate-500 break-words">{entry.description}</p>
      )}
      {entry.value && (
        <p className="text-xs font-mono text-slate-500 break-all">
          {entry.attribute ? `${entry.attribute} = ` : ""}
          {entry.value}
        </p>
      )}
      {entry.source && (
        <p className="text-xs text-slate-400">{entry.source}</p>
      )}
    </div>
  </li>
);

/** Access profile of a role: expandable, its entitlements are loaded on demand. */
const AccessProfileRow = ({ entry }: { entry: ContentRef }) => {
  const t = useTranslation();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<{
    loading: boolean;
    refs: ContentRef[] | null;
  }>({ loading: false, refs: null });

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && !state.refs && !state.loading && entry.id) {
      setState({ loading: true, refs: null });
      SailPointService.getAccessItemContent(entry.id, AccessItemType.APPLICATION)
        .then((c) => setState({ loading: false, refs: c?.entitlements ?? [] }))
        .catch(() => setState({ loading: false, refs: [] }));
    }
  };

  return (
    <li>
      <button
        type="button"
        onClick={toggle}
        className="w-full flex items-center gap-2 px-3 py-2.5 text-left hover:bg-slate-50 cursor-pointer"
      >
        <ChevronRight
          size={14}
          className={`shrink-0 text-slate-400 transition-transform ${open ? "rotate-90" : ""}`}
        />
        <Package size={14} className="shrink-0 text-action" />
        <span className="text-xs font-semibold text-slate-800 break-words">
          {entry.name}
        </span>
      </button>
      {open && (
        <div className="pl-8 pr-3 pb-3">
          {state.loading ? (
            <Loader2 size={14} className="animate-spin text-action" />
          ) : state.refs && state.refs.length > 0 ? (
            <ul className="divide-y divide-slate-100 border border-slate-200 rounded-lg bg-white">
              {state.refs.map((e, i) => (
                <EntitlementRow key={e.id || i} entry={e} />
              ))}
            </ul>
          ) : (
            <p className="text-xs text-slate-500">{t("app.contentUnavailable")}</p>
          )}
        </div>
      )}
    </li>
  );
};

/** A titled, filterable list of content entries (entitlements or access profiles). */
const ContentList = ({
  title,
  refs,
  profiles,
}: {
  title: string;
  refs: ContentRef[];
  profiles?: boolean;
}) => {
  const t = useTranslation();
  const [filter, setFilter] = useState("");
  const q = filter.trim().toLowerCase();
  const shown = q
    ? refs.filter((r) =>
        [r.name, r.description, r.value, r.source].some((v) =>
          (v || "").toLowerCase().includes(q),
        ),
      )
    : refs;
  return (
    <div>
      <div className="flex items-center justify-between gap-3 mb-2">
        <h4 className="text-sm font-semibold text-slate-800">
          {title} ({refs.length})
        </h4>
        {refs.length > 6 && (
          <div className="relative">
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={clearOnEscape(filter, () => setFilter(""))}
              placeholder={t("app.filterContent")}
              className="h-7 w-40 pl-2 pr-7 form-field text-xs"
            />
            <ClearSearchButton
              value={filter}
              onClear={() => setFilter("")}
              size={12}
              className="absolute right-1 top-1/2 -translate-y-1/2"
            />
          </div>
        )}
      </div>
      <ul className="max-h-[22rem] overflow-y-auto custom-scrollbar divide-y divide-slate-100 border border-slate-200 rounded-lg bg-white">
        {shown.map((r, i) =>
          profiles ? (
            <AccessProfileRow key={r.id || i} entry={r} />
          ) : (
            <EntitlementRow key={r.id || i} entry={r} />
          ),
        )}
        {shown.length === 0 && (
          <li className="px-3 py-3 text-xs text-slate-500">—</li>
        )}
      </ul>
    </div>
  );
};

/** Facts, metadata and content (entitlements / access profiles) of a catalog object. */
const ItemDetails = ({ item }: { item: AccessItem }) => {
  const t = useTranslation();
  const d = item.details;
  const isEntitlement = item.type === AccessItemType.ENTITLEMENT;
  const [loaded, setLoaded] = useState<{
    id: string;
    entitlements: ContentRef[];
    accessProfiles: ContentRef[];
  } | null>(null);
  const [loadingContent, setLoadingContent] = useState(false);

  const hasInlineContent =
    !!d?.entitlements?.length || !!d?.accessProfiles?.length;

  // The search document does not carry the content of roles / access profiles:
  // administrators can read it from the access profile / role APIs.
  useEffect(() => {
    if (isEntitlement || hasInlineContent) return;
    let cancelled = false;
    setLoadingContent(true);
    SailPointService.getAccessItemContent(item.id, item.type)
      .then((c) => {
        if (!cancelled && c) setLoaded({ id: item.id, ...c });
      })
      .finally(() => !cancelled && setLoadingContent(false));
    return () => {
      cancelled = true;
    };
  }, [item.id]);

  const entitlements =
    d?.entitlements ?? (loaded?.id === item.id ? loaded.entitlements : []);
  const accessProfiles =
    d?.accessProfiles ?? (loaded?.id === item.id ? loaded.accessProfiles : []);

  // Roles and access profiles show little here (their content is listed below);
  // entitlements keep their source and risk. Dates are never shown.
  const facts: [string, string][] = [];
  if (isEntitlement && item.source) {
    facts.push([t("app.sourceLabel"), item.source]);
  }
  if (d?.owner) facts.push([t("app.owner"), d.owner]);
  if (d?.apps?.length) facts.push([t("app.appsLabel"), d.apps.join(", ")]);
  if (d?.value) facts.push([d.attribute || t("app.value"), d.value]);
  if (isEntitlement && item.risk) facts.push([t("app.risk"), item.risk]);

  const metadata: Record<string, string[]> = {};
  item.accessModelMetadata?.forEach((m) => {
    (metadata[m.name] ||= []).push(m.valueName || m.value);
  });

  const unavailable =
    !isEntitlement &&
    !hasInlineContent &&
    !loadingContent &&
    !entitlements?.length &&
    !accessProfiles?.length;

  return (
    <div className="space-y-6">
      {facts.length > 0 && (
        <section>
          <h4 className="text-sm font-semibold text-slate-800 mb-2">
            {t("app.detailsTitle")}
          </h4>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            {facts.map(([label, value]) => (
              <Fragment key={label}>
                <dt className="font-semibold text-slate-500">{label}</dt>
                <dd className="text-slate-800 break-words">{value}</dd>
              </Fragment>
            ))}
          </dl>
        </section>
      )}

      {Object.keys(metadata).length > 0 && (
        <section>
          <h4 className="text-sm font-semibold text-slate-800 mb-2">
            {t("app.metadataTitle")}
          </h4>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            {Object.entries(metadata).map(([name, values]) => (
              <Fragment key={name}>
                <dt className="font-semibold text-slate-500">{name}</dt>
                <dd className="flex flex-wrap gap-1.5">
                  {values.map((v) => (
                    <span
                      key={v}
                      className="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-600"
                    >
                      {v}
                    </span>
                  ))}
                </dd>
              </Fragment>
            ))}
          </dl>
        </section>
      )}

      {accessProfiles && accessProfiles.length > 0 && (
        <ContentList
          title={
            isEntitlement ? t("app.includedIn") : t("app.accessProfilesContent")
          }
          refs={accessProfiles}
          profiles={!isEntitlement}
        />
      )}
      {entitlements && entitlements.length > 0 && !isEntitlement && (
        <ContentList title={t("app.entitlementsContent")} refs={entitlements} />
      )}
      {loadingContent && (
        <div className="flex items-center gap-2 text-xs text-slate-500">
          <Loader2 size={14} className="animate-spin text-action" />
          {t("app.loadingContent")}
        </div>
      )}
      {unavailable && (
        <p className="text-xs text-slate-500">{t("app.contentUnavailable")}</p>
      )}
    </div>
  );
};

/** Renders the elements of a custom form definition (answers in `value`). */
const FormFields = ({
  definition,
  value,
  onChange,
}: {
  definition: FormDefinitionView;
  value: Record<string, any>;
  onChange: (next: Record<string, any>) => void;
}) => {
  const set = (key: string, v: any) => onChange({ ...value, [key]: v });
  return (
    <div className="space-y-4">
      {definition.fields.map((f) => {
        if (f.type === "SECTION") {
          return (
            <h5
              key={f.key}
              className="text-xs font-semibold text-slate-800 pt-2"
            >
              {f.label}
            </h5>
          );
        }
        if (f.type === "DESCRIPTION") {
          return (
            <p key={f.key} className="text-xs text-slate-500">
              {f.label}
            </p>
          );
        }
        const label =
          f.type === "SELECT" && f.options?.length ? null : (
          <label className="text-xs font-semibold text-slate-700 flex items-center gap-1">
            {f.label}
            {f.required && <span className="text-red-500">*</span>}
          </label>
          );
        const hint = f.helpText ? (
          <p className="text-[11px] text-slate-400">{f.helpText}</p>
        ) : null;
        const current = value[f.key];
        let control: ReactNode;
        if (f.type === "SELECT" && f.options?.length) {
          control = (
            <CustomSelect
              label={f.required ? `${f.label} *` : f.label}
              options={f.options.map((o) => o.value)}
              selectedValues={
                (f.multiple
                  ? current || []
                  : current
                    ? [current]
                    : []) as string[]
              }
              onToggle={(val) => {
                if (f.multiple) {
                  const arr: string[] = current || [];
                  set(
                    f.key,
                    arr.includes(val)
                      ? arr.filter((x) => x !== val)
                      : [...arr, val],
                  );
                } else {
                  set(f.key, val);
                }
              }}
              placeholder={f.placeholder || "—"}
              isMulti={!!f.multiple}
            />
          );
        } else if (f.type === "TOGGLE") {
          control = (
            <label className="inline-flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={!!current}
                onChange={(e) => set(f.key, e.target.checked)}
                className="h-4 w-4 accent-action"
              />
              {f.placeholder || ""}
            </label>
          );
        } else if (f.type === "TEXTAREA") {
          control = (
            <textarea
              rows={3}
              value={current || ""}
              onChange={(e) => set(f.key, e.target.value)}
              placeholder={f.placeholder}
              className="w-full px-3 py-2 form-field text-sm text-slate-900 resize-none"
            />
          );
        } else {
          const htmlType =
            f.type === "DATE"
              ? "date"
              : f.type === "EMAIL"
                ? "email"
                : f.type === "PHONE"
                  ? "tel"
                  : f.type === "NUMBER"
                    ? "number"
                    : "text";
          control = (
            <input
              type={htmlType}
              value={current || ""}
              onChange={(e) => set(f.key, e.target.value)}
              placeholder={f.placeholder}
              className="w-full h-10 px-3 form-field text-sm text-slate-900"
            />
          );
        }
        return (
          <div key={f.key} className="space-y-1.5">
            {label}
            {control}
            {hint}
          </div>
        );
      })}
    </div>
  );
};

/** Loads the form attached to an object and renders it. */
const AttachedForm = ({
  formDefinitionId,
  instance,
  onInstance,
  value,
  onChange,
  onDefinition,
}: {
  formDefinitionId: string;
  /** Form instance already created for this request line (reused when editing). */
  instance?: FormInstanceRef;
  onInstance: (ref: FormInstanceRef) => void;
  value: Record<string, any>;
  onChange: (next: Record<string, any>) => void;
  onDefinition: (def: FormDefinitionView | null) => void;
}) => {
  const t = useTranslation();
  const [def, setDef] = useState<FormDefinitionView | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The answers may be put in place (edited cart line, request sent again)
  // after this effect started: the defaults must be merged with the latest ones.
  const latestValue = useRef(value);
  latestValue.current = value;

  useEffect(() => {
    let cancelled = false;
    setDef(null);
    setError(null);
    onDefinition(null);
    // Same sequence as the request center: create the form instance, then read
    // it to get the elements to display (a reused instance is read directly).
    (async () => {
      let ref = instance;
      let d: Awaited<ReturnType<typeof SailPointService.getFormInstanceView>> | null =
        null;
      if (ref) {
        try {
          d = await SailPointService.getFormInstanceView(ref);
        } catch (e) {
          console.warn("Form instance not readable, creating a new one", e);
          ref = undefined;
        }
      }
      if (!d) {
        ref = await SailPointService.createFormInstance(formDefinitionId);
        d = await SailPointService.getFormInstanceView(ref);
      }
      if (cancelled) return;
      onInstance(ref!);
      setDef(d);
      onDefinition(d);
      // Defaults of the form elements.
      const defaults: Record<string, any> = {};
      d.fields.forEach((f) => {
        if (f.defaultValue !== undefined && f.defaultValue !== "")
          defaults[f.key] = f.defaultValue;
      });
      if (Object.keys(defaults).length > 0)
        onChange({ ...defaults, ...latestValue.current });
    })().catch((e) => !cancelled && setError(describeApiError(e)));
    return () => {
      cancelled = true;
    };
  }, [formDefinitionId]);

  if (error) {
    return (
      <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
        {t("app.formUnavailable")} {error}
      </p>
    );
  }
  if (!def) {
    return (
      <div className="flex items-center gap-2 text-xs text-slate-500">
        <Loader2 size={14} className="animate-spin text-action" />
        {t("app.loadingForm")}
      </div>
    );
  }
  return <FormFields definition={def} value={value} onChange={onChange} />;
};

/** Collapsible metadata filters (one group per metadata attribute). */
const MetadataFilterGroups = ({
  filters,
  selected,
  onToggle,
}: {
  filters: { name: string; values: string[] }[];
  selected: Record<string, string[]>;
  onToggle: (name: string, value: string) => void;
}) => (
  <section className="space-y-6">
    {filters.map((filter) => (
      <FilterGroup
        key={filter.name}
        title={filter.name}
        count={selected[filter.name]?.length ?? 0}
        defaultOpen={false}
      >
        <div className="flex flex-wrap gap-1.5 px-1">
          {filter.values.map((val) => (
            <button
              key={val}
              onClick={() => onToggle(filter.name, val)}
              className={`px-2 py-1 rounded-md text-xs font-semibold transition-all border cursor-pointer ${
                selected[filter.name]?.includes(val)
                  ? "bg-indigo-50 border-indigo-200 text-action"
                  : "bg-slate-50 border-slate-200 text-slate-500 hover:border-slate-350"
              }`}
            >
              {val}
            </button>
          ))}
        </div>
      </FilterGroup>
    ))}
  </section>
);

/** Distinct metadata (name -> sorted values) found in a list of entries. */
const collectMetadataFilters = (lists: (AccessModelMetadata[] | undefined)[]) => {
  const filters: Record<string, Set<string>> = {};
  lists.forEach((list) =>
    list?.forEach((meta) => {
      if (!filters[meta.name]) filters[meta.name] = new Set();
      filters[meta.name].add(meta.value);
    }),
  );
  return Object.entries(filters).map(([name, values]) => ({
    name,
    values: Array.from(values).sort(),
  }));
};

/** Sticky bar under the header: [left] [center, grows] [right]. */
const FlowToolbar = ({
  left,
  center,
  right,
}: {
  left: ReactNode;
  center: ReactNode;
  right: ReactNode;
}) => (
  <div className="sticky top-14 z-30 bg-slate-100/95 backdrop-blur border-b border-slate-200">
    <div className="max-w-[1680px] mx-auto px-6 py-3 flex items-center gap-4">
      <div className="shrink-0">{left}</div>
      <div className="flex-1 min-w-0">{center}</div>
      <div className="shrink-0 max-w-[45%] min-w-0">{right}</div>
    </div>
  </div>
);

/** "For: A, B +2" recap of the beneficiaries, with the step action as children. */
const ForRecap = ({
  identities,
  children,
}: {
  identities: Identity[];
  children?: ReactNode;
}) => {
  const t = useTranslation();
  return (
    <div className="flex items-center gap-3 text-sm text-slate-600 min-w-0">
      <div className="flex items-center gap-2 min-w-0">
        <Users size={14} className="shrink-0 text-slate-400" />
        {identities.length === 0 ? (
          <span className="font-semibold text-rose-600 truncate">
            {t("app.noBeneficiary")}
          </span>
        ) : (
          <span className="truncate">
            <span className="font-semibold text-slate-800">
              {t("app.deliverTo")}
            </span>{" "}
            {identities
              .slice(0, 2)
              .map((identity) => identity.displayName)
              .join(", ")}
            {identities.length > 2 && ` +${identities.length - 2}`}
          </span>
        )}
      </div>
      {children}
    </div>
  );
};

/** One step of the header breadcrumb. */
const StepButton = ({
  index,
  label,
  active,
  done,
  disabled,
  title,
  onClick,
}: {
  index: number;
  label: string;
  active: boolean;
  done?: boolean;
  disabled?: boolean;
  title?: string;
  onClick: () => void;
}) => (
  <button
    onClick={onClick}
    disabled={disabled}
    title={title}
    aria-current={active ? "step" : undefined}
    className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm font-semibold transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent ${
      active
        ? "text-action bg-indigo-50"
        : "text-slate-500 hover:bg-slate-100 hover:text-slate-800"
    }`}
  >
    <span
      className={`w-5 h-5 rounded-full flex items-center justify-center text-xs ${
        active
          ? "bg-action text-white"
          : done
            ? "bg-emerald-500 text-white"
            : "bg-slate-200 text-slate-600"
      }`}
    >
      {done && !active ? <Check size={11} /> : index}
    </span>
    {label}
  </button>
);

/**
 * Notice: lists show the first results only, a search narrows them. The cross
 * hides it for good (per browser, see plugin/preferences).
 */
const ResultsLimitNotice = ({
  scope,
  limit,
}: {
  scope: "identities" | "access";
  limit: number;
}) => {
  const t = useTranslation();
  const prefKey = `limitNoticeDismissed:${scope}`;
  const [hidden, setHidden] = useState(() => getPreference(prefKey) === "1");
  if (hidden) return null;
  const amount = limit.toLocaleString();

  return (
    <div
      role="note"
      className="mb-3 rounded-md border border-blue-200 bg-blue-50 pl-3 pr-1.5 py-2 text-[13px] text-slate-700 flex items-start gap-2"
    >
      <Info size={15} className="shrink-0 mt-0.5 text-blue-700" />
      <p className="flex-1 min-w-0 leading-snug">
        <span className="font-semibold text-slate-900">
          {t("limitNotice.title")}.
        </span>{" "}
        {scope === "identities"
          ? t("limitNotice.identities", amount)
          : t("limitNotice.access", amount)}{" "}
        {t("limitNotice.tip")}
      </p>
      <button
        type="button"
        onClick={() => {
          setPreference(prefKey, "1");
          setHidden(true);
        }}
        aria-label={t("limitNotice.close")}
        title={t("limitNotice.close")}
        className="shrink-0 p-1 rounded text-slate-500 hover:bg-blue-100 hover:text-slate-800 cursor-pointer"
      >
        <X size={14} />
      </button>
    </div>
  );
};

/** Dashboard button of the request flow (abandons it); asks for a second click when something would be lost. */
const LeaveButton = ({
  needsConfirm,
  onLeave,
}: {
  needsConfirm: boolean;
  onLeave: () => void;
}) => {
  const t = useTranslation();
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (!confirming) return;
    const id = setTimeout(() => setConfirming(false), 4000);
    return () => clearTimeout(id);
  }, [confirming]);
  return (
    <button
      onClick={() =>
        needsConfirm && !confirming ? setConfirming(true) : onLeave()
      }
      className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-semibold transition-colors cursor-pointer ${
        confirming
          ? "bg-red-50 text-red-600"
          : "text-slate-600 hover:bg-slate-100"
      }`}
    >
      {confirming ? <X size={18} /> : <Home size={18} />}
      {confirming ? t("app.leaveConfirm") : t("historyView.dashboard")}
    </button>
  );
};

interface DashboardProps {
  user: any;
  onStartRequest: () => void;
  setView: (view: ViewState) => void;
}

const Dashboard = ({
  onStartRequest,
  setView,
}: DashboardProps) => {
  const t = useTranslation();
  return (
    <div className="max-w-[1680px] mx-auto py-10 px-6">
      <div className="mb-10 rounded-2xl bg-gradient-to-br from-hero to-[#0a1f5c] text-white p-10 md:p-12 relative overflow-hidden">
        <div className="absolute -right-16 -top-16 w-72 h-72 rounded-full bg-white/5" />
        <div className="absolute right-24 -bottom-28 w-64 h-64 rounded-full bg-white/5" />
        <div className="relative max-w-2xl">
          <h2 className="text-3xl font-semibold tracking-tight">
            {t("dashboard.heroTitle")}
          </h2>
          <p className="mt-3 text-white text-base leading-relaxed [text-shadow:0_1px_2px_rgba(0,0,0,0.3)]">
            {t("dashboard.tagline")}
          </p>
          <button
            onClick={onStartRequest}
            className="mt-6 inline-flex items-center gap-2 bg-white text-action font-medium px-4 py-2.5 rounded-lg hover:bg-indigo-50 transition-colors cursor-pointer"
          >
            {t("dashboard.newRequest")} <ArrowRight size={16} />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <motion.div
          whileHover={{ y: -3 }}
          onClick={() => setView("TRACK_REQUESTS")}
          className="hz-card hover:border-emerald-500 p-8 cursor-pointer hover:shadow-md transition-all group relative overflow-hidden flex flex-col justify-between"
        >
          <div>
            <div className="w-14 h-14 bg-emerald-50 rounded-lg flex items-center justify-center text-emerald-500 mb-6 group-hover:bg-emerald-500 group-hover:text-white transition-colors duration-200">
              <CheckCircle2 size={28} />
            </div>
            <h3 className="text-lg font-semibold text-slate-900 mb-2">
              {t("dashboard.myRequestsTitle")}
            </h3>
            <p className="text-slate-600 text-sm leading-relaxed mb-6">
              {t("dashboard.myRequestsDescription")}
            </p>
          </div>
          <div className="flex items-center text-emerald-600 text-sm font-semibold gap-1 group-hover:gap-2 transition-all">
            {t("dashboard.consult")} <ArrowRight size={14} />
          </div>
        </motion.div>

        {pluginConfig.features.teamTracking && (
        <motion.div
          whileHover={{ y: -3 }}
          onClick={() => setView("TEAM_TRACKING")}
          className="hz-card hover:border-violet-500 p-8 cursor-pointer hover:shadow-md transition-all group relative overflow-hidden flex flex-col justify-between"
        >
          <div>
            <div className="w-14 h-14 bg-violet-50 rounded-lg flex items-center justify-center text-violet-500 mb-6 group-hover:bg-violet-500 group-hover:text-white transition-colors duration-200">
              <ShieldCheck size={28} />
            </div>
            <h3 className="text-lg font-semibold text-slate-900 mb-2">
              {t("dashboard.teamTrackingTitle")}
            </h3>
            <p className="text-slate-600 text-sm leading-relaxed mb-6">
              {t("dashboard.teamTrackingDescription")}
            </p>
          </div>
          <div className="flex items-center text-violet-600 text-sm font-semibold gap-1 group-hover:gap-2 transition-all">
            {t("dashboard.follow")} <ArrowRight size={14} />
          </div>
        </motion.div>
        )}
      </div>
    </div>
  );
};

interface BeneficiarySelectionProps {
  identitySearchQuery: string;
  handleSearchIdentities: (q: string) => void;
  searchingIdentities: boolean;
  availableIdentities: Identity[];
  selectedIdentities: Identity[];
  toggleIdentity: (identity: Identity) => void;
  setView: (view: ViewState) => void;
  publicIdentityConfig: PublicIdentityConfig | null;
  selectedIdentityFilters: Record<string, string[]>;
  toggleIdentityFilter: (name: string, value: string) => void;
  isTeamView: boolean;
  hasDirectReports: boolean | null;
  onTeamViewChange: (team: boolean) => void;
  selectAllIdentities: (identities: Identity[]) => void;
  deselectIdentities: (identities: Identity[]) => void;
  onClearSelection: () => void;
  /** Total number of matches reported by the API, when known. */
  identityTotal?: number;
}

type BeneficiaryScope = "TEAM" | "ALL" | "SELECTED";

const BeneficiarySelection = ({
  identitySearchQuery,
  handleSearchIdentities,
  searchingIdentities,
  availableIdentities,
  selectedIdentities,
  toggleIdentity,
  setView,
  publicIdentityConfig,
  selectedIdentityFilters,
  toggleIdentityFilter,
  isTeamView,
  hasDirectReports,
  onTeamViewChange,
  selectAllIdentities,
  deselectIdentities,
  onClearSelection,
  identityTotal,
}: BeneficiarySelectionProps) => {
  const t = useTranslation();
  const [viewMode, setViewMode] = useState<ViewMode>(() =>
    getPreference("viewMode.identities") === "list" ? "list" : "tiles",
  );
  const handleViewModeChange = (next: ViewMode) => {
    setViewMode(next);
    setPreference("viewMode.identities", next);
  };
  // "Selected" tab: list the chosen beneficiaries instead of the search results.
  const [showSelected, setShowSelected] = useState(false);
  const scope: BeneficiaryScope = showSelected
    ? "SELECTED"
    : isTeamView
      ? "TEAM"
      : "ALL";
  const handleScopeChange = (next: BeneficiaryScope) => {
    if (next === "SELECTED") {
      setShowSelected(true);
      return;
    }
    setShowSelected(false);
    onTeamViewChange(next === "TEAM");
  };
  // State to track which filter categories are expanded
  const [expandedFilterKeys, setExpandedFilterKeys] = useState<Set<string>>(
    new Set(),
  );
  // Status and counters of the listed identities (identities search); an
  // identity the user may not read simply has none.
  const [summaries, setSummaries] = useState<
    Record<string, NonNullable<Identity["summary"]>>
  >({});
  useEffect(() => {
    const ids = availableIdentities
      .filter((i) => !i.summary)
      .map((i) => i.id);
    if (ids.length === 0) return;
    let cancelled = false;
    SailPointService.loadIdentitySummaries(
      ids,
      (found) => !cancelled && setSummaries((prev) => ({ ...prev, ...found })),
      () => cancelled,
    );
    return () => {
      cancelled = true;
    };
  }, [availableIdentities]);
  const [inspectingIdentityId, setInspectingIdentityId] = useState<
    string | null
  >(null);
  const [inspectedIdentityDetails, setInspectedIdentityDetails] = useState<
    Record<
      string,
      {
        accessItems: IdentityAccessItem[];
        roleAssignments: Record<string, RoleAssignmentDetail[]>;
        restricted: NonNullable<Identity["accessRestricted"]>;
        accounts: IdentityAccount[];
        summary?: Identity["summary"];
      }
    >
  >({});
  const [loadingInspectedDetails, setLoadingInspectedDetails] = useState<
    string | null
  >(null);
  const [activeIdentityTab, setActiveIdentityTab] =
    useState<string>("attributes");
  // Search inside the identity panel (kept while switching identity).
  const [accessQuery, setAccessQuery] = useState("");

  const loadInspectedIdentityDetails = async (identityId: string) => {
    if (inspectedIdentityDetails[identityId]) return; // Already loaded

    setLoadingInspectedDetails(identityId);
    try {
      const identity = await SailPointService.getIdentityWithAccess(identityId);
      const items = identity.access || [];
      const roleAssignments: Record<string, RoleAssignmentDetail[]> = {};

      // For each role, fetch its assignments and then details
      const rolePromises = items
        .filter((item) => item.type === "ROLE")
        .map(async (role) => {
          try {
            const assignments =
              await SailPointService.getIdentityRoleAssignments(
                identityId,
                role.id,
              );
            const assignmentDetailsPromises = assignments.map((assignment) =>
              SailPointService.getRoleAssignmentDetails(
                identityId,
                assignment.id,
              ),
            );
            roleAssignments[role.id] = await Promise.all(
              assignmentDetailsPromises,
            );
          } catch (err) {
            console.warn(
              `Failed to load assignments for role ${role.id} for identity ${identityId}`,
              err,
            );
            roleAssignments[role.id] = []; // Ensure it's an empty array on error
          }
        });

      await Promise.all(rolePromises);

      setInspectedIdentityDetails((prev) => ({
        ...prev,
        [identityId]: {
          accessItems: items,
          roleAssignments,
          restricted: identity.accessRestricted || {},
          accounts: identity.accounts || [],
          summary: identity.summary,
        },
      }));
    } catch (err) {
      console.error("Failed to load access items", err);
    } finally {
      setLoadingInspectedDetails(null);
    }
  };

  const toggleFilterExpand = (key: string) => {
    setExpandedFilterKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // Attribute filters are applied locally too (exact match): they refine the
  // loaded page when the server could not filter, and the "Selected" tab.
  const baseIdentities = showSelected ? selectedIdentities : availableIdentities;
  const searchWords = identitySearchQuery.toLowerCase().split(/\s+/).filter(Boolean);
  const filteredIdentities = baseIdentities.filter((identity) => {
    if (showSelected && searchWords.length > 0) {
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
      if (!searchWords.every((w) => haystack.includes(w))) return false;
    }
    return Object.entries(selectedIdentityFilters).every(
      ([key, selectedValues]) => {
        if (selectedValues.length === 0) return true;
        const idVal = identity.attributes?.[key];
        return idVal && selectedValues.includes(String(idVal));
      },
    );
  });

  // Filter values per attribute: strictly derived from the displayed identities
  // (`filteredIdentities`), so counts and options always match the visible list.
  const identityFilters = (() => {
    if (!publicIdentityConfig?.attributes) return [];

    return publicIdentityConfig.attributes
      .map((attr) => {
        const selectedValues = selectedIdentityFilters[attr.key] ?? [];
        const counts = new Map<string, number>();
        filteredIdentities.forEach((identity) => {
          const val = identity.attributes?.[attr.key];
          if (val) counts.set(String(val), (counts.get(String(val)) || 0) + 1);
        });
        // A selected value always stays visible (to be unselected even if 0 results).
        selectedValues.forEach((value) => {
          if (!counts.has(value)) counts.set(value, 0);
        });

        return {
          key: attr.key,
          name: attr.name,
          values: Array.from(counts.entries())
            .map(([value, count]) => ({ value, count }))
            .sort((a, b) => a.value.localeCompare(b.value)),
        };
      })
      .filter((f) => f.values.length > 0);
  })();
  const loadedAll =
    showSelected ||
    identityTotal === undefined ||
    identityTotal <= availableIdentities.length;
  const selectedIds = new Set(selectedIdentities.map((i) => i.id));

  const inspectedIdentity = [...availableIdentities, ...selectedIdentities].find(
    (i) => i.id === inspectingIdentityId,
  );
  const details = inspectedIdentity
    ? inspectedIdentityDetails[inspectedIdentity.id]
    : null;
  useEscapeClose(!!inspectedIdentity, () => setInspectingIdentityId(null));
  const accessItems = details?.accessItems || [];
  const roleAssignments = details?.roleAssignments || {};
  const restricted = details?.restricted || {};
  const identitySummary =
    inspectedIdentity?.summary ||
    (inspectedIdentity ? summaries[inspectedIdentity.id] : undefined) ||
    details?.summary;
  const accountsLoaded = details?.accounts || inspectedIdentity?.accounts || [];
  // Search over name, description, source, attribute/value and the
  // application(s) bound to the source of the access.
  const accessWords = accessQuery.toLowerCase().split(/\s+/).filter(Boolean);
  const appsOfSource = (sourceName?: string) =>
    (identitySummary?.apps || [])
      .filter((a) => a.source && a.source === sourceName)
      .map((a) => a.name);
  const matchesAccess = (...parts: (string | undefined | null)[]) => {
    if (accessWords.length === 0) return true;
    const haystack = parts.filter(Boolean).join(" ").toLowerCase();
    return accessWords.every((w) => haystack.includes(w));
  };
  const matchesAccessItem = (item: IdentityAccessItem) =>
    matchesAccess(
      item.name,
      item.displayName,
      item.description,
      item.source?.name,
      item.attribute,
      item.value,
      item.owner?.name,
      ...appsOfSource(item.source?.name),
    );
  const roles = accessItems.filter(
    (item) => item.type === "ROLE" && matchesAccessItem(item),
  );
  const entitlements = accessItems.filter(
    (item) => item.type === "ENTITLEMENT" && matchesAccessItem(item),
  );
  const accessProfiles = accessItems.filter(
    (item) => item.type === "ACCESS_PROFILE" && matchesAccessItem(item),
  );
  const accountsShown = accountsLoaded.filter((acc) =>
    matchesAccess(
      acc.source?.name,
      acc.source?.type,
      acc.name,
      acc.accountId,
      ...appsOfSource(acc.source?.name),
      ...Object.values(acc.entitlementAttributes || {}).flat(),
    ),
  );
  const attributeEntries = Object.entries(
    inspectedIdentity?.attributes || {},
  ).filter(([key, val]) => matchesAccess(key, String(val)));
  const searching = accessWords.length > 0;

  return (
    <>
      <FlowToolbar
        left={
          <SegmentedSwitch<BeneficiaryScope>
            value={scope}
            onChange={handleScopeChange}
            options={[
              {
                value: "TEAM",
                label:
                  hasDirectReports === false
                    ? t("beneficiarySelection.self")
                    : t("beneficiarySelection.myTeam"),
              },
              ...(pluginConfig.requestForAnyone === "admins" && !isOrgAdmin()
                ? []
                : [
                    {
                      value: "ALL" as const,
                      label: t("beneficiarySelection.allUsers"),
                    },
                  ]),
              {
                value: "SELECTED",
                label: t("beneficiarySelection.selected"),
                badge: selectedIdentities.length,
              },
            ]}
          />
        }
        center={
          <ToolbarSearch
            value={identitySearchQuery}
            onChange={handleSearchIdentities}
            loading={searchingIdentities && !showSelected}
            placeholder={
              showSelected
                ? t("beneficiarySelection.searchSelectedPlaceholder")
                : isTeamView
                  ? t("beneficiarySelection.searchTeamPlaceholder")
                  : t("beneficiarySelection.searchIdentityPlaceholder")
            }
          />
        }
        right={
          <button
            disabled={selectedIdentities.length === 0}
            onClick={() => setView("SELECT_ACCESS")}
            className="btn-primary shrink-0 !h-9 !min-w-0"
          >
            {t("beneficiarySelection.continue")}
            <ChevronRight size={16} strokeWidth={1.75} />
          </button>
        }
      />

      <div className="max-w-[1680px] mx-auto px-6 py-8 flex gap-8">
        {/* Filters Sidebar */}
        <aside className="w-64 flex-shrink-0">
          <div className="hz-card p-5 space-y-6 sticky top-[8.5rem] max-h-[calc(100vh-9.5rem)] overflow-y-auto custom-scrollbar">
            <div>
              {Object.values(selectedIdentityFilters).some(
                (v) => v.length > 0,
              ) && (
                <div className="flex justify-end mb-3">
                  <button
                    onClick={() => toggleIdentityFilter("", "CLEAR_ALL")}
                    className="text-sm font-medium text-link hover:underline cursor-pointer"
                  >
                    {t("beneficiarySelection.clearFilters")}
                  </button>
                </div>
              )}

              {/* Active Filters Summary */}
              {Object.entries(selectedIdentityFilters).some(
                ([_, vals]) => vals.length > 0,
              ) && (
                <div className="flex flex-wrap gap-1.5 mb-4 animate-in fade-in duration-200">
                  {Object.entries(selectedIdentityFilters).map(([key, vals]) =>
                    vals.map((val) => (
                      <div
                        key={`${key}-${val}`}
                        onClick={() => toggleIdentityFilter(key, val)}
                        className="flex items-center gap-1 px-2 py-0.5 bg-indigo-50 border border-indigo-100 rounded text-xs text-indigo-700 cursor-pointer hover:bg-red-50 hover:border-red-150 hover:text-red-650 transition-all group"
                      >
                        <span className="opacity-70">
                          {
                            publicIdentityConfig?.attributes.find(
                              (a) => a.key === key,
                            )?.name
                          }
                          :
                        </span>
                        <span className="font-semibold">{val}</span>
                        <X
                          size={10}
                          className="group-hover:scale-110 transition-transform"
                        />
                      </div>
                    )),
                  )}
                </div>
              )}
              {identityFilters.length > 0 ? (
                <div
                  className={`space-y-5 transition-opacity ${searchingIdentities && !showSelected ? "opacity-50" : ""}`}
                >
                  {identityFilters.map((filter) => (
                    <FilterGroup
                      key={filter.key}
                      title={filter.name}
                      count={selectedIdentityFilters[filter.key]?.length ?? 0}
                      defaultOpen={false}
                    >
                      <div className="flex flex-wrap gap-1.5 px-1">
                        {(expandedFilterKeys.has(filter.key)
                          ? filter.values
                          : filter.values.slice(0, 10)
                        ).map(({ value, count }) => (
                          <button
                            key={value}
                            onClick={() =>
                              toggleIdentityFilter(filter.key, value)
                            }
                            className={`px-2 py-1 rounded-md text-xs font-semibold transition-all border cursor-pointer ${
                              selectedIdentityFilters[filter.key]?.includes(
                                value,
                              )
                                ? "bg-indigo-50 border-indigo-200 text-action"
                                : "bg-slate-50 border-slate-200 text-slate-500 hover:border-slate-350"
                            }`}
                          >
                            {value}
                            {count > 0 && (
                              <span className="ml-1.5 opacity-50">{count}</span>
                            )}
                          </button>
                        ))}
                        {filter.values.length > 10 && (
                          <button
                            onClick={() => toggleFilterExpand(filter.key)}
                            className="px-2 py-1 text-xs font-semibold text-action hover:bg-indigo-50 rounded transition-colors cursor-pointer"
                          >
                            {expandedFilterKeys.has(filter.key)
                              ? t("beneficiarySelection.viewLess")
                              : t(
                                  "beneficiarySelection.viewMore",
                                  filter.values.length - 10,
                                )}
                          </button>
                        )}
                      </div>
                    </FilterGroup>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-500 italic leading-relaxed px-2">
                  {t("beneficiarySelection.noFiltersAvailable")}
                </p>
              )}
            </div>
          </div>
        </aside>

        {/* Results */}
        <section className="flex-1 min-w-0">
          {!showSelected && !loadedAll && (
            <ResultsLimitNotice
              scope="identities"
              limit={identityResultLimit()}
            />
          )}
          {/* Results bar: count on the left, bulk actions on the right */}
          <div className="flex items-center justify-between gap-4 mb-4 min-h-8">
            <p className="text-sm text-slate-600 min-w-0">
              <span className="font-medium text-slate-800">
                {loadedAll
                  ? t(
                      "beneficiarySelection.resultCount",
                      filteredIdentities.length,
                    )
                  : t(
                      "beneficiarySelection.partialCount",
                      availableIdentities.length,
                      identityTotal ?? 0,
                    )}
              </span>
              {!loadedAll && (
                <span> · {t("beneficiarySelection.refineHint")}</span>
              )}
            </p>
            <div className="flex items-center gap-4 shrink-0">
              {!showSelected && (
                <button
                  onClick={() => selectAllIdentities(filteredIdentities)}
                  disabled={filteredIdentities.length === 0}
                  className="text-sm font-medium text-link hover:underline disabled:opacity-40 disabled:no-underline disabled:cursor-not-allowed cursor-pointer"
                >
                  {t("beneficiarySelection.selectAll")}
                </button>
              )}
              <button
                onClick={onClearSelection}
                disabled={selectedIdentities.length === 0}
                className="text-sm font-medium text-link hover:underline disabled:opacity-40 disabled:no-underline disabled:cursor-not-allowed cursor-pointer"
              >
                {t("beneficiarySelection.deselectAll")}
              </button>
              <ViewModeToggle
                value={viewMode}
                onChange={handleViewModeChange}
              />
            </div>
          </div>
          {viewMode === "list" ? (
            (() => {
              const excludedKeys = new Set([
                "email",
                "emailAddress",
                "uid",
                "name",
                "displayName",
              ]);
              const publicCols = (publicIdentityConfig?.attributes || []).filter(
                (a) => !excludedKeys.has(a.key),
              );
              const allVisibleSelected =
                filteredIdentities.length > 0 &&
                filteredIdentities.every((i) => selectedIds.has(i.id));
              const toggleSelectAllVisible = () => {
                if (allVisibleSelected) {
                  deselectIdentities(filteredIdentities);
                } else {
                  selectAllIdentities(filteredIdentities);
                }
              };
              const colCount =
                3 + (publicCols.length > 0 ? publicCols.length : 2);
              return (
                <div className="hz-card overflow-hidden">
                  <table className="w-full table-fixed text-left border-collapse text-sm">
                    <thead>
                      <tr className="bg-slate-50/80 border-b border-slate-200 text-sm font-semibold text-slate-700">
                        <th className="w-11 px-4 py-3">
                          <input
                            type="checkbox"
                            checked={allVisibleSelected}
                            disabled={filteredIdentities.length === 0}
                            onChange={toggleSelectAllVisible}
                            aria-label={t("beneficiarySelection.selectAll")}
                            className="w-4 h-4 rounded border-slate-300 text-action focus:ring-action cursor-pointer accent-[var(--hz-primary)]"
                          />
                        </th>
                        <th className="w-[24%] px-4 py-3 truncate">
                          {t("beneficiarySelection.colName")}
                        </th>
                        <th className="w-[22%] px-4 py-3 truncate">
                          {t("beneficiarySelection.colEmail")}
                        </th>
                        {publicCols.length > 0 ? (
                          publicCols.map((col) => (
                            <th
                              key={col.key}
                              title={col.name}
                              className="px-4 py-3 truncate"
                            >
                              {col.name}
                            </th>
                          ))
                        ) : (
                          <>
                            <th className="px-4 py-3 truncate">
                              {t("beneficiarySelection.colJobTitle")}
                            </th>
                            <th className="px-4 py-3 truncate">
                              {t("beneficiarySelection.colDepartment")}
                            </th>
                          </>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredIdentities.map((identity) => {
                        const isSelected = selectedIds.has(identity.id);
                        const isInspecting =
                          inspectingIdentityId === identity.id;
                        const summary =
                          identity.summary || summaries[identity.id];
                        const email =
                          identity.email || identity.emailAddress || "";
                        return (
                          <tr
                            key={identity.id}
                            onClick={() => toggleIdentity(identity)}
                            className={`cursor-pointer transition-colors ${
                              isSelected
                                ? "bg-indigo-50/50 hover:bg-indigo-50/70"
                                : "hover:bg-slate-50/80"
                            }`}
                          >
                            <td
                              className="px-4 py-3"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={() => toggleIdentity(identity)}
                                aria-label={identity.displayName}
                                className="w-4 h-4 rounded border-slate-300 text-action focus:ring-action cursor-pointer accent-[var(--hz-primary)]"
                              />
                            </td>
                            <td className="px-4 py-3 min-w-0">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <SourceAvatar
                                  name={identity.displayName}
                                  size={30}
                                />
                                <div className="min-w-0 flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (isInspecting) {
                                        setInspectingIdentityId(null);
                                      } else {
                                        setInspectingIdentityId(identity.id);
                                        loadInspectedIdentityDetails(
                                          identity.id,
                                        );
                                      }
                                    }}
                                    title={identity.displayName}
                                    className="font-semibold text-link hover:underline truncate text-left cursor-pointer"
                                  >
                                    {identity.displayName}
                                  </button>
                                  {loadingInspectedDetails === identity.id && (
                                    <Loader2
                                      size={14}
                                      className="shrink-0 animate-spin text-action"
                                    />
                                  )}
                                  {summary?.isManager && (
                                    <span className="shrink-0 text-xs font-medium px-1.5 py-0.5 rounded bg-indigo-50 text-action border border-indigo-100">
                                      {t("beneficiarySelection.managerBadge")}
                                    </span>
                                  )}
                                  {summary?.inactive && (
                                    <span className="shrink-0 text-xs font-medium px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200">
                                      {t("beneficiarySelection.inactiveBadge")}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td
                              className="px-4 py-3 text-slate-600 truncate"
                              title={email || undefined}
                            >
                              {email || "—"}
                            </td>
                            {publicCols.length > 0 ? (
                              publicCols.map((col) => {
                                const val = identity.attributes?.[col.key];
                                const display =
                                  val !== undefined &&
                                  val !== null &&
                                  val !== ""
                                    ? typeof val === "object"
                                      ? val.name || val.displayName || ""
                                      : String(val)
                                    : "";
                                return (
                                  <td
                                    key={col.key}
                                    title={display || undefined}
                                    className="px-4 py-3 text-slate-600 truncate"
                                  >
                                    {display || "—"}
                                  </td>
                                );
                              })
                            ) : (
                              <>
                                <td
                                  className="px-4 py-3 text-slate-600 truncate"
                                  title={summary?.jobTitle || undefined}
                                >
                                  {summary?.jobTitle || "—"}
                                </td>
                                <td
                                  className="px-4 py-3 text-slate-600 truncate"
                                  title={summary?.department || undefined}
                                >
                                  {summary?.department || "—"}
                                </td>
                              </>
                            )}
                          </tr>
                        );
                      })}
                      {filteredIdentities.length === 0 &&
                        !searchingIdentities && (
                          <tr>
                            <td
                              colSpan={colCount}
                              className="py-12 text-center"
                            >
                              <div className="w-12 h-12 bg-slate-50 border border-slate-150 rounded-full flex items-center justify-center text-slate-400 mx-auto mb-3">
                                <Users size={24} />
                              </div>
                              <p className="text-slate-500 italic text-sm">
                                {showSelected
                                  ? t("beneficiarySelection.emptySelection")
                                  : t("beneficiarySelection.noResults")}
                              </p>
                            </td>
                          </tr>
                        )}
                    </tbody>
                  </table>
                </div>
              );
            })()
          ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredIdentities.map((identity) => {
              const isSelected = selectedIds.has(identity.id);
              const isInspecting = inspectingIdentityId === identity.id;
              const summary = identity.summary || summaries[identity.id];
              const tags = (publicIdentityConfig?.attributes || [])
                .filter((a) => a.key !== "manager")
                .map((a) => identity.attributes?.[a.key])
                .filter(Boolean)
                .slice(0, 3);

              return (
                <motion.div
                  key={identity.id}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  onClick={() => toggleIdentity(identity)}
                  className={`hz-card p-5 cursor-pointer transition-all group flex flex-col ${
                    isSelected
                      ? "bg-indigo-50/50 border-action ring-1 ring-action/30 shadow-md"
                      : "hover:border-action hover:shadow-md"
                  }`}
                >
                  <div className="flex items-center gap-4 mb-4">
                    <SourceAvatar name={identity.displayName} size={48} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 min-w-0">
                        <h3 className="text-[15px] font-semibold text-slate-900 group-hover:text-action transition-colors truncate">
                          {identity.displayName}
                        </h3>
                        {summary?.isManager && (
                          <span className="shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-indigo-50 text-action border border-indigo-100">
                            {t("beneficiarySelection.managerBadge")}
                          </span>
                        )}
                        {summary?.inactive && (
                          <span className="shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200">
                            {t("beneficiarySelection.inactiveBadge")}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500 truncate">
                        {summary?.jobTitle ||
                          identity.email ||
                          identity.name}
                      </p>
                      {summary?.jobTitle && (
                        <p className="text-[11px] text-slate-400 truncate">
                          {identity.email}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-1.5 mb-4 min-h-[22px]">
                    {tags.map((tag, idx) => (
                      <span
                        key={idx}
                        className="text-xs bg-slate-50 border border-slate-200 px-2 py-0.5 rounded text-slate-500 font-semibold tracking-tight"
                      >
                        {String(tag)}
                      </span>
                    ))}
                  </div>

                  <div className="mt-auto flex items-center justify-between pt-4 border-t border-slate-100">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        if (isInspecting) {
                          setInspectingIdentityId(null);
                        } else {
                          setInspectingIdentityId(identity.id);
                          loadInspectedIdentityDetails(identity.id);
                        }
                      }}
                      className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-action transition-colors cursor-pointer"
                      title={t("beneficiarySelection.inspectDetails")}
                    >
                      {loadingInspectedDetails === identity.id ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <Info size={14} />
                      )}
                      {t("beneficiarySelection.inspectDetails")}
                    </button>
                    {isSelected ? (
                      <div className="w-6 h-6 bg-action rounded-full flex items-center justify-center shadow">
                        <Check size={14} className="text-white" />
                      </div>
                    ) : (
                      <div className="w-6 h-6 bg-slate-50 border border-slate-200 rounded-full flex items-center justify-center group-hover:border-action group-hover:bg-indigo-50 transition-all">
                        <Plus
                          size={14}
                          className="text-slate-500 group-hover:text-action"
                        />
                      </div>
                    )}
                  </div>
                </motion.div>
              );
            })}
            {filteredIdentities.length === 0 && !searchingIdentities && (
              <div className="col-span-full py-12 text-center">
                <div className="w-12 h-12 bg-slate-50 border border-slate-150 rounded-full flex items-center justify-center text-slate-400 mx-auto mb-3">
                  <Users size={24} />
                </div>
                <p className="text-slate-500 italic text-sm">
                  {showSelected
                    ? t("beneficiarySelection.emptySelection")
                    : t("beneficiarySelection.noResults")}
                </p>
              </div>
            )}
          </div>
          )}
        </section>
      </div>

      {/* Identity Details Side Drawer */}
      <AnimatePresence>
        {inspectingIdentityId && inspectedIdentity && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setInspectingIdentityId(null)}
              className="fixed inset-0 bg-slate-950/40 backdrop-blur-sm z-[60]"
            />
            <motion.div
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={{ type: "spring", damping: 25, stiffness: 200 }}
              className="fixed right-0 top-0 h-full w-[720px] max-w-full bg-white border-l border-slate-200 shadow-2xl z-[60] flex flex-col"
            >
              <div className="p-8 border-b border-slate-100">
                <div className="flex items-center justify-between mb-8">
                  <button
                    onClick={() => setInspectingIdentityId(null)}
                    className="p-2 hover:bg-slate-100 rounded-full transition-colors border border-slate-200 text-slate-400 hover:text-slate-600"
                  >
                    <X size={20} />
                  </button>
                  <span className="text-sm font-semibold text-slate-800">
                    {t("beneficiarySelection.inspectDetails")}
                  </span>
                </div>
                <h2 className="text-2xl font-semibold tracking-tight text-slate-900">
                  {inspectedIdentity.displayName}
                </h2>
                {identitySummary && (
                  <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
                    {(
                      [
                        [
                          t("beneficiarySelection.reportsTo"),
                          identitySummary.manager?.name,
                        ],
                        [
                          t("beneficiarySelection.profileLabel"),
                          identitySummary.identityProfile,
                        ],
                        [
                          t("beneficiarySelection.statusLabel"),
                          [
                            identitySummary.status,
                            identitySummary.inactive
                              ? t("beneficiarySelection.inactiveBadge")
                              : undefined,
                          ]
                            .filter(Boolean)
                            .join(" · "),
                        ],
                        [
                          t("beneficiarySelection.appsLabel"),
                          identitySummary.apps
                            ?.map((a) => a.name)
                            .join(", "),
                        ],
                        [
                          t("beneficiarySelection.lastSync"),
                          identitySummary.synced?.slice(0, 16).replace("T", " "),
                        ],
                      ] as [string, string | undefined][]
                    )
                      .filter(([, v]) => !!v)
                      .map(([label, value]) => (
                        <Fragment key={label}>
                          <dt className="font-semibold text-slate-500">{label}</dt>
                          <dd className="text-slate-800 break-words">{value}</dd>
                        </Fragment>
                      ))}
                  </dl>
                )}
                <p className="text-sm text-slate-400 font-mono pt-2 border-t border-slate-100 mt-3">
                  {t("beneficiarySelection.id")} {inspectedIdentity.id}
                </p>
              </div>

              <div className="px-8 pt-4 shrink-0">
                <div className="relative">
                  <Search
                    size={14}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                  />
                  <input
                    value={accessQuery}
                    onChange={(e) => setAccessQuery(e.target.value)}
                    onKeyDown={clearOnEscape(accessQuery, () => setAccessQuery(""))}
                    placeholder={t("beneficiarySelection.searchAccessPlaceholder")}
                    className="w-full h-9 pl-9 pr-8 form-field text-sm text-slate-900"
                  />
                  <ClearSearchButton
                    value={accessQuery}
                    onClear={() => setAccessQuery("")}
                    className="absolute right-2 top-1/2 -translate-y-1/2"
                  />
                </div>
              </div>

              <div className="flex border-b border-slate-200 px-8 pt-4 gap-5 overflow-x-auto custom-scrollbar shrink-0">
                {[
                  {
                    id: "attributes",
                    label: t("beneficiarySelection.identityAttributes"),
                    count: attributeEntries.length,
                  },
                  {
                    id: "roles",
                    label: t("beneficiarySelection.roles"),
                    count: restricted.ROLE ? "-" : roles.length,
                  },
                  {
                    id: "access_profiles",
                    label: t("beneficiarySelection.accessProfiles"),
                    count: restricted.ACCESS_PROFILE
                      ? "-"
                      : accessProfiles.length,
                  },
                  {
                    id: "entitlements",
                    label: t("beneficiarySelection.entitlements"),
                    count: restricted.ENTITLEMENT ? "-" : entitlements.length,
                  },
                  ...(accountsLoaded.length > 0
                    ? [
                        {
                          id: "accounts",
                          label: t("beneficiarySelection.accounts"),
                          count: accountsShown.length,
                        },
                      ]
                    : []),
                ].map((tab) => (
                  <button
                    key={tab.id}
                    onClick={() => setActiveIdentityTab(tab.id)}
                    className={`pb-3.5 px-1 text-sm font-semibold transition-all border-b-2 -mb-px whitespace-nowrap cursor-pointer ${
                      activeIdentityTab === tab.id
                        ? "border-action text-action"
                        : "border-transparent text-slate-500 hover:text-slate-700"
                    }`}
                  >
                    {tab.label}{" "}
                    <span className="opacity-60 ml-1">{tab.count}</span>
                  </button>
                ))}
              </div>

              <div className="flex-1 overflow-y-auto p-8 custom-scrollbar">
                {loadingInspectedDetails === inspectingIdentityId ? (
                  <div className="flex flex-col items-center justify-center h-full text-slate-400 gap-4">
                    <Loader2
                      size={32}
                      className="animate-spin text-action"
                    />
                    <span className="text-sm italic">
                      {t("beneficiarySelection.loadingDetails")}
                    </span>
                  </div>
                ) : (
                  <div className="space-y-6">
                    {activeIdentityTab === "attributes" && (
                      <div className="space-y-2.5">
                        {attributeEntries.map(
                          ([key, val]) => (
                            <div
                              key={key}
                              className="flex justify-between items-start gap-4 py-1.5 border-b border-slate-100 last:border-0"
                            >
                              <span className="text-sm font-medium text-slate-500 shrink-0">
                                {key}
                              </span>
                              <span className="text-sm font-medium text-slate-800 text-right break-words">
                                {String(val)}
                              </span>
                            </div>
                          ),
                        )}
                        {attributeEntries.length === 0 && (
                          <p className="text-sm text-slate-400 italic text-center py-4">
                            {searching
                              ? t("beneficiarySelection.noMatch")
                              : t("beneficiarySelection.noAdditionalAttributes")}
                          </p>
                        )}
                      </div>
                    )}

                    {activeIdentityTab === "roles" && (
                      <div className="space-y-4">
                        {roles.length > 0 ? (
                          roles.map((item, idx) => (
                            <div
                              key={idx}
                              className="hz-card p-5"
                            >
                              <div className="flex items-center gap-3 mb-4">
                                <div className="w-10 h-10 bg-indigo-50 text-action rounded-lg flex items-center justify-center">
                                  <Shield size={20} />
                                </div>
                                <span className="font-semibold text-slate-800">
                                  {item.name}
                                </span>
                              </div>
                              {roleAssignments[item.id]?.length > 0 && (
                                <div className="w-full space-y-3 pt-4 border-t border-slate-100 mt-2">
                                  {roleAssignments[item.id].map(
                                    (assignment, assignIdx) => (
                                      <div
                                        key={assignIdx}
                                        className="space-y-2"
                                      >
                                        {assignment.assignmentContext?.matched
                                          ?.length ? (
                                          assignment.assignmentContext.matched.map(
                                            (match, mIdx) => (
                                              <div
                                                key={mIdx}
                                                className="bg-slate-50/50 p-2.5 rounded-lg border border-slate-100"
                                              >
                                                <div className="flex items-center gap-1.5 mb-1.5">
                                                  <Zap
                                                    size={10}
                                                    className="text-amber-500"
                                                  />
                                                  <span className="text-xs font-semibold text-slate-500 tracking-tight">
                                                    {t(
                                                      "beneficiarySelection.dimension",
                                                    )}{" "}
                                                    {match.roleRef?.name ||
                                                      "Default"}
                                                  </span>
                                                </div>
                                                <div className="flex flex-wrap gap-1">
                                                  {match.matchedAttributes?.map(
                                                    (attr, aIdx) => (
                                                      <span
                                                        key={aIdx}
                                                        className="px-1.5 py-0.5 rounded text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-100"
                                                      >
                                                        {attr.attribute} :{" "}
                                                        {Array.isArray(
                                                          attr.value,
                                                        )
                                                          ? attr.value.join(
                                                              ", ",
                                                            )
                                                          : String(attr.value)}
                                                      </span>
                                                    ),
                                                  )}
                                                </div>
                                              </div>
                                            ),
                                          )
                                        ) : assignment.assignmentContext
                                            ?.requested?.contextAttributes
                                            ?.length ? (
                                          <div className="flex flex-wrap gap-1">
                                            {assignment.assignmentContext.requested.contextAttributes.map(
                                              (attr, aIdx) => (
                                                <span
                                                  key={aIdx}
                                                  className="px-1.5 py-0.5 rounded text-xs font-semibold bg-slate-100 text-slate-600 border border-slate-200"
                                                >
                                                  {attr.attribute} :{" "}
                                                  {Array.isArray(attr.value)
                                                    ? attr.value.join(", ")
                                                    : String(attr.value)}
                                                </span>
                                              ),
                                            )}
                                          </div>
                                        ) : (
                                          <span className="text-xs text-slate-400 italic">
                                            {t(
                                              "beneficiarySelection.globallyAssigned",
                                            )}
                                          </span>
                                        )}
                                      </div>
                                    ),
                                  )}
                                </div>
                              )}
                            </div>
                          ))
                        ) : (
                          <p className="text-center py-12 text-slate-400 italic">
                            {restricted.ROLE
                              ? t("beneficiarySelection.accessRestricted")
                              : searching
                                ? t("beneficiarySelection.noMatch")
                                : t("beneficiarySelection.noRoles")}
                          </p>
                        )}
                      </div>
                    )}

                    {activeIdentityTab === "access_profiles" && (
                      <div className="grid grid-cols-1 gap-3">
                        {accessProfiles.length > 0 ? (
                          accessProfiles.map((item, idx) => (
                            <div
                              key={idx}
                              className="p-4 bg-white border border-slate-200 rounded-xl flex items-center justify-between"
                            >
                              <div>
                                <p className="font-semibold text-slate-800 text-sm">
                                  {item.name}
                                </p>
                                <p className="text-xs text-slate-500 font-medium mt-0.5">
                                  {item.source?.name}
                                </p>
                              </div>
                              <div className="px-2 py-1 bg-amber-50 text-amber-700 border border-amber-100 rounded text-xs font-semibold">
                                {t("beneficiarySelection.profileBadge")}
                              </div>
                            </div>
                          ))
                        ) : (
                          <p className="text-center py-12 text-slate-400 italic">
                            {restricted.ACCESS_PROFILE
                              ? t("beneficiarySelection.accessRestricted")
                              : searching
                                ? t("beneficiarySelection.noMatch")
                                : t("beneficiarySelection.noAccessProfiles")}
                          </p>
                        )}
                      </div>
                    )}

                    {activeIdentityTab === "accounts" && (
                      <div className="grid grid-cols-1 gap-3">
                        {accountsShown.length > 0 ? (
                          accountsShown.map((acc) => {
                            const held = Object.entries(
                              acc.entitlementAttributes || {},
                            );
                            return (
                              <div
                                key={acc.id}
                                className="p-4 bg-white border border-slate-200 rounded-xl space-y-2"
                              >
                                <div className="flex items-start justify-between gap-3">
                                  <div className="min-w-0">
                                    <p className="font-semibold text-slate-800 text-sm break-words">
                                      {acc.source?.name}
                                    </p>
                                    <p className="text-xs text-slate-500 break-all">
                                      {acc.name}
                                    </p>
                                  </div>
                                  <div className="flex flex-wrap justify-end gap-1 shrink-0">
                                    {acc.disabled && (
                                      <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-100 text-slate-600 border border-slate-200">
                                        {t("beneficiarySelection.accountDisabled")}
                                      </span>
                                    )}
                                    {acc.locked && (
                                      <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                                        {t("beneficiarySelection.accountLocked")}
                                      </span>
                                    )}
                                    {acc.privileged && (
                                      <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                                        {t("beneficiarySelection.accountPrivileged")}
                                      </span>
                                    )}
                                  </div>
                                </div>
                                {held.length > 0 && (
                                  <p className="text-[11px] text-slate-400">
                                    {held
                                      .map(([k, v]) => `${k}: ${v.length}`)
                                      .join(" · ")}
                                  </p>
                                )}
                              </div>
                            );
                          })
                        ) : (
                          <p className="text-center py-12 text-slate-400 italic">
                            {searching
                              ? t("beneficiarySelection.noMatch")
                              : t("beneficiarySelection.noAccounts")}
                          </p>
                        )}
                      </div>
                    )}

                    {activeIdentityTab === "entitlements" && (
                      <div className="grid grid-cols-1 gap-2">
                        {entitlements.length > 0 ? (
                          entitlements.map((item, idx) => (
                            <div
                              key={idx}
                              className="p-3 bg-white border border-slate-200 rounded-lg flex items-center gap-3"
                            >
                              <div
                                className={`w-2 h-2 rounded-full shrink-0 ${item.privileged ? "bg-rose-500" : "bg-emerald-500"}`}
                              ></div>
                              <div className="flex-1 min-w-0">
                                <p className="font-semibold text-slate-800 text-xs break-words">
                                  {item.name}
                                </p>
                                {item.description && (
                                  <p className="text-xs text-slate-500 break-words">
                                    {item.description}
                                  </p>
                                )}
                                <p className="text-[11px] text-slate-400 break-all">
                                  {[
                                    item.source?.name,
                                    item.attribute && item.value
                                      ? `${item.attribute} = ${item.value}`
                                      : undefined,
                                  ]
                                    .filter(Boolean)
                                    .join(" · ")}
                                </p>
                                {(item.startDate || item.removeDate) && (
                                  <p className="text-[11px] text-amber-700">
                                    {item.startDate
                                      ? `${t("beneficiarySelection.startDateLabel")} ${item.startDate.slice(0, 10)} `
                                      : ""}
                                    {item.removeDate
                                      ? `${t("beneficiarySelection.removeDateLabel")} ${item.removeDate.slice(0, 10)}`
                                      : ""}
                                  </p>
                                )}
                              </div>
                            </div>
                          ))
                        ) : (
                          <p className="text-center py-12 text-slate-400 italic">
                            {restricted.ENTITLEMENT
                              ? t("beneficiarySelection.accessRestricted")
                              : searching
                                ? t("beneficiarySelection.noMatch")
                                : t("beneficiarySelection.noEntitlements")}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </>
  );
};

type Translator = (key: string, ...args: (string | number)[]) => string;

// ---------------------------------------------------------------------------
// Request tracking (styled after the native ISC "My Requests" page)
// ---------------------------------------------------------------------------

/** Badge colours used by the native ISC status badges. */
const requestBadgeColor = (state: string) => {
  switch (state) {
    case "REQUEST_COMPLETED":
      return "#b3dbc5"; // slpt-s2l-bg
    case "REJECTED":
    case "CANCELLED":
    case "TERMINATED":
      return "#dfe3e7"; // slpt-g2-bg
    case "PROVISIONING_FAILED":
    case "ERROR":
    case "NOT_ALL_ITEMS_PROVISIONED":
      return "#ffbdcd"; // slpt-s4l-bg
    default:
      return "#fff3ab"; // slpt-s3l-bg (pending)
  }
};

const requestStatusLabel = (t: Translator, state: string) => {
  switch (state) {
    case "EXECUTING":
    case "PROVISIONING_VERIFICATION_PENDING":
      return t("historyView.statusExecuting");
    case "REQUEST_COMPLETED":
      return t("historyView.statusCompleted");
    case "REJECTED":
      return t("historyView.statusRejected");
    case "CANCELLED":
    case "TERMINATED":
      return t("historyView.statusCancelled");
    case "PROVISIONING_FAILED":
      return t("historyView.statusProvisioningFailed");
    case "ERROR":
      return t("historyView.statusError");
    case "NOT_ALL_ITEMS_PROVISIONED":
      return t("historyView.statusPartial");
    default:
      return state;
  }
};

const RequestStatusBadge = ({ state }: { state: string }) => {
  const t = useTranslation();
  const background = requestBadgeColor(state);
  // Native: 1px border, radius --hz-badge-border-radius (8px). Coloured
  // badges darken their background 30% towards --hz-zinc-950; the grey one
  // uses --hz-zinc-100.
  const border =
    background === "#dfe3e7"
      ? "#dadde1"
      : `color-mix(in srgb, ${background} 70%, #191d20)`;
  return (
    <span
      className="inline-flex items-center px-2 py-[2px] text-sm font-bold leading-[21px] whitespace-nowrap cursor-default rounded-lg border box-border"
      style={{ backgroundColor: background, borderColor: border, color: "#212b36" }}
    >
      {requestStatusLabel(t, state)}
    </span>
  );
};

type TrackerStatus = "complete" | "active" | "pending" | "error";
type TrackerKind =
  | "submit"
  | "check"
  | "sod"
  | "approval"
  | "provision"
  | "final"
  | "other";

interface TrackerStep {
  key: string;
  kind: TrackerKind;
  status: TrackerStatus;
  /** Date (done) or short status ("Pending", "Failed") shown above the text. */
  label: string;
  body: string;
  detail?: string;
  /** Highlights the step (amber): done, but something to know about. */
  warning?: boolean;
}

const fmtDate = (value?: string | null) =>
  value ? new Date(value).toLocaleDateString() : "";

const fmtDateTime = (value?: string | null) =>
  value ? new Date(value).toLocaleString() : "";

const approverSchemeLabel = (t: Translator, scheme?: string | null) => {
  switch ((scheme || "").toUpperCase()) {
    case "MANAGER":
      return t("historyView.approverScheme.manager");
    case "GOVERNANCE_GROUP":
      return t("historyView.approverScheme.governanceGroup");
    case "APP_OWNER":
      return t("historyView.approverScheme.appOwner");
    case "SOURCE_OWNER":
      return t("historyView.approverScheme.sourceOwner");
    case "ENTITLEMENT_OWNER":
      return t("historyView.approverScheme.entitlementOwner");
    case "ACCESS_PROFILE_OWNER":
      return t("historyView.approverScheme.accessProfileOwner");
    case "ROLE_OWNER":
      return t("historyView.approverScheme.roleOwner");
    case "WORKFLOW":
      return t("historyView.approverScheme.workflow");
    default:
      return t("historyView.approverScheme.other");
  }
};

const approvalOwners = (appr: any): string => {
  const names = ((appr.currentOwners as any[]) || [])
    .map((o) => o?.name)
    .filter(Boolean);
  if (names.length > 0) return names.join(", ");
  return appr.currentOwner?.name || "";
};

const requestErrorTexts = (
  req: AccessRequestStatus,
  maxLen?: number,
): string[] =>
  ((req.errorMessages || []) as any[])
    .flat()
    .map((m: any) => (typeof m === "string" ? m : m?.text))
    .filter(Boolean)
    .map((txt: string) =>
      maxLen && txt.length > maxLen ? `${txt.slice(0, maxLen)}…` : txt,
    );

/**
 * Builds the vertical process shown in the native "Access Request" panel:
 * Request submitted → SoD check → approval(s) → provisioning → completed.
 */
const buildTrackerSteps = (
  req: AccessRequestStatus,
  t: Translator,
): TrackerStep[] => {
  const steps: TrackerStep[] = [];
  const state = req.state;
  const inFlight =
    state === "EXECUTING" || state === "PROVISIONING_VERIFICATION_PENDING";
  const inProgressLabel = t("historyView.stepInProgress");
  const upcomingLabel = t("historyView.stepUpcoming");
  const pendingLabel = upcomingLabel;
  const waitingLabel = (s: TrackerStatus) =>
    s === "active" ? inProgressLabel : upcomingLabel;
  const failedLabel = t("historyView.stepFailed");
  const errors = requestErrorTexts(req, 300);

  const labelFor = (status: TrackerStatus, date?: string | null) => {
    if (status === "complete") return fmtDate(date);
    if (status === "error") return date ? fmtDate(date) : failedLabel;
    return waitingLabel(status);
  };

  steps.push({
    key: "submitted",
    kind: "submit",
    status: "complete",
    label: fmtDate(req.created),
    body: t("historyView.stepSubmitted"),
  });

  const phases = req.accessRequestPhases || [];
  let hasProvisioning = false;

  phases.forEach((phase, idx) => {
    const status: TrackerStatus =
      phase.result === "FAILED"
        ? "error"
        : phase.state === "COMPLETED"
          ? "complete"
          : phase.state === "EXECUTING" || phase.state === "PENDING"
            ? "active"
            : "pending";
    const date = phase.finished || phase.started;
    const name = (phase.name || "").toUpperCase();

    if (name === "PRE_APPROVAL_PHASE") {
      steps.push({
        key: `phase-${idx}`,
        kind: "check",
        status,
        label: labelFor(status, date),
        body: t("historyView.stepPreApproval"),
        detail:
          status === "error"
            ? req.cancelledRequestDetails?.comment || undefined
            : undefined,
      });
    } else if (name === "SOD_PHASE") {
      const sod = sodViolationOf(req);
      steps.push({
        key: `phase-${idx}`,
        kind: "sod",
        status,
        label: labelFor(status, date),
        body: sod ? t("historyView.stepSodViolated") : t("historyView.stepSod"),
        warning: !!sod,
        detail: sod ? sod.policies.join(", ") : undefined,
      });
    } else if (name === "APPROVAL_PHASE") {
      const approvals = req.approvalDetails || [];
      if (approvals.length === 0) {
        steps.push({
          key: `phase-${idx}`,
          kind: "approval",
          status,
          label: labelFor(status, date),
          body: t("historyView.stepApproval"),
        });
      }
      approvals.forEach((appr, i) => {
        const owner = approvalOwners(appr);
        const reviewer = appr.reviewedBy?.name || owner;
        const apprState = (appr.status || "").toUpperCase();
        let apprStatus: TrackerStatus = "pending";
        let body = t("historyView.stepApproval");
        if (apprState === "APPROVED") {
          apprStatus = "complete";
          body = t("historyView.stepApprovedBy", reviewer);
        } else if (apprState === "REJECTED") {
          apprStatus = "error";
          body = t("historyView.stepDeniedBy", reviewer);
        } else if (apprState === "PENDING") {
          apprStatus = inFlight ? "active" : "pending";
          body = t(
            "historyView.stepAwaitingApproval",
            approverSchemeLabel(t, appr.scheme),
            owner,
          ).trim();
        }
        steps.push({
          key: `appr-${idx}-${i}`,
          kind: "approval",
          status: apprStatus,
          label:
            apprStatus === "complete" || apprStatus === "error"
              ? fmtDate(appr.modified || date) || labelFor(apprStatus)
              : waitingLabel(apprStatus),
          body,
          detail:
            appr.forwarded && appr.originalOwner?.name
              ? t("historyView.stepForwardedFrom", appr.originalOwner.name)
              : undefined,
        });
      });
    } else if (name.includes("PROVISION")) {
      hasProvisioning = true;
      steps.push({
        key: `phase-${idx}`,
        kind: "provision",
        status,
        label: labelFor(status, date),
        body: t("historyView.stepProvisioning"),
        detail: status === "error" ? errors[0] : undefined,
      });
      (req.manualWorkItemDetails || []).forEach((wi: any, i: number) => {
        const wiState = (wi.status || "").toUpperCase();
        const wiStatus: TrackerStatus =
          wiState === "PENDING"
            ? inFlight
              ? "active"
              : "pending"
            : wiState === "REJECTED"
              ? "error"
              : "complete";
        steps.push({
          key: `wi-${idx}-${i}`,
          kind: "provision",
          status: wiStatus,
          label:
            wiStatus === "complete" || wiStatus === "error"
              ? fmtDate(wi.modified) || labelFor(wiStatus)
              : waitingLabel(wiStatus),
          body: t(
            "historyView.stepManualTask",
            wi.currentOwner?.name || t("historyView.unknown"),
          ),
        });
      });
    } else {
      steps.push({
        key: `phase-${idx}`,
        kind: "other",
        status,
        label: labelFor(status, date),
        body: (phase.name || "").replace(/_/g, " "),
      });
    }
  });

  // Provisioning is not always reported as a phase: infer it from the state.
  if (!hasProvisioning) {
    if (inFlight) {
      steps.push({
        key: "provisioning",
        kind: "provision",
        status: state === "PROVISIONING_VERIFICATION_PENDING" ? "active" : "pending",
        label:
          state === "PROVISIONING_VERIFICATION_PENDING"
            ? inProgressLabel
            : upcomingLabel,
        body: t("historyView.stepProvisioning"),
      });
    } else if (state === "REQUEST_COMPLETED") {
      steps.push({
        key: "provisioning",
        kind: "provision",
        status: "complete",
        label: fmtDate(req.modified),
        body: t("historyView.stepProvisioning"),
      });
    } else if (
      state === "PROVISIONING_FAILED" ||
      state === "NOT_ALL_ITEMS_PROVISIONED"
    ) {
      steps.push({
        key: "provisioning",
        kind: "provision",
        status: "error",
        label: fmtDate(req.modified) || failedLabel,
        body: t("historyView.stepProvisioning"),
        detail: errors[0],
      });
    }
  }

  // Final step.
  switch (state) {
    case "REQUEST_COMPLETED":
      steps.push({
        key: "final",
        kind: "final",
        status: "complete",
        label: fmtDate(req.modified),
        body: t("historyView.stepCompleted"),
      });
      break;
    case "REJECTED":
      steps.push({
        key: "final",
        kind: "final",
        status: "error",
        label: fmtDate(req.modified) || failedLabel,
        body: t("historyView.stepDenied"),
      });
      break;
    case "CANCELLED":
    case "TERMINATED":
      steps.push({
        key: "final",
        kind: "final",
        status: "complete",
        label: fmtDate(req.cancelledRequestDetails?.modified || req.modified),
        body: t("historyView.stepCanceled"),
        detail: req.cancelledRequestDetails?.comment || undefined,
      });
      break;
    case "PROVISIONING_FAILED":
      steps.push({
        key: "final",
        kind: "final",
        status: "error",
        label: fmtDate(req.modified) || failedLabel,
        body: t("historyView.stepProvisioningFailed"),
        detail: phases.length === 0 ? errors[0] : undefined,
      });
      break;
    case "NOT_ALL_ITEMS_PROVISIONED":
      steps.push({
        key: "final",
        kind: "final",
        status: "error",
        label: fmtDate(req.modified) || failedLabel,
        body: t("historyView.stepPartial"),
      });
      break;
    case "ERROR":
      steps.push({
        key: "final",
        kind: "final",
        status: "error",
        label: fmtDate(req.modified) || failedLabel,
        body: t("historyView.stepError"),
        detail: errors[0],
      });
      break;
    default:
      steps.push({
        key: "final",
        kind: "final",
        status: "pending",
        label: pendingLabel,
        body: t("historyView.stepCompleted"),
      });
  }

  return steps;
};

const STEP_ICONS: Record<TrackerKind, typeof Check> = {
  submit: Send,
  check: ShieldCheck,
  sod: ShieldCheck,
  approval: UserCheck,
  provision: Package,
  final: Flag,
  other: Clock,
};

/** Modern vertical tracker: past, current and upcoming steps are distinct. */
const RequestTracker = ({ steps }: { steps: TrackerStep[] }) => (
  <div>
    {steps.map((step, i) => {
      const isLast = i === steps.length - 1;
      const Icon = STEP_ICONS[step.kind] || Clock;
      const warn = !!step.warning && step.status !== "pending";
      const circleCls = warn
        ? step.status === "active"
          ? "bg-amber-500 text-white ring-4 ring-amber-500/20"
          : "bg-amber-500 text-white"
        : step.status === "complete"
          ? "bg-emerald-500 text-white"
          : step.status === "active"
            ? "bg-action text-white ring-4 ring-action/20"
            : step.status === "error"
              ? "bg-red-500 text-white"
              : "bg-white text-slate-400 border-2 border-dashed border-slate-300";
      const nextDone = step.status === "complete";
      return (
        <div key={step.key} className="flex gap-4">
          <div className="flex flex-col items-center flex-shrink-0">
            <div
              className={`w-8 h-8 rounded-full flex items-center justify-center ${circleCls}`}
            >
              {warn ? (
                <ShieldAlert size={16} strokeWidth={2.5} />
              ) : step.status === "complete" ? (
                <Check size={16} strokeWidth={3} />
              ) : step.status === "error" ? (
                <X size={16} strokeWidth={3} />
              ) : step.status === "active" ? (
                <Loader2 size={16} className="animate-spin" />
              ) : (
                <Icon size={14} />
              )}
            </div>
            {!isLast && (
              <div
                className={`flex-1 w-0 my-1 border-l-2 ${
                  nextDone
                    ? "border-emerald-400"
                    : "border-dashed border-slate-300"
                }`}
              />
            )}
          </div>
          <div
            className={`min-w-0 flex-1 ${isLast ? "" : "pb-5"} ${
              step.status === "pending" ? "opacity-60" : ""
            }`}
          >
            <div
              className={`rounded-lg px-3 py-2 ${
                warn && step.status !== "error"
                  ? "bg-amber-50 border border-amber-300"
                  : step.status === "active"
                  ? "bg-action/5 border border-action/30"
                  : step.status === "error"
                    ? "bg-red-50 border border-red-200"
                    : ""
              }`}
            >
              <div
                className={`text-xs font-semibold ${
                  warn && step.status !== "error"
                    ? "text-amber-700"
                    : step.status === "error"
                    ? "text-red-600"
                    : step.status === "active"
                      ? "text-action"
                      : step.status === "complete"
                        ? "text-emerald-600"
                        : "text-slate-400"
                }`}
              >
                {step.label}
              </div>
              <div
                className={`text-sm mt-0.5 break-words ${
                  step.status === "pending"
                    ? "text-slate-600"
                    : "text-slate-900 font-medium"
                }`}
              >
                {step.body}
              </div>
              {step.detail && (
                <div
                  className={`text-xs mt-1 break-words ${
                    step.status === "error" ? "text-red-600" : "text-slate-500"
                  }`}
                >
                  {step.detail}
                </div>
              )}
            </div>
          </div>
        </div>
      );
    })}
  </div>
);

interface FormEntry {
  key: string;
  label: string;
  value: string;
  section?: string;
  type?: string;
  rows?: number;
}

/** Flattens the form definition returned with the request into label/value rows. */
const flattenRequestForm = (form: any): FormEntry[] => {
  if (!form) return [];
  const data = form.formData || {};
  const entries: FormEntry[] = [];

  const display = (el: any, raw: any): string => {
    if (raw === undefined || raw === null || raw === "") return "";
    const options: any[] = el.config?.dataSource?.config?.options || [];
    const one = (v: any) => {
      const opt = options.find((o) => o.value === v);
      return opt?.label ?? (typeof v === "object" ? JSON.stringify(v) : String(v));
    };
    if (Array.isArray(raw)) return raw.map(one).join(", ");
    if (typeof raw === "boolean") return raw ? "✓" : "✗";
    return one(raw);
  };

  const walk = (elements: any[], section?: string) => {
    (elements || []).forEach((el) => {
      if (!el) return;
      const nested = el.config?.formElements;
      if (Array.isArray(nested)) {
        walk(
          nested,
          el.elementType === "SECTION" && el.config?.showLabel !== false
            ? el.config?.label || section
            : section,
        );
        return;
      }
      if (!el.key) return;
      entries.push({
        key: el.key,
        label: el.config?.label || el.key,
        value: display(el, data[el.key]),
        section,
        type: el.elementType,
        rows: el.config?.rows,
      });
    });
  };
  walk(form.formElements || []);

  // Data present in the submission but not described by the definition.
  Object.keys(data).forEach((k) => {
    if (!entries.some((e) => e.key === k)) {
      entries.push({ key: k, label: k, value: display({}, data[k]) });
    }
  });
  return entries;
};

const initialsOf = (name?: string | null) =>
  (name || "?")
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p.charAt(0).toUpperCase())
    .join("") || "?";

/**
 * Read-only form, same look as the native form viewer: bordered panel per
 * section, semibold labels and disabled-looking fields (grey background,
 * 1px #cbd5e1 border, 8px radius, chevron for lists).
 */
const FormViewer = ({ entries }: { entries: FormEntry[] }) => {
  const groups: Array<{ section?: string; items: FormEntry[] }> = [];
  entries.forEach((entry) => {
    const last = groups[groups.length - 1];
    if (last && last.section === entry.section) last.items.push(entry);
    else groups.push({ section: entry.section, items: [entry] });
  });
  const fieldCls =
    "w-full border border-slate-300 rounded-lg bg-slate-50 text-slate-400 px-3 py-2 text-sm min-h-[36px] cursor-not-allowed break-words";
  return (
    <section>
      <div className="space-y-4">
        {groups.map((group, gi) => (
          <div key={gi} className="hz-card p-4">
            {group.section && (
              <h5 className="text-lg font-bold text-slate-900 mb-4">
                {group.section}
              </h5>
            )}
            {group.items.map((entry) => (
              <div key={entry.key} className="mb-6 last:mb-0">
                <label className="block text-sm font-semibold text-slate-900 mb-2">
                  {entry.label}
                </label>
                {entry.type === "TEXTAREA" ? (
                  <div
                    className={`${fieldCls} whitespace-pre-wrap`}
                    style={{ minHeight: `${(entry.rows || 2) * 22 + 16}px` }}
                  >
                    {entry.value}
                  </div>
                ) : entry.type === "SELECT" ? (
                  <div className={`${fieldCls} relative pr-9`}>
                    {entry.value || "\u00A0"}
                    <ChevronDown
                      size={16}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400"
                    />
                  </div>
                ) : (
                  <div className={fieldCls}>{entry.value || "\u00A0"}</div>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
};

const DetailCard = ({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) => (
  <section className="hz-card p-4">
    <h4 className="text-sm font-semibold text-slate-800 mb-3">{title}</h4>
    {children}
  </section>
);

const PersonChip = ({
  caption,
  name,
}: {
  caption: string;
  name?: string | null;
}) => (
  <div className="flex items-center gap-3 min-w-0">
    <div className="w-9 h-9 rounded-full bg-action/10 text-action text-xs font-bold flex items-center justify-center flex-shrink-0">
      {initialsOf(name)}
    </div>
    <div className="min-w-0">
      <div className="text-xs text-slate-500">{caption}</div>
      <div className="text-sm font-semibold text-slate-900 truncate">
        {name || "—"}
      </div>
    </div>
  </div>
);

const DateTile = ({
  caption,
  value,
  muted,
}: {
  caption: string;
  value: string;
  muted?: boolean;
}) => (
  <div className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 min-w-0">
    <div className="text-xs text-slate-500">{caption}</div>
    <div
      className={`text-sm font-semibold mt-0.5 ${muted ? "text-slate-400 font-medium" : "text-slate-900"}`}
    >
      {value}
    </div>
  </div>
);

/** States for which the same request can be sent again as is. */
const RETRYABLE_STATES = [
  "REJECTED",
  "CANCELLED",
  "TERMINATED",
  "PROVISIONING_FAILED",
  "ERROR",
  "NOT_ALL_ITEMS_PROVISIONED",
];

/** YYYY-MM-DD (local) of a date-time, or "" when absent / invalid. */
const toDateInput = (value?: string | null) => {
  if (!value) return "";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("sv-SE");
};

/** Same, but only for a date that is still ahead of us. */
const futureDateInput = (value?: string | null) => {
  const day = toDateInput(value);
  return day && new Date(day).getTime() > Date.now() ? day : "";
};

interface ReRequestDialogProps {
  request: AccessRequestStatus;
  /** retry: same beneficiary, comment required; other: pick a new beneficiary. */
  mode: "retry" | "other";
  onClose: () => void;
  onSubmitted: () => void;
}

/**
 * Sends a request again from the tracking panel. Everything is taken from the
 * original request (dates, form answers, dimensions); the comment is mandatory
 * when retrying, and a new beneficiary can be chosen for a completed request.
 */
const ReRequestDialog = ({
  request,
  mode,
  onClose,
  onSubmitted,
}: ReRequestDialogProps) => {
  const t = useTranslation();
  useEscapeClose(true, () => {
    if (!submitting) onClose();
  });
  const isRetry = mode === "retry";
  const originalEnd = toDateInput(request.removeDate);

  const [beneficiary, setBeneficiary] = useState<Identity | null>(
    isRetry
      ? {
          id: request.requestedFor.id,
          name: request.requestedFor.name,
          displayName: request.requestedFor.name,
        }
      : null,
  );
  const [startDate, setStartDate] = useState(
    pluginConfig.startDate ? futureDateInput(request.startDate) : "",
  );
  const [endDate, setEndDate] = useState(futureDateInput(request.removeDate));
  const [comment, setComment] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Identity[]>([]);
  const [searching, setSearching] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [duplicates, setDuplicates] = useState<number | null>(null);

  const formEntries = flattenRequestForm(request.form);
  const endExpired = !!originalEnd && !futureDateInput(request.removeDate);

  // Beneficiary search (mode "other"), debounced.
  useEffect(() => {
    if (isRetry || beneficiary) return;
    const q = query.trim();
    if (q.length < 2) {
      setResults([]);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const handle = setTimeout(async () => {
      try {
        const res = await SailPointService.searchIdentities(q, false, null);
        if (!cancelled) {
          setResults(
            res.identities
              .filter((i) => i.id !== request.requestedFor.id)
              .slice(0, 8),
          );
        }
      } catch (e) {
        if (!cancelled) {
          setResults([]);
          setError(describeApiError(e));
        }
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [query, beneficiary, isRetry, request.requestedFor.id]);

  const endBeforeStart = !!startDate && !!endDate && endDate < startDate;
  const endInPast =
    !!endDate && new Date(endDate).getTime() <= Date.now();
  const commentMissing = isRetry && !comment.trim();
  const canSubmit =
    !!beneficiary &&
    !commentMissing &&
    !endBeforeStart &&
    !endInPast &&
    !submitting &&
    duplicates === null;

  const submit = async () => {
    if (!beneficiary) return;
    setSubmitting(true);
    setError(null);
    try {
      const contextAttributes =
        request.accessRequestContext?.contextAttributes || [];
      const values: Record<string, any> = {
        comment: comment.trim(),
        startDate,
        endDate,
        form: request.form?.formData || {},
      };
      contextAttributes.forEach((attr) => {
        values[`dim_${attr.attribute}`] = attr.value;
      });
      const item: AccessItem = {
        id: request.id as string,
        name: request.name,
        description: request.description || "",
        type: request.type,
        source: "",
        metadataFields: [],
        dimensional: contextAttributes.length > 0,
        requestConfig: request.form?.formDefinitionId
          ? {
              commentsRequired: false,
              requireEndDate: false,
              approvals: [],
              formDefinitionId: request.form.formDefinitionId,
            }
          : undefined,
      };
      const result = await SailPointService.submitAccessRequests(
        [beneficiary],
        [{ item, values }],
      );
      setDuplicates(result?.existingRequests?.length ?? 0);
      onSubmitted();
    } catch (e) {
      setError(describeApiError(e));
    } finally {
      setSubmitting(false);
    }
  };

  const typeLabel =
    request.type === AccessItemType.ROLE
      ? t("historyView.typeRole")
      : request.type === AccessItemType.ENTITLEMENT
        ? t("historyView.typeEntitlement")
        : t("historyView.typeAccessProfile");

  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-slate-950/40 backdrop-blur-sm"
        onClick={() => !submitting && onClose()}
      />
      <div className="hz-card relative w-[640px] max-w-full max-h-[90vh] flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h3 className="text-lg font-semibold text-slate-900">
              {t(isRetry ? "reRequest.retryTitle" : "reRequest.otherTitle")}
            </h3>
            <p className="text-sm text-slate-500 mt-1">
              {t(isRetry ? "reRequest.retryIntro" : "reRequest.otherIntro")}
            </p>
          </div>
          <button
            onClick={onClose}
            disabled={submitting}
            className="p-2 hover:bg-slate-100 rounded-full transition-colors text-slate-400 hover:text-slate-600 cursor-pointer"
          >
            <X size={20} />
          </button>
        </div>

        {duplicates !== null ? (
          <div className="px-6 py-10 text-center space-y-3">
            <div className="w-12 h-12 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto">
              <Check size={24} strokeWidth={3} />
            </div>
            <p className="text-sm text-slate-800">{t("reRequest.success")}</p>
            {duplicates > 0 && (
              <p className="text-sm text-amber-700">
                {t("reRequest.duplicates", duplicates)}
              </p>
            )}
            <button onClick={onClose} className="btn-primary mt-2">
              {t("reRequest.close")}
            </button>
          </div>
        ) : (
          <>
            <div className="flex-1 overflow-y-auto custom-scrollbar px-6 py-5 space-y-5">
              <div>
                <div className="text-sm font-semibold text-slate-800 mb-2">
                  {t("reRequest.accessLabel")}
                </div>
                <div className="flex items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                  <span className="text-sm font-semibold text-slate-900 break-words min-w-0">
                    {request.name}
                  </span>
                  <span className="text-xs font-semibold px-2 py-1 rounded-md bg-white text-slate-700 border border-slate-200 whitespace-nowrap">
                    {typeLabel}
                  </span>
                </div>
              </div>

              <div>
                <div className="text-sm font-semibold text-slate-800 mb-2">
                  {t("reRequest.beneficiaryLabel")}
                </div>
                {beneficiary ? (
                  <div className="flex items-center justify-between gap-3">
                    <PersonChip
                      caption={t("historyView.forLabel")}
                      name={beneficiary.displayName || beneficiary.name}
                    />
                    {!isRetry && (
                      <button
                        onClick={() => {
                          setBeneficiary(null);
                          setQuery("");
                        }}
                        className="text-sm font-semibold text-action hover:underline cursor-pointer"
                      >
                        {t("reRequest.change")}
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="relative">
                      <Search
                        className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                        size={16}
                      />
                      <input
                        type="text"
                        autoFocus
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        onKeyDown={clearOnEscape(query, () => setQuery(""))}
                        placeholder={t("reRequest.searchPlaceholder")}
                        className="form-field w-full py-2.5 pl-9 pr-16 text-sm text-slate-900"
                      />
                      <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
                        {searching && (
                          <Loader2 size={16} className="animate-spin text-action" />
                        )}
                        <ClearSearchButton
                          value={query}
                          onClear={() => setQuery("")}
                        />
                      </div>
                    </div>
                    {results.length > 0 && (
                      <ul className="hz-card divide-y divide-slate-100 overflow-hidden">
                        {results.map((identity) => (
                          <li key={identity.id}>
                            <button
                              onClick={() => setBeneficiary(identity)}
                              className="w-full text-left px-3 py-2 hover:bg-slate-50 cursor-pointer flex items-center gap-3"
                            >
                              <div className="w-8 h-8 rounded-full bg-action/10 text-action text-xs font-bold flex items-center justify-center flex-shrink-0">
                                {initialsOf(
                                  identity.displayName || identity.name,
                                )}
                              </div>
                              <div className="min-w-0">
                                <div className="text-sm font-semibold text-slate-900 truncate">
                                  {identity.displayName || identity.name}
                                </div>
                                <div className="text-xs text-slate-500 truncate">
                                  {identity.email ||
                                    identity.emailAddress ||
                                    identity.name}
                                </div>
                              </div>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                    {!searching &&
                      query.trim().length >= 2 &&
                      results.length === 0 && (
                        <p className="text-sm text-slate-500 italic">
                          {t("reRequest.noResult")}
                        </p>
                      )}
                  </div>
                )}
              </div>

              {formEntries.length > 0 && (
                <div>
                  <div className="text-sm font-semibold text-slate-800 mb-2">
                    {t("reRequest.formLabel")}
                  </div>
                  <FormViewer entries={formEntries} />
                </div>
              )}

              <div
                className={`grid gap-4 ${pluginConfig.startDate ? "grid-cols-2" : "grid-cols-1"}`}
              >
                {pluginConfig.startDate && (
                  <label className="block text-sm font-semibold text-slate-800">
                    {t("reRequest.startDate")}
                    <input
                      type="date"
                      value={startDate}
                      onChange={(e) => setStartDate(e.target.value)}
                      className="form-field w-full mt-2 py-2 px-3 text-sm font-normal text-slate-900"
                    />
                  </label>
                )}
                <label className="block text-sm font-semibold text-slate-800">
                  {t("reRequest.endDate")}
                  <input
                    type="date"
                    value={endDate}
                    min={startDate || undefined}
                    onChange={(e) => setEndDate(e.target.value)}
                    className="form-field w-full mt-2 py-2 px-3 text-sm font-normal text-slate-900"
                  />
                </label>
                {endExpired && (
                  <p className="col-span-2 text-xs text-amber-700 -mt-2">
                    {t("reRequest.endExpired")}
                  </p>
                )}
                {endBeforeStart && (
                  <p className="col-span-2 text-xs text-red-600 -mt-2">
                    {t("reRequest.endBeforeStart")}
                  </p>
                )}
                {endInPast && !endBeforeStart && (
                  <p className="col-span-2 text-xs text-red-600 -mt-2">
                    {t("reRequest.endInPast")}
                  </p>
                )}
              </div>

              <label className="block text-sm font-semibold text-slate-800">
                {t("reRequest.commentLabel")}
                {isRetry && <span className="text-red-600 ml-1">*</span>}
                <textarea
                  rows={3}
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder={t(
                    isRetry
                      ? "reRequest.commentPlaceholderRetry"
                      : "reRequest.commentPlaceholderOther",
                  )}
                  className="form-field w-full mt-2 py-2 px-3 text-sm font-normal text-slate-900 resize-none"
                />
              </label>

              {error && (
                <div className="rounded-lg border border-red-200 bg-red-50 text-red-700 text-sm px-3 py-2 break-words">
                  {t("reRequest.errorPrefix")} {error}
                </div>
              )}
            </div>

            <div className="px-6 py-4 border-t border-slate-200 flex justify-end gap-3">
              <button
                onClick={onClose}
                disabled={submitting}
                className="btn-secondary"
              >
                {t("reRequest.cancel")}
              </button>
              <button
                onClick={submit}
                disabled={!canSubmit}
                className="btn-primary"
              >
                {submitting && <Loader2 size={16} className="animate-spin" />}
                {t(submitting ? "reRequest.submitting" : "reRequest.submit")}
              </button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
};

interface RequestDrawerProps {
  request: AccessRequestStatus;
  refreshing: boolean;
  onClose: () => void;
  onRefresh: () => void;
  /** Called after a request was sent from the panel (reload the list). */
  onRequested: () => void;
  /** Request again for somebody else through the standard request flow. */
  onReplay?: (requests: AccessRequestStatus[]) => void;
}

/** Wide side panel: tracking on the left, request details on the right. */
const RequestDrawer = ({
  request,
  refreshing,
  onClose,
  onRefresh,
  onRequested,
  onReplay,
}: RequestDrawerProps) => {
  const t = useTranslation();
  const [showReRequest, setShowReRequest] = useState(false);
  const [showReminder, setShowReminder] = useState(false);
  const [showCancel, setShowCancel] = useState(false);
  const { user: currentUser } = usePlugin();
  const cancellable = canCancelRequest(request, currentUser?.id, isOrgAdmin());
  const reminderApprovers = pluginConfig.features.reminder
    ? pendingApprovers(request)
    : [];
  // Failed / refused / canceled: send it again as is. Completed: ask the same
  // access for somebody else. Pending requests and revocations: nothing.
  const reRequestMode: "retry" | "other" | null =
    !pluginConfig.features.reRequest ||
    !request.id ||
    request.requestType === "REVOKE_ACCESS"
      ? null
      : RETRYABLE_STATES.includes(request.state)
        ? "retry"
        : request.state === "REQUEST_COMPLETED"
          ? "other"
          : null;
  const steps = buildTrackerSteps(request, t);
  const sodInfo = sodViolationOf(request);
  const errorTexts = requestErrorTexts(request);
  const formEntries = flattenRequestForm(request.form);
  const [tickets, setTickets] = useState<ItsmTicket[]>([]);

  useEffect(() => {
    let cancelled = false;
    setTickets([]);
    if (request.accessRequestId) {
      SailPointService.getRequestTickets(request.accessRequestId).then((list) => {
        if (!cancelled) setTickets(list);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [request.accessRequestId]);

  const approvalComments = (request.approvalDetails || []).flatMap((appr) => {
    const author =
      appr.reviewedBy?.name || approvalOwners(appr) || t("historyView.system");
    return [appr.comment, appr.approverComments]
      .filter((c, i, arr) => !!c && arr.indexOf(c) === i)
      .map((c) => ({
        author,
        date: appr.modified,
        text: c as string,
        kind: approverSchemeLabel(t, appr.scheme),
      }));
  });
  const comments = [
    ...(request.requesterComment?.comment
      ? [
          {
            author:
              request.requesterComment.author?.name || request.requester?.name,
            date: request.requesterComment.created,
            text: request.requesterComment.comment,
            kind: t("historyView.requesterComment"),
          },
        ]
      : []),
    ...approvalComments,
    ...(request.cancelledRequestDetails?.comment
      ? [
          {
            author:
              request.cancelledRequestDetails.owner?.name ||
              t("historyView.system"),
            date: request.cancelledRequestDetails.modified,
            text: request.cancelledRequestDetails.comment,
            kind: t("historyView.cancellationComment"),
          },
        ]
      : []),
  ];

  const typeLabel =
    request.type === AccessItemType.ROLE
      ? t("historyView.typeRole")
      : request.type === AccessItemType.ENTITLEMENT
        ? t("historyView.typeEntitlement")
        : request.type === AccessItemType.APPLICATION
          ? t("historyView.typeAccessProfile")
          : String(request.type || "").replace(/_/g, " ");

  const accounts = request.requestedAccounts || [];
  const contextAttrs = request.accessRequestContext?.contextAttributes || [];

  const title = t(
    request.requestType === "REVOKE_ACCESS"
      ? "historyView.revokeTitle"
      : "historyView.grantTitle",
    request.name,
  );

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Header */}
      <div className="px-8 py-5 border-b border-slate-200 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-3 flex-wrap">
            <h3 className="text-lg font-semibold text-slate-900 leading-tight break-words">
              {title}
            </h3>
            <RequestStatusBadge state={request.state} />
          </div>
          <p className="text-sm text-slate-500 mt-1 truncate">
            {t("historyView.requestedForLabel", request.requestedFor?.name)}
          </p>
        </div>
        <div className="flex items-center gap-1 flex-shrink-0">
          <button
            onClick={onRefresh}
            title={t("historyView.refreshRequest")}
            className="p-2 hover:bg-slate-100 rounded-full transition-colors text-slate-400 hover:text-slate-600 cursor-pointer"
          >
            <RefreshCw
              size={18}
              className={refreshing ? "animate-spin text-action" : ""}
            />
          </button>
          <button
            onClick={onClose}
            className="p-2 hover:bg-slate-100 rounded-full transition-colors text-slate-400 hover:text-slate-600 cursor-pointer"
          >
            <X size={20} />
          </button>
        </div>
      </div>

      {/* Two columns */}
      <div className="flex-1 min-h-0 flex">
        <div className="w-[380px] flex-shrink-0 border-r border-slate-200 bg-white overflow-y-auto custom-scrollbar px-6 py-6">
          <h4 className="text-sm font-semibold text-slate-800 mb-5">
            {t("historyView.trackingTitle")}
          </h4>
          <RequestTracker steps={steps} />
        </div>

        <div className="flex-1 min-w-0 overflow-y-auto custom-scrollbar px-6 py-6 space-y-4 bg-white">
          <h4 className="text-sm font-semibold text-slate-800">
            {t("historyView.detailsTitle")}
          </h4>

          {errorTexts.length > 0 && (
            <div className="rounded-xl border border-red-200 bg-red-50 overflow-hidden">
              <div className="flex items-center gap-2.5 px-4 py-2.5 bg-red-100 border-b border-red-200">
                <TriangleAlert size={18} className="text-red-700 shrink-0" />
                <span className="text-sm font-semibold text-red-800">
                  {t("historyView.errorDetailsTitle")}
                </span>
              </div>
              <div className="p-3.5 space-y-2">
                {errorTexts.map((msg, i) => (
                  <pre
                    key={i}
                    className="text-xs text-red-800 font-mono whitespace-pre-wrap break-words leading-relaxed"
                  >
                    {msg}
                  </pre>
                ))}
              </div>
            </div>
          )}

          {sodInfo && (
            <SodViolationBanner
              sod={sodInfo}
              identity={request.requestedFor}
            />
          )}

          <DetailCard title={t("historyView.whatTitle")}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-base font-semibold text-slate-900 break-words">
                  {request.name}
                </div>
                {request.description && (
                  <p className="text-sm text-slate-600 mt-1 break-words">
                    {request.description}
                  </p>
                )}
              </div>
              <span className="text-xs font-semibold px-2 py-1 rounded-md bg-slate-100 text-slate-700 border border-slate-200 whitespace-nowrap">
                {typeLabel}
              </span>
            </div>
          </DetailCard>

          <DetailCard title={t("historyView.whoTitle")}>
            <div className="grid grid-cols-2 gap-4">
              <PersonChip
                caption={t("historyView.forLabel")}
                name={request.requestedFor?.name}
              />
              <PersonChip
                caption={t("historyView.byLabel")}
                name={request.requester?.name}
              />
            </div>
          </DetailCard>

          {formEntries.length > 0 && (
            <FormViewer entries={formEntries} />
          )}

          <DetailCard title={t("historyView.whenTitle")}>
            <div className="grid grid-cols-2 gap-3">
              <DateTile
                caption={t("historyView.submittedOn")}
                value={fmtDateTime(request.created)}
              />
              <DateTile
                caption={t("historyView.lastUpdate")}
                value={fmtDateTime(request.modified)}
              />
              <DateTile
                caption={t("historyView.startsOn")}
                value={
                  request.startDate
                    ? fmtDate(request.startDate)
                    : t("historyView.startImmediate")
                }
                muted={!request.startDate}
              />
              <DateTile
                caption={t("historyView.endsOn")}
                value={
                  request.removeDate
                    ? fmtDate(request.removeDate)
                    : t("historyView.endNone")
                }
                muted={!request.removeDate}
              />
            </div>
          </DetailCard>

          {comments.length > 0 && (
            <DetailCard title={t("historyView.commentsTitle")}>
              <div className="space-y-3">
                {comments.map((c, i) => (
                  <div
                    key={i}
                    className="border-l-4 border-action/40 bg-slate-50 rounded-r-lg px-3 py-2"
                  >
                    <div className="flex items-center justify-between gap-3 text-xs text-slate-500">
                      <span>
                        <span className="font-semibold text-slate-800">
                          {c.author}
                        </span>{" "}
                        · {c.kind}
                      </span>
                      <span className="whitespace-nowrap">
                        {fmtDateTime(c.date)}
                      </span>
                    </div>
                    <p className="mt-1 text-sm text-slate-800 whitespace-pre-wrap break-words">
                      {c.text}
                    </p>
                  </div>
                ))}
              </div>
            </DetailCard>
          )}

          {accounts.length > 0 && (
            <DetailCard title={t("historyView.accountsTitle")}>
              <ul className="space-y-1.5">
                {accounts.map((a, i) => (
                  <li key={i} className="text-sm text-slate-900 break-words">
                    <span className="font-semibold">
                      {a.name || a.accountId}
                    </span>
                    {a.sourceName && (
                      <span className="text-slate-500"> · {a.sourceName}</span>
                    )}
                  </li>
                ))}
              </ul>
            </DetailCard>
          )}

          {contextAttrs.length > 0 && (
            <DetailCard title={t("historyView.contextTitle")}>
              <dl className="space-y-2">
                {contextAttrs.map((attr) => (
                  <div key={attr.attribute}>
                    <dt className="text-xs text-slate-500">{attr.attribute}</dt>
                    <dd className="text-sm text-slate-900 break-words">
                      {Array.isArray(attr.value)
                        ? attr.value.join(", ")
                        : String(attr.value)}
                    </dd>
                  </div>
                ))}
              </dl>
            </DetailCard>
          )}

          {tickets.length > 0 && (
            <DetailCard title={t("historyView.itsmTicketsTitle")}>
              <ul className="space-y-2">
                {tickets.map((tk) => (
                  <li
                    key={tk.ticketId}
                    className="flex items-start justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-mono font-semibold text-slate-900 break-all">
                        {tk.ticketId}
                      </div>
                      {(tk.targetName || tk.sourceName) && (
                        <div className="text-xs text-slate-500 mt-0.5">
                          {[tk.targetName, tk.sourceName]
                            .filter(Boolean)
                            .join(" · ")}
                        </div>
                      )}
                    </div>
                    {tk.status && (
                      <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 whitespace-nowrap">
                        {tk.status}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </DetailCard>
          )}

          <p className="text-[11px] text-slate-400 font-mono break-all pt-1">
            {t("historyView.detailRequestId")} : {request.accessRequestId}
          </p>
          {Object.entries(request.clientMetadata || {})
            .filter(([k]) => !PLUGIN_META_KEYS.includes(k))
            .map(([k, v]) => (
            <p
              key={k}
              className="text-[11px] text-slate-400 font-mono break-all"
            >
              {k} : {v}
            </p>
          ))}
        </div>
      </div>

      {(reminderApprovers.length > 0 || cancellable) && (
        <div className="px-8 py-4 border-t border-slate-200 bg-white flex justify-end gap-3">
          {cancellable && (
            <button
              onClick={() => setShowCancel(true)}
              className="btn-secondary !text-red-600 !border-red-200 hover:!bg-red-50"
            >
              <Ban size={16} />
              {t("cancelRequest.button")}
            </button>
          )}
          {reminderApprovers.length > 0 && (
            <button
              onClick={() => setShowReminder(true)}
              className="btn-primary"
            >
              <Send size={16} />
              {t("reminder.button")}
            </button>
          )}
        </div>
      )}

      {showReminder && reminderApprovers.length > 0 && (
        <ReminderDialog
          targets={[{ request, approvers: reminderApprovers }]}
          onClose={() => setShowReminder(false)}
        />
      )}

      {showCancel && (
        <CancelRequestsDialog
          targets={[
            {
              accessRequestId: request.accessRequestId,
              name: request.name,
              requestedFor: request.requestedFor?.name,
            },
          ]}
          onClose={() => setShowCancel(false)}
          onDone={(ids) => {
            if (ids.length > 0) {
              onRequested();
              onRefresh();
            }
          }}
        />
      )}

      {reRequestMode && (
        <div className="px-8 py-4 border-t border-slate-200 bg-white flex justify-end">
          <button
            onClick={() =>
              reRequestMode === "other" && onReplay
                ? onReplay([request])
                : setShowReRequest(true)
            }
            className="btn-primary"
          >
            {reRequestMode === "retry" ? (
              <RefreshCw size={16} />
            ) : (
              <Users size={16} />
            )}
            {t(
              reRequestMode === "retry"
                ? "reRequest.retryButton"
                : "reRequest.otherButton",
            )}
          </button>
        </div>
      )}

      {showReRequest && reRequestMode && (
        <ReRequestDialog
          request={request}
          mode={reRequestMode}
          onClose={() => setShowReRequest(false)}
          onSubmitted={onRequested}
        />
      )}
    </div>
  );
};

/**
 * Side panel of one request opened from another page (team follow-up): the
 * request is re-read to be up to date, then shown as in "My requests".
 */
export const RequestPanelOverlay = ({
  accessRequestId,
  initial,
  onClose,
  onChanged,
}: {
  accessRequestId: string;
  initial?: AccessRequestStatus;
  onClose: () => void;
  onChanged: () => void;
}) => {
  const t = useTranslation();
  const [visible, setVisible] = useState(true);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const requestClose = () => setVisible(false);
  useEscapeClose(visible, requestClose);
  const [request, setRequest] = useState<AccessRequestStatus | undefined>(
    initial,
  );
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    setRefreshing(true);
    setError(null);
    try {
      const fresh = await SailPointService.getAccessRequestStatusById(
        accessRequestId,
      );
      if (fresh) {
        setRequest((prev) => ({
          ...(fresh as AccessRequestStatus),
          clientMetadata: fresh.clientMetadata || prev?.clientMetadata,
        }));
      }
      else if (!initial) setError(t("teamTracking.requestNotFound"));
    } catch (e) {
      if (!initial) setError(describeApiError(e));
    } finally {
      setRefreshing(false);
    }
  };
  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessRequestId]);

  return createPortal(
    <AnimatePresence
      onExitComplete={() => {
        if (!visibleRef.current) onClose();
      }}
    >
      {visible && (
        <motion.div
          key="request-overlay"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={requestClose}
          className="fixed inset-0 bg-slate-950/40 backdrop-blur-sm z-[60]"
        />
      )}
      {visible && (
        <motion.div
          key="request-panel"
          initial={{ x: "100%" }}
          animate={{ x: 0 }}
          exit={{ x: "100%" }}
          transition={{ type: "spring", damping: 25, stiffness: 200 }}
          className="fixed right-0 top-0 h-full w-[1040px] max-w-full bg-white border-l border-slate-200 shadow-2xl z-[60] flex flex-col"
        >
          {request ? (
            <RequestDrawer
              key={request.accessRequestId}
              request={request}
              refreshing={refreshing}
              onClose={requestClose}
              onRefresh={refresh}
              onRequested={onChanged}
            />
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center gap-3 text-slate-500 text-sm px-8 text-center">
              {error ? (
                <>
                  <p>{error}</p>
                  <button onClick={requestClose} className="btn-secondary">
                    {t("reRequest.close")}
                  </button>
                </>
              ) : (
                <Loader2 size={24} className="animate-spin text-action" />
              )}
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
};

// ---- Global requests (one submission = many requests) ----------------------

const IN_PROGRESS_STATES = ["EXECUTING", "PROVISIONING_VERIFICATION_PENDING"];
const PROBLEM_STATES = [
  "REJECTED",
  "PROVISIONING_FAILED",
  "ERROR",
  "NOT_ALL_ITEMS_PROVISIONED",
];

/** Metadata keys written by the plugin itself (not shown as tags). */
const PLUGIN_META_KEYS = [BATCH_ID_KEY, BATCH_SIZE_KEY];
/** Requests with the same metadata sent within this delay belong together. */
const GROUP_WINDOW_MS = 10 * 60 * 1000;

/**
 * Requests that belong together: either sent by one submission of the plugin
 * (same `irpBatchId`), or carrying the same metadata (for example the same
 * application) from the same requester within a short time.
 */
interface RequestGroup {
  id: string;
  source: "plugin" | "metadata";
  requests: AccessRequestStatus[];
  /** Date of the first request of the group. */
  created: string;
  /** Metadata shared by the requests (without the plugin's own keys). */
  metadata: Array<[string, string]>;
}

type HistoryRow =
  | { kind: "single"; request: AccessRequestStatus }
  | { kind: "batch"; group: RequestGroup };

const batchIdOf = (r: AccessRequestStatus) =>
  r.clientMetadata?.[BATCH_ID_KEY] || "";

const metadataEntries = (r: AccessRequestStatus): Array<[string, string]> =>
  Object.entries(r.clientMetadata || {})
    .filter(
      ([k, v]) =>
        !PLUGIN_META_KEYS.includes(k) && v !== null && v !== undefined && v !== "",
    )
    .map(([k, v]): [string, string] => [k, String(v)])
    .sort(([a], [b]) => a.localeCompare(b));

/** Readable title of a group of requests sharing the same metadata. */
const groupAppName = (group: RequestGroup) =>
  group.metadata.find(([k]) => k === "requestedAppName")?.[1] || "";

/**
 * Groups the requests that share a batch id or the same metadata (newest first,
 * a group takes the place of its newest request). A group with a single request
 * stays a request.
 */
const groupRequests = (sorted: AccessRequestStatus[]): HistoryRow[] => {
  // 1. Attach every request to a group key.
  const keyOf = new Map<string, string>();
  const chains = new Map<string, { key: string; last: number }>();
  sorted.forEach((r) => {
    const batch = batchIdOf(r);
    if (batch) {
      keyOf.set(r.accessRequestId, `irp:${batch}`);
      return;
    }
    const entries = metadataEntries(r);
    if (entries.length === 0) return;
    const signature = `${r.requester?.id}|${JSON.stringify(entries)}`;
    const time = new Date(r.created).getTime();
    const chain = chains.get(signature);
    if (chain && Math.abs(chain.last - time) <= GROUP_WINDOW_MS) {
      chain.last = time;
      keyOf.set(r.accessRequestId, chain.key);
    } else {
      const key = `meta:${signature}:${r.accessRequestId}`;
      chains.set(signature, { key, last: time });
      keyOf.set(r.accessRequestId, key);
    }
  });
  const counts = new Map<string, number>();
  keyOf.forEach((key) => counts.set(key, (counts.get(key) || 0) + 1));

  // 2. Build the rows: a group takes the place of its first request.
  const rows: HistoryRow[] = [];
  const groups = new Map<string, RequestGroup>();
  sorted.forEach((request) => {
    const key = keyOf.get(request.accessRequestId);
    if (!key || (counts.get(key) || 0) < 2) {
      rows.push({ kind: "single", request });
      return;
    }
    let group = groups.get(key);
    if (!group) {
      group = {
        id: key.startsWith("irp:") ? key.slice(4) : "",
        source: key.startsWith("irp:") ? "plugin" : "metadata",
        requests: [],
        created: request.created,
        metadata: metadataEntries(request),
      };
      groups.set(key, group);
      rows.push({ kind: "batch", group });
    }
    group.requests.push(request);
  });
  // A metadata group is identified by its oldest request.
  groups.forEach((group) => {
    if (!group.id) {
      group.id = `meta:${group.requests[group.requests.length - 1].accessRequestId}`;
    }
  });
  return rows;
};

/** Progress chips of a global request: how many are done / running / failed / cancelled. */
const batchStats = (requests: AccessRequestStatus[]) => {
  const count = (pred: (state: string) => boolean) =>
    requests.filter((r) => pred(r.state)).length;
  return [
    {
      key: "completed",
      count: count((st) => st === "REQUEST_COMPLETED"),
      tone: "bg-emerald-50 text-emerald-700 border-emerald-200",
    },
    {
      key: "progress",
      count: count((st) => IN_PROGRESS_STATES.includes(st)),
      tone: "bg-blue-50 text-blue-700 border-blue-200",
    },
    {
      key: "problem",
      count: count((st) => PROBLEM_STATES.includes(st)),
      tone: "bg-red-50 text-red-700 border-red-200",
    },
    {
      key: "sod",
      count: requests.filter(hasSodViolation).length,
      tone: "bg-amber-50 text-amber-800 border-amber-300",
    },
    {
      key: "cancelled",
      count: count((st) => st === "CANCELLED" || st === "TERMINATED"),
      tone: "bg-slate-100 text-slate-600 border-slate-200",
    },
  ].filter((st) => st.count > 0);
};

/** One request per distinct access of a group (grant requests only). */
const batchGrantRequests = (requests: AccessRequestStatus[]) => {
  const seen = new Set<string>();
  return requests.filter((r) => {
    if (!r.id || r.requestType === "REVOKE_ACCESS") return false;
    const key = `${r.type}:${r.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

/** The `clientMetadata` of a request, as small key/value chips. */
const MetadataChips = ({
  metadata,
}: {
  metadata?: Record<string, string> | null;
}) => {
  const entries = Object.entries(metadata || {}).filter(
    ([k]) => !PLUGIN_META_KEYS.includes(k),
  );
  if (entries.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1 mt-1.5">
      {entries.map(([k, v]) => (
        <span
          key={k}
          title={`${k} = ${v}`}
          className="inline-flex items-center gap-1 text-[10px] font-mono px-1.5 py-0.5 rounded border border-slate-200 bg-slate-50"
        >
          <span className="text-slate-400">{k}</span>
          <span className="text-slate-700">
            {v.length > 14 ? `${v.slice(0, 8)}…` : v}
          </span>
        </span>
      ))}
    </div>
  );
};

/** Asks for the name of a favorite (new one, or rename). */
const FavoriteNameDialog = ({
  initial,
  rename,
  onSave,
  onClose,
}: {
  initial: string;
  rename: boolean;
  onSave: (name: string) => void;
  onClose: () => void;
}) => {
  const t = useTranslation();
  useEscapeClose(true, onClose);
  const [name, setName] = useState(initial);
  const submit = () => onSave(name.trim() || initial);
  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-slate-950/40 backdrop-blur-sm"
        onClick={onClose}
      />
      <div className="hz-card relative w-[460px] max-w-full flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <h3 className="text-lg font-semibold text-slate-900 flex items-center gap-2">
            <Star size={18} className="fill-amber-400 text-amber-500" />
            {t(rename ? "historyView.favoriteRename" : "historyView.favoriteNameTitle")}
          </h3>
          <button
            onClick={onClose}
            className="p-2 hover:bg-slate-100 rounded-full transition-colors text-slate-400 hover:text-slate-600 cursor-pointer"
          >
            <X size={20} />
          </button>
        </div>
        <div className="px-6 py-5">
          <label className="block text-sm font-semibold text-slate-800">
            {t("historyView.favoriteNameLabel")}
            <input
              autoFocus
              type="text"
              value={name}
              maxLength={120}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") submit();
              }}
              placeholder={t("historyView.favoriteNamePlaceholder")}
              className="form-field w-full mt-2 py-2 px-3 text-sm font-normal text-slate-900"
            />
          </label>
        </div>
        <div className="px-6 py-4 border-t border-slate-200 flex justify-end gap-3">
          <button onClick={onClose} className="btn-secondary">
            {t("historyView.favoriteCancel")}
          </button>
          <button onClick={submit} className="btn-primary">
            {t("historyView.favoriteSave")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
};

const FavoriteStar = ({
  active,
  onToggle,
}: {
  active: boolean;
  onToggle: () => void;
}) => {
  const t = useTranslation();
  const label = t(active ? "historyView.favoriteRemove" : "historyView.favoriteAdd");
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      className="p-1.5 rounded-full hover:bg-slate-100 transition-colors cursor-pointer"
    >
      <Star
        size={17}
        className={
          active
            ? "fill-amber-400 text-amber-500"
            : "text-slate-300 hover:text-amber-500"
        }
      />
    </button>
  );
};

interface HistoryViewProps {
  requests: AccessRequestStatus[];
  isLoading: boolean;
  onRefresh: () => void;
  onRefreshRequest: (accessRequestId: string) => Promise<void>;
  filters: RequestListFilters;
  onFiltersChange: (filters: RequestListFilters) => void;
  setView: (view: ViewState) => void;
  /** Request again through the standard flow (cart pre-filled). */
  onReplay: (requests: AccessRequestStatus[]) => Promise<void>;
}

const HistoryView = ({
  requests,
  isLoading,
  onRefresh,
  onRefreshRequest,
  filters,
  onFiltersChange,
  setView,
  onReplay,
}: HistoryViewProps) => {
  const t = useTranslation();
  const [statusFilter, setStatusFilter] = useState<string>("All");
  const [searchText, setSearchText] = useState<string>("");
  const hasServerFilters =
    filters.scope !== "regarding" ||
    !!filters.createdFrom ||
    !!filters.createdTo;
  const [selectedRequestId, setSelectedRequestId] = useState<string | null>(
    null,
  );
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  useEscapeClose(!!selectedRequestId, () => setSelectedRequestId(null));

  // Favorites (kept in the browser, per user).
  const { user: favUser } = usePlugin();
  const [favorites, setFavorites] = useState<Favorite[]>(() =>
    loadFavorites(favUser?.id),
  );
  useEffect(() => {
    setFavorites(loadFavorites(favUser?.id));
  }, [favUser?.id]);
  const [showFavorites, setShowFavorites] = useState(false);
  const [expandedFavorites, setExpandedFavorites] = useState<Set<string>>(
    new Set(),
  );
  const [replaying, setReplaying] = useState<string | null>(null);
  const replay = async (key: string, source: AccessRequestStatus[]) => {
    setReplaying(key);
    try {
      await onReplay(source);
    } finally {
      setReplaying(null);
    }
  };
  const favoriteKeys = new Set(favorites.map((f) => f.key));
  const [favoriteDraft, setFavoriteDraft] = useState<{
    key: string;
    kind: Favorite["kind"];
    requests: AccessRequestStatus[];
    name: string;
    rename: boolean;
  } | null>(null);
  const persistFavorites = (next: Favorite[]) => {
    setFavorites(next);
    saveFavorites(favUser?.id, next);
  };
  /** Star click: removes a favorite, or asks for the name of a new one. */
  const toggleFavorite = (
    key: string,
    kind: Favorite["kind"],
    source: AccessRequestStatus[],
    defaultName: string,
  ) => {
    if (favoriteKeys.has(key)) {
      persistFavorites(favorites.filter((f) => f.key !== key));
      return;
    }
    setFavoriteDraft({
      key,
      kind,
      requests: batchGrantRequests(source).map(slimRequest),
      name: defaultName,
      rename: false,
    });
  };
  const saveFavoriteDraft = (name: string) => {
    if (!favoriteDraft) return;
    const { key, kind, requests: snapshot, rename } = favoriteDraft;
    persistFavorites(
      rename
        ? favorites.map((f) => (f.key === key ? { ...f, name } : f))
        : [
            { key, kind, name, saved: new Date().toISOString(), requests: snapshot },
            ...favorites.filter((f) => f.key !== key),
          ],
    );
    setFavoriteDraft(null);
  };

  const selectedRequest = requests.find(
    (r) => r.accessRequestId === selectedRequestId,
  );

  /** Selects a request and re-reads it so the tracking is up to date. */
  const openRequest = async (accessRequestId: string) => {
    setSelectedRequestId(accessRequestId);
    setRefreshingId(accessRequestId);
    try {
      await onRefreshRequest(accessRequestId);
    } finally {
      setRefreshingId((current) =>
        current === accessRequestId ? null : current,
      );
    }
  };

  const filteredRequests = requests
    .filter((req) => {
      const matchesStatus =
        statusFilter === "All" ||
        req.state === statusFilter ||
        (statusFilter === "EXECUTING" &&
          req.state === "PROVISIONING_VERIFICATION_PENDING") ||
        (statusFilter === "CANCELLED" && req.state === "TERMINATED");
      const needle = searchText.trim().toLowerCase();
      const matchesSearch =
        !needle ||
        [
          req.name,
          req.requestedFor?.name,
          req.requester?.name,
          req.accessRequestId,
        ].some((v) => (v || "").toLowerCase().includes(needle));
      return matchesStatus && matchesSearch;
    })
    .sort(
      (a, b) => new Date(b.created).getTime() - new Date(a.created).getTime(),
    );
  const historyRows = groupRequests(filteredRequests);

  const renderRequestRow = (req: AccessRequestStatus, nested: boolean) => {
    const isSelected = selectedRequestId === req.accessRequestId;
    return (
      <motion.div
        layout
        initial={{ opacity: 0, y: 3 }}
        animate={{ opacity: 1, y: 0 }}
        key={req.accessRequestId}
        onClick={() => openRequest(req.accessRequestId)}
        className={`hz-card p-4 rounded cursor-pointer transition-all ${
          isSelected
            ? "bg-indigo-50/50 border-indigo-300 shadow-sm"
            : "hover:bg-slate-50/50"
        }`}
      >
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <div
              className={`${nested ? "w-10 h-10" : "w-12 h-12"} rounded-xl flex items-center justify-center text-white font-semibold shrink-0 ${
                req.type === AccessItemType.ROLE
                  ? "bg-action"
                  : req.type === AccessItemType.ENTITLEMENT
                    ? "bg-emerald-600"
                    : "bg-amber-600"
              }`}
            >
              {req.name.charAt(0)}
            </div>
            <div className="min-w-0">
              <h4 className="text-sm leading-tight font-semibold text-slate-800">
                {req.name}
              </h4>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1">
                <span className="text-xs text-slate-500 font-mono">
                  #{req.accessRequestId.slice(0, 8)}
                </span>
                <div className="w-1 h-1 rounded-full bg-slate-300" />
                <span className="text-xs text-slate-500">
                  {t("historyView.for")}{" "}
                  <span className="text-slate-800 font-semibold">
                    {req.requestedFor.name}
                  </span>
                </span>
              </div>
              {sodViolationOf(req) && (
                <span
                  title={sodViolationOf(req)!.policies.join("\n")}
                  className="inline-flex items-center gap-1 mt-1.5 text-[11px] font-semibold px-1.5 py-0.5 rounded border border-amber-300 bg-amber-50 text-amber-800"
                >
                  <TriangleAlert size={12} />
                  {t("historyView.sodBadge")}
                </span>
              )}
              {!nested && <MetadataChips metadata={req.clientMetadata} />}
            </div>
          </div>
          <div className="text-right flex flex-col items-end shrink-0">
            <div className="flex items-center gap-2">
              {batchGrantRequests([req]).length > 0 && (
                <FavoriteStar
                  active={favoriteKeys.has(
                    singleFavoriteKey(req.accessRequestId),
                  )}
                  onToggle={() =>
                    toggleFavorite(
                      singleFavoriteKey(req.accessRequestId),
                      "single",
                      [req],
                      req.name,
                    )
                  }
                />
              )}
              <RequestStatusBadge state={req.state} />
            </div>
            <p className="text-xs text-slate-400 mt-1 font-mono">
              {new Date(req.created).toLocaleDateString()}
            </p>
          </div>
        </div>
      </motion.div>
    );
  };

  const [expandedBatches, setExpandedBatches] = useState<Set<string>>(new Set());
  const toggleBatch = (id: string) =>
    setExpandedBatches((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  /** Title of a group: the global request, the application, or the plain count. */
  const groupTitle = (group: RequestGroup) => {
    if (group.source === "plugin")
      return t("historyView.batchTitle", group.requests.length);
    const app = groupAppName(group);
    return app
      ? t("historyView.groupApp", app, group.requests.length)
      : t("historyView.groupMeta", group.requests.length);
  };

  const [cancelGroup, setCancelGroup] = useState<CancelTarget[] | null>(null);

  /**
   * A stack of tiles (a group of requests): a click spreads the tiles out and
   * stacks them again. Can be a favorite (one person only), replayed or
   * cancelled as a whole.
   */
  const renderStack = (o: {
    key: string;
    title: string;
    requests: AccessRequestStatus[];
    showPeople: boolean;
    metadata?: Record<string, string> | null;
    favoriteKey?: string;
    icon?: ReactNode;
    children: ReactNode;
  }) => {
    const open = expandedBatches.has(o.key);
    const stats = batchStats(o.requests);
    const people = Array.from(
      new Set(o.requests.map((r) => r.requestedFor?.name).filter(Boolean)),
    );
    const canRepeat = batchGrantRequests(o.requests).length > 0;
    const cancellable = o.requests.filter((r) =>
      canCancelRequest(r, favUser?.id, isOrgAdmin()),
    );
    const names = Array.from(new Set(o.requests.map((r) => r.name)));
    const created = o.requests.reduce(
      (latest, r) => (r.created > latest ? r.created : latest),
      o.requests[0].created,
    );
    return (
      <div key={o.key} className={`relative ${open ? "" : "pb-3"}`}>
        {!open && (
          <>
            <div
              aria-hidden
              className="hz-card rounded absolute inset-x-6 top-4 bottom-0 opacity-50"
            />
            <div
              aria-hidden
              className="hz-card rounded absolute inset-x-3 top-2 bottom-1.5 opacity-80"
            />
          </>
        )}
        <div
          role="button"
          tabIndex={0}
          aria-expanded={open}
          onClick={() => toggleBatch(o.key)}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return;
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              toggleBatch(o.key);
            }
          }}
          className="hz-card relative p-4 rounded cursor-pointer hover:bg-slate-50/50 transition-colors"
        >
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-4 min-w-0 flex-1">
              <div className="relative w-12 h-12 rounded-xl flex items-center justify-center bg-slate-700 text-white shrink-0">
                {o.icon ?? <Layers size={20} />}
                <span className="absolute -top-1.5 -right-1.5 min-w-5 h-5 px-1 rounded-full bg-action text-white text-[11px] font-semibold flex items-center justify-center ring-2 ring-white">
                  {o.requests.length}
                </span>
              </div>
              <div className="min-w-0">
                <h4 className="text-sm font-semibold text-slate-900 leading-tight flex items-center gap-1.5">
                  {o.title}
                  <ChevronDown
                    size={16}
                    className={`text-slate-400 transition-transform ${open ? "rotate-180" : ""}`}
                  />
                </h4>
                <p className="text-xs text-slate-600 mt-1 truncate">
                  {names.slice(0, 3).join(" · ")}
                  {names.length > 3 ? ` · +${names.length - 3}` : ""}
                </p>
                {o.showPeople && (
                  <p className="text-xs text-slate-500 mt-0.5">
                    {t("historyView.for")}{" "}
                    <span className="text-slate-800 font-semibold">
                      {people.slice(0, 2).join(", ")}
                      {people.length > 2 ? ` +${people.length - 2}` : ""}
                    </span>
                  </p>
                )}
                <MetadataChips metadata={o.metadata} />
              </div>
            </div>
            <div className="text-right flex flex-col items-end gap-1.5 shrink-0">
              <div className="flex items-center gap-2">
                {o.favoriteKey && canRepeat && (
                  <FavoriteStar
                    active={favoriteKeys.has(o.favoriteKey)}
                    onToggle={() =>
                      toggleFavorite(
                        o.favoriteKey!,
                        "batch",
                        o.requests,
                        o.title,
                      )
                    }
                  />
                )}
                <div className="flex flex-wrap justify-end gap-1.5">
                  {stats.map((st) => (
                    <span
                      key={st.key}
                      className={`text-xs font-semibold px-2 py-0.5 rounded-md border ${st.tone}`}
                    >
                      {st.key === "sod" && (
                        <TriangleAlert size={11} className="inline mr-1 -mt-0.5" />
                      )}
                      {t(`historyView.batch_${st.key}`, st.count)}
                    </span>
                  ))}
                </div>
              </div>
              <p className="text-xs text-slate-400 font-mono">
                {new Date(created).toLocaleDateString()}
              </p>
              <div className="flex items-center gap-2">
                {cancellable.length > 0 && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setCancelGroup(
                        cancellable.map((r) => ({
                          accessRequestId: r.accessRequestId,
                          name: r.name,
                          requestedFor: r.requestedFor?.name,
                        })),
                      );
                    }}
                    className="btn-secondary !py-1 !px-2.5 !text-xs !text-red-600 !border-red-200 hover:!bg-red-50"
                  >
                    <Ban size={13} />
                    {t("historyView.groupCancel", cancellable.length)}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
        <AnimatePresence initial={false}>
          {open && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.2 }}
              className="overflow-hidden"
            >
              <div className="ml-6 pl-4 mt-2 border-l-2 border-slate-200 space-y-2">
                {o.children}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    );
  };

  const requestRows = (requests: AccessRequestStatus[]) =>
    requests.map((req, i) => (
      <motion.div
        key={req.accessRequestId}
        initial={{ opacity: 0, y: -12 * (i + 1) }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.2, delay: i * 0.03 }}
      >
        {renderRequestRow(req, true)}
      </motion.div>
    ));

  /**
   * A group of requests sent together. With several beneficiaries it is a
   * parent stack of one stack per person; a person's stack (or the whole group
   * when there is only one person) can be a favorite.
   */
  const renderBatch = (group: RequestGroup) => {
    const byPerson = new Map<string, AccessRequestStatus[]>();
    group.requests.forEach((r) => {
      const id = r.requestedFor?.id || r.requestedFor?.name || "";
      byPerson.set(id, [...(byPerson.get(id) || []), r]);
    });
    if (byPerson.size <= 1) {
      return renderStack({
        key: group.id,
        title: groupTitle(group),
        requests: group.requests,
        showPeople: true,
        metadata: group.requests[0]?.clientMetadata,
        favoriteKey: batchFavoriteKey(group.id),
        children: requestRows(group.requests),
      });
    }
    return renderStack({
      key: group.id,
      title: groupTitle(group),
      requests: group.requests,
      showPeople: true,
      metadata: group.requests[0]?.clientMetadata,
      children: Array.from(byPerson.entries()).map(([personId, list]) =>
        list.length === 1
          ? requestRows(list)
          : renderStack({
              key: `${group.id}:${personId}`,
              title: t(
                "historyView.groupPerson",
                list[0].requestedFor?.name || "",
                list.length,
              ),
              requests: list,
              showPeople: false,
              favoriteKey: batchFavoriteKey(`${group.id}:${personId}`),
              icon: <UserCheck size={20} />,
              children: requestRows(list),
            }),
      ),
    });
  };

  const favoriteNeedle = searchText.trim().toLowerCase();
  const visibleFavorites = favorites.filter(
    (f) =>
      !favoriteNeedle ||
      (f.name || "").toLowerCase().includes(favoriteNeedle) ||
      f.requests.some((r) => (r.name || "").toLowerCase().includes(favoriteNeedle)),
  );

  const accessTypeLabel = (type: AccessItemType) =>
    type === AccessItemType.ROLE
      ? t("historyView.typeRole")
      : type === AccessItemType.ENTITLEMENT
        ? t("historyView.typeEntitlement")
        : t("historyView.typeAccessProfile");

  /** What was asked for each access of a favorite (dates, comment, dimensions, form). */
  const renderFavoriteContent = (fav: Favorite) => (
    <div className="mt-4 pt-4 border-t border-slate-100 space-y-3">
      {fav.requests.map((r) => {
        const start = toDateInput(r.startDate);
        const end = toDateInput(r.removeDate);
        const endExpired = !!end && !futureDateInput(r.removeDate);
        const dims = r.accessRequestContext?.contextAttributes || [];
        const formEntries = flattenRequestForm(r.form).filter((e) => e.value);
        const comment = r.requesterComment?.comment;
        const rows: Array<{ label: string; value: ReactNode }> = [];
        if (start) rows.push({ label: t("reRequest.startDate"), value: start });
        if (end)
          rows.push({
            label: t("reRequest.endDate"),
            value: (
              <>
                {end}
                {endExpired && (
                  <span className="ml-2 text-amber-700">
                    ({t("historyView.favoriteEndExpired")})
                  </span>
                )}
              </>
            ),
          });
        if (comment)
          rows.push({ label: t("reRequest.commentLabel"), value: comment });
        dims.forEach((d) =>
          rows.push({
            label: d.attribute,
            value: Array.isArray(d.value) ? d.value.join(", ") : String(d.value),
          }),
        );
        return (
          <div
            key={`${r.type}:${r.id}`}
            className="rounded-lg border border-slate-200 bg-slate-50/60 p-3"
          >
            <p className="text-sm font-semibold text-slate-800">
              {r.name}
              <span className="ml-2 text-xs font-normal text-slate-500">
                {accessTypeLabel(r.type)}
              </span>
            </p>
            {rows.length === 0 && formEntries.length === 0 ? (
              <p className="text-xs text-slate-500 italic mt-1">
                {t("historyView.favoriteNoCriteria")}
              </p>
            ) : (
              <dl className="mt-2 space-y-1">
                {rows.map((row, i) => (
                  <div
                    key={`${row.label}-${i}`}
                    className="grid grid-cols-[9rem_1fr] gap-3 text-xs"
                  >
                    <dt className="font-semibold text-slate-500">{row.label}</dt>
                    <dd className="text-slate-800 whitespace-pre-wrap break-words">
                      {row.value}
                    </dd>
                  </div>
                ))}
                {formEntries.length > 0 && (
                  <div className="pt-2 mt-2 border-t border-slate-200 space-y-1">
                    <p className="text-xs font-semibold text-slate-700">
                      {t("reRequest.formLabel")}
                    </p>
                    {formEntries.map((e) => (
                      <div
                        key={e.key}
                        className="grid grid-cols-[9rem_1fr] gap-3 text-xs"
                      >
                        <dt className="font-semibold text-slate-500">{e.label}</dt>
                        <dd className="text-slate-800 whitespace-pre-wrap break-words">
                          {e.value}
                        </dd>
                      </div>
                    ))}
                  </div>
                )}
              </dl>
            )}
          </div>
        );
      })}
    </div>
  );

  /** A saved request (single access or global request) that can be sent again. */
  const renderFavorite = (fav: Favorite) => {
    const first = fav.requests[0];
    if (!first) return null;
    const isBatch = fav.kind === "batch" && fav.requests.length > 1;
    const shown = fav.requests.slice(0, 4);
    const open = expandedFavorites.has(fav.key);
    const toggleOpen = () =>
      setExpandedFavorites((cur) => {
        const next = new Set(cur);
        if (next.has(fav.key)) next.delete(fav.key);
        else next.add(fav.key);
        return next;
      });
    return (
      <div key={fav.key} className="hz-card p-4 rounded">
        <div className="flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={toggleOpen}
            aria-expanded={open}
            className="flex items-center gap-4 min-w-0 flex-1 text-left cursor-pointer"
          >
            <div
              className={`w-12 h-12 rounded-xl flex items-center justify-center text-white font-semibold shrink-0 ${
                isBatch
                  ? "bg-slate-700"
                  : first.type === AccessItemType.ROLE
                    ? "bg-action"
                    : first.type === AccessItemType.ENTITLEMENT
                      ? "bg-emerald-600"
                      : "bg-amber-600"
              }`}
            >
              {isBatch ? <Layers size={20} /> : first.name.charAt(0)}
            </div>
            <div className="min-w-0">
              <h4 className="text-sm font-semibold text-slate-900 leading-tight flex items-center gap-1.5">
                {fav.name ||
                  (isBatch
                    ? t("historyView.batchTitle", fav.requests.length)
                    : first.name)}
                <ChevronDown
                  size={16}
                  className={`text-slate-400 transition-transform ${open ? "rotate-180" : ""}`}
                />
              </h4>
              {!isBatch && fav.name && fav.name !== first.name && (
                <p className="text-xs text-slate-600 mt-1 truncate">
                  {first.name}
                </p>
              )}
              {isBatch && (
                <p className="text-xs text-slate-600 mt-1 truncate">
                  {shown.map((r) => r.name).join(" · ")}
                  {fav.requests.length > shown.length
                    ? ` · +${fav.requests.length - shown.length}`
                    : ""}
                </p>
              )}
              <p className="text-xs text-slate-500 mt-1">
                {t("historyView.favoriteSaved")}{" "}
                <span className="text-slate-800 font-semibold">
                  {first.requestedFor?.name}
                </span>{" "}
                · {new Date(fav.saved).toLocaleDateString()}
              </p>
            </div>
          </button>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              title={t("historyView.favoriteRename")}
              aria-label={t("historyView.favoriteRename")}
              onClick={() =>
                setFavoriteDraft({
                  key: fav.key,
                  kind: fav.kind,
                  requests: fav.requests,
                  name:
                    fav.name ||
                    (isBatch
                      ? t("historyView.batchTitle", fav.requests.length)
                      : first.name),
                  rename: true,
                })
              }
              className="p-1.5 rounded-full hover:bg-slate-100 transition-colors text-slate-400 hover:text-slate-600 cursor-pointer"
            >
              <Pencil size={16} />
            </button>
            <FavoriteStar
              active
              onToggle={() =>
                toggleFavorite(fav.key, fav.kind, fav.requests, "")
              }
            />
            {pluginConfig.features.reRequest && (
              <button
                onClick={() => replay(fav.key, fav.requests)}
                disabled={replaying !== null}
                className="btn-secondary !py-1.5 !text-xs"
              >
                {replaying === fav.key ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Users size={14} />
                )}
                {t("historyView.favoriteReplay")}
              </button>
            )}
          </div>
        </div>
        {open && renderFavoriteContent(fav)}
      </div>
    );
  };

  return (
    <div className="max-w-[1680px] mx-auto py-10 px-6 flex gap-6 animate-in fade-in duration-300">
      {/* Sidebar Filters */}
      <aside className="w-64 flex-shrink-0 animate-in fade-in slide-in-from-left-4 duration-500">
        <div className="hz-card p-5 space-y-6 sticky top-20">
          <button
            onClick={() => setShowFavorites((v) => !v)}
            aria-pressed={showFavorites}
            className={`w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-semibold transition-all cursor-pointer ${
              showFavorites
                ? "bg-action text-white shadow-sm"
                : "text-slate-500 hover:bg-slate-50 hover:text-slate-900"
            }`}
          >
            <Star
              size={15}
              className={showFavorites ? "fill-white" : "fill-amber-400 text-amber-500"}
            />
            <span className="flex-1 text-left">{t("historyView.favorites")}</span>
            <span className="text-xs opacity-80">{favorites.length}</span>
          </button>

          <div>
            <h3 className="text-sm font-semibold text-slate-800 mb-4 px-1">
              {t("historyView.filterStatus")}
            </h3>
            <div className="space-y-1">
              {[
                "All",
                "EXECUTING",
                "REQUEST_COMPLETED",
                "REJECTED",
                "CANCELLED",
                "PROVISIONING_FAILED",
                "ERROR",
              ].map((status) => (
                <button
                  key={status}
                  onClick={() => {
                    setStatusFilter(status);
                    setShowFavorites(false);
                  }}
                  className={`w-full text-left px-3 py-2 rounded-lg text-sm font-semibold transition-all ${
                    statusFilter === status
                      ? "bg-action text-white shadow-sm"
                      : "text-slate-500 hover:bg-slate-50 hover:text-slate-900"
                  }`}
                >
                  {status === "All"
                    ? t("historyView.allRequests")
                    : requestStatusLabel(t, status)}
                </button>
              ))}
            </div>
          </div>

          <div>
            <h3 className="text-sm font-semibold text-slate-800 mb-3 px-1">
              {t("historyView.filterScope")}
            </h3>
            <div className="space-y-1">
              {(
                [
                  ["regarding", t("historyView.scopeRegarding")],
                  ["requestedFor", t("historyView.scopeRequestedFor")],
                  ["requestedBy", t("historyView.scopeRequestedBy")],
                ] as Array<[RequestListFilters["scope"], string]>
              ).map(([scope, label]) => (
                <button
                  key={scope}
                  onClick={() => onFiltersChange({ ...filters, scope })}
                  className={`w-full text-left px-3 py-2 rounded-lg text-sm font-semibold transition-all ${
                    filters.scope === scope
                      ? "bg-action text-white shadow-sm"
                      : "text-slate-500 hover:bg-slate-50 hover:text-slate-900"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <h3 className="text-sm font-semibold text-slate-800 mb-3 px-1">
              {t("historyView.filterPeriod")}
            </h3>
            <div className="space-y-2">
              <label className="block text-xs text-slate-500 px-1">
                {t("historyView.createdFrom")}
                <input
                  type="date"
                  value={filters.createdFrom || ""}
                  max={filters.createdTo || undefined}
                  onChange={(e) =>
                    onFiltersChange({
                      ...filters,
                      createdFrom: e.target.value || undefined,
                    })
                  }
                  className="form-field w-full mt-1 py-2 px-3 text-sm text-slate-900"
                />
              </label>
              <label className="block text-xs text-slate-500 px-1">
                {t("historyView.createdTo")}
                <input
                  type="date"
                  value={filters.createdTo || ""}
                  min={filters.createdFrom || undefined}
                  onChange={(e) =>
                    onFiltersChange({
                      ...filters,
                      createdTo: e.target.value || undefined,
                    })
                  }
                  className="form-field w-full mt-1 py-2 px-3 text-sm text-slate-900"
                />
              </label>
            </div>
          </div>

          {hasServerFilters && (
            <button
              onClick={() => onFiltersChange({ scope: "regarding" })}
              className="w-full text-sm font-semibold text-action hover:underline text-left px-1 cursor-pointer"
            >
              {t("historyView.resetFilters")}
            </button>
          )}
        </div>
      </aside>

      <div className="flex-1 min-w-0">
        <div className="mb-6 flex items-center justify-between">
          <div>
            <h2 className="text-xl font-semibold text-slate-900 flex items-center gap-2">
              {t("historyView.historyTitle")}
              {isLoading && (
                <Loader2 size={16} className="animate-spin text-action" />
              )}
            </h2>
            <p className="text-slate-600 text-xs mt-0.5">
              {t("historyView.historySubtitle")}
            </p>
          </div>
          <div className="flex items-center gap-4">
            <button
              onClick={onRefresh}
              title={t("historyView.refresh")}
              className="p-2 hover:bg-slate-100 rounded-full transition-colors text-slate-400 hover:text-slate-600 cursor-pointer"
            >
              <RefreshCw
                size={18}
                className={isLoading ? "animate-spin text-action" : ""}
              />
            </button>
          </div>
        </div>

        <div className="hz-card p-6 space-y-6">
          <div className="relative group">
            <Search
              className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 group-focus-within:text-action transition-colors"
              size={18}
            />
            <input
              type="text"
              placeholder={t("historyView.searchBeneficiaryPlaceholder")}
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              onKeyDown={clearOnEscape(searchText, () => setSearchText(""))}
              className="form-field w-full py-2.5 pl-10 pr-10 text-sm text-slate-900"
            />
            <ClearSearchButton
              value={searchText}
              onClear={() => setSearchText("")}
              size={16}
              className="absolute right-2 top-1/2 -translate-y-1/2"
            />
          </div>

          <div className="space-y-2 max-h-[600px] overflow-y-auto pr-1 custom-scrollbar">
            {isLoading && requests.length === 0 ? (
              Array(5)
                .fill(0)
                .map((_, i) => (
                  <div
                    key={i}
                    className="h-20 bg-white border border-slate-100 rounded animate-pulse"
                  />
                ))
            ) : showFavorites ? (
              visibleFavorites.length > 0 ? (
                visibleFavorites.map(renderFavorite)
              ) : (
                <div className="text-center py-16">
                  <div className="w-12 h-12 bg-slate-50 border border-slate-150 rounded-full flex items-center justify-center text-slate-400 mx-auto mb-3">
                    <Star size={22} />
                  </div>
                  <p className="text-slate-500 italic text-xs">
                    {t("historyView.favoritesEmpty")}
                  </p>
                </div>
              )
            ) : filteredRequests.length > 0 ? (
              historyRows.map((row) =>
                row.kind === "single"
                  ? renderRequestRow(row.request, false)
                  : renderBatch(row.group),
              )
            ) : (
              <div className="text-center py-16">
                <div className="w-12 h-12 bg-slate-50 border border-slate-150 rounded-full flex items-center justify-center text-slate-400 mx-auto mb-3">
                  <Filter size={22} />
                </div>
                <p className="text-slate-500 italic text-xs">
                  {t("historyView.noRequestsFound")}
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      {cancelGroup && (
        <CancelRequestsDialog
          targets={cancelGroup}
          onClose={() => setCancelGroup(null)}
          onDone={(ids) => {
            if (ids.length > 0) onRefresh();
          }}
        />
      )}

      {favoriteDraft && (
        <FavoriteNameDialog
          initial={favoriteDraft.name}
          rename={favoriteDraft.rename}
          onSave={saveFavoriteDraft}
          onClose={() => setFavoriteDraft(null)}
        />
      )}

      {/* Side panel: request tracking */}
      <AnimatePresence>
        {selectedRequestId && selectedRequest && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setSelectedRequestId(null)}
              className="fixed inset-0 bg-slate-950/40 backdrop-blur-sm z-[60]"
            />
            <motion.div
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={{ type: "spring", damping: 25, stiffness: 200 }}
              className="fixed right-0 top-0 h-full w-[1040px] max-w-full bg-white border-l border-slate-200 shadow-2xl z-[60] flex flex-col"
            >
              <RequestDrawer
                key={selectedRequest.accessRequestId}
                request={selectedRequest}
                refreshing={refreshingId === selectedRequest.accessRequestId}
                onReplay={(reqs) => replay(`req-${reqs[0]?.accessRequestId}`, reqs)}
                onClose={() => setSelectedRequestId(null)}
                onRefresh={() => openRequest(selectedRequest.accessRequestId)}
                onRequested={onRefresh}
              />
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
};

interface MultiSelectProps {
  key?: Key;
  label: string;
  options: string[];
  selectedValues: string[];
  onToggle: (value: string) => void;
  placeholder?: string;
  isMulti?: boolean;
}

const CustomSelect = ({
  label,
  options,
  selectedValues,
  onToggle,
  placeholder,
  isMulti = true,
}: MultiSelectProps) => {
  const [isOpen, setIsOpen] = useState(false);
  const t = useTranslation();

  return (
    <div className="space-y-3 relative">
      <label className="text-xs font-semibold text-slate-700 flex items-center justify-between">
        {label}
        {isMulti && selectedValues.length > 0 && (
          <span className="text-xs text-action font-mono tracking-tight animate-in fade-in slide-in-from-right-1">
            {t("customSelect.selected", selectedValues.length)}
          </span>
        )}
      </label>

      <div
        onClick={() => setIsOpen(!isOpen)}
        className={`w-full min-h-[40px] px-3 py-1.5 rounded-lg bg-slate-50 border transition-all cursor-pointer flex items-center justify-between gap-3 ${
          isOpen
            ? "border-action ring-4 ring-action/10"
            : "border-slate-200 hover:border-slate-300 hover:bg-slate-100/50"
        }`}
      >
        <div className="flex flex-wrap gap-1.5 py-1">
          {selectedValues.length > 0 ? (
            isMulti ? (
              selectedValues.map((val) => (
                <span
                  key={val}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggle(val);
                  }}
                  className="bg-action/10 text-action text-xs font-semibold px-2.5 py-1 rounded-md border border-action/20 flex items-center gap-1.5 group/chip hover:bg-red-50 hover:border-red-200 hover:text-red-650 transition-all"
                >
                  {val}
                  <XCircle
                    size={10}
                    className="opacity-40 group-hover/chip:opacity-100 transition-opacity"
                  />
                </span>
              ))
            ) : (
              <span className="text-slate-900 text-xs font-semibold">
                {selectedValues[0]}
              </span>
            )
          ) : (
            <span className="text-slate-500 text-xs italic">
              {placeholder || t("customSelect.choose", label)}
            </span>
          )}
        </div>
        <ChevronDown
          size={18}
          className={`text-slate-400 transition-transform duration-500 ease-out flex-shrink-0 ${isOpen ? "rotate-180 text-action" : ""}`}
        />
      </div>

      <AnimatePresence>
        {isOpen && (
          <>
            <div
              className="fixed inset-0 z-40"
              onClick={() => setIsOpen(false)}
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: -10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: -10 }}
              transition={{ type: "spring", damping: 20, stiffness: 250 }}
              className="absolute top-full left-0 right-0 mt-3 bg-white border border-slate-200 rounded-xl shadow-xl z-50 overflow-hidden max-h-[300px] flex flex-col ring-1 ring-slate-900/5"
            >
              <div className="overflow-y-auto p-3 scrollbar-hide space-y-1">
                {options.map((val) => {
                  const isSelected = selectedValues.includes(val);
                  return (
                    <motion.div
                      key={val}
                      whileHover={{ x: 4 }}
                      onClick={() => {
                        onToggle(val);
                        if (!isMulti) setIsOpen(false);
                      }}
                      className={`flex items-center justify-between px-3 py-2.5 rounded-lg cursor-pointer transition-all ${
                        isSelected
                          ? "bg-indigo-50 text-action"
                          : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                      }`}
                    >
                      <span
                        className={`text-xs ${isSelected ? "font-semibold" : "font-medium"}`}
                      >
                        {val}
                      </span>
                      <div
                        className={`w-4 h-4 rounded-md border-2 flex items-center justify-center transition-all duration-300 ${
                          isSelected
                            ? "bg-action border-action scale-110 shadow-sm"
                            : "border-slate-200"
                        }`}
                      >
                        {isSelected && (
                          <Check size={12} className="text-white stroke-[4]" />
                        )}
                      </div>
                    </motion.div>
                  );
                })}
              </div>
              {isMulti && selectedValues.length > 0 && (
                <div className="p-3 bg-slate-50 border-t border-slate-100 flex justify-end">
                  <button
                    onClick={() => setIsOpen(false)}
                    className="text-xs font-semibold text-action px-3 py-1.5 hover:bg-indigo-100/50 rounded-lg transition-colors"
                  >
                    {t("customSelect.finish")}
                  </button>
                </div>
              )}
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
};

/** Applications catalog mode: one card per source app. */
const ApplicationsCatalog = ({
  apps,
  loading,
  error,
  onOpen,
}: {
  apps: AppItem[];
  loading: boolean;
  error: string | null;
  onOpen: (app: AppItem) => void;
}) => {
  const t = useTranslation();
  return (
    <div>
      {error && (
        <div
          role="alert"
          className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700"
        >
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {apps.map((app) => (
          <motion.button
            key={app.id}
            whileHover={{ y: -2 }}
            onClick={() => onOpen(app)}
            className="text-left hz-card p-5 hover:border-action hover:shadow-md transition-all group flex flex-col cursor-pointer"
          >
            <div className="flex items-center gap-4 mb-4">
              <AppAvatar appId={app.id} name={app.name} size={56} />
              <div className="min-w-0">
                <h3 className="text-[15px] font-semibold text-slate-900 group-hover:text-action transition-colors truncate">
                  {app.name}
                </h3>
                {app.sourceName && (
                  <p className="text-xs font-semibold text-slate-500 truncate">
                    {app.sourceName}
                  </p>
                )}
              </div>
            </div>
            <p className="text-sm text-slate-600 line-clamp-2 leading-relaxed mb-4">
              {app.description}
            </p>
            <div className="mt-auto flex items-center justify-between pt-4 border-t border-slate-100">
              <span className="text-xs font-semibold text-slate-500 ">
                {t("app.viewAccess")}
              </span>
              <ChevronRight
                size={16}
                className="text-slate-400 group-hover:text-action transform group-hover:translate-x-1 transition-all"
              />
            </div>
          </motion.button>
        ))}
      </div>

      {!loading && !error && apps.length === 0 && (
        <p className="py-12 text-center text-slate-500 italic">
          {t("app.noApplications")}
        </p>
      )}
    </div>
  );
};

/** One cart line: summary, with the details given during the request on demand. */
/** What a cart line still misses before it can be sent (same rules as the request panel). */
const cartLineIssues = (line: PendingRequest, t: Translator): string[] => {
  const { item, values } = line;
  const cfg = item.requestConfig;
  const empty = (v: unknown) =>
    v === undefined || v === null || v === "" ||
    (Array.isArray(v) && v.length === 0);
  const today = new Date().toISOString().split("T")[0];
  const issues: string[] = [];
  if (cfg?.commentsRequired && !values.comment?.trim())
    issues.push(t("app.commentLabel"));
  if (cfg?.requireEndDate && !values.endDate)
    issues.push(t("app.endDateLabel"));
  if (values.endDate && values.endDate <= today)
    issues.push(t("app.cartEndInPast"));
  if (values.startDate && values.endDate && values.endDate < values.startDate)
    issues.push(t("app.endBeforeStart"));
  item.metadataFields.forEach((f) => {
    if (f.required && empty(values[f.id])) issues.push(f.label);
  });
  if (cfg?.formDefinitionId && Object.keys(values.form || {}).length === 0)
    issues.push(t("app.additionalForm"));
  return issues;
};

/**
 * Cart line rebuilt from a previous request: the object is read again from the
 * catalog (current request configuration) and the previous form answers and
 * dimensions are put back so they can be checked or changed.
 */
const replayCartLine = async (
  r: AccessRequestStatus,
): Promise<PendingRequest | null> => {
  if (!r.id) return null;
  const [item, req] = await Promise.all([
    SailPointService.getRequestableById(r.id, r.type),
    SailPointService.getAccessRequestRequirements(r.id, r.type),
  ]);
  if (!item) return null;
  const base = item.requestConfig;
  const contextAttributes = r.accessRequestContext?.contextAttributes || [];
  const values: Record<string, any> = {
    // Dates and comment are not copied: they belong to the new request. Only
    // the form answers (and dimensions) are put back; they can be changed.
    comment: "",
    startDate: "",
    endDate: "",
    form: r.form?.formData || {},
    formLabels: Object.fromEntries(
      flattenRequestForm(r.form).map((e) => [e.key, e.label]),
    ),
  };
  contextAttributes.forEach((attr) => {
    values[`dim_${attr.attribute}`] = attr.value;
  });
  return {
    item: {
      ...item,
      requestConfig: {
        commentsRequired: base?.commentsRequired ?? false,
        approvals: base?.approvals ?? [],
        reauthorizationRequired: base?.reauthorizationRequired,
        requireEndDate: !!(base?.requireEndDate || req?.requireEndDate),
        formDefinitionId:
          req?.formDefinitionId ||
          base?.formDefinitionId ||
          r.form?.formDefinitionId ||
          undefined,
        maxDuration: req?.maxDuration || base?.maxDuration,
      },
    },
    values,
  };
};

const CartItemCard = ({
  request,
  categoryLabel,
  onEdit,
  onRemove,
  issues = [],
}: {
  request: PendingRequest;
  categoryLabel: string;
  onEdit: () => void;
  onRemove: () => void;
  issues?: string[];
}) => {
  const t = useTranslation();
  const { item, values } = request;
  const [open, setOpen] = useState(false);
  const formId = item.requestConfig?.formDefinitionId;
  const hasForm = !!formId && Object.keys(values.form || {}).length > 0;
  const [formDef, setFormDef] = useState<FormDefinitionView | null>(null);
  const [formError, setFormError] = useState(false);

  // The form labels are only needed once the details are opened.
  useEffect(() => {
    if (!open || !hasForm || formDef || formError) return;
    let cancelled = false;
    const ref: FormInstanceRef | undefined =
      values.formInstanceFor === formId ? values.formInstance : undefined;
    if (!ref) {
      setFormError(true);
      return;
    }
    SailPointService.getFormInstanceView(ref)
      .then((d) => !cancelled && setFormDef(d))
      .catch(() => !cancelled && setFormError(true));
    return () => {
      cancelled = true;
    };
  }, [open, hasForm, formId, formDef, formError]);

  const show = (v: unknown): string => {
    if (v === undefined || v === null || v === "") return "—";
    if (typeof v === "boolean") return v ? t("app.valueYes") : t("app.valueNo");
    if (Array.isArray(v)) return v.length ? v.join(", ") : "—";
    return String(v);
  };

  const rows: { label: string; value: string }[] = [];
  if (values.comment?.trim())
    rows.push({ label: t("app.commentLabel"), value: values.comment });
  if (values.startDate)
    rows.push({ label: t("app.startDate"), value: values.startDate });
  if (values.endDate)
    rows.push({ label: t("app.endDateLabel"), value: values.endDate });
  Object.keys(values)
    .filter((k) => k.startsWith("dim_"))
    .forEach((k) => {
      const name = k.slice(4);
      const attr = item.dimensionSchema?.dimensionAttributes.find(
        (a) => a.name === name,
      );
      const value = show(values[k]);
      if (value !== "—")
        rows.push({ label: attr?.displayName || name, value });
    });
  item.metadataFields.forEach((f) => {
    const value = show(values[f.id]);
    if (value !== "—") rows.push({ label: f.label, value });
  });

  const formRows: { label: string; value: string }[] = [];
  if (hasForm) {
    const answers: Record<string, any> = values.form || {};
    if (formDef) {
      formDef.fields
        .filter((f) => f.type !== "SECTION" && f.type !== "DESCRIPTION")
        .forEach((f) => {
          const raw = answers[f.key];
          const labelOf = (v: any) =>
            f.options?.find((o) => o.value === v)?.label ?? v;
          const value = show(Array.isArray(raw) ? raw.map(labelOf) : labelOf(raw));
          if (value !== "—") formRows.push({ label: f.label, value });
        });
    } else if (formError) {
      Object.entries(answers).forEach(([k, v]) => {
        if (show(v) !== "—")
          formRows.push({ label: values.formLabels?.[k] || k, value: show(v) });
      });
    }
  }

  const chips = [
    values.comment?.trim() && t("app.commentLabel"),
    (values.startDate || values.endDate) && t("app.cartDates"),
    hasForm && t("app.additionalForm"),
    rows.length -
      (values.comment?.trim() ? 1 : 0) -
      (values.startDate ? 1 : 0) -
      (values.endDate ? 1 : 0) >
      0 && t("app.cartCriteria"),
  ].filter(Boolean) as string[];

  const Row = ({ label, value }: { label: string; value: string }) => (
    <div className="grid grid-cols-[9rem_1fr] gap-3 text-xs">
      <dt className="font-semibold text-slate-500">{label}</dt>
      <dd className="text-slate-800 whitespace-pre-wrap break-words">
        {value}
      </dd>
    </div>
  );

  return (
    <div
      className={`border rounded-lg overflow-hidden ${issues.length > 0 ? "border-amber-300" : "border-slate-200"}`}
    >
      <div
        role="button"
        tabIndex={0}
        onClick={onEdit}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onEdit();
          }
        }}
        title={t("app.cartEdit")}
        className="flex gap-3 p-3 cursor-pointer hover:bg-slate-50 transition-colors"
      >
        {item.type === AccessItemType.ENTITLEMENT ? (
          <SourceAvatar name={item.source || item.name} size={48} />
        ) : (
          <div className="w-12 h-12 shrink-0 rounded-xl bg-slate-100 flex items-center justify-center text-action">
            {item.type === AccessItemType.ROLE ? (
              <Shield size={22} />
            ) : (
              <Users size={22} />
            )}
          </div>
        )}
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-slate-900 break-words">
            {item.name}
          </p>
          <p className="text-xs font-semibold text-slate-500 mt-0.5">
            {categoryLabel}
            {item.source ? ` · ${item.source}` : ""}
          </p>
          {item.description && !open && (
            <p className="text-xs text-slate-600 mt-1 line-clamp-2">
              {item.description}
            </p>
          )}
          {chips.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mt-2">
              {chips.map((c) => (
                <span
                  key={c}
                  className="px-2 py-0.5 rounded-full bg-indigo-50 text-action text-[11px] font-semibold"
                >
                  {c}
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="self-start flex items-center">
          <span
            aria-hidden="true"
            className="p-1.5 rounded-md text-slate-400"
          >
            <Pencil size={16} />
          </span>
          <button
            onClick={(e) => {
              e.stopPropagation();
              onRemove();
            }}
            aria-label={t("app.removeItem")}
            className="p-1.5 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
          >
            <Trash2 size={16} />
          </button>
        </div>
      </div>
      {issues.length > 0 && (
        <button
          onClick={onEdit}
          className="w-full flex items-center gap-2 px-3 py-2 border-t border-amber-200 bg-amber-50 text-left text-xs text-amber-800 cursor-pointer hover:bg-amber-100"
        >
          <Info size={14} className="shrink-0" />
          <span>
            <span className="font-semibold">{t("app.cartIssues")}</span>{" "}
            {issues.join(", ")}
          </span>
        </button>
      )}
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="w-full flex items-center justify-between px-3 py-2 border-t border-slate-100 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-600 cursor-pointer"
      >
        {open ? t("app.cartHideDetails") : t("app.cartDetails")}
        <ChevronDown
          size={14}
          className={`transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open && (
        <dl className="px-3 py-3 border-t border-slate-100 space-y-2">
          {item.description && (
            <Row label={t("app.cartDescription")} value={item.description} />
          )}
          {rows.map((r, i) => (
            <Row key={`${r.label}-${i}`} {...r} />
          ))}
          {hasForm && (
            <div className="pt-2 mt-2 border-t border-slate-100 space-y-2">
              <p className="text-xs font-semibold text-slate-800">
                {formDef?.name || t("app.additionalForm")}
              </p>
              {!formDef && !formError ? (
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <Loader2 size={14} className="animate-spin text-action" />
                  {t("app.loadingForm")}
                </div>
              ) : (
                formRows.map((r, i) => <Row key={`${r.label}-${i}`} {...r} />)
              )}
            </div>
          )}
          {rows.length === 0 && !hasForm && (
            <p className="text-xs text-slate-500 italic">
              {t("app.cartNoDetails")}
            </p>
          )}
        </dl>
      )}
    </div>
  );
};

/** Side panel listing the access profiles linked to an application. */
const AppPanel = ({
  app,
  profiles,
  loading,
  error,
  query,
  onQueryChange,
  inCartIds,
  onClose,
  onSelect,
  stackShift = 0,
}: {
  app: AppItem;
  profiles: AppAccessProfile[];
  loading: boolean;
  error: string | null;
  query: string;
  onQueryChange: (q: string) => void;
  inCartIds: Set<string>;
  onClose: () => void;
  onSelect: (profile: AppAccessProfile) => void;
  /** Leftward shift (px) when another panel is stacked on top of this one. */
  stackShift?: number;
}) => {
  const t = useTranslation();
  useEscapeClose(true, onClose);
  return (
    <>
      <motion.div
        key="app-overlay"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={onClose}
        className="fixed inset-0 bg-slate-900/40 z-[50]"
      />
      <motion.aside
        key="app-panel"
        initial={{ x: "100%" }}
        animate={{ x: -stackShift }}
        exit={{ x: "100%" }}
        transition={{ type: "tween", duration: 0.25 }}
        className="fixed top-0 right-0 h-full w-full sm:w-[680px] bg-white shadow-2xl z-[51] flex flex-col"
      >
        <div className="flex items-start gap-4 p-5 border-b border-slate-200">
          <AppAvatar appId={app.id} name={app.name} size={52} />
          <div className="flex-1 min-w-0">
            <h2 className="text-base font-semibold text-slate-900 truncate">
              {app.name}
            </h2>
            {app.sourceName && (
              <p className="text-xs font-semibold text-slate-500 truncate">
                {app.sourceName}
              </p>
            )}
          </div>
          <button
            onClick={onClose}
            aria-label={t("app.dismiss")}
            className="p-2 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        {app.description && (
          <p className="px-5 py-4 text-sm text-slate-600 leading-relaxed border-b border-slate-100">
            {app.description}
          </p>
        )}

        <div className="px-5 pt-4 pb-3 border-b border-slate-100 space-y-3">
          <h3 className="text-sm font-semibold text-slate-800">
            {t("app.appAccessProfiles")}
          </h3>
          <ToolbarSearch
            value={query}
            onChange={onQueryChange}
            loading={loading && profiles.length > 0}
            placeholder={t("app.searchAppProfilesPlaceholder")}
          />
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
          {loading && profiles.length === 0 && (
            <div className="flex items-center gap-2 py-8 justify-center text-slate-500 text-sm">
              <Loader2 size={18} className="animate-spin text-action" />
              {t("app.loadingAppProfiles")}
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800"
            >
              {error}
            </div>
          )}

          {!loading && !error && profiles.length === 0 && (
            <p className="py-8 text-center text-slate-500 italic text-sm">
              {query.trim()
                ? t("app.noAppProfilesMatch")
                : t("app.noAppProfiles")}
            </p>
          )}

          {profiles.map((profile) => {
              const inCart = inCartIds.has(profile.id);
              return (
                <div
                  key={profile.id}
                  className="border border-slate-200 rounded-lg p-4 flex flex-col gap-3"
                >
                  <div className="flex items-start gap-3">
                    <div className="w-10 h-10 shrink-0 rounded-lg bg-amber-50 text-amber-600 flex items-center justify-center">
                      <Users size={20} />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900">
                        {profile.name}
                      </p>
                      {profile.description && (
                        <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                          {profile.description}
                        </p>
                      )}
                    </div>
                  </div>
                  <button
                    onClick={() => onSelect(profile)}
                    disabled={inCart}
                    className={`self-end ${
                      inCart
                        ? "btn-secondary !cursor-default !opacity-100 text-emerald-700"
                        : "btn-primary"
                    }`}
                  >
                    {inCart ? (
                      <>
                        <Check size={13} /> {t("app.inCart")}
                      </>
                    ) : (
                      <>
                        <Plus size={13} /> {t("app.addToCart")}
                      </>
                    )}
                  </button>
                </div>
              );
          })}
        </div>
      </motion.aside>
    </>
  );
};

export default function App() {
  const [locale, setLocale] = useState(getBrowserLocale());
  const t = getTranslator(locale);

  const [view, setView] = useState<ViewState>("DASHBOARD");
  // Beneficiary list scope: "My team" by default, switchable to all users.
  const [isTeamView, setIsTeamView] = useState(true);
  // Whether the user has direct reports (null until an unfiltered team list
  // has been loaded). The team list always contains the user, so "no team"
  // means the only entry is the user himself.
  const [hasDirectReports, setHasDirectReports] = useState<boolean | null>(
    null,
  );
  // The user entered through "My team": keep the beneficiary step even when
  // the tenant does not let them request on behalf of anyone.
  const [requestConfig, setRequestConfig] =
    useState<AccessRequestConfig | null>(null);
  const [publicIdentityConfig, setPublicIdentityConfig] =
    useState<PublicIdentityConfig | null>(null);
  const [selectedIdentities, setSelectedIdentities] = useState<Identity[]>([]);
  const [identitySearchQuery, setIdentitySearchQuery] = useState("");
  const [selectedIdentityFilters, setSelectedIdentityFilters] = useState<
    Record<string, string[]>
  >({});
  const [availableIdentities, setAvailableIdentities] = useState<Identity[]>(
    [],
  );
  const [searchingIdentities, setSearchingIdentities] = useState(false);
  const [identityTotal, setIdentityTotal] = useState<number | undefined>();
  const [searchQuery, setSearchQuery] = useState("");
  // Catalog tiles shown so far (the list can hold up to 1000 objects).
  const [visibleCount, setVisibleCount] = useState(ITEMS_PAGE);
  const [items, setItems] = useState<AccessItem[]>([]);
  const [loading, setLoading] = useState(false);
  // Access types ticked in the left panel (empty = all types).
  const [selectedTypes, setSelectedTypes] = useState<string[]>([]);
  const [selectedMetadataFilters, setSelectedMetadataFilters] = useState<
    Record<string, string[]>
  >({});
  // Items of the search without metadata: source of the metadata filter choices.
  const [facetItems, setFacetItems] = useState<AccessItem[]>([]);
  // Access types whose search has more results than the ones loaded.
  const [truncatedTypes, setTruncatedTypes] = useState<AccessItemType[]>([]);
  const facetQuery = useRef<string | null>(null);
  const [activeItem, setActiveItem] = useState<AccessItem | null>(null);
  // Cart line being edited in the request panel (null = adding a new item).
  const [editingCartIndex, setEditingCartIndex] = useState<number | null>(null);
  // Answers of that line, applied by the effect that resets the form.
  const pendingEditValues = useRef<Record<string, any> | null>(null);
  const [cart, setCart] = useState<PendingRequest[]>([]);
  const [showCart, setShowCart] = useState(false);
  // Cart-wide end date and comment: they replace the ones of each access.
  const [globalStartDate, setGlobalStartDate] = useState("");
  const [globalEndDate, setGlobalEndDate] = useState("");
  const [globalComment, setGlobalComment] = useState("");

  // Catalog mode switch: source apps vs. access (roles, access profiles, entitlements).
  const [catalogMode, setCatalogMode] = useState<"ACCESS" | "APPLICATIONS">(
    "APPLICATIONS",
  );
  const [apps, setApps] = useState<AppItem[]>([]);
  const [appsLoaded, setAppsLoaded] = useState(false);
  const [loadingApps, setLoadingApps] = useState(false);
  const [appsError, setAppsError] = useState<string | null>(null);
  const [activeApp, setActiveApp] = useState<AppItem | null>(null);
  const [appProfiles, setAppProfiles] = useState<AppAccessProfile[]>([]);
  const [loadingAppProfiles, setLoadingAppProfiles] = useState(false);
  const [appProfilesError, setAppProfilesError] = useState<string | null>(
    null,
  );
  // Search inside the access profiles of the open application.
  const [appProfileQuery, setAppProfileQuery] = useState("");
  const activeAppIdRef = useRef<string | null>(null);
  // The user comes from the UI plugin handshake: there is no login flow.
  const { user } = usePlugin();
  const [notice, setNotice] = useState<{
    type: "error" | "info";
    text: string;
    /** Page the notice belongs to: it is dropped as soon as another page opens. */
    view?: ViewState;
  } | null>(null);
  const [formValues, setFormValues] = useState<Record<string, any>>({});
  const [formDefinition, setFormDefinition] =
    useState<FormDefinitionView | null>(null);
  const [viewportWidth, setViewportWidth] = useState(window.innerWidth);
  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  // Request panel: wide enough for two columns, never wider than the viewport.
  const requestPanelWidth = Math.min(
    960,
    Math.max(Math.round(viewportWidth * 0.66), 640),
    viewportWidth,
  );
  const todayIso = new Date().toISOString().split("T")[0];
  const [dimensionDetails, setDimensionDetails] = useState<Record<string, any>>(
    {},
  );
  const [loadingDimensions, setLoadingDimensions] = useState(false);

  const [history, setHistory] = useState<AccessRequestStatus[]>([]);
  const [historyFilters, setHistoryFilters] = useState<RequestListFilters>({
    scope: "regarding",
  });
  const [loadingHistory, setLoadingHistory] = useState(false);

  /** Refreshes one request in place (used when its tile is clicked). */
  const refreshRequest = async (accessRequestId: string) => {
    try {
      const updated =
        await SailPointService.getAccessRequestStatusById(accessRequestId);
      if (updated) {
        setHistory((prev) =>
          prev.map((r) =>
            r.accessRequestId === accessRequestId
              ? {
                  ...updated,
                  clientMetadata: updated.clientMetadata || r.clientMetadata,
                }
              : r,
          ),
        );
      }
    } catch (e) {
      console.error("Failed to refresh access request", e);
    }
  };

  const fetchHistory = async () => {
    setLoadingHistory(true);
    try {
      const data =
        await SailPointService.getAccessRequestStatus(historyFilters);
      setHistory(data);
    } catch (e) {
      console.error("Failed to fetch history", e);
    } finally {
      setLoadingHistory(false);
    }
  };

  useEffect(() => {
    if (view === "TRACK_REQUESTS") {
      fetchHistory();
    }
  }, [view, historyFilters]);

  // Reset form and load dimensions when item changes
  useEffect(() => {
    if (activeItem) {
      const initial: Record<string, any> = {};
      activeItem.metadataFields.forEach((f) => {
        if (f.id === "limit" && activeItem.rawAttributes?.default_limit) {
          initial[f.id] = activeItem.rawAttributes.default_limit;
        }
      });
      setFormValues(pendingEditValues.current ?? initial);
      pendingEditValues.current = null;
      setFormDefinition(null);

      const loadAllDimensions = async () => {
        if (activeItem.type !== AccessItemType.ROLE) {
          setDimensionDetails({});
          return;
        }

        setLoadingDimensions(true);
        try {
          // Always fetch role detail to get the latest schema and refs
          const roleDetail = await SailPointService.getRoleDetail(
            activeItem.id,
          );

          if (
            roleDetail.dimensional &&
            roleDetail.dimensionRefs &&
            roleDetail.dimensionRefs.length > 0
          ) {
            const details: Record<string, any> = {};
            await Promise.all(
              roleDetail.dimensionRefs.map(async (ref: any) => {
                try {
                  const detail = await SailPointService.getDimensionDetail(
                    activeItem.id,
                    ref.id,
                  );
                  details[ref.id] = detail;
                } catch (err) {
                  // Ignore silent
                }
              }),
            );

            setDimensionDetails(details);

            // Update activeItem with schema and refs if missing or updated
            if (
              !activeItem.dimensionSchema ||
              activeItem.dimensionRefs?.length !==
                roleDetail.dimensionRefs.length
            ) {
              setActiveItem((cur) =>
                cur && cur.id === activeItem.id
                  ? {
                      ...cur,
                      dimensional: roleDetail.dimensional,
                      dimensionSchema: roleDetail.dimensionSchema,
                      dimensionRefs: roleDetail.dimensionRefs,
                    }
                  : cur,
              );
            }
          } else {
            setDimensionDetails({});
          }
        } catch (e) {
          setDimensionDetails({});
        } finally {
          setLoadingDimensions(false);
        }
      };

      loadAllDimensions();

      // What the object requires (form, end date, max duration): the request
      // center asks it first; it completes what the search document carries.
      const itemId = activeItem.id;
      SailPointService.getAccessRequestRequirements(
        itemId,
        activeItem.type,
      ).then((req) => {
        if (!req) return;
        setActiveItem((cur) => {
          if (!cur || cur.id !== itemId) return cur;
          const base = cur.requestConfig;
          return {
            ...cur,
            requestConfig: {
              commentsRequired: base?.commentsRequired ?? false,
              approvals: base?.approvals ?? [],
              reauthorizationRequired: base?.reauthorizationRequired,
              requireEndDate: !!(base?.requireEndDate || req.requireEndDate),
              formDefinitionId:
                req.formDefinitionId || base?.formDefinitionId,
              maxDuration: req.maxDuration || base?.maxDuration,
            },
          };
        });
      });
    }
  }, [activeItem?.id]);

  // Load tenant configuration once the plugin handshake gave us the user.
  useEffect(() => {
    const fetchConfigs = async () => {
      try {
        const [reqCfg, pubIdCfg] = await Promise.all([
          SailPointService.getAccessRequestConfig(),
          SailPointService.getPublicIdentityConfig(),
        ]);
        setRequestConfig(reqCfg);
        setPublicIdentityConfig(pubIdCfg);
      } catch (e) {
        console.error("Failed to fetch SailPoint configs", e);
      }
    };
    fetchConfigs();
  }, [user]);

  const handleCancelRequest = () => {
    setSelectedIdentities([]);
    setSelectedIdentityFilters({});
    setIdentitySearchQuery("");
    setCart([]);
    resetGlobals();
    setSelectedMetadataFilters({});
    setSelectedTypes([]);
    setAvailableIdentities([]);
    setSearchQuery("");
    setIsTeamView(true);
    setCatalogMode("APPLICATIONS");
    setActiveApp(null);
    setView("DASHBOARD");
  };

  const canRequestOnBehalf = !!(
    requestConfig?.requestOnBehalfOfConfig
      ?.allowRequestOnBehalfOfAnyoneByAnyone ||
    requestConfig?.requestOnBehalfOfConfig
      ?.allowRequestOnBehalfOfEmployeeByManager
  );

  // The beneficiary step exists when the user can request for someone else.
  const showBeneficiaryStep = canRequestOnBehalf;

  const handleStartRequest = () => {
    setIsTeamView(true);

    if (canRequestOnBehalf) {
      setView("SELECT_BENEFICIARIES");
    } else {
      // Set current user as the only beneficiary
      if (user) {
        setSelectedIdentities([
          {
            id: user.id,
            name: user.name,
            displayName: user.displayName || user.name,
          },
        ]);
      }
      setView("SELECT_ACCESS");
    }
  };

  /** Home button: beneficiaries first (when allowed), then the catalog on applications. */
  const handleNewRequest = () => {
    setCatalogMode("APPLICATIONS");
    setSelectedTypes([]);
    handleStartRequest();
  };

  // Search boxes are not kept: they are emptied when their page is left (the
  // only persistent one is the search inside the identity detail panel).
  // A notice only lives on the page it was raised for.
  useEffect(() => {
    setNotice((cur) => (cur && cur.view === view ? cur : null));
  }, [view]);

  const previousView = useRef<ViewState>(view);
  useEffect(() => {
    const left = previousView.current;
    previousView.current = view;
    if (left === view) return;
    if (left === "SELECT_BENEFICIARIES") setIdentitySearchQuery("");
    if (left === "SELECT_ACCESS") setSearchQuery("");
  }, [view]);

  const handleSearchIdentities = (q: string) => {
    setIdentitySearchQuery(q);
  };

  /** Switch the beneficiary list between everyone and my team (keeps the selection). */
  const handleTeamViewChange = (team: boolean) => {
    if (team === isTeamView) return;
    setIsTeamView(team);
    setAvailableIdentities([]);
    setIdentityTotal(undefined);
    setSelectedIdentityFilters({});
  };

  // Identity search: first page (250) for the current scope, text and filters.
  // Attribute filters are sent to the server (search index) when it is available.
  useEffect(() => {
    if (view !== "SELECT_BENEFICIARIES") return;
    let cancelled = false;

    const performSearch = async () => {
      setSearchingIdentities(true);
      try {
        const { identities, total } = await SailPointService.searchIdentities(
          identitySearchQuery,
          isTeamView,
          user,
          selectedIdentityFilters,
        );
        if (cancelled) return;

        // Team view: the current user is always the first identity of the
        // list. When the unfiltered list does not carry him (some search
        // fallbacks only return the direct reports) he is added; a text or
        // attribute filter may legitimately leave him out.
        let addedUser = false;
        if (isTeamView && user) {
          const unfiltered =
            !identitySearchQuery.trim() &&
            !Object.values(selectedIdentityFilters).some((v) => v.length > 0);
          const userIndex = identities.findIndex((i) => i.id === user.id);
          if (userIndex > -1) {
            const [currentUserEntry] = identities.splice(userIndex, 1);
            identities.unshift(currentUserEntry);
          } else if (unfiltered) {
            addedUser = true;
            identities.unshift({
              id: user.id,
              name: user.name,
              displayName: user.displayName || user.name,
              email: user.email,
              emailAddress: user.email,
            });
          }
        }
        if (
          isTeamView &&
          user &&
          !identitySearchQuery.trim() &&
          !Object.values(selectedIdentityFilters).some((v) => v.length > 0)
        ) {
          setHasDirectReports(identities.some((i) => i.id !== user.id));
        }
        setAvailableIdentities(identities);
        setIdentityTotal(total !== undefined && addedUser ? total + 1 : total);
      } catch (e) {
        if (cancelled) return;
        console.error("Identity search failed", e);
        setAvailableIdentities([]);
        setIdentityTotal(undefined);
        setNotice({ type: "error", text: describeApiError(e) });
      } finally {
        if (!cancelled) setSearchingIdentities(false);
      }
    };

    const timeout = setTimeout(performSearch, 500);
    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [identitySearchQuery, isTeamView, user, view, selectedIdentityFilters]);

  const selectAllIdentities = (filtered: Identity[]) => {
    setSelectedIdentities((prev) => {
      const currentlySelectedIds = new Set(prev.map((i) => i.id));
      const newToSelect = filtered.filter(
        (i) => !currentlySelectedIds.has(i.id),
      );
      return newToSelect.length > 0 ? [...prev, ...newToSelect] : prev;
    });
  };

  const deselectIdentities = (filtered: Identity[]) => {
    const toRemove = new Set(filtered.map((i) => i.id));
    setSelectedIdentities((prev) => prev.filter((i) => !toRemove.has(i.id)));
  };

  const handleClearSelection = () => {
    setSelectedIdentities([]);
  };

  const toggleIdentity = (identity: Identity) => {
    setSelectedIdentities((prev) =>
      prev.some((i) => i.id === identity.id)
        ? prev.filter((i) => i.id !== identity.id)
        : [...prev, identity],
    );
  };

  const toggleIdentityFilter = (name: string, value: string) => {
    if (value === "CLEAR_ALL") {
      setSelectedIdentityFilters({});
      return;
    }
    setSelectedIdentityFilters((prev) => {
      const current = prev[name] || [];
      const next = current.includes(value)
        ? current.filter((v) => v !== value)
        : [...current, value];
      return { ...prev, [name]: next };
    });
  };

  const [submittedModal, setSubmittedModal] = useState<{
    itemsCount: number;
    identitiesCount: number;
    duplicates: number;
  } | null>(null);
  useEscapeClose(!!submittedModal, () => setSubmittedModal(null));

  /** Sends the cart. */
  const submitCart = async () => {
    setNotice(null);
    setLoading(true);
    try {
      const result = await SailPointService.submitAccessRequests(
        selectedIdentities,
        cart.map(effectiveLine),
      );
      // POST /access-requests is asynchronous (202): report requests that already existed.
      const duplicates = result?.existingRequests?.length ?? 0;
      const itemsCount = cart.length;
      const identitiesCount = selectedIdentities.length;
      setCart([]);
      resetGlobals();
      setShowCart(false);
      setSubmittedModal({ itemsCount, identitiesCount, duplicates });
    } catch (e: any) {
      setNotice({
        type: "error",
        text: `${t("app.submissionError")} ${describeApiError(e)}`,
      });
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async () => {
    // Modal dialogs (alert) are blocked by the plugin iframe sandbox: use an inline notice.
    if (selectedIdentities.length === 0) {
      setNotice({ type: "error", text: t("app.selectBeneficiaryAlert") });
      return;
    }

    await submitCart();
  };

  useEffect(() => {
    let cancelled = false;

    const loadItems = async () => {
      setLoading(true);
      try {
        // Selected metadata are applied by the searches themselves (the three
        // of them are run again); the filter choices come from the search
        // without metadata, so they stay available while some are selected.
        const active = Object.fromEntries(
          Object.entries(selectedMetadataFilters).filter(
            ([, values]) => values.length > 0,
          ),
        );
        const filtered = Object.keys(active).length > 0;
        const needFacets = filtered && facetQuery.current !== searchQuery;
        const [results, base] = await Promise.all([
          SailPointService.searchItems(searchQuery, active),
          needFacets
            ? SailPointService.searchItems(searchQuery)
            : Promise.resolve(null),
        ]);
        if (cancelled) return;
        setItems(results.items);
        setTruncatedTypes(results.truncated);
        if (!filtered) {
          setFacetItems(results.items);
          facetQuery.current = searchQuery;
        } else if (base) {
          setFacetItems(base.items);
          facetQuery.current = searchQuery;
        }
      } catch (e) {
        console.error("Catalog search failed", e);
        if (!cancelled) {
          setItems([]);
          setTruncatedTypes([]);
          setNotice({ type: "error", text: describeApiError(e) });
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    const timeout = setTimeout(loadItems, 300);
    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [searchQuery, selectedMetadataFilters, user]);

  useEffect(() => {
    setVisibleCount(ITEMS_PAGE);
  }, [searchQuery, selectedTypes, selectedMetadataFilters, items]);

  const filteredItems = items.filter((item) => {
    const categoryMatch =
      selectedTypes.length === 0 || selectedTypes.includes(item.type);
    if (!categoryMatch) return false;

    // Metadata filters match
    return Object.entries(selectedMetadataFilters).every(
      ([key, selectedValues]) => {
        const vals = selectedValues as string[];
        if (vals.length === 0) return true;
        const itemMetadata =
          item.accessModelMetadata?.filter((m) => m.name === key) || [];
        return itemMetadata.some((m) => vals.includes(m.value));
      },
    );
  });

  // Extract available metadata filters from current result set
  const availableFilters = collectMetadataFilters(
    facetItems.map((item) => item.accessModelMetadata),
  );

  const toggleType = (type: string) => {
    setSelectedTypes((prev) =>
      prev.includes(type) ? prev.filter((x) => x !== type) : [...prev, type],
    );
  };

  const toggleMetadataFilter = (name: string, value: string) => {
    setSelectedMetadataFilters((prev) => {
      const current = prev[name] || [];
      const next = current.includes(value)
        ? current.filter((v) => v !== value)
        : [...current, value];
      return { ...prev, [name]: next };
    });
  };

  const getRiskColor = (risk: string | undefined) => {
    const r = risk?.toLowerCase();
    if (r === "critical") return "bg-rose-500 shadow-rose-500/50";
    if (r === "high") return "bg-orange-500 shadow-orange-500/50";
    if (r === "medium") return "bg-yellow-500 shadow-yellow-500/50";
    return "bg-emerald-500 shadow-emerald-500/50";
  };

  const closeRequestPanel = () => {
    pendingEditValues.current = null;
    setFormValues({});
    setFormDefinition(null);
    setActiveItem(null);
    setEditingCartIndex(null);
  };
  useEscapeClose(!!activeItem, closeRequestPanel);

  const [accessViewMode, setAccessViewMode] = useState<ViewMode>(() =>
    getPreference("viewMode.access") === "list" ? "list" : "tiles",
  );
  const handleAccessViewModeChange = (next: ViewMode) => {
    setAccessViewMode(next);
    setPreference("viewMode.access", next);
  };
  const toggleAccessInCart = (item: AccessItem) => {
    setCart((prev) =>
      prev.some((r) => r.item.id === item.id)
        ? prev.filter((r) => r.item.id !== item.id)
        : [...prev, { item, values: {} }],
    );
  };

  const addToCart = (item: AccessItem, values: Record<string, any>) => {
    if (editingCartIndex !== null && cart[editingCartIndex]) {
      setCart(
        cart.map((r, i) => (i === editingCartIndex ? { item, values } : r)),
      );
    } else {
      setCart([...cart, { item, values }]);
    }
    closeRequestPanel();
  };

  /** Reopens a cart line in the request panel, stacked over the cart. */
  const openCartItem = (index: number) => {
    const line = cart[index];
    if (!line) return;
    pendingEditValues.current = structuredClone(line.values);
    // Put the answers in place right away: nothing of the previous access is
    // rendered (its form instance, its answers) while the panel switches.
    setFormValues(structuredClone(line.values));
    setFormDefinition(null);
    setEditingCartIndex(index);
    setActiveItem(line.item);
  };

  /** A cart line with the cart-wide end date / comment applied over its own. */
  const effectiveLine = (line: PendingRequest): PendingRequest => ({
    item: line.item,
    values: {
      ...line.values,
      ...(pluginConfig.startDate && globalStartDate
        ? { startDate: globalStartDate }
        : {}),
      ...(globalEndDate ? { endDate: globalEndDate } : {}),
      ...(globalComment.trim() ? { comment: globalComment.trim() } : {}),
    },
  });
  const resetGlobals = () => {
    setGlobalStartDate("");
    setGlobalEndDate("");
    setGlobalComment("");
  };
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  useEffect(() => {
    if (!confirmEmpty) return;
    const timer = setTimeout(() => setConfirmEmpty(false), 4000);
    return () => clearTimeout(timer);
  }, [confirmEmpty]);
  const emptyCart = () => {
    setCart([]);
    resetGlobals();
    setConfirmEmpty(false);
  };
  useEscapeClose(showCart, () => setShowCart(false));
  const cartIncomplete = cart.some(
    (line) => cartLineIssues(effectiveLine(line), t).length > 0,
  );

  /**
   * Request again (favorite, global request, completed request): the accesses
   * go into the cart with their previous answers, then the standard flow
   * continues (beneficiaries, cart check, required criteria, forms).
   */
  const replayRequests = async (source: AccessRequestStatus[]) => {
    const accesses = batchGrantRequests(source);
    const results = await Promise.all(
      accesses.map(async (r) => {
        try {
          return { name: r.name, line: await replayCartLine(r) };
        } catch (e) {
          console.warn("Access not requestable any more", e);
          return { name: r.name, line: null };
        }
      }),
    );
    const lines = results.flatMap((r) => (r.line ? [r.line] : []));
    const missing = results.filter((r) => !r.line).map((r) => r.name);
    setCart((cur) => [
      ...cur,
      ...lines.filter((l) => !cur.some((c) => c.item.id === l.item.id)),
    ]);
    setSelectedIdentities([]);
    const target: ViewState =
      lines.length === 0
        ? "TRACK_REQUESTS"
        : canRequestOnBehalf
          ? "SELECT_BENEFICIARIES"
          : "SELECT_ACCESS";
    setNotice(
      missing.length > 0
        ? {
            type: "error",
            text: t("app.replayMissing", missing.join(", ")),
            view: target,
          }
        : {
            type: "info",
            text: t("app.replayLoaded", lines.length),
            view: target,
          },
    );
    if (lines.length > 0) handleStartRequest();
  };

  const removeFromCart = (index: number) => {
    const newCart = [...cart];
    newCart.splice(index, 1);
    setCart(newCart);
  };

  // Load the applications the first time the Applications mode is shown.
  useEffect(() => {
    if (
      view !== "SELECT_ACCESS" ||
      catalogMode !== "APPLICATIONS" ||
      appsLoaded
    ) {
      return;
    }
    let cancelled = false;
    setLoadingApps(true);
    setAppsError(null);
    SailPointService.listApplications()
      .then((list) => {
        if (cancelled) return;
        setApps(list);
        setAppsLoaded(true);
      })
      .catch((e) => {
        if (!cancelled) setAppsError(describeApiError(e));
      })
      .finally(() => {
        if (!cancelled) setLoadingApps(false);
      });
    return () => {
      cancelled = true;
    };
  }, [view, catalogMode, appsLoaded]);

  const handleOpenApp = (app: AppItem) => {
    activeAppIdRef.current = app.id;
    setAppProfiles([]);
    setAppProfilesError(null);
    setAppProfileQuery("");
    setLoadingAppProfiles(true);
    setActiveApp(app);
  };

  // Access profiles of the open application, searched by the server (the
  // request center search) with a short debounce while typing.
  useEffect(() => {
    if (!activeApp) return;
    const appId = activeApp.id;
    let cancelled = false;
    setAppProfilesError(null);
    setLoadingAppProfiles(true);
    const timer = setTimeout(
      () => {
        SailPointService.listAppAccessProfiles(appId, appProfileQuery)
          .then((profiles) => {
            if (!cancelled) setAppProfiles(profiles);
          })
          .catch((e: any) => {
            if (cancelled) return;
            setAppProfiles([]);
            setAppProfilesError(
              e?.response?.status === 403
                ? t("app.appProfilesForbidden")
                : describeApiError(e),
            );
          })
          .finally(() => {
            if (!cancelled) setLoadingAppProfiles(false);
          });
      },
      appProfileQuery.trim() ? 300 : 0,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activeApp?.id, appProfileQuery]);

  const handleCloseApp = () => {
    activeAppIdRef.current = null;
    setActiveApp(null);
    setAppProfileQuery("");
  };

  /** Reuse the catalog item when loaded, else build it from the app's profile. */
  const handleSelectAppProfile = (profile: AppAccessProfile) => {
    const catalogItem = items.find((i) => i.id === profile.id);
    setActiveItem(
      catalogItem ??
        SailPointService.transformSearchResult({
          id: profile.id,
          name: profile.name,
          description: profile.description,
          type: AccessItemType.APPLICATION,
          sourceName:
            profile.sourceName ||
            activeApp?.sourceName ||
            activeApp?.name ||
            "SailPoint",
        }),
    );
    // The app's access profile list does not carry the request configuration
    // (comment, end date, form...): read it from the search document.
    if (!catalogItem) {
      SailPointService.getRequestableById(profile.id, AccessItemType.APPLICATION)
        .then((full) => {
          if (!full) return;
          setActiveItem((cur) =>
            cur && cur.id === full.id ? { ...cur, ...full } : cur,
          );
        })
        .catch((e) => console.warn("Access profile search document", e));
    }
  };

  const filteredApps = apps.filter((a) => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return [a.name, a.description, a.sourceName].some((v) =>
      (v || "").toLowerCase().includes(q),
    );
  });

  // Criteria still to be filled before the request can be added to the cart.
  const missingCriteria: string[] = [];
  if (activeItem) {
    const cfg = activeItem.requestConfig;
    const empty = (v: unknown) =>
      v === undefined || v === null || v === "" ||
      (Array.isArray(v) && v.length === 0);
    if (cfg?.commentsRequired && !formValues["comment"]?.trim()) {
      missingCriteria.push(t("app.commentLabel"));
    }
    if (cfg?.requireEndDate && !formValues["endDate"]) {
      missingCriteria.push(t("app.endDateLabel"));
    }
    if (
      formValues["startDate"] &&
      formValues["endDate"] &&
      formValues["endDate"] < formValues["startDate"]
    ) {
      missingCriteria.push(t("app.endBeforeStart"));
    }
    activeItem.metadataFields.forEach((f) => {
      if (f.required && empty(formValues[f.id])) missingCriteria.push(f.label);
    });
    if (cfg?.formDefinitionId) {
      if (!formDefinition) {
        missingCriteria.push(t("app.additionalForm"));
      } else {
        formDefinition.fields.forEach((f) => {
          if (!f.required || f.type === "SECTION" || f.type === "DESCRIPTION")
            return;
          const v = formValues["form"]?.[f.key];
          if (f.type === "TOGGLE" ? !v : empty(v)) missingCriteria.push(f.label);
        });
      }
    }
  }

  const typeLabel = (type: string) =>
    type === AccessItemType.ROLE
      ? t("app.typeRole")
      : type === AccessItemType.ENTITLEMENT
        ? t("app.typeEntitlement")
        : t("app.typeAccessProfile");

  const categoryLabel = (category: string) =>
    category === "All"
      ? t("app.allObjects")
      : category === AccessItemType.ROLE
        ? t("app.roles")
        : category === AccessItemType.ENTITLEMENT
          ? t("app.entitlements")
          : category === AccessItemType.APPLICATION
            ? t("app.accessProfiles")
            : category + "s";

  return (
    <LocaleContext.Provider value={{ locale, t }}>
      <div className="min-h-screen bg-slate-100 text-slate-800 font-sans selection:bg-action/20 overflow-x-clip">
        {/* Background soft corporate decorations */}
        <div className="fixed inset-0 pointer-events-none z-0 bg-slate-100">
        </div>

          <>
            {notice && (
              <div
                role="alert"
                className={`fixed top-32 right-6 z-[70] max-w-md rounded-lg border px-4 py-3 shadow-lg text-xs flex items-start gap-3 ${
                  notice.type === "error"
                    ? "bg-red-50 border-red-200 text-red-700"
                    : "bg-blue-50 border-blue-200 text-blue-700"
                }`}
              >
                <span className="flex-1 break-words">{notice.text}</span>
                <button
                  onClick={() => setNotice(null)}
                  className="font-semibold text-xs cursor-pointer"
                >
                  {t("app.dismiss")}
                </button>
              </div>
            )}
            {/* Header: request steps (where am I / go back), my requests and cart. */}
            {view !== "DASHBOARD" && view !== "TEAM_TRACKING" && (
            <header className="sticky top-0 z-40 bg-white border-b border-slate-200 shadow-sm">
              <div className="max-w-[1680px] mx-auto px-6 h-14 flex items-center gap-4">
                {(view === "SELECT_BENEFICIARIES" ||
                  view === "SELECT_ACCESS") && (
                  <>
                    <nav className="flex items-center gap-1 min-w-0">
                      {showBeneficiaryStep && (
                        <>
                          <StepButton
                            index={1}
                            label={t("app.stepBeneficiaries")}
                            active={view === "SELECT_BENEFICIARIES"}
                            done={selectedIdentities.length > 0}
                            onClick={() => setView("SELECT_BENEFICIARIES")}
                          />
                          <ChevronRight
                            size={16}
                            className="text-slate-300 shrink-0"
                          />
                        </>
                      )}
                      <StepButton
                        index={showBeneficiaryStep ? 2 : 1}
                        label={t("app.stepCatalog")}
                        active={view === "SELECT_ACCESS"}
                        disabled={selectedIdentities.length === 0}
                        title={
                          selectedIdentities.length === 0
                            ? t("app.stepCatalogLocked")
                            : undefined
                        }
                        onClick={() => setView("SELECT_ACCESS")}
                      />
                    </nav>
                  </>
                )}

                <div className="flex items-center gap-1 ml-auto">
                  {(view === "SELECT_BENEFICIARIES" ||
                    view === "SELECT_ACCESS") && (
                    <LeaveButton
                      needsConfirm={
                        cart.length > 0 || selectedIdentities.length > 0
                      }
                      onLeave={handleCancelRequest}
                    />
                  )}
                  {view !== "SELECT_BENEFICIARIES" &&
                    view !== "SELECT_ACCESS" && (
                      <button
                        onClick={() => setView("DASHBOARD")}
                        className="flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-semibold transition-colors cursor-pointer text-slate-600 hover:bg-slate-100"
                      >
                        <Home size={18} />
                        <span className="hidden sm:inline">
                          {t("historyView.dashboard")}
                        </span>
                      </button>
                    )}
                  <button
                    onClick={() => setView("TRACK_REQUESTS")}
                    className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-semibold transition-colors cursor-pointer ${
                      view === "TRACK_REQUESTS"
                        ? "text-action bg-indigo-50"
                        : "text-slate-600 hover:bg-slate-100"
                    }`}
                  >
                    <Package size={18} />
                    <span className="hidden sm:inline">
                      {t("dashboard.myRequestsTitle")}
                    </span>
                  </button>
                  <button
                    onClick={() => setShowCart(true)}
                    aria-label={t("app.cart")}
                    className="flex items-center gap-2 px-3 py-2 rounded-lg text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                  >
                    <div className="relative">
                      <ShoppingCart size={22} />
                      {cart.length > 0 && (
                        <span className="absolute -top-2 -right-2 bg-rose-500 text-white text-xs min-w-[18px] h-[18px] px-1 rounded-full flex items-center justify-center font-semibold">
                          {cart.length}
                        </span>
                      )}
                    </div>
                    <span className="hidden sm:inline text-sm font-semibold ">
                      {t("app.cart")}
                    </span>
                  </button>
                </div>
              </div>
            </header>
            )}

            <main className="relative flex-1">
              <AnimatePresence mode="wait">
                {view === "DASHBOARD" && (
                  <motion.div
                    key="dashboard"
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -10 }}
                  >
                    <Dashboard
                      user={user}
                      onStartRequest={handleNewRequest}
                      setView={setView}
                    />
                  </motion.div>
                )}
                {view === "SELECT_BENEFICIARIES" && (
                  <motion.div
                    key="beneficiaries"
                    initial={{ opacity: 0, x: 20 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -20 }}
                  >
                    <BeneficiarySelection
                      identitySearchQuery={identitySearchQuery}
                      handleSearchIdentities={handleSearchIdentities}
                      searchingIdentities={searchingIdentities}
                      availableIdentities={availableIdentities}
                      selectedIdentities={selectedIdentities}
                      toggleIdentity={toggleIdentity}
                      setView={setView}
                      publicIdentityConfig={publicIdentityConfig}
                      selectedIdentityFilters={selectedIdentityFilters}
                      toggleIdentityFilter={toggleIdentityFilter}
                      isTeamView={isTeamView}
                      hasDirectReports={hasDirectReports}
                      onTeamViewChange={handleTeamViewChange}
                      selectAllIdentities={selectAllIdentities}
                      deselectIdentities={deselectIdentities}
                      onClearSelection={handleClearSelection}
                      identityTotal={identityTotal}
                    />
                  </motion.div>
                )}
                {view === "TRACK_REQUESTS" && (
                  <HistoryView
                    requests={history}
                    isLoading={loadingHistory}
                    onRefresh={fetchHistory}
                    onRefreshRequest={refreshRequest}
                    filters={historyFilters}
                    onFiltersChange={setHistoryFilters}
                    setView={setView}
                    onReplay={replayRequests}
                  />
                )}
                {view === "TEAM_TRACKING" && pluginConfig.features.teamTracking && (
                  <TeamTrackingView
                    currentUser={user}
                    onBack={() => setView("DASHBOARD")}
                    renderRequestPanel={(args) => (
                      <RequestPanelOverlay {...args} />
                    )}
                  />
                )}
                {view === "SELECT_ACCESS" && (
                  <motion.div
                    key="catalog"
                    initial={{ opacity: 0, x: -20 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 20 }}
                  >
                    <FlowToolbar
                      left={
                        <SegmentedSwitch<"APPLICATIONS" | "ACCESS">
                          value={catalogMode}
                          onChange={(mode) => {
                            setCatalogMode(mode);
                            setSearchQuery("");
                          }}
                          options={[
                            {
                              value: "APPLICATIONS",
                              label: t("app.modeApplications"),
                            },
                            { value: "ACCESS", label: t("app.modeAccess") },
                          ]}
                        />
                      }
                      center={
                        <ToolbarSearch
                          value={searchQuery}
                          onChange={setSearchQuery}
                          loading={
                            catalogMode === "APPLICATIONS"
                              ? loadingApps
                              : loading
                          }
                          placeholder={
                            catalogMode === "APPLICATIONS"
                              ? t("app.searchAppsPlaceholder")
                              : t("app.searchPlaceholder")
                          }
                        />
                      }
                      right={
                        <ForRecap identities={selectedIdentities}>
                          {showBeneficiaryStep && (
                            <button
                              onClick={() =>
                                setView("SELECT_BENEFICIARIES")
                              }
                              className="shrink-0 font-medium text-link hover:underline cursor-pointer"
                            >
                              {t("app.change")}
                            </button>
                          )}
                        </ForRecap>
                      }
                    />

                    <div className="max-w-[1680px] mx-auto px-6 py-8 flex gap-8">
                    {/* Sidebar Filters (access mode only): access types + metadata of the loaded objects */}
                    {catalogMode === "ACCESS" && (
                    <aside className="w-64 flex-shrink-0">
                      <div className="hz-card p-5 space-y-6 sticky top-[8.5rem] max-h-[calc(100vh-9.5rem)] overflow-y-auto custom-scrollbar">
                        {catalogMode === "ACCESS" && (
                          <FilterGroup title={t("app.accessType")}>
                            <div className="space-y-1">
                              {Object.values(AccessItemType).map((type) => {
                                const checked = selectedTypes.includes(type);
                                const count = items.filter(
                                  (i) => i.type === type,
                                ).length;
                                return (
                                  <label
                                    key={type}
                                    className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-semibold cursor-pointer transition-all ${
                                      checked
                                        ? "bg-indigo-50 text-action"
                                        : "text-slate-600 hover:bg-slate-50"
                                    }`}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() => toggleType(type)}
                                      className="accent-action"
                                    />
                                    <span className="flex-1">
                                      {categoryLabel(type)}
                                    </span>
                                    <span className="text-xs text-slate-400 font-semibold">
                                      {count}
                                    </span>
                                  </label>
                                );
                              })}
                            </div>
                          </FilterGroup>
                        )}

                        {(selectedTypes.length > 0 ||
                          Object.values(selectedMetadataFilters).some(
                            (v) => v.length > 0,
                          )) && (
                          <div className="animate-in fade-in duration-200">
                            <div className="flex justify-end mb-3">
                              <button
                                onClick={() => {
                                  setSelectedTypes([]);
                                  setSelectedMetadataFilters({});
                                }}
                                className="text-sm font-medium text-link hover:underline cursor-pointer"
                              >
                                {t("beneficiarySelection.clearFilters")}
                              </button>
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {Object.entries(selectedMetadataFilters).map(
                                ([name, vals]) =>
                                  vals.map((val) => (
                                    <div
                                      key={`${name}-${val}`}
                                      onClick={() =>
                                        toggleMetadataFilter(name, val)
                                      }
                                      className="flex items-center gap-1 px-2 py-0.5 bg-indigo-50 border border-indigo-100 rounded text-xs text-indigo-700 cursor-pointer hover:bg-red-50 hover:border-red-150 hover:text-red-650 transition-all group"
                                    >
                                      <span className="opacity-70">{name}:</span>
                                      <span className="font-semibold">{val}</span>
                                      <X
                                        size={10}
                                        className="group-hover:scale-110 transition-transform"
                                      />
                                    </div>
                                  )),
                              )}
                            </div>
                          </div>
                        )}

                        {catalogMode === "ACCESS" && availableFilters.length > 0 && (
                          <div className="pt-4 border-t border-slate-100">
                            <MetadataFilterGroups
                              filters={availableFilters}
                              selected={selectedMetadataFilters}
                              onToggle={toggleMetadataFilter}
                            />
                          </div>
                        )}
                      </div>
                    </aside>
                    )}

                    {/* Content Area */}
                    <section className="flex-1 min-w-0">
                      {catalogMode === "APPLICATIONS" ? (
                        <ApplicationsCatalog
                          apps={filteredApps}
                          loading={loadingApps}
                          error={appsError}
                          onOpen={handleOpenApp}
                        />
                      ) : (
                      <>
                      {(selectedTypes.length === 0
                        ? truncatedTypes.length > 0
                        : truncatedTypes.some((type) =>
                            selectedTypes.includes(type),
                          )) && (
                        <ResultsLimitNotice
                          scope="access"
                          limit={accessResultLimit()}
                        />
                      )}
                      {/* Results bar: count on the left, view mode toggle on the right */}
                      <div className="flex items-center justify-between gap-4 mb-4 min-h-8">
                        <p className="text-sm text-slate-600 min-w-0">
                          <span className="font-medium text-slate-800">
                            {t("app.accessResultCount", filteredItems.length)}
                          </span>
                        </p>
                        <div className="flex items-center gap-3 shrink-0">
                          <ViewModeToggle
                            value={accessViewMode}
                            onChange={handleAccessViewModeChange}
                          />
                        </div>
                      </div>
                      {accessViewMode === "list" ? (
                        (() => {
                          const visibleItems = filteredItems.slice(
                            0,
                            visibleCount,
                          );
                          const cartIds = new Set(cart.map((r) => r.item.id));
                          const allVisibleInCart =
                            visibleItems.length > 0 &&
                            visibleItems.every((i) => cartIds.has(i.id));
                          const toggleAllVisibleInCart = () => {
                            if (allVisibleInCart) {
                              const visibleIdSet = new Set(
                                visibleItems.map((i) => i.id),
                              );
                              setCart((prev) =>
                                prev.filter((r) => !visibleIdSet.has(r.item.id)),
                              );
                            } else {
                              setCart((prev) => {
                                const existing = new Set(
                                  prev.map((r) => r.item.id),
                                );
                                const toAdd = visibleItems
                                  .filter((i) => !existing.has(i.id))
                                  .map((item) => ({ item, values: {} }));
                                return [...prev, ...toAdd];
                              });
                            }
                          };
                          return (
                            <div className="hz-card overflow-hidden">
                              <table className="w-full table-fixed text-left border-collapse text-sm">
                                <thead>
                                  <tr className="bg-slate-50/80 border-b border-slate-200 text-sm font-semibold text-slate-700">
                                    <th className="w-11 px-4 py-3">
                                      <input
                                        type="checkbox"
                                        checked={allVisibleInCart}
                                        disabled={visibleItems.length === 0}
                                        onChange={toggleAllVisibleInCart}
                                        aria-label={t(
                                          "beneficiarySelection.selectAll",
                                        )}
                                        className="w-4 h-4 rounded border-slate-300 text-action focus:ring-action cursor-pointer accent-[var(--hz-primary)]"
                                      />
                                    </th>
                                    <th className="w-[30%] px-4 py-3 truncate">
                                      {t("app.colName")}
                                    </th>
                                    <th className="w-[13%] px-4 py-3 truncate">
                                      {t("app.colType")}
                                    </th>
                                    <th className="w-[16%] px-4 py-3 truncate">
                                      {t("app.colSource")}
                                    </th>
                                    <th className="w-[15%] px-4 py-3 truncate">
                                      {t("app.colOwner")}
                                    </th>
                                    <th className="w-[10%] px-4 py-3 truncate">
                                      {t("app.colRisk")}
                                    </th>
                                    <th className="px-4 py-3 truncate">
                                      {t("app.colMetadata")}
                                    </th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100">
                                  {visibleItems.map((item) => {
                                    const d = item.details;
                                    const cartIdx = cart.findIndex(
                                      (r) => r.item.id === item.id,
                                    );
                                    const isSelected = cartIdx !== -1;
                                    return (
                                      <tr
                                        key={item.id}
                                        onClick={() => toggleAccessInCart(item)}
                                        className={`cursor-pointer transition-colors ${
                                          isSelected
                                            ? "bg-indigo-50/50 hover:bg-indigo-50/70"
                                            : "hover:bg-slate-50/80"
                                        }`}
                                      >
                                        <td
                                          className="px-4 py-3"
                                          onClick={(e) => e.stopPropagation()}
                                        >
                                          <input
                                            type="checkbox"
                                            checked={isSelected}
                                            onChange={() =>
                                              toggleAccessInCart(item)
                                            }
                                            aria-label={item.name}
                                            className="w-4 h-4 rounded border-slate-300 text-action focus:ring-action cursor-pointer accent-[var(--hz-primary)]"
                                          />
                                        </td>
                                        <td className="px-4 py-3 min-w-0">
                                          <button
                                            type="button"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              if (isSelected) {
                                                openCartItem(cartIdx);
                                              } else {
                                                setActiveItem(item);
                                              }
                                            }}
                                            title={item.name}
                                            className="block max-w-full font-semibold text-link hover:underline truncate text-left cursor-pointer"
                                          >
                                            {item.name}
                                          </button>
                                          {item.description && (
                                            <div
                                              className="text-xs text-slate-500 truncate mt-0.5"
                                              title={item.description}
                                            >
                                              {item.description}
                                            </div>
                                          )}
                                        </td>
                                        <td className="px-4 py-3">
                                          <span
                                            className={`inline-block max-w-full truncate text-xs font-semibold px-2 py-0.5 rounded-md ${
                                              item.type === AccessItemType.ROLE
                                                ? "bg-indigo-50 text-indigo-700 border border-indigo-100"
                                                : item.type ===
                                                    AccessItemType.ENTITLEMENT
                                                  ? "bg-emerald-50 text-emerald-700 border border-emerald-100"
                                                  : "bg-amber-50 text-amber-700 border border-amber-100"
                                            }`}
                                          >
                                            {typeLabel(item.type)}
                                          </span>
                                        </td>
                                        <td
                                          className="px-4 py-3 text-slate-600 truncate"
                                          title={item.source || undefined}
                                        >
                                          {item.source || "—"}
                                        </td>
                                        <td
                                          className="px-4 py-3 text-slate-600 truncate"
                                          title={d?.owner || undefined}
                                        >
                                          {d?.owner || "—"}
                                        </td>
                                        <td className="px-4 py-3 truncate">
                                          {item.risk ? (
                                            <div className="inline-flex items-center gap-1.5">
                                              <div
                                                className={`w-2 h-2 shrink-0 rounded-full ${getRiskColor(item.risk)}`}
                                              />
                                              <span className="text-sm font-medium text-slate-700 truncate">
                                                {item.risk}
                                              </span>
                                            </div>
                                          ) : (
                                            <span className="text-slate-400">
                                              —
                                            </span>
                                          )}
                                        </td>
                                        <td className="px-4 py-3">
                                          {item.accessModelMetadata &&
                                          item.accessModelMetadata.length >
                                            0 ? (
                                            <div className="flex flex-wrap gap-1 overflow-hidden">
                                              {item.accessModelMetadata
                                                .slice(0, 2)
                                                .map((meta, idx) => (
                                                  <span
                                                    key={idx}
                                                    title={`${meta.name}: ${meta.valueName}`}
                                                    className="text-xs bg-slate-50 border border-slate-200 px-1.5 py-0.5 rounded text-slate-600 font-medium truncate max-w-full"
                                                  >
                                                    {meta.valueName}
                                                  </span>
                                                ))}
                                            </div>
                                          ) : (
                                            <span className="text-slate-400">
                                              —
                                            </span>
                                          )}
                                        </td>
                                      </tr>
                                    );
                                  })}
                                  {filteredItems.length === 0 && !loading && (
                                    <tr>
                                      <td
                                        colSpan={7}
                                        className="py-14 text-center"
                                      >
                                        <div className="w-12 h-12 bg-white border border-slate-200 rounded-full flex items-center justify-center text-slate-400 mx-auto mb-3">
                                          <Search size={22} />
                                        </div>
                                        <h3 className="text-base font-semibold text-slate-800">
                                          {t("app.noAccessTitle")}
                                        </h3>
                                        <p className="text-sm text-slate-500 mt-1 max-w-md mx-auto">
                                          {searchQuery.trim()
                                            ? t(
                                                "app.noAccessSearch",
                                                searchQuery.trim(),
                                              )
                                            : selectedTypes.length > 0 ||
                                                Object.values(
                                                  selectedMetadataFilters,
                                                ).some((v) => v.length > 0)
                                              ? t("app.noAccessFilters")
                                              : t("app.noAccessEmpty")}
                                        </p>
                                      </td>
                                    </tr>
                                  )}
                                </tbody>
                              </table>
                            </div>
                          );
                        })()
                      ) : (
                      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                          {filteredItems.slice(0, visibleCount).map((item) => {
                            const d = item.details;
                            return (
                            <div
                              key={item.id}
                              onClick={() => setActiveItem(item)}
                              className="hz-card p-5 hover:border-action hover:shadow-md cursor-pointer transition-all group flex flex-col"
                            >
                              <div className="flex items-center justify-between gap-2 mb-4">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span
                                    className={`text-xs font-semibold px-2 py-0.5 rounded-md ${
                                      item.type === AccessItemType.ROLE
                                        ? "bg-indigo-50 text-indigo-700 border border-indigo-100"
                                        : item.type ===
                                            AccessItemType.ENTITLEMENT
                                          ? "bg-emerald-50 text-emerald-700 border border-emerald-100"
                                          : "bg-amber-50 text-amber-700 border border-amber-100"
                                    }`}
                                  >
                                    {typeLabel(item.type)}
                                  </span>
                                </div>
                                {item.risk && (
                                  <div className="flex items-center gap-1.5 shrink-0 opacity-70 group-hover:opacity-100 transition-all">
                                    <div
                                      className={`w-2 h-2 rounded-full shadow-lg ${getRiskColor(item.risk)}`}
                                    />
                                    <span className="text-xs font-semibold text-slate-500">
                                      {t("app.risk")} {item.risk}
                                    </span>
                                  </div>
                                )}
                              </div>
                              <h3 className="text-[15px] font-semibold mb-2 group-hover:text-action transition-colors text-slate-900">
                                {item.name}
                              </h3>
                              <p className="text-sm text-slate-600 line-clamp-2 leading-relaxed mb-3">
                                {item.description}
                              </p>

                              {d?.owner && (
                                <p className="mb-3 text-xs text-slate-500 truncate">
                                  <span className="font-semibold">
                                    {t("app.owner")}
                                  </span>{" "}
                                  {d.owner}
                                </p>
                              )}

                              {item.accessModelMetadata &&
                                item.accessModelMetadata.length > 0 && (
                                  <div className="flex flex-wrap gap-1.5 mb-3">
                                    {item.accessModelMetadata.map((meta, idx) => (
                                      <span
                                        key={idx}
                                        title={`${meta.name}: ${meta.valueName}`}
                                        className="text-xs bg-slate-50 border border-slate-200 px-1.5 py-0.5 rounded text-slate-500 font-semibold tracking-tight"
                                      >
                                        {meta.valueName}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              <div className="mt-auto flex items-center justify-between pt-4 border-t border-slate-100">
                                <span className="text-xs font-semibold text-slate-500 truncate">
                                  {item.source}
                                </span>
                                <ChevronRight
                                  size={16}
                                  className="shrink-0 text-slate-400 group-hover:text-action transform group-hover:translate-x-1 transition-all"
                                />
                              </div>
                            </div>
                            );
                          })}
                        {filteredItems.length === 0 && !loading && (
                          <div className="col-span-full py-14 text-center">
                            <div className="w-12 h-12 bg-white border border-slate-200 rounded-full flex items-center justify-center text-slate-400 mx-auto mb-3">
                              <Search size={22} />
                            </div>
                            <h3 className="text-base font-semibold text-slate-800">
                              {t("app.noAccessTitle")}
                            </h3>
                            <p className="text-sm text-slate-500 mt-1 max-w-md mx-auto">
                              {searchQuery.trim()
                                ? t("app.noAccessSearch", searchQuery.trim())
                                : selectedTypes.length > 0 ||
                                    Object.values(selectedMetadataFilters).some(
                                      (v) => v.length > 0,
                                    )
                                  ? t("app.noAccessFilters")
                                  : t("app.noAccessEmpty")}
                            </p>
                            {(searchQuery.trim() ||
                              selectedTypes.length > 0 ||
                              Object.values(selectedMetadataFilters).some(
                                (v) => v.length > 0,
                              )) && (
                              <div className="flex flex-wrap justify-center gap-3 mt-4">
                                {searchQuery.trim() && (
                                  <button
                                    onClick={() => setSearchQuery("")}
                                    className="btn-secondary"
                                  >
                                    {t("app.clearSearch")}
                                  </button>
                                )}
                                {(selectedTypes.length > 0 ||
                                  Object.values(selectedMetadataFilters).some(
                                    (v) => v.length > 0,
                                  )) && (
                                  <button
                                    onClick={() => {
                                      setSelectedTypes([]);
                                      setSelectedMetadataFilters({});
                                    }}
                                    className="btn-secondary"
                                  >
                                    {t("beneficiarySelection.clearFilters")}
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                      )}
                      {filteredItems.length > visibleCount && (
                        <div className="flex flex-col items-center gap-2 pt-6">
                          <button
                            onClick={() =>
                              setVisibleCount((n) => n + ITEMS_PAGE)
                            }
                            className="btn-secondary"
                          >
                            {t("app.showMore")}
                          </button>
                          <span className="text-xs text-slate-500">
                            {visibleCount} / {filteredItems.length}
                          </span>
                        </div>
                      )}
                      </>
                      )}
                    </section>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </main>

            {/* Application side panel: access profiles linked to the app */}
            <AnimatePresence>
              {activeApp && view === "SELECT_ACCESS" && (
                <AppPanel
                  app={activeApp}
                  profiles={appProfiles}
                  loading={loadingAppProfiles}
                  error={appProfilesError}
                  query={appProfileQuery}
                  onQueryChange={setAppProfileQuery}
                  inCartIds={new Set(cart.map((r) => r.item.id))}
                  onClose={handleCloseApp}
                  onSelect={handleSelectAppProfile}
                  stackShift={activeItem ? requestPanelWidth - 40 : 0}
                />
              )}
            </AnimatePresence>

            {/* Request panel: content (left) and request criteria (right), stacked over the app panel */}
            <AnimatePresence>
              {activeItem && (
                <>
                  <motion.div
                    key="request-overlay"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    onClick={closeRequestPanel}
                    className={`fixed inset-0 bg-slate-900/30 ${
                      editingCartIndex !== null ? "z-[62]" : "z-[52]"
                    }`}
                  />
                  <motion.aside
                    key="request-panel"
                    initial={{ x: "100%" }}
                    animate={{ x: 0 }}
                    exit={{ x: "100%" }}
                    transition={{ type: "tween", duration: 0.25 }}
                    style={{ width: requestPanelWidth }}
                    className={`fixed right-0 top-0 h-full max-w-full bg-white border-l border-slate-200 shadow-[-12px_0_32px_rgba(15,23,42,0.18)] ${
                      editingCartIndex !== null ? "z-[63]" : "z-[53]"
                    } flex flex-col`}
                  >
                    <div className="flex items-start gap-4 px-6 py-5 border-b border-slate-200">
                      <div className="flex-1 min-w-0">
                        <span className="text-xs font-semibold text-action block mb-1">
                          {typeLabel(activeItem.type)}
                        </span>
                        <h2 className="text-xl font-semibold tracking-tight text-slate-900 break-words">
                          {activeItem.name}
                        </h2>
                        {activeItem.description && (
                          <p className="mt-1 text-sm text-slate-600 leading-relaxed">
                            {activeItem.description}
                          </p>
                        )}
                      </div>
                      {activeItem.risk && (
                        <span className="shrink-0 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600">
                          <span
                            className={`w-2 h-2 rounded-full ${getRiskColor(activeItem.risk)}`}
                          />
                          {t("app.risk")} {activeItem.risk}
                        </span>
                      )}
                      <button
                        onClick={closeRequestPanel}
                        aria-label={t("app.dismiss")}
                        className="p-2 rounded-full hover:bg-slate-100 border border-slate-200 text-slate-400 hover:text-slate-600 cursor-pointer"
                      >
                        <X size={18} />
                      </button>
                    </div>

                    <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
                      {/* Left column: content of the object */}
                      <div className="overflow-y-auto custom-scrollbar p-6 bg-slate-50/60 lg:border-r border-slate-200">
                        <h3 className="text-xs font-semibold text-slate-500 mb-4">
                          {t("app.contentColumn")}
                        </h3>
                        <ItemDetails key={activeItem.id} item={activeItem} />
                      </div>

                      {/* Right column: request criteria */}
                      <div className="overflow-y-auto custom-scrollbar p-6 space-y-6">
                        <h3 className="text-xs font-semibold text-slate-500">
                          {t("app.criteriaColumn")}
                        </h3>

                        {activeItem.requestConfig?.formDefinitionId && (
                          <section className="space-y-3 pb-6 border-b border-slate-100">
                            {formDefinition?.description && (
                              <p className="text-xs text-slate-500">
                                {formDefinition.description}
                              </p>
                            )}
                            <AttachedForm
                              key={`${activeItem.id}:${activeItem.requestConfig.formDefinitionId}`}
                              formDefinitionId={
                                activeItem.requestConfig.formDefinitionId
                              }
                              instance={
                                // Only an instance of this very form (the values
                                // of a previously opened access may still be there).
                                formValues["formInstanceFor"] ===
                                activeItem.requestConfig.formDefinitionId
                                  ? formValues["formInstance"]
                                  : undefined
                              }
                              onInstance={(ref) =>
                                setFormValues((prev) => ({
                                  ...prev,
                                  formInstanceFor:
                                    activeItem.requestConfig?.formDefinitionId,
                                  formInstance: ref,
                                }))
                              }
                              value={formValues["form"] || {}}
                              onChange={(form) =>
                                setFormValues((prev) => ({ ...prev, form }))
                              }
                              onDefinition={setFormDefinition}
                            />
                          </section>
                        )}

                        <div
                          className={`grid gap-4 ${pluginConfig.startDate ? "grid-cols-2" : "grid-cols-1"}`}
                        >
                          {pluginConfig.startDate && (
                          <div className="space-y-1.5">
                            <label className="text-xs font-semibold text-slate-700">
                              {t("app.startDate")}
                            </label>
                            <input
                              type="date"
                              value={formValues["startDate"] || ""}
                              onChange={(e) =>
                                setFormValues({
                                  ...formValues,
                                  startDate: e.target.value,
                                })
                              }
                              min={todayIso}
                              className="w-full h-10 px-3 form-field text-sm text-slate-900"
                            />
                          </div>
                          )}
                          <div className="space-y-1.5">
                            <label className="text-xs font-semibold text-slate-700 flex items-center gap-1">
                              {t("app.endDateLabel")}
                              {activeItem.requestConfig?.requireEndDate && (
                                <span className="text-red-500">*</span>
                              )}
                            </label>
                            <input
                              type="date"
                              value={formValues["endDate"] || ""}
                              onChange={(e) =>
                                setFormValues({
                                  ...formValues,
                                  endDate: e.target.value,
                                })
                              }
                              min={formValues["startDate"] || todayIso}
                              className="w-full h-10 px-3 form-field text-sm text-slate-900"
                            />
                          </div>
                        </div>
                        {activeItem.requestConfig?.maxDuration && (
                          <p className="text-[11px] text-slate-500 -mt-3">
                            {t(
                              "app.maxDuration",
                              activeItem.requestConfig.maxDuration.value,
                              activeItem.requestConfig.maxDuration.timeUnit.toLowerCase(),
                            )}
                          </p>
                        )}

                        <div className="space-y-1.5">
                          <label className="text-xs font-semibold text-slate-700 flex items-center gap-1">
                            {t("app.commentLabel")}
                            {activeItem.requestConfig?.commentsRequired && (
                              <span className="text-red-500">*</span>
                            )}
                          </label>
                          <textarea
                            rows={4}
                            value={formValues["comment"] || ""}
                            onChange={(e) =>
                              setFormValues({
                                ...formValues,
                                comment: e.target.value,
                              })
                            }
                            placeholder={t("app.justifyRequest")}
                            className="w-full px-3 py-2 form-field text-sm text-slate-900 resize-none"
                          />
                        </div>

                      {/* Dimensions Dynamic Form */}
                      {activeItem.type === AccessItemType.ROLE &&
                        activeItem.dimensional && (
                          <div className="space-y-6 pb-6 border-b border-slate-100">
                            {loadingDimensions ? (
                              <div className="flex items-center gap-3 py-4 text-slate-500">
                                <Loader2 size={16} className="animate-spin" />
                                <span className="text-xs">
                                  {t("app.loadingConfigurations")}
                                </span>
                              </div>
                            ) : (
                              (() => {
                                // Aggregate unique values for all attributes across all dimension details
                                const globalFilters: Record<
                                  string,
                                  Set<string>
                                > = {};
                                Object.values(dimensionDetails).forEach(
                                  (dim: any) => {
                                    if (dim.membership?.criteria) {
                                      extractValuesFromCriteria(
                                        dim.membership.criteria,
                                        globalFilters,
                                      );
                                    }
                                  },
                                );

                                // Identify which attributes to show.
                                // Prioritize the ones from dimensionSchema, but fallback to globalFilters keys if missing.
                                const attributesToShow =
                                  activeItem.dimensionSchema?.dimensionAttributes.map(
                                    (a) => ({
                                      name: a.name,
                                      displayName: a.displayName,
                                    }),
                                  ) ||
                                  Object.keys(globalFilters).map((k) => ({
                                    name: k,
                                    displayName:
                                      k.charAt(0).toUpperCase() + k.slice(1), // Basic format
                                  }));

                                if (attributesToShow.length === 0) {
                                  return (
                                    <p className="text-xs text-slate-500">
                                      {t("app.noDimensionConfigured")}
                                    </p>
                                  );
                                }

                                return attributesToShow.map((attr) => {
                                  const availableValues =
                                    globalFilters[attr.name] ||
                                    new Set<string>();
                                  const sortedValues =
                                    Array.from(availableValues).sort();
                                  const formKey = `dim_${attr.name}`;
                                  const selectedVals =
                                    formValues[formKey] || [];

                                  const handleToggle = (val: string) => {
                                    setFormValues((prev) => {
                                      const current = prev[formKey] || [];
                                      const next = current.includes(val)
                                        ? current.filter((v: any) => v !== val)
                                        : [...current, val];
                                      return { ...prev, [formKey]: next };
                                    });
                                  };

                                  return (
                                    <CustomSelect
                                      key={attr.name}
                                      label={attr.displayName}
                                      options={sortedValues}
                                      selectedValues={selectedVals as string[]}
                                      onToggle={handleToggle}
                                      placeholder={t("app.select")}
                                    />
                                  );
                                });
                              })()
                            )}

                          </div>
                        )}

                      {activeItem.metadataFields.map((field) => (
                        <div key={field.id} className="space-y-3">
                          <div className="flex items-center justify-between">
                            <label className="text-xs font-semibold text-slate-700 flex items-center gap-2">
                              {field.label}
                              {field.required && (
                                <span className="text-red-500">*</span>
                              )}
                              <span className="text-action/50 text-xs lowercase font-mono">
                                attr:{field.id}
                              </span>
                            </label>
                            {field.description && (
                              <div className="group relative">
                                <Info
                                  size={14}
                                  className="text-slate-500 cursor-help"
                                />
                                <div className="absolute right-0 bottom-full mb-2 w-56 p-3 bg-slate-900 text-white text-xs rounded-xl opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all shadow-2xl z-50">
                                  {field.description}
                                </div>
                              </div>
                            )}
                          </div>

                          {field.type === MetadataFieldType.SELECT ? (
                            <CustomSelect
                              label={field.label}
                              options={field.options || []}
                              selectedValues={
                                (formValues[field.id]
                                  ? [formValues[field.id]]
                                  : []) as string[]
                              }
                              onToggle={(val) =>
                                setFormValues({
                                  ...formValues,
                                  [field.id]: val,
                                })
                              }
                              placeholder={field.placeholder || t("app.select")}
                              isMulti={false}
                            />
                          ) : field.type === MetadataFieldType.NUMBER ? (
                            <input
                              type="number"
                              value={formValues[field.id] || ""}
                              onChange={(e) =>
                                setFormValues({
                                  ...formValues,
                                  [field.id]: e.target.value,
                                })
                              }
                              placeholder={field.placeholder}
                              className="w-full h-10 px-3 form-field text-sm text-slate-900 font-mono"
                            />
                          ) : field.type === MetadataFieldType.DATE ? (
                            <input
                              type="date"
                              value={formValues[field.id] || ""}
                              onChange={(e) =>
                                setFormValues({
                                  ...formValues,
                                  [field.id]: e.target.value,
                                })
                              }
                              className="w-full h-10 px-3 form-field text-sm text-slate-900"
                            />
                          ) : (
                            <textarea
                              rows={3}
                              value={formValues[field.id] || ""}
                              onChange={(e) =>
                                setFormValues({
                                  ...formValues,
                                  [field.id]: e.target.value,
                                })
                              }
                              placeholder={field.placeholder}
                              className="w-full px-3 py-2 form-field text-sm text-slate-900 resize-none"
                            />
                          )}
                        </div>
                      ))}



                        <div className="p-4 bg-indigo-50 border border-indigo-100 rounded-xl flex gap-3">
                          <div className="w-6 h-6 rounded-full bg-action/10 flex items-center justify-center shrink-0">
                            <CheckCircle2 className="text-action" size={14} />
                          </div>
                          <p className="text-xs text-slate-600 leading-normal">
                            {t("app.approvalInfo")}
                          </p>
                        </div>
                      </div>
                    </div>

                    <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex items-center gap-4">
                      <p className="flex-1 text-xs text-amber-700">
                        {missingCriteria.length > 0
                          ? t("app.missingCriteria", missingCriteria.join(", "))
                          : ""}
                      </p>
                      <button
                        onClick={closeRequestPanel}
                        className="btn-secondary"
                      >
                        {t("app.cancel")}
                      </button>
                      <button
                        onClick={() => addToCart(activeItem, formValues)}
                        disabled={missingCriteria.length > 0}
                        className="btn-primary px-8 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {editingCartIndex !== null
                          ? t("app.saveChanges")
                          : t("app.confirm")}
                      </button>
                    </div>
                  </motion.aside>
                </>
              )}
            </AnimatePresence>

            {/* Cart drawer, opened from the header cart button */}
            <AnimatePresence>
              {showCart && (
                <>
                  <motion.div
                    key="cart-overlay"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    onClick={() => setShowCart(false)}
                    className="fixed inset-0 bg-slate-900/40 z-[55]"
                  />
                  <motion.aside
                    key="cart-drawer"
                    initial={{ x: "100%" }}
                    animate={{
                      x:
                        activeItem && editingCartIndex !== null
                          ? -(requestPanelWidth - 40)
                          : 0,
                    }}
                    exit={{ x: "100%" }}
                    transition={{ type: "tween", duration: 0.2 }}
                    className="fixed top-0 right-0 h-full w-full sm:w-[min(960px,100vw)] bg-white shadow-2xl z-[60] flex flex-col"
                  >
                    <div className="flex items-center justify-between gap-3 px-5 h-16 border-b border-slate-200 shrink-0">
                      <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                        <ShoppingCart size={18} />
                        {t("app.cartTitle")} ({cart.length})
                      </h2>
                      <div className="flex items-center gap-2">
                        {cart.length > 0 && (
                          <button
                            onClick={() =>
                              confirmEmpty ? emptyCart() : setConfirmEmpty(true)
                            }
                            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer transition-colors ${
                              confirmEmpty
                                ? "bg-rose-600 text-white border-rose-600 hover:bg-rose-700"
                                : "text-rose-600 border-rose-200 hover:bg-rose-50"
                            }`}
                          >
                            <Trash2 size={14} />
                            {t(confirmEmpty ? "app.emptyCartConfirm" : "app.emptyCart")}
                          </button>
                        )}
                        <button
                          onClick={() => setShowCart(false)}
                          aria-label={t("app.dismiss")}
                          className="p-2 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer"
                        >
                          <X size={18} />
                        </button>
                      </div>
                    </div>

                    <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-[300px_1fr]">
                      {/* Left column: who, and what applies to the whole request */}
                      <div className="overflow-y-auto custom-scrollbar border-b md:border-b-0 md:border-r border-slate-200 bg-slate-50/60 p-5 space-y-6">
                        <section>
                          <div className="flex items-center justify-between gap-2 mb-2">
                            <h3 className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                              <Users size={14} />
                              {t("app.cartBeneficiaries")} ({selectedIdentities.length})
                            </h3>
                            {showBeneficiaryStep && selectedIdentities.length > 0 && (
                              <button
                                onClick={() => {
                                  setShowCart(false);
                                  setView("SELECT_BENEFICIARIES");
                                }}
                                className="text-xs font-semibold text-link hover:underline cursor-pointer"
                              >
                                {t("reRequest.change")}
                              </button>
                            )}
                          </div>
                          {selectedIdentities.length === 0 ? (
                            <div className="bg-rose-50 border border-rose-200 text-rose-700 rounded-lg px-3 py-2 space-y-2">
                              <span className="flex items-center gap-2 text-xs font-semibold">
                                <XCircle size={14} className="shrink-0" />
                                {t("app.noBeneficiary")}
                              </span>
                              <button
                                onClick={() => {
                                  setShowCart(false);
                                  setView("SELECT_BENEFICIARIES");
                                }}
                                className="text-xs font-semibold underline cursor-pointer"
                              >
                                {t("app.chooseBeneficiary")}
                              </button>
                            </div>
                          ) : (
                            <ul className="space-y-1.5 max-h-56 overflow-y-auto custom-scrollbar">
                              {selectedIdentities.map((identity) => (
                                <li
                                  key={identity.id}
                                  className="flex items-center gap-2.5 bg-white border border-slate-200 rounded-lg px-2.5 py-2"
                                >
                                  <span className="w-7 h-7 rounded-full bg-action text-white text-xs font-semibold flex items-center justify-center shrink-0">
                                    {(identity.displayName || identity.name || "?")
                                      .charAt(0)
                                      .toUpperCase()}
                                  </span>
                                  <span className="min-w-0">
                                    <span className="block text-sm font-semibold text-slate-800 truncate">
                                      {identity.displayName}
                                    </span>
                                    {identity.email && (
                                      <span className="block text-[11px] text-slate-500 truncate">
                                        {identity.email}
                                      </span>
                                    )}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </section>

                        {cart.length > 0 && (
                          <section className="space-y-3">
                            <div>
                              <h3 className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                                <Clock size={14} />
                                {t("app.globalTitle")}
                              </h3>
                              <p className="text-[11px] text-slate-500 mt-0.5">
                                {t("app.globalHint")}
                              </p>
                            </div>
                            <div
                              className={`grid gap-2 ${pluginConfig.startDate ? "grid-cols-2" : "grid-cols-1"}`}
                            >
                              {pluginConfig.startDate && (
                                <label className="block text-xs font-semibold text-slate-600">
                                  {t("app.globalStartDate")}
                                  <input
                                    type="date"
                                    value={globalStartDate}
                                    min={todayIso}
                                    max={globalEndDate || undefined}
                                    onChange={(e) => setGlobalStartDate(e.target.value)}
                                    className="form-field w-full mt-1 py-1.5 px-2 text-sm font-normal text-slate-900"
                                  />
                                </label>
                              )}
                              <label className="block text-xs font-semibold text-slate-600">
                                {t("app.globalEndDate")}
                                <input
                                  type="date"
                                  value={globalEndDate}
                                  min={
                                    globalStartDate ||
                                    new Date(Date.now() + 86400000)
                                      .toISOString()
                                      .split("T")[0]
                                  }
                                  onChange={(e) => setGlobalEndDate(e.target.value)}
                                  className="form-field w-full mt-1 py-1.5 px-2 text-sm font-normal text-slate-900"
                                />
                              </label>
                            </div>
                            <label className="block text-xs font-semibold text-slate-600">
                              {t("app.globalComment")}
                              <textarea
                                rows={4}
                                value={globalComment}
                                onChange={(e) => setGlobalComment(e.target.value)}
                                className="form-field w-full mt-1 py-1.5 px-2 text-sm font-normal text-slate-900 resize-none"
                              />
                            </label>
                            {(globalStartDate || globalEndDate || globalComment.trim()) && (
                              <button
                                onClick={resetGlobals}
                                className="text-xs font-semibold text-link hover:underline cursor-pointer"
                              >
                                {t("app.globalClear")}
                              </button>
                            )}
                          </section>
                        )}
                      </div>

                      {/* Right column: the accesses */}
                      <div className="overflow-y-auto custom-scrollbar p-5 space-y-3">
                        <h3 className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                          <Shield size={14} />
                          {t("app.cartAccesses")} ({cart.length})
                        </h3>
                        {cart.length === 0 ? (
                          <div className="text-center py-16 text-slate-500">
                            <ShoppingCart
                              size={40}
                              className="mx-auto mb-4 text-slate-300"
                            />
                            <p className="text-sm mb-4">{t("app.cartEmpty")}</p>
                            <button
                              onClick={() => setShowCart(false)}
                              className="text-sm font-semibold text-action hover:underline cursor-pointer"
                            >
                              {t("app.continueShopping")}
                            </button>
                          </div>
                        ) : (
                          cart.map((request, index) => (
                            <CartItemCard
                              key={`${request.item.id}-${index}`}
                              request={effectiveLine(request)}
                              categoryLabel={categoryLabel(request.item.type)}
                              onEdit={() => openCartItem(index)}
                              onRemove={() => removeFromCart(index)}
                              issues={cartLineIssues(effectiveLine(request), t)}
                            />
                          ))
                        )}
                      </div>
                    </div>

                    {cart.length > 0 && (
                      <div className="border-t border-slate-200 px-5 py-4 flex items-center justify-between gap-4 shrink-0">
                        <p
                          className={`text-xs ${cartIncomplete ? "text-amber-700" : "text-slate-500"}`}
                        >
                          {cartIncomplete
                            ? t("app.cartIssuesBlock")
                            : `${t("app.itemsCount")} : ${cart.length} · ${selectedIdentities.length} ${t("app.cartBeneficiariesShort")}`}
                        </p>
                        <button
                          onClick={handleSubmit}
                          disabled={
                            loading ||
                            selectedIdentities.length === 0 ||
                            cartIncomplete
                          }
                          className="btn-primary shrink-0"
                        >
                          {loading && <Loader2 size={16} className="animate-spin" />}
                          {t("app.submitRequest")}
                        </button>
                      </div>
                    )}
                  </motion.aside>
                </>
              )}
            </AnimatePresence>

            {submittedModal && (
              <div className="fixed inset-0 z-[80] flex items-center justify-center p-4">
                <div
                  className="absolute inset-0 bg-slate-950/40 backdrop-blur-sm"
                  onClick={() => setSubmittedModal(null)}
                />
                <div className="hz-card relative w-[460px] max-w-full bg-white shadow-2xl overflow-hidden">
                  <div className="px-6 py-5 flex items-start gap-4">
                    <div className="w-11 h-11 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
                      <CheckCircle2 size={24} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <h3 className="text-base font-semibold text-slate-900">
                        {t("app.submittedTitle")}
                      </h3>
                      <p className="text-sm text-slate-600 mt-1">
                        {t("app.submittedIntro")}
                      </p>
                      {submittedModal.duplicates > 0 && (
                        <p className="text-xs text-blue-700 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2 mt-3">
                          {t("app.duplicateRequests", submittedModal.duplicates)}
                        </p>
                      )}
                    </div>
                    <button
                      onClick={() => setSubmittedModal(null)}
                      className="p-1.5 hover:bg-slate-100 rounded-full text-slate-400 hover:text-slate-600 cursor-pointer shrink-0"
                    >
                      <X size={18} />
                    </button>
                  </div>
                  <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-3">
                    <button
                      onClick={() => {
                        setSubmittedModal(null);
                        handleNewRequest();
                      }}
                      className="btn-secondary"
                    >
                      {t("app.submitAnotherRequest")}
                    </button>
                    <button
                      onClick={() => {
                        setSubmittedModal(null);
                        setActiveApp(null);
                        setView("TRACK_REQUESTS");
                      }}
                      className="btn-primary"
                    >
                      {t("app.trackMyRequest")}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </>
      </div>
    </LocaleContext.Provider>
  );
}
