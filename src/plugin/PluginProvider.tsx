import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { PluginContext } from "@sailpoint/ui-plugin-sdk";
import { Loader2, ShieldAlert } from "lucide-react";
import { pluginBootstrap, ready, type PluginStatus } from "./sdk";
import type { CurrentUser } from "../types";

interface PluginState {
  status: PluginStatus;
  context: PluginContext | null;
  error: string | null;
}

interface PluginValue {
  context: PluginContext;
  user: CurrentUser;
}

const Ctx = createContext<PluginValue | null>(null);

/**
 * Resolves the App Shell handshake once and only renders the app when it is
 * ready, so no component ever calls the API before the scoped token exists.
 */
export function PluginProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<PluginState>(() => ({
    status: pluginBootstrap.status,
    context: pluginBootstrap.context,
    error: null,
  }));

  useEffect(() => {
    let cancelled = false;
    ready.then(
      (context) => {
        if (!cancelled) setState({ status: "ready", context, error: null });
      },
      (error: Error) => {
        if (!cancelled)
          setState({ status: "failed", context: null, error: error.message });
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const value = useMemo<PluginValue | null>(() => {
    if (!state.context) return null;
    const u = state.context.user;
    return {
      context: state.context,
      user: {
        id: u.id,
        name: u.displayName,
        displayName: u.displayName,
        email: u.email,
        emailAddress: u.email,
        capabilities: u.capabilities,
      },
    };
  }, [state.context]);

  if (state.status === "failed") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F5F7FA] p-6">
        <div className="max-w-md bg-white border border-slate-200 rounded-lg p-8 text-center shadow-sm">
          <ShieldAlert className="mx-auto mb-4 text-amber-500" size={36} />
          <p className="text-sm text-slate-700">{state.error}</p>
        </div>
      </div>
    );
  }

  if (state.status !== "ready" || !value) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F5F7FA]">
        <Loader2 className="animate-spin text-[#0033a1]" size={36} />
      </div>
    );
  }

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function usePlugin(): PluginValue {
  const value = useContext(Ctx);
  if (!value) throw new Error("usePlugin must be used inside <PluginProvider>");
  return value;
}
