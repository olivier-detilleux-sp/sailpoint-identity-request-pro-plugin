/**
 * Runtime settings of the plugin.
 *
 * The UI plugin manifest (`sp-ui-plugin.json`) is a closed contract: ISC only
 * keeps the fields it knows (scopes, CSP, slots...), so it cannot carry custom
 * settings. They live in `public/plugin-config.json`, which is bundled with the
 * plugin and read once at startup: change the file, then `npm run plugin:deploy`
 * (no code change). Missing or invalid values fall back to the defaults.
 *
 * These are interface settings, not a security boundary: the real rights are
 * always those of the logged-in user.
 */
export interface PluginConfig {
  /** Offer the start ("sunrise") date. Some tenants reject it (HTTP 400). */
  startDate: boolean;
  /**
   * Who may pick any user as beneficiary ("All users"):
   *  - "tenant": whoever the tenant access-request settings allow;
   *  - "admins": only ORG_ADMIN (others keep their team / themselves).
   */
  requestForAnyone: "tenant" | "admins";
  /**
   * Maximum number of identities returned by one search of the beneficiary
   * page (10 to 1000; ISC itself uses 100). Narrow it with the search bar.
   */
  identityResultLimit: number;
  /**
   * Maximum number of results per access type (roles, access profiles,
   * entitlements) of one search of the catalog: a multiple of 100, 100 to 10000.
   */
  accessResultLimit: number;
  /**
   * Launcher ID of the interactive workflow that looks up ITSM ticket numbers
   * from `accountactivities`. When empty, falls back to direct `POST /v3/search`.
   */
  ticketLookupLauncherId: string;
  features: {
    /** "Team follow-up" dashboard tile and page. */
    teamTracking: boolean;
    /** "Remind the approver" button on pending requests. */
    reminder: boolean;
    /** "Request again" button on finished requests. */
    reRequest: boolean;
  };
}

export const DEFAULT_PLUGIN_CONFIG: PluginConfig = {
  startDate: false,
  requestForAnyone: "tenant",
  identityResultLimit: 250,
  accessResultLimit: 1000,
  ticketLookupLauncherId: "",
  features: { teamTracking: true, reminder: true, reRequest: true },
};

/** Live settings (replaced in place once the file is loaded). */
export const pluginConfig: PluginConfig = {
  ...DEFAULT_PLUGIN_CONFIG,
  features: { ...DEFAULT_PLUGIN_CONFIG.features },
};

const bool = (v: unknown, fallback: boolean) =>
  typeof v === "boolean" ? v : fallback;

const intInRange = (v: unknown, min: number, max: number, fallback: number) => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n)
    ? Math.min(max, Math.max(min, Math.round(n)))
    : fallback;
};

export async function loadPluginConfig(): Promise<void> {
  try {
    const res = await fetch(new URL("plugin-config.json", document.baseURI), {
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = await res.json();
    const d = DEFAULT_PLUGIN_CONFIG;
    pluginConfig.startDate = bool(raw?.startDate, d.startDate);
    pluginConfig.requestForAnyone =
      raw?.requestForAnyone === "admins" ? "admins" : d.requestForAnyone;
    pluginConfig.identityResultLimit = intInRange(
      raw?.identityResultLimit,
      10,
      1000,
      d.identityResultLimit,
    );
    // Catalog pages hold 100 objects: round to whole pages.
    pluginConfig.accessResultLimit =
      Math.round(
        intInRange(raw?.accessResultLimit, 100, 10000, d.accessResultLimit) / 100,
      ) * 100;
    pluginConfig.ticketLookupLauncherId =
      typeof raw?.ticketLookupLauncherId === "string"
        ? raw.ticketLookupLauncherId.trim()
        : d.ticketLookupLauncherId;
    pluginConfig.features = {
      teamTracking: bool(raw?.features?.teamTracking, d.features.teamTracking),
      reminder: bool(raw?.features?.reminder, d.features.reminder),
      reRequest: bool(raw?.features?.reRequest, d.features.reRequest),
    };
  } catch (e) {
    console.warn("plugin-config.json not loaded, using the defaults", e);
  }
}
