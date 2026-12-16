import React, { useEffect, useState } from "react";
import { Check, Copy, Download, Eye, EyeOff, KeyRound, Loader2, ShieldCheck, Smartphone, X } from "lucide-react";
import { errorMessage } from "../api";
import { copySensitive } from "../security";
import { formatSecretGroups } from "../totp";
import type { TotpSetup } from "../types";
import { QrCanvas } from "./QrCanvas";

interface TotpSetupModalProps {
  title: string;
  subtitle: string;
  /** Prompt label for the current secret ("Current passphrase" or "Vault password"). */
  passwordLabel: string;
  /** Whether a key file path is also needed (for vaults configured with a key file). */
  needsKeyfile?: boolean;
  onPickKeyfile?: () => Promise<string | null>;
  /** Loads a fresh secret + otpauth:// URI from the backend. */
  onBegin: () => Promise<TotpSetup>;
  /** Verifies the user's code and returns the 8 single-use recovery codes. */
  onVerify: (args: {
    password: string;
    keyfile: string | null;
    secret: string;
    code: string;
  }) => Promise<string[]>;
  onClose: () => void;
  onCompleted: () => void;
}

const inputCls =
  "w-full px-3 py-2 rounded-lg bg-neutral-950 border border-neutral-700 text-sm text-neutral-100 placeholder-neutral-500 outline-none focus:border-emerald-500/70";

