import React, { useCallback, useEffect, useState } from "react";
import { CATALOG_LOCK_EVENT, getCatalogStatus } from "../api";
import type { CatalogStatus } from "../types";
import { LockScreen } from "./LockScreen";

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
