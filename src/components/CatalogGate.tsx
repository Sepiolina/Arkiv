import React, { useCallback, useEffect, useState } from "react";
import { Usb } from "lucide-react";
import { CATALOG_LOCK_EVENT, getCatalogStatus, reopenCatalog } from "../api";
import type { CatalogStatus } from "../types";
import { LockScreen } from "./LockScreen";

/** Shown after "Prepare to unplug": nothing is open, the drive can go. */
const UnpluggedScreen: React.FC<{ path: string; onReopen: () => void }> = ({ path, onReopen }) => (
  <div className="h-screen w-screen flex items-center justify-center bg-neutral-950 text-neutral-200 p-6">
    <div className="max-w-sm text-center space-y-3">
      <div className="mx-auto w-12 h-12 rounded-xl bg-emerald-950/60 border border-emerald-800 flex items-center justify-center">
        <Usb className="w-6 h-6 text-emerald-400" />
      </div>
      <h1 className="text-base font-semibold text-neutral-100">Safe to unplug</h1>
      <p className="text-xs text-neutral-400 leading-relaxed">
        Your catalog is saved and closed. You can quit Arkiv and remove the drive, or keep working.
      </p>
      {path && <p className="text-[11px] font-mono text-neutral-500 break-all">{path}</p>}
      <button
        type="button"
        onClick={onReopen}
        className="mt-2 px-4 py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white"
      >
        Keep working
      </button>
    </div>
  </div>
);

/**
 * Keeps the app out of sight while an encrypted catalog is locked. Children
 * are mounted only once the catalog is readable, so no page ever asks the
 * backend for data it cannot have.
 */
export const CatalogGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [status, setStatus] = useState<CatalogStatus | null>(null);
  // Bumped on every unlock so the app remounts and loads fresh data.
  const [session, setSession] = useState(0);

  const refresh = useCallback(async () => {
    try {
      setStatus(await getCatalogStatus());
    } catch {
      // If the backend cannot even report status, let the app show its own errors.
      setStatus({ path: "", exists: false, encrypted: false, locked: false, plaintextLeftovers: [], error: null });
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onLock = () => void refresh();
    window.addEventListener(CATALOG_LOCK_EVENT, onLock);
    return () => window.removeEventListener(CATALOG_LOCK_EVENT, onLock);
  }, [refresh]);

  if (!status) return <div className="h-screen w-screen bg-neutral-950" />;
  if (status.closed) {
    return (
      <UnpluggedScreen
        path={status.path}
        onReopen={async () => {
          await reopenCatalog();
          setSession((n) => n + 1);
          void refresh();
        }}
      />
    );
  }
  if (status.locked) {
    return (
      <LockScreen
        path={status.path}
        onUnlocked={() => {
          setSession((n) => n + 1);
          void refresh();
        }}
      />
    );
  }
  return <React.Fragment key={session}>{children}</React.Fragment>;
};
