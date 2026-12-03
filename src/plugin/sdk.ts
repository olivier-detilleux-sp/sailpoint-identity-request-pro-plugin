import {
  createSDK,
  type PluginContext,
  type SailPointPluginSDK,
} from "@sailpoint/ui-plugin-sdk";

/**
 * SailPoint UI plugin SDK singleton.
 *
 * Invariants (see SAILPOINT_PLUGIN_GUIDE.md):
 *  - ONE SDK instance per page: the App Shell completes a single handshake per
 *    iframe mount, a second instance would never initialise.
 *  - the handshake promise (`ready`) is shared and awaited before any API call.
 *  - the bootstrap is cached on `globalThis` so HMR does not create a second SDK.
 */
export type PluginStatus = "pending" | "ready" | "failed";

interface PluginBootstrap {
  sdk: SailPointPluginSDK | null;
  status: PluginStatus;
  context: PluginContext | null;
  ready: Promise<PluginContext>;
}

const SINGLETON_KEY = Symbol.for(
  "identity-request-pro#ui-plugin-sdk-singleton",
);

const OUTSIDE_HOST_MESSAGE =
  "Open this plugin from SailPoint Identity Security Cloud (in dev: ?spPluginDev=<alias>).";

function createBootstrap(): PluginBootstrap {
  let sdk: SailPointPluginSDK | null = null;
  let handshake: Promise<PluginContext>;

  try {
    // The app ships its own SailPoint palette (Tailwind), so the SPDS theme
    // injection and the host color-scheme sync are intentionally disabled.
    sdk = createSDK({ useSpds: false, syncColorScheme: false });
    handshake = sdk.getContext();
  } catch {
    handshake = Promise.reject(new Error(OUTSIDE_HOST_MESSAGE));
    // Avoid an "unhandled rejection" log; consumers still observe the rejection.
    handshake.catch(() => undefined);
    return { sdk: null, status: "failed", context: null, ready: handshake };
  }

  const bootstrap: PluginBootstrap = {
    sdk,
    status: "pending",
    context: null,
    ready: handshake.then(
      (context) => {
        bootstrap.status = "ready";
        bootstrap.context = context;
        return context;
      },
      () => {
        bootstrap.status = "failed";
        throw new Error(OUTSIDE_HOST_MESSAGE);
      },
    ),
  };
  bootstrap.ready.catch(() => undefined);
  return bootstrap;
}

function getBootstrap(): PluginBootstrap {
  const globalRef = globalThis as typeof globalThis & {
    [key: symbol]: PluginBootstrap | undefined;
  };
  const existing = globalRef[SINGLETON_KEY];
  if (existing) return existing;
  const bootstrap = createBootstrap();
  globalRef[SINGLETON_KEY] = bootstrap;
  return bootstrap;
}

export const pluginBootstrap = getBootstrap();
export const sdk = pluginBootstrap.sdk;
export const ready = pluginBootstrap.ready;

/** Capabilities of the current user, once the handshake is done (else all false). */
export function getCapabilities() {
  return pluginBootstrap.context?.user.capabilities ?? null;
}

/**
 * True when the user holds a level that is allowed to call the admin-only
 * endpoints used for enrichment (search index, role/dimension detail, ...).
 */
export function isPrivilegedUser(): boolean {
  const c = getCapabilities();
  return !!c && (c.isOrgAdmin || c.isRoleAdmin || c.isRoleSubadmin);
}

export function isOrgAdmin(): boolean {
  return !!getCapabilities()?.isOrgAdmin;
}