export const TotpSetupModal: React.FC<TotpSetupModalProps> = ({
  title,
  subtitle,
  passwordLabel,
  needsKeyfile = false,
  onPickKeyfile,
  onBegin,
  onVerify,
  onClose,
  onCompleted,
}) => {
  const [setup, setSetup] = useState<TotpSetup | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [keyfile, setKeyfile] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);

  // Step 2: Recovery codes (shown once after verification)
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [copiedCodes, setCopiedCodes] = useState(false);
  const [savedConfirmed, setSavedConfirmed] = useState(false);

  useEffect(() => {
    let active = true;
    onBegin()
      .then((s) => {
        if (active) setSetup(s);
      })
      .catch((e) => {
        if (active) setLoadError(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [onBegin]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !recoveryCodes) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, recoveryCodes]);

  const cleanCode = code.replace(/[\s-]+/g, "");
  const canVerify =
    !!setup &&
    !busy &&
    password.length > 0 &&
    (!needsKeyfile || !!keyfile) &&
    cleanCode.length === (setup?.digits || 6);

  const handleCopySecret = async () => {
    if (!setup) return;
    if (await copySensitive(setup.secret)) {
      setCopiedSecret(true);
      setTimeout(() => setCopiedSecret(false), 2500);
    }
  };

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!setup || !canVerify) return;
    setBusy(true);
    setError(null);
    try {
      const codes = await onVerify({
        password,
        keyfile,
        secret: setup.secret,
        code: cleanCode,
      });
      setPassword("");
      setCode("");
      setRecoveryCodes(codes);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCopyCodes = async () => {
    if (!recoveryCodes) return;
    const text = recoveryCodes.join("\n");
    if (await copySensitive(text, 30_000)) {
      setCopiedCodes(true);
      setTimeout(() => setCopiedCodes(false), 2500);
    }
  };

  const handleDownloadCodes = () => {
    if (!recoveryCodes) return;
    const content = [
      `Arkiv — Offline 2-Step Verification Recovery Codes (${title})`,
      `Created: ${new Date().toISOString()}`,
      "",
      "Each code can be used ONCE if you lose access to your authenticator app.",
      "Store this file offline in a safe place, separate from your encrypted data.",
      "",
      ...recoveryCodes,
      "",
    ].join("\n");
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "arkiv-recovery-codes.txt";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="totp-setup-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65"
      onMouseDown={() => {
        if (!recoveryCodes) onClose();
      }}
    >
      <div
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto bg-neutral-900 border border-neutral-800 rounded-xl shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-neutral-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5 min-w-0">
            <Smartphone className="w-4 h-4 text-emerald-400 shrink-0" />
            <div className="min-w-0">
              <h2 id="totp-setup-title" className="text-sm font-semibold text-neutral-100 truncate">
                {recoveryCodes ? "Save your recovery codes" : title}
              </h2>
              <p className="text-[11px] text-neutral-400 truncate">{subtitle}</p>
            </div>
          </div>
          {!recoveryCodes && (
            <button
              type="button"
              aria-label="Close"
              onClick={onClose}
              className="p-1 rounded text-neutral-500 hover:text-neutral-200"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="p-5">
          {loadError ? (
            <div className="space-y-4">
              <p role="alert" className="text-xs text-red-400">
                {loadError}
              </p>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3 py-1.5 rounded-md border border-neutral-700 text-xs text-neutral-300 hover:bg-neutral-800"
                >
                  Close
                </button>
              </div>
            </div>
          ) : recoveryCodes ? (
            <div className="space-y-4">
              <div className="flex items-start gap-2.5 p-3 rounded-lg border border-emerald-800/60 bg-emerald-950/30 text-xs text-emerald-200">
                <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <span>
                  Offline 2-step verification is now active. Save these{" "}
                  <strong>{recoveryCodes.length} single-use recovery codes</strong> — they are shown only once.
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 p-3 rounded-lg bg-neutral-950 border border-neutral-800 font-mono text-xs text-neutral-100">
                {recoveryCodes.map((c) => (
                  <div
                    key={c}
                    className="px-2.5 py-1.5 rounded bg-neutral-900 border border-neutral-800/80 text-center tracking-wider select-all"
                  >
                    {c}
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleCopyCodes}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-neutral-700 text-xs text-neutral-200 hover:bg-neutral-800"
                >
                  {copiedCodes ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedCodes ? "Copied (auto-clears in 30s)" : "Copy all codes"}
                </button>
                <button
                  type="button"
                  onClick={handleDownloadCodes}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-neutral-700 text-xs text-neutral-200 hover:bg-neutral-800"
                >
                  <Download className="w-3.5 h-3.5" /> Save as .txt
                </button>
              </div>

              <label className="flex items-start gap-2 text-xs text-neutral-300 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={savedConfirmed}
                  onChange={(e) => setSavedConfirmed(e.target.checked)}
                  className="mt-0.5 accent-emerald-500"
                />
                <span>I have stored these recovery codes somewhere safe and offline.</span>
              </label>

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={!savedConfirmed}
                  onClick={onCompleted}
                  className="px-4 py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-xs font-semibold text-white"
                >
                  Done
                </button>
              </div>
            </div>
          ) : !setup ? (
            <div className="flex items-center justify-center py-10 gap-2 text-xs text-neutral-400">
              <Loader2 className="w-4 h-4 animate-spin text-emerald-400" /> Generating offline 2FA key…
            </div>
          ) : (
            <form onSubmit={handleVerify} className="space-y-4">
              <div className="flex flex-col sm:flex-row items-center gap-4 p-3.5 rounded-xl bg-neutral-950/70 border border-neutral-800">
                <QrCanvas value={setup.uri} size={160} label={`QR code for ${setup.issuer} ${setup.account}`} />
                <div className="flex-1 min-w-0 space-y-2.5 text-xs">
                  <p className="text-neutral-300 leading-relaxed">
                    Scan this code offline with any authenticator app (Aegis, 2FAS, KeePassXC, Bitwarden, Google
                    Authenticator, or Yubico Authenticator).
                  </p>
                  <div className="space-y-1">
                    <div className="text-[10px] uppercase tracking-wider text-neutral-500">Manual setup key</div>
                    <div className="flex items-center gap-1.5">
                      <code className="flex-1 px-2.5 py-1.5 rounded bg-neutral-900 border border-neutral-800 font-mono text-[11px] text-emerald-300 break-all select-all">
                        {formatSecretGroups(setup.secret)}
                      </code>
                      <button
                        type="button"
                        onClick={handleCopySecret}
                        title="Copy setup key (clears clipboard after 20s)"
                        className="p-1.5 rounded border border-neutral-700 text-neutral-300 hover:bg-neutral-800 shrink-0"
                      >
                        {copiedSecret ? (
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                  <p className="text-[10px] text-neutral-500">
                    Standard RFC 6238 · {setup.digits} digits · {setup.period}s · 100% offline
                  </p>
                </div>
              </div>

              <div className="space-y-3">
                <div className="space-y-1">
                  <label htmlFor="totp-setup-pw" className="block text-xs text-neutral-400">
                    {passwordLabel}
                  </label>
                  <div className="relative">
                    <input
                      id="totp-setup-pw"
                      type={showPw ? "text" : "password"}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoComplete="current-password"
                      className={`${inputCls} pr-9`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPw((v) => !v)}
                      aria-label={showPw ? "Hide password" : "Show password"}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-neutral-500 hover:text-neutral-200"
                    >
                      {showPw ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>

                {needsKeyfile && onPickKeyfile && (
                  <div className="space-y-1">
                    <div className="text-xs text-neutral-400">Key file (required)</div>
                    {keyfile ? (
                      <div className="flex items-center gap-2 px-3 py-2 rounded-lg border border-neutral-700 bg-neutral-950 text-xs">
                        <KeyRound className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        <span className="truncate text-neutral-200">{keyfile.split(/[\\/]/).pop()}</span>
                        <button
                          type="button"
                          onClick={() => setKeyfile(null)}
                          className="ml-auto text-neutral-500 hover:text-neutral-200"
                          aria-label="Remove key file"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={async () => {
                          const p = await onPickKeyfile();
                          if (p) setKeyfile(p);
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-neutral-700 text-xs text-neutral-300 hover:bg-neutral-800"
                      >
                        <KeyRound className="w-3.5 h-3.5" /> Choose key file…
                      </button>
                    )}
                  </div>
                )}

                <div className="space-y-1">
                  <label htmlFor="totp-setup-code" className="block text-xs text-neutral-400">
                    Enter the {setup.digits}-digit code shown in your authenticator app
                  </label>
                  <input
                    id="totp-setup-code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    placeholder="000 000"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    className={`${inputCls} font-mono text-center text-base tracking-[0.25em]`}
                  />
                </div>
              </div>

              {error && (
                <p role="alert" className="text-xs text-red-400">
                  {error}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={busy}
                  className="px-3 py-1.5 rounded-md border border-neutral-700 text-xs text-neutral-300 hover:bg-neutral-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!canVerify}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-xs font-semibold text-white"
                >
                  {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Verify & enable 2FA
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
