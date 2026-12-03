/**
 * Tiny per-browser preference store ("do not show this message again").
 *
 * The plugin runs in a sandboxed iframe: depending on the sandbox flags granted
 * by the host, `localStorage` can be unreachable (SecurityError). Every access is
 * therefore guarded and an in-memory copy is used as a fallback, so the
 * preference then only holds until the page is reloaded.
 *
 * The first use logs in the browser console whether `localStorage` works:
 * "[identity-request-pro] localStorage: available" or "... blocked (...)".
 */

const PREFIX = "identity-request-pro:";
const memory = new Map<string, string>();
let probed: Storage | null | undefined;

const storage = (): Storage | null => {
  if (probed !== undefined) return probed;
  try {
    const s = window.localStorage;
    const probe = `${PREFIX}probe`;
    s.setItem(probe, "1");
    s.removeItem(probe);
    probed = s;
    console.info("[identity-request-pro] localStorage: available");
  } catch (e) {
    probed = null;
    console.info(
      `[identity-request-pro] localStorage: blocked (${(e as Error)?.name || "error"}), preferences kept in memory only`,
    );
  }
  return probed;
};

export const getPreference = (key: string): string | null => {
  const k = PREFIX + key;
  try {
    const value = storage()?.getItem(k);
    if (value !== null && value !== undefined) return value;
  } catch {
    /* fall through to memory */
  }
  return memory.get(k) ?? null;
};

export const setPreference = (key: string, value: string): void => {
  const k = PREFIX + key;
  memory.set(k, value);
  try {
    storage()?.setItem(k, value);
  } catch {
    /* kept in memory only */
  }
};
