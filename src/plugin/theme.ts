import type { ColorScheme, PluginBrand } from "@sailpoint/ui-plugin-sdk";
import { ready, sdk } from "./sdk";

/**
 * Tenant branding and color scheme -> theme CSS variables (see index.css).
 *
 * App Shell sends the tenant brand to every user in the handshake
 * (`PluginContext.brand`), so no admin-only Branding API call is needed, and
 * tells the plugin which color scheme is active (`sdk.theme`, changes through
 * `sdk.events.onThemeChange`). In dark mode the tenant's dark colors are used
 * (`darkActionButtonColor`, `darkActiveLinkColor`, `darkNavigationColor`) and,
 * when a tenant did not set one, the SailPoint design system dark defaults.
 *
 * The values are untrusted: only hex colors are applied, anything else keeps the
 * ISC defaults declared in the theme. Shades (hover, tints) are derived in CSS
 * from these base colors, and the dark palette is the `.spds-dark` block of
 * index.css (same class as the SailPoint design system).
 */
const HEX_COLOR = /^#?(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** Dark defaults of the SailPoint design system (`SPDS_BRANDING_DEFAULTS`). */
const DARK_DEFAULTS = {
  action: "#00aaff",
  link: "#66cfff",
  nav: "#66cfff",
};

const DARK_CLASS = "spds-dark";

function toHexColor(value: string | undefined): string | null {
  const v = value?.trim();
  if (!v || !HEX_COLOR.test(v)) return null;
  return v.startsWith("#") ? v : `#${v}`;
}

let currentBrand: PluginBrand | undefined;
let currentScheme: ColorScheme = "light";

function render(): void {
  const root = document.documentElement;
  const dark = currentScheme === "dark";
  root.classList.toggle(DARK_CLASS, dark);
  root.style.colorScheme = currentScheme;

  const apply = (
    variable: string,
    value: string | undefined,
    darkValue: string | undefined,
    darkDefault: string,
  ) => {
    const color = dark
      ? (toHexColor(darkValue) ?? darkDefault)
      : toHexColor(value);
    if (color) root.style.setProperty(variable, color);
    else root.style.removeProperty(variable);
  };
  const brand = currentBrand;
  apply(
    "--color-action",
    brand?.actionButtonColor,
    brand?.darkActionButtonColor,
    DARK_DEFAULTS.action,
  );
  apply(
    "--color-link",
    brand?.activeLinkColor,
    brand?.darkActiveLinkColor,
    DARK_DEFAULTS.link,
  );
  apply(
    "--color-nav",
    brand?.navigationColor,
    brand?.darkNavigationColor,
    DARK_DEFAULTS.nav,
  );
}

function osScheme(): ColorScheme {
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function setScheme(scheme: ColorScheme | undefined): void {
  currentScheme = scheme ?? osScheme();
  render();
}

export function applyTenantBrand(brand: PluginBrand | undefined): void {
  currentBrand = brand;
  render();
}

// First paint: the scheme the SDK already knows (parent / OS preference), then
// the one App Shell sends in the handshake, then its later changes.
setScheme(sdk?.theme.getColorScheme());
sdk?.events.onThemeChange(({ colorScheme }) => setScheme(colorScheme));
ready
  .then((context) => {
    currentBrand = context.brand;
    setScheme(sdk?.theme.getColorScheme());
  })
  .catch(() => undefined);
