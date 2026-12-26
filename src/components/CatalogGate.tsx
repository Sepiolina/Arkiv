import React, { useCallback, useEffect, useRef, useState } from "react";
import { HardDrive, Loader2, Usb } from "lucide-react";
import { CATALOG_LOCK_EVENT, getCatalogStatus, lockAllSecurity, reopenCatalog } from "../api";
import { getCatalogAutoLockMinutes, getCatalogLockOnHide } from "../security";
import type { CatalogStatus } from "../types";
import { LockScreen } from "./LockScreen";

/** Shown after "Prepare to unplug": nothing is open, the drive can go. */
const UnpluggedScreen: React.FC<{ path: string; onReopen: () => void }> = ({ path, onReopen }) => (
  <div className="flex-1 min-h-full w-full flex items-center justify-center bg-neutral-950 bg-[radial-gradient(ellipse_at_top,rgba(16,185,129,0.08),transparent_60%)] text-neutral-200 p-6">
    <div className="max-w-sm w-full text-center space-y-3 rounded-2xl bg-neutral-900/75 border border-neutral-800/90 p-7 shadow-2xl">
      <div className="mx-auto w-12 h-12 rounded-xl bg-emerald-950/60 border border-emerald-800 flex items-center justify-center">
        <Usb className="w-6 h-6 text-emerald-400" />
      </div>
      <h1 className="text-base font-semibold text-neutral-100">Safe to unplug</h1>
      <p className="text-xs text-neutral-400 leading-relaxed">
        Your catalog is saved and closed. You can quit Arkiv and remove the drive, or keep working.
      </p>
      {path && <p className="tabular-nums text-[12px] text-neutral-500 break-all">{path}</p>}
      <button
        type="button"
        onClick={onReopen}
        className="mt-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white transition-colors cursor-pointer"
      >
        Keep working
      </button>
    </div>
  </div>
);

/**
 * Keeps the app out of sight while an encrypted catalog is locked. Children
 * are mounted only once the catalog is readable, so no page ever asks the
 * backend for data it cannot have. Also enforces idle auto-lock and optional
 * lock-on-hide for encrypted catalogs.
 */
export const CatalogGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [status, setStatus] = useState<CatalogStatus | null>(null);
  const [showSplash, setShowSplash] = useState(false);
  // Bumped on every unlock so the app remounts and loads fresh data.
  const [session, setSession] = useState(0);
  const lastActivity = useRef(Date.now());

  useEffect(() => {
    if (status) return;
    const t = setTimeout(() => setShowSplash(true), 300);
    return () => clearTimeout(t);
  }, [status]);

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

  // Idle auto-lock & lock-on-window-hidden when an encrypted catalog is unlocked.
  const canAutoLock = !!status?.encrypted && !status.locked && !status.closed && !status.browserPreview;
  useEffect(() => {
    if (!canAutoLock) return;
    lastActivity.current = Date.now();
    const bump = () => {
      lastActivity.current = Date.now();
    };
    const events = ["mousemove", "mousedown", "keydown", "wheel", "touchstart"];
    events.forEach((ev) => window.addEventListener(ev, bump, { passive: true }));

    const timer = window.setInterval(() => {
      const min = getCatalogAutoLockMinutes();
      if (min > 0 && Date.now() - lastActivity.current > min * 60_000) {
        lastActivity.current = Date.now();
        void lockAllSecurity();
      }
    }, 20_000);

    const onVis = () => {
      if (document.hidden && getCatalogLockOnHide()) {
        void lockAllSecurity();
      }
    };
    document.addEventListener("visibilitychange", onVis);

    return () => {
      events.forEach((ev) => window.removeEventListener(ev, bump));
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [canAutoLock]);

  if (!status) {
    return (
      <div className="flex-1 min-h-full w-full flex flex-col items-center justify-center gap-3 bg-neutral-950 text-neutral-400">
        {showSplash && (
          <>
            <div className="w-11 h-11 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
              <HardDrive className="w-5 h-5" />
            </div>
            <div className="flex items-center gap-2 text-xs">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" />
              <span>Opening catalog…</span>
            </div>
          </>
        )}
      </div>
    );
  }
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
        totpRequired={!!status.totpEnabled}
        lockoutSecs={status.lockoutRemainingSecs || 0}
        onUnlocked={() => {
          setSession((n) => n + 1);
          void refresh();
        }}
      />
    );
  }
  return <React.Fragment key={session}>{children}</React.Fragment>;
};
