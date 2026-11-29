import React, { useEffect, useRef, useState } from "react";
import { Eye, EyeOff, Loader2, Lock } from "lucide-react";
import { errorMessage, unlockCatalog } from "../api";

interface LockScreenProps {
  /** Where the catalog lives (shown so the user knows what is being unlocked). */
  path?: string;
  onUnlocked: () => void;
}

/** Shown instead of the app while an encrypted catalog is locked. */
export const LockScreen: React.FC<LockScreenProps> = ({ path, onUnlocked }) => {
  const [passphrase, setPassphrase] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passphrase || busy) return;
    setBusy(true);
    setError(null);
    try {
      await unlockCatalog(passphrase);
      setPassphrase("");
      onUnlocked();
    } catch (err) {
      setError(errorMessage(err));
      setPassphrase("");
      input.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-screen w-screen flex items-center justify-center bg-neutral-950 text-neutral-200 p-4">
      <form
        onSubmit={submit}
        className="w-full max-w-sm bg-neutral-900/70 border border-neutral-800 rounded-2xl p-6 space-y-4 shadow-xl"
      >
        <div className="flex flex-col items-center text-center gap-2">
          <div className="w-12 h-12 rounded-xl bg-neutral-900 border border-neutral-800 flex items-center justify-center text-emerald-400">
            <Lock className="w-6 h-6" />
          </div>
          <h1 className="text-sm font-semibold uppercase tracking-wider">Catalog locked</h1>
          <p className="text-xs text-neutral-400">Enter your passphrase to open your Arkiv catalog.</p>
        </div>

        <div className="relative">
          <input
            ref={input}
            type={show ? "text" : "password"}
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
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

        {error && (
          <p role="alert" className="text-xs text-red-400">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={!passphrase || busy}
          className="w-full flex items-center justify-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:hover:bg-emerald-600 px-3 py-2 text-sm font-medium text-white transition-colors"
        >
          {busy && <Loader2 className="w-4 h-4 animate-spin" />}
          {busy ? "Unlocking…" : "Unlock"}
        </button>

        {path && <p className="text-[10px] text-neutral-600 text-center break-all">{path}</p>}
      </form>
    </div>
  );
};
