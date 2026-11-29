import React, { useCallback, useEffect, useState } from "react";
import { KeyRound, Loader2, Lock, ShieldCheck, ShieldOff } from "lucide-react";
import { errorMessage, getCatalogStatus, lockCatalog, setCatalogPassphrase } from "../api";
import type { CatalogStatus } from "../types";

export const MIN_PASSPHRASE = 8;

type Mode = "idle" | "enable" | "change" | "remove";

const field =
  "w-full bg-neutral-950 border border-neutral-800 rounded-lg px-3 py-2 text-sm outline-none focus:border-emerald-500/60";

/** Settings card: turn catalog encryption on or off, change the passphrase, lock now. */
export const CatalogSecurityPanel: React.FC = () => {
  const [status, setStatus] = useState<CatalogStatus | null>(null);
  const [mode, setMode] = useState<Mode>("idle");
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; type: "ok" | "error" } | null>(null);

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
    setUnderstood(false);
  };

  if (!status) return null;

  if (status.browserPreview) {
    return (
      <section className="bg-neutral-900/60 border border-neutral-800 rounded-xl p-4 text-xs text-neutral-400">
        <div className="flex items-center gap-2 text-neutral-300 font-semibold uppercase tracking-wider text-xs mb-1">
          <ShieldOff className="w-4 h-4" /> Catalog encryption
        </div>
        Encryption at rest is available in the desktop app. The browser preview keeps its demo data in your browser's
        local storage.
      </section>
    );
  }

  const needsNext = mode === "enable" || mode === "change";
  const needsCurrent = mode === "change" || mode === "remove";
  const tooShort = needsNext && next.length < MIN_PASSPHRASE;
  const mismatch = needsNext && next !== confirm;
  const canSubmit =
    !busy &&
    mode !== "idle" &&
    !(needsNext && (tooShort || mismatch)) &&
    !(needsCurrent && !current) &&
    !(mode === "enable" && !understood);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setMessage(null);
    try {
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
      className="bg-neutral-900/60 border border-neutral-800 rounded-xl p-4 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-800/80 pb-3">
        <div className="flex items-center gap-2">
          {status.encrypted ? (
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
          ) : (
            <ShieldOff className="w-4 h-4 text-amber-400" />
          )}
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-200">Catalog encryption</h3>
            <p className="text-[11px] text-neutral-400">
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
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium"
              >
                Enable encryption
              </button>
            )}
            {status.encrypted && (
              <>
                <button
                  onClick={lockNow}
                  disabled={busy}
                  className="px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-xs font-medium flex items-center gap-1.5"
                >
                  <Lock className="w-3.5 h-3.5" /> Lock now
                </button>
                <button
                  onClick={() => setMode("change")}
                  className="px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-xs font-medium flex items-center gap-1.5"
                >
                  <KeyRound className="w-3.5 h-3.5" /> Change passphrase
                </button>
                <button
                  onClick={() => setMode("remove")}
                  className="px-3 py-1.5 rounded-lg bg-neutral-900 border border-neutral-800 hover:border-red-500/50 text-red-300 text-xs font-medium"
                >
                  Remove encryption
                </button>
              </>
            )}
          </div>
        )}
      </div>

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
          {needsNext && (
            <>
              <input
                type="password"
                value={next}
                onChange={(e) => setNext(e.target.value)}
                placeholder={`New passphrase (at least ${MIN_PASSPHRASE} characters)`}
                aria-label="New passphrase"
                autoComplete="new-password"
                className={field}
              />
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
                <p className="text-[11px] text-amber-400">Use at least {MIN_PASSPHRASE} characters.</p>
              )}
              {confirm.length > 0 && mismatch && <p className="text-[11px] text-amber-400">The passphrases do not match.</p>}
            </>
          )}
          {mode === "enable" && (
            <label className="flex items-start gap-2 text-[11px] text-neutral-300 cursor-pointer">
              <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} className="mt-0.5" />
              <span>
                I understand that <strong>a forgotten passphrase cannot be recovered</strong>. Without it the catalog is
                lost (your files themselves are not affected and can be scanned again).
              </span>
            </label>
          )}
          {mode === "enable" && status.plaintextLeftovers.length > 0 && (
            <p className="text-[11px] text-neutral-400">
              {status.plaintextLeftovers.length} unencrypted older catalog file
              {status.plaintextLeftovers.length === 1 ? "" : "s"} will be securely deleted.
            </p>
          )}
          {mode === "remove" && (
            <p className="text-[11px] text-amber-400">The catalog will be stored unencrypted on disk again.</p>
          )}
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={!canSubmit}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1.5"
            >
              {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {mode === "enable" ? "Encrypt catalog" : mode === "change" ? "Change passphrase" : "Remove encryption"}
            </button>
            <button
              type="button"
              onClick={reset}
              disabled={busy}
              className="px-3 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-xs"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {message && (
        <p role="status" className={`text-xs ${message.type === "ok" ? "text-emerald-400" : "text-red-400"}`}>
          {message.text}
        </p>
      )}

      <p className="text-[10px] text-neutral-600">
        Covers the catalog only. Thumbnails, the settings file and your files on disk are not encrypted by this
        (use "Create archive" with a password for files).
      </p>
    </section>
  );
};
