import React, { useCallback, useEffect, useState } from "react";
import {
  Check,
  Clock,
  Copy,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  Smartphone,
  Sparkles,
} from "lucide-react";
import {
  beginCatalogTotp,
  disableCatalogTotp,
  enableCatalogTotp,
  errorMessage,
  getCatalogStatus,
  lockCatalog,
  regenerateCatalogRecoveryCodes,
  setCatalogPassphrase,
} from "../api";
import {
  copySensitive,
  estimatePasswordBits,
  generatePassphrase,
  getCatalogAutoLockMinutes,
  getCatalogLockOnHide,
  passwordStrength,
  setCatalogAutoLockMinutes,
  setCatalogLockOnHide,
} from "../security";
import type { CatalogStatus } from "../types";
import { TotpSetupModal } from "./TotpSetupModal";

export const MIN_PASSPHRASE = 8;

type Mode = "idle" | "enable" | "change" | "remove" | "disableTotp" | "regenRecovery";

const field =
  "w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm outline-none focus:border-emerald-500/60";

/** Settings card: catalog encryption, offline TOTP 2FA, recovery codes, and auto-lock. */
export const CatalogSecurityPanel: React.FC = () => {
  const [status, setStatus] = useState<CatalogStatus | null>(null);
  const [mode, setMode] = useState<Mode>("idle");
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; type: "ok" | "error" } | null>(null);
  const [setupTotpOpen, setSetupTotpOpen] = useState(false);
  const [freshRecoveryCodes, setFreshRecoveryCodes] = useState<string[] | null>(null);
  const [copiedRecovery, setCopiedRecovery] = useState(false);
  const [autoLockMin, setAutoLockMin] = useState<number>(() => getCatalogAutoLockMinutes());
  const [lockOnHide, setLockOnHide] = useState<boolean>(() => getCatalogLockOnHide());

  const refresh = useCallback(async () => {
    setStatus(await getCatalogStatus());
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const reset = () => {
    setMode("idle");
    setCurrent("");
    setNext("");
    setConfirm("");
    setTotpCode("");
    setUnderstood(false);
  };

  if (!status) return null;

  if (status.browserPreview) {
    return (
      <section className="bg-neutral-900 border border-neutral-800 rounded-xl px-5 py-4 text-[13px] leading-relaxed text-neutral-400">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold text-neutral-100 mb-1">
          <ShieldOff className="w-4 h-4 text-neutral-400" /> Catalog encryption
        </h2>
        Encryption at rest and offline 2-step verification (TOTP) are available in the desktop app. The browser preview
        keeps its demo data in your browser's local storage.
      </section>
    );
  }

  const needsNext = mode === "enable" || mode === "change";
  const needsCurrent =
    mode === "change" || mode === "remove" || mode === "disableTotp" || mode === "regenRecovery";
  const needsTotpCode = mode === "disableTotp" || mode === "regenRecovery";
  const tooShort = needsNext && next.length < MIN_PASSPHRASE;
  const mismatch = needsNext && next !== confirm;
  const canSubmit =
    !busy &&
    mode !== "idle" &&
    !(needsNext && (tooShort || mismatch)) &&
    !(needsCurrent && !current) &&
    !(needsTotpCode && !totpCode.trim()) &&
    !(mode === "enable" && !understood);

  const strength = passwordStrength(estimatePasswordBits(next));

  const handleGeneratePassphrase = async () => {
    const generated = generatePassphrase(5);
    setNext(generated);
    setConfirm(generated);
    const copied = await copySensitive(generated, 30_000);
    setMessage({
      type: "ok",
      text: copied
        ? "Strong passphrase generated and copied to clipboard (clears in 30s). Save it in a password manager or write it down."
        : "Strong passphrase generated. Save it somewhere safe before enabling encryption.",
    });
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setMessage(null);
    setFreshRecoveryCodes(null);
    try {
      if (mode === "disableTotp") {
        await disableCatalogTotp(current, totpCode.trim());
        setMessage({ type: "ok", text: "Offline 2-step verification (TOTP) disabled." });
      } else if (mode === "regenRecovery") {
        const res = await regenerateCatalogRecoveryCodes(current, totpCode.trim());
        setFreshRecoveryCodes(res.recoveryCodes);
        setMessage({
          type: "ok",
          text: "Generated 8 new recovery codes. Previous recovery codes are no longer valid.",
        });
      } else {
        await setCatalogPassphrase(needsCurrent ? current : null, needsNext ? next : null);
        setMessage({
          type: "ok",
          text:
            mode === "enable"
              ? "Encryption is on. Your catalog is now unreadable without the passphrase."
              : mode === "change"
                ? "Passphrase changed."
                : "Encryption removed. The catalog is stored unencrypted again.",
        });
      }
      reset();
      await refresh();
    } catch (err) {
      setMessage({ type: "error", text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  const lockNow = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await lockCatalog(); // the gate takes over the screen
    } catch (err) {
      setMessage({ type: "error", text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      id="section-catalog-encryption"
      className="bg-neutral-900 border border-neutral-800 rounded-xl px-5 py-4 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-800/80 pb-3">
        <div className="flex items-center gap-2">
          {status.encrypted ? (
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
          ) : (
            <ShieldOff className="w-4 h-4 text-amber-400" />
          )}
          <div>
            <h2 className="text-[15px] font-semibold text-neutral-100">Catalog encryption</h2>
            <p className="text-[13px] leading-relaxed text-neutral-400">
              {status.encrypted
                ? "Encrypted at rest (AES-256). File names, paths, tags and hashes are unreadable without the passphrase."
                : "Your catalog is stored unencrypted. Anyone with access to the data folder can read your file list."}
            </p>
          </div>
        </div>
        {mode === "idle" && (
          <div className="flex flex-wrap gap-2">
            {!status.encrypted && (
              <button
                onClick={() => setMode("enable")}
                className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[13px] font-medium"
              >
                Enable encryption
              </button>
            )}
            {status.encrypted && (
              <>
                <button
                  onClick={lockNow}
                  disabled={busy}
                  className="px-3.5 py-2 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-[13px] font-medium flex items-center gap-1.5"
                >
                  <Lock className="w-3.5 h-3.5" /> Lock now
                </button>
                <button
                  onClick={() => setMode("change")}
                  className="px-3.5 py-2 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-[13px] font-medium flex items-center gap-1.5"
                >
                  <KeyRound className="w-3.5 h-3.5" /> Change passphrase
                </button>
                <button
                  onClick={() => setMode("remove")}
                  className="px-3.5 py-2 rounded-lg bg-neutral-900 border border-neutral-800 hover:border-red-500/50 text-red-300 text-[13px] font-medium"
                >
                  Remove encryption
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* Offline 2-step verification (TOTP) + Auto-lock controls when encrypted */}
      {status.encrypted && mode === "idle" && (
        <div className="grid md:grid-cols-2 gap-3">
          <div className="p-4 rounded-lg bg-neutral-950 border border-neutral-800 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Smartphone
                  className={`w-4 h-4 shrink-0 ${status.totpEnabled ? "text-emerald-400" : "text-neutral-500"}`}
                />
                <div className="min-w-0">
                  <div className="text-sm font-medium text-neutral-100">2-step verification (offline TOTP)</div>
                  <div className="text-[13px] leading-relaxed text-neutral-400">
                    {status.totpEnabled
                      ? `Active · ${status.recoveryCodesRemaining ?? 0} recovery code${status.recoveryCodesRemaining === 1 ? "" : "s"} left`
                      : "Require a 6-digit authenticator code alongside your passphrase."}
                  </div>
                </div>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {!status.totpEnabled ? (
                <button
                  type="button"
                  onClick={() => setSetupTotpOpen(true)}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[13px] font-medium"
                >
                  Set up offline 2FA
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setMessage(null);
                      setMode("regenRecovery");
                    }}
                    className="px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-[13px] font-medium inline-flex items-center gap-1"
                  >
                    <RefreshCw className="w-3 h-3" /> New recovery codes
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMessage(null);
                      setMode("disableTotp");
                    }}
                    className="px-3 py-1.5 rounded-lg bg-neutral-900 border border-neutral-800 hover:border-red-500/50 text-red-300 text-[13px] font-medium"
                  >
                    Disable 2FA
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="p-4 rounded-lg bg-neutral-950 border border-neutral-800 space-y-3">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-emerald-400 shrink-0" />
              <div>
                <div className="text-sm font-medium text-neutral-100">Auto-lock & quick lock</div>
                <div className="text-[13px] leading-relaxed text-neutral-400">
                  Press <kbd className="px-1 py-0.5 rounded bg-neutral-800 text-[11px] font-mono">Ctrl+Shift+L</kbd>{" "}
                  anytime to lock everything immediately.
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[13px] text-neutral-300">
              <label className="flex items-center gap-1.5">
                <span className="text-neutral-400">Lock after idle:</span>
                <select
                  aria-label="Catalog auto-lock timeout"
                  value={autoLockMin}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    setAutoLockMin(n);
                    setCatalogAutoLockMinutes(n);
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-neutral-900 border border-neutral-700 text-[13px] text-neutral-100"
                >
                  <option value={5}>5 min</option>
                  <option value={15}>15 min</option>
                  <option value={30}>30 min</option>
                  <option value={60}>60 min</option>
                  <option value={0}>Never</option>
                </select>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={lockOnHide}
                  onChange={(e) => {
                    setLockOnHide(e.target.checked);
                    setCatalogLockOnHide(e.target.checked);
                  }}
                  className="accent-emerald-500"
                />
                <span>Lock when window hidden</span>
              </label>
            </div>
          </div>
        </div>
      )}

      {status.error && (
        <p role="alert" className="text-xs text-red-400">
          The catalog could not be opened ({status.error}). Changes are not being saved.
        </p>
      )}

      {mode !== "idle" && (
        <form onSubmit={submit} className="space-y-3 max-w-md">
          {needsCurrent && (
            <input
              type="password"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              placeholder="Current passphrase"
              aria-label="Current passphrase"
              autoComplete="current-password"
              className={field}
            />
          )}
          {needsTotpCode && (
            <input
              type="text"
              inputMode="numeric"
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value)}
              placeholder="6-digit authenticator code (or recovery code)"
              aria-label="Authenticator code"
              autoComplete="one-time-code"
              className={`${field} font-mono tracking-widest`}
            />
          )}
          {needsNext && (
            <>
              <div className="flex gap-2">
                <input
                  type="password"
                  value={next}
                  onChange={(e) => setNext(e.target.value)}
                  placeholder={`New passphrase (at least ${MIN_PASSPHRASE} characters)`}
                  aria-label="New passphrase"
                  autoComplete="new-password"
                  className={field}
                />
                <button
                  type="button"
                  onClick={() => void handleGeneratePassphrase()}
                  title="Generate a strong random 5-word passphrase"
                  className="px-2.5 py-2 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-[13px] font-medium inline-flex items-center gap-1 shrink-0"
                >
                  <Sparkles className="w-3.5 h-3.5 text-emerald-400" /> Generate
                </button>
              </div>
              {next.length > 0 && (
                <div className="flex items-center gap-2" aria-live="polite">
                  <div className="flex-1 h-1 rounded bg-neutral-800 overflow-hidden">
                    <div className={`h-full ${strength.tone}`} style={{ width: `${strength.pct}%` }} />
                  </div>
                  <span className="text-[11px] text-neutral-400 w-14 text-right">{strength.label}</span>
                </div>
              )}
              <input
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                placeholder="Repeat new passphrase"
                aria-label="Repeat new passphrase"
                autoComplete="new-password"
                className={field}
              />
              {next.length > 0 && tooShort && (
                <p className="text-[12px] text-amber-400">Use at least {MIN_PASSPHRASE} characters.</p>
              )}
              {confirm.length > 0 && mismatch && (
                <p className="text-[12px] text-amber-400">The passphrases do not match.</p>
              )}
            </>
          )}
          {mode === "enable" && (
            <label className="flex items-start gap-2 text-[13px] text-neutral-300 cursor-pointer">
              <input
                type="checkbox"
                checked={understood}
                onChange={(e) => setUnderstood(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                I understand that <strong>a forgotten passphrase cannot be recovered</strong>. Without it the catalog is
                lost (your files themselves are not affected and can be scanned again).
              </span>
            </label>
          )}
          {mode === "enable" && status.plaintextLeftovers.length > 0 && (
            <p className="text-[13px] leading-relaxed text-neutral-400">
              {status.plaintextLeftovers.length} unencrypted older catalog file
              {status.plaintextLeftovers.length === 1 ? "" : "s"} will be securely deleted.
            </p>
          )}
          {mode === "remove" && (
            <p className="text-[12px] text-amber-400">
              The catalog will be stored unencrypted on disk again (and any catalog 2FA settings will be removed).
            </p>
          )}
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={!canSubmit}
              className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-[13px] font-medium flex items-center gap-1.5"
            >
              {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {mode === "enable"
                ? "Encrypt catalog"
                : mode === "change"
                  ? "Change passphrase"
                  : mode === "remove"
                    ? "Remove encryption"
                    : mode === "disableTotp"
                      ? "Disable 2FA"
                      : "Generate new codes"}
            </button>
            <button
              type="button"
              onClick={reset}
              disabled={busy}
              className="px-3.5 py-2 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-xs"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {freshRecoveryCodes && (
        <div className="p-3 rounded-lg bg-neutral-950 border border-emerald-800/60 space-y-2.5 max-w-md">
          <div className="flex items-center justify-between text-xs text-emerald-300 font-medium">
            <span>New single-use recovery codes (save now)</span>
            <button
              type="button"
              onClick={async () => {
                if (await copySensitive(freshRecoveryCodes.join("\n"), 30_000)) {
                  setCopiedRecovery(true);
                  setTimeout(() => setCopiedRecovery(false), 2500);
                }
              }}
              className="inline-flex items-center gap-1 text-[13px] text-neutral-300 hover:text-white"
            >
              {copiedRecovery ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              {copiedRecovery ? "Copied" : "Copy"}
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5 font-mono text-xs text-neutral-100">
            {freshRecoveryCodes.map((c) => (
              <div key={c} className="px-2 py-1 rounded bg-neutral-900 border border-neutral-800 text-center">
                {c}
              </div>
            ))}
          </div>
        </div>
      )}

      {message && (
        <p role="status" className={`text-xs ${message.type === "ok" ? "text-emerald-400" : "text-red-400"}`}>
          {message.text}
        </p>
      )}

      <p className="text-[12px] leading-relaxed text-neutral-500">
        Covers the catalog only. Thumbnails, the settings file and your files on disk are not encrypted by this (use
        Secure folders or "Create archive" with a password for files).
      </p>

      {setupTotpOpen && (
        <TotpSetupModal
          title="Set up offline 2-step verification"
          subtitle="Arkiv Catalog · RFC 6238 TOTP"
          passwordLabel="Current catalog passphrase"
          onBegin={beginCatalogTotp}
          onVerify={async ({ password, secret, code }) => {
            const res = await enableCatalogTotp(password, secret, code);
            return res.recoveryCodes;
          }}
          onClose={() => setSetupTotpOpen(false)}
          onCompleted={() => {
            setSetupTotpOpen(false);
            setMessage({ type: "ok", text: "Offline 2-step verification (TOTP) is now enabled on your catalog." });
            void refresh();
          }}
        />
      )}
    </section>
  );
};
