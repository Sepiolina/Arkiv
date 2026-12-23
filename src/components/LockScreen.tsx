import React, { useEffect, useRef, useState } from "react";
import { AlertTriangle, Eye, EyeOff, KeyRound, Loader2, Lock, Smartphone } from "lucide-react";
import { errorMessage, unlockCatalog } from "../api";

interface LockScreenProps {
  /** Where the catalog lives (shown so the user knows what is being unlocked). */
  path?: string;
  /** True when offline TOTP 2-step verification is active on this catalog. */
  totpRequired?: boolean;
  /** Initial rate-limit cooldown in seconds (0 when allowed). */
  lockoutSecs?: number;
  onUnlocked: () => void;
}

/** Shown instead of the app while an encrypted catalog is locked. */
export const LockScreen: React.FC<LockScreenProps> = ({
  path,
  totpRequired = false,
  lockoutSecs = 0,
  onUnlocked,
}) => {
  const [passphrase, setPassphrase] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [show, setShow] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [busy, setBusy] = useState(false);
  const [cooldown, setCooldown] = useState(lockoutSecs);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
  }, []);

  useEffect(() => {
    if (lockoutSecs > cooldown) setCooldown(lockoutSecs);
  }, [lockoutSecs, cooldown]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = window.setInterval(() => {
      setCooldown((c) => (c <= 1 ? 0 : c - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [cooldown > 0]);

  const cleanCode = totpCode.trim();
  const canSubmit = !busy && cooldown === 0 && !!passphrase && (!totpRequired || cleanCode.length > 0);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      if (totpRequired) {
        await unlockCatalog(passphrase, cleanCode);
      } else {
        await unlockCatalog(passphrase);
      }
      setPassphrase("");
      setTotpCode("");
      onUnlocked();
    } catch (err) {
      const msg = errorMessage(err);
      setError(msg);
      const waitMatch = /try again in (\d+)\s*s/i.exec(msg);
      if (waitMatch) setCooldown(Number(waitMatch[1]));
      setPassphrase("");
      setTotpCode("");
      input.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex-1 min-h-full w-full flex items-center justify-center bg-neutral-950 bg-[radial-gradient(ellipse_at_top,rgba(16,185,129,0.08),transparent_60%)] text-neutral-200 p-4">
      <form
        onSubmit={submit}
        className="w-full max-w-sm bg-neutral-900/75 border border-neutral-800/90 rounded-2xl p-6 space-y-4 shadow-2xl"
      >
        <div className="flex flex-col items-center text-center gap-2">
          <div className="w-12 h-12 rounded-xl bg-neutral-900 border border-neutral-800 flex items-center justify-center text-emerald-400">
            <Lock className="w-6 h-6" />
          </div>
          <h1 className="text-sm font-semibold uppercase tracking-wider">Catalog locked</h1>
          <p className="text-xs text-neutral-400">
            {totpRequired
              ? "Enter your passphrase and 6-digit authenticator code to open your Arkiv catalog."
              : "Enter your passphrase to open your Arkiv catalog."}
          </p>
        </div>

        <div className="space-y-3">
          <div className="relative">
            <input
              ref={input}
              type={show ? "text" : "password"}
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              onKeyUp={(e) => setCapsLock(e.getModifierState("CapsLock"))}
              placeholder="Passphrase"
              aria-label="Passphrase"
              autoComplete="current-password"
              className="w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 pr-10 text-sm outline-none focus:border-emerald-500/60"
            />
            <button
              type="button"
              onClick={() => setShow((v) => !v)}
              aria-label={show ? "Hide passphrase" : "Show passphrase"}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-neutral-500 hover:text-neutral-300"
            >
              {show ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>

          {capsLock && (
            <p className="flex items-center gap-1.5 text-[11px] text-amber-400">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" /> Caps Lock is on
            </p>
          )}

          {totpRequired && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <label
                  htmlFor="lock-totp-code"
                  className="text-neutral-400 flex items-center gap-1"
                >
                  {useRecovery ? (
                    <>
                      <KeyRound className="w-3 h-3 text-amber-400" /> Recovery code
                    </>
                  ) : (
                    <>
                      <Smartphone className="w-3 h-3 text-emerald-400" /> Authenticator code
                    </>
                  )}
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setUseRecovery((v) => !v);
                    setTotpCode("");
                  }}
                  className="text-emerald-400 hover:text-emerald-300"
                >
                  {useRecovery ? "Use 6-digit code" : "Use recovery code"}
                </button>
              </div>
              <input
                id="lock-totp-code"
                type="text"
                inputMode={useRecovery ? "text" : "numeric"}
                autoComplete="one-time-code"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                placeholder={useRecovery ? "XXXX-XXXX" : "000 000"}
                aria-label={useRecovery ? "Recovery code" : "Authenticator code"}
                className={`w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm font-mono outline-none focus:border-emerald-500/60 ${
                  useRecovery ? "uppercase tracking-widest text-center" : "tracking-[0.25em] text-center"
                }`}
              />
            </div>
          )}
        </div>

        {cooldown > 0 && (
          <p role="status" className="text-xs text-amber-400 text-center">
            Too many failed attempts. Wait {cooldown}s before trying again.
          </p>
        )}

        {error && (
          <p role="alert" className="text-xs text-red-400">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={!canSubmit}
          className="w-full flex items-center justify-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:hover:bg-emerald-600 px-3 py-2 text-sm font-medium text-white transition-colors"
        >
          {busy && <Loader2 className="w-4 h-4 animate-spin" />}
          {busy ? "Unlocking…" : cooldown > 0 ? `Wait ${cooldown}s` : "Unlock"}
        </button>

        {path && <p className="text-[10px] text-neutral-600 text-center break-all">{path}</p>}
      </form>
    </div>
  );
};
