import React, { useEffect, useRef } from "react";
import { lockAllVaults } from "./api";

/** Fired after the vaults were locked from elsewhere (auto-lock, unplug). */
export const VAULTS_LOCKED = "arkiv-vaults-locked";
export const AUTOLOCK_KEY = "arkiv_vault_autolock_min";
export const DEFAULT_AUTOLOCK_MIN = 10;

export const getAutoLockMinutes = (): number => {
  try {
    const v = localStorage.getItem(AUTOLOCK_KEY);
    if (v === null) return DEFAULT_AUTOLOCK_MIN;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : DEFAULT_AUTOLOCK_MIN;
  } catch {
    return DEFAULT_AUTOLOCK_MIN;
  }
};

export const setAutoLockMinutes = (n: number) => {
  try {
    localStorage.setItem(AUTOLOCK_KEY, String(n));
  } catch {
    /* ignore */
  }
};

/**
 * Locks every secure folder after a stretch without keyboard or mouse
 * activity. Mounted once for the whole app.
 */
export const VaultAutoLock: React.FC = () => {
  const last = useRef(Date.now());
  useEffect(() => {
    const bump = () => (last.current = Date.now());
    const events = ["mousemove", "mousedown", "keydown", "wheel", "touchstart"];
    events.forEach((e) => window.addEventListener(e, bump, { passive: true }));
    const t = window.setInterval(() => {
      const min = getAutoLockMinutes();
      if (min > 0 && Date.now() - last.current > min * 60_000) {
        last.current = Date.now();
        void lockAllVaults().then(() => window.dispatchEvent(new Event(VAULTS_LOCKED)));
      }
    }, 20_000);
    return () => {
      events.forEach((e) => window.removeEventListener(e, bump));
      window.clearInterval(t);
    };
  }, []);
  return null;
};
