# Identity Request Pro — SailPoint ISC UI plugin

Guided access request portal running **inside** SailPoint Identity Security Cloud as a UI plugin (slot `full-page`).

- 3-step flow: beneficiaries → catalog (roles, access profiles, entitlements) → contextual forms.
- Request tracking with approval stages.
- EN/FR interface (browser language).

There is **no backend**: the plugin runs in a sandboxed iframe, gets a short-lived token from the ISC host through `@sailpoint/ui-plugin-sdk`, and calls the ISC REST API with the **logged-in user's** rights, restricted to `apiScopes` in `sp-ui-plugin.json`.

## Behaviour by user level

| Feature | ORG_ADMIN / role admin | Regular user |
|---|---|---|
| Catalog (roles, access profiles, entitlements) | yes | yes (what the user may request) |
| Role/dimension details, risk and metadata badges | yes | reduced (entitlements keep their metadata) |
| Team view | Search API | client-side scan of public identities (bounded) |
| Pending-approval details | all | only approvals the user owns |
| Beneficiary attributes shown | from public-identity config | inferred from a public identity |

## Prerequisites

- Node.js 18+
- `sail` CLI >= 2.7 configured for the tenant (`sail set ...`), UI plugins feature enabled on the tenant.

## Development

```bash
npm install

# 1. Register the plugin (once per tenant)
sail ui-plugins create --private
#    -> copy the returned devDocumentHeaders (JSON) into .plugin-dev-headers.json (git-ignored)

# 2. Start the dev server (https://localhost:4200, self-signed cert: accept it once in the browser)
npm run dev

# 3. Link the plugin to the dev server
sail ui-plugins link
#    -> open the printed URL ending with ?spPluginDev=<alias>
```

Outside ISC the app only shows an "open from ISC" message (no host to handshake with).

## Deploy

```bash
npm run plugin:validate   # manifest check (offline)
npm run plugin:deploy     # build + sail ui-plugins upload
sail ui-plugins enable    # if not already enabled
```

Then add a custom navbar item pointing to `/ui/plugin/<pluginInstanceId>` (Admin > Global > Tenant Settings / Custom navbar, as documented for UI plugins).

## Manifest notes (`sp-ui-plugin.json`)

- `apiScopes` is `sp:scopes:all` (same as the live instance): the token carries the user's own rights. Narrowing it needs a scope per endpoint (`sail scopes analyze` is not available in `sail` 2.7), including undocumented ones such as `/beta/interactive-processes`.
- `plugin:deploy` only uploads the assets. Manifest changes (CSP, scopes, slots) need `npm run plugin:push-manifest`.
- `contentSecurityPolicies`, `permissionPolicy`, `iframeAllow`, `iframeSandbox` are intentionally empty (deny by default). If the browser console shows CSP style violations, add `"style-src": ["'unsafe-inline'"]`.
- No external fonts/images: fonts are bundled with `@fontsource` (latin subset).
- UMS only accepts `script-src 'wasm-unsafe-eval'` and `style-src 'unsafe-inline'` in `contentSecurityPolicies`: `img-src` stays `'self'`. Application icons are therefore downloaded (`connect-src` allows the API host) and drawn on a `<canvas>`, never used as an `<img>` source.

## Runtime settings (`public/plugin-config.json`)

The manifest cannot carry custom settings (ISC only keeps its own fields), so the behaviour is configured in `public/plugin-config.json`, bundled with the plugin and read at startup. Edit it, then `npm run plugin:deploy`.

| Key | Values | Effect |
|---|---|---|
| `startDate` | `true` / `false` (default `false`) | Offer the start date (some tenants answer HTTP 400) |
| `requestForAnyone` | `"tenant"` (default) / `"admins"` | `"admins"`: only ORG_ADMIN get the "All users" scope; others keep their team / themselves |
| `identityResultLimit` | integer 10–1000 (default `250`) | Max identities returned by one search on the beneficiary page (ISC uses 100) |
| `accessResultLimit` | multiple of 100, 100–1000 (default `1000`) | Max results per access type (roles, access profiles, entitlements) of one catalog search |
| `features.teamTracking` | boolean | "Team follow-up" tile and page |
| `features.reminder` | boolean | "Remind the approver" button |
| `features.reRequest` | boolean | "Request again" button |

These are interface settings, not security: the real rights remain those of the logged-in user.

## Scripts

| Script | Purpose |
|---|---|
| `npm run dev` | Vite dev server on `https://localhost:4200` with the plugin dev headers |
| `npm run build` | Production bundle in `dist/` (relative asset paths) |
| `npm run lint` | `tsc --noEmit` |
| `npm run plugin:validate` | `sail ui-plugins validate-manifest` |
| `npm run plugin:deploy` | Build and upload the bundle |
