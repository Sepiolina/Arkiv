import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Copy, KeyRound, Link2, Plus, QrCode, Search, ShieldCheck, Trash2, X } from "lucide-react";
import {
  addVaultTotpAccount,
  deleteVaultTotpAccount,
  errorMessage,
  importVaultTotpUri,
  listVaultTotpAccounts,
} from "../api";
import { copySensitive } from "../security";
import { useToast } from "../toast";
import {
  buildOtpauthUri,
  formatSecretGroups,
  formatTotpCode,
  generateTotp,
  totpRemainingSeconds,
} from "../totp";
import type { VaultTotpAccount } from "../types";
import { QrCanvas } from "./QrCanvas";

interface VaultAuthenticatorProps {
  vaultPath: string;
}

const inputCls =
  "w-full px-3 py-2 rounded-md bg-neutral-950 border border-neutral-700 text-xs text-neutral-100 placeholder-neutral-500 outline-none focus:border-emerald-500/70";

/**
 * Encrypted offline TOTP Authenticator stored inside an unlocked Secure Folder.
 * Generates live RFC 6238 codes locally every second with auto-clearing clipboard copy.
 */
export const VaultAuthenticator: React.FC<VaultAuthenticatorProps> = ({ vaultPath }) => {
  const toast = useToast();
  const [accounts, setAccounts] = useState<VaultTotpAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [nowSecs, setNowSecs] = useState(() => Math.floor(Date.now() / 1000));
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [addTab, setAddTab] = useState<"uri" | "manual">("uri");
  const [uriInput, setUriInput] = useState("");
  const [issuer, setIssuer] = useState("");
  const [account, setAccount] = useState("");
  const [secret, setSecret] = useState("");
  const [digits, setDigits] = useState<6 | 8>(6);
  const [period, setPeriod] = useState(30);
  const [formErr, setFormErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [qrAccount, setQrAccount] = useState<VaultTotpAccount | null>(null);

  const load = useCallback(async () => {
    try {
      setAccounts(await listVaultTotpAccounts(vaultPath));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vaultPath]);

  useEffect(() => {
    setLoading(true);
    void load();
  }, [load]);

  // Tick every 500 ms so countdown transitions feel instantaneous.
  useEffect(() => {
    const id = window.setInterval(() => setNowSecs(Math.floor(Date.now() / 1000)), 500);
    return () => window.clearInterval(id);
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return accounts;
    return accounts.filter(
      (a) => a.issuer.toLowerCase().includes(q) || a.account.toLowerCase().includes(q),
    );
  }, [accounts, query]);

  const handleCopy = async (item: VaultTotpAccount, rawCode: string) => {
    const ok = await copySensitive(rawCode);
    if (ok) {
      setCopiedId(item.id);
      toast.success(`Copied ${item.issuer} code (clipboard clears in 20s)`);
      setTimeout(() => setCopiedId((cur) => (cur === item.id ? null : cur)), 2000);
    } else {
      toast.error("Could not access clipboard.");
    }
  };

  const resetForm = () => {
    setUriInput("");
    setIssuer("");
    setAccount("");
    setSecret("");
    setDigits(6);
    setPeriod(30);
    setFormErr(null);
    setAddOpen(false);
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFormErr(null);
    try {
      if (addTab === "uri") {
        await importVaultTotpUri(vaultPath, uriInput);
      } else {
        await addVaultTotpAccount({
          path: vaultPath,
          issuer,
          account,
          secret,
          digits,
          period,
        });
      }
      await load();
      resetForm();
      toast.success("2FA account saved encrypted inside this secure folder.");
    } catch (err) {
      setFormErr(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (item: VaultTotpAccount) => {
    try {
      await deleteVaultTotpAccount(vaultPath, item.id);
      await load();
      toast.success(`Removed ${item.issuer} from authenticator.`);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search className="w-3.5 h-3.5 text-neutral-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter 2FA accounts…"
            aria-label="Filter 2FA accounts"
            className="w-full pl-8 pr-3 py-1.5 rounded-md bg-neutral-950 border border-neutral-800 text-xs text-neutral-100 placeholder-neutral-500 outline-none focus:border-emerald-600"
          />
        </div>
        <button
          type="button"
          onClick={() => setAddOpen(true)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white"
        >
          <Plus className="w-3.5 h-3.5" /> Add 2FA account
        </button>
      </div>

      {/* Add form */}
      {addOpen && (
        <form
          onSubmit={handleAdd}
          className="p-4 rounded-xl bg-neutral-900/90 border border-neutral-800 space-y-3"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-neutral-100">
              <KeyRound className="w-3.5 h-3.5 text-emerald-400" /> Add offline TOTP account
            </div>
            <button
              type="button"
              onClick={resetForm}
              aria-label="Close form"
              className="p-1 text-neutral-500 hover:text-neutral-200"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex gap-1 p-0.5 rounded-lg bg-neutral-950 border border-neutral-800 w-fit text-xs">
            <button
              type="button"
              onClick={() => {
                setAddTab("uri");
                setFormErr(null);
              }}
              className={`px-2.5 py-1 rounded-md flex items-center gap-1.5 ${
                addTab === "uri" ? "bg-neutral-800 text-neutral-100 font-medium" : "text-neutral-400"
              }`}
            >
              <Link2 className="w-3 h-3" /> otpauth:// link
            </button>
            <button
              type="button"
              onClick={() => {
                setAddTab("manual");
                setFormErr(null);
              }}
              className={`px-2.5 py-1 rounded-md flex items-center gap-1.5 ${
                addTab === "manual" ? "bg-neutral-800 text-neutral-100 font-medium" : "text-neutral-400"
              }`}
            >
              <KeyRound className="w-3 h-3" /> Manual secret
            </button>
          </div>

          {addTab === "uri" ? (
            <div className="space-y-1">
              <label htmlFor="totp-uri-input" className="block text-[11px] text-neutral-400">
                Paste an <code className="font-mono text-neutral-300">otpauth://totp/...</code> provisioning URI
              </label>
              <input
                id="totp-uri-input"
                type="text"
                value={uriInput}
                onChange={(e) => setUriInput(e.target.value)}
                placeholder="otpauth://totp/Service:you@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Service"
                className={`${inputCls} font-mono`}
                autoFocus
              />
            </div>
          ) : (
            <div className="grid sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="totp-issuer" className="block text-[11px] text-neutral-400">
                  Service / Issuer
                </label>
                <input
                  id="totp-issuer"
                  type="text"
                  value={issuer}
                  onChange={(e) => setIssuer(e.target.value)}
                  placeholder="e.g. GitHub, Proton, NAS"
                  className={inputCls}
                  autoFocus
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="totp-account" className="block text-[11px] text-neutral-400">
                  Account / Username
                </label>
                <input
                  id="totp-account"
                  type="text"
                  value={account}
                  onChange={(e) => setAccount(e.target.value)}
                  placeholder="e.g. alice@example.com"
                  className={inputCls}
                />
              </div>
              <div className="space-y-1 sm:col-span-2">
                <label htmlFor="totp-secret" className="block text-[11px] text-neutral-400">
                  Secret key (Base32)
                </label>
                <input
                  id="totp-secret"
                  type="text"
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  placeholder="JBSW Y3DP EHPK 3PXP"
                  spellCheck={false}
                  className={`${inputCls} font-mono uppercase`}
                />
              </div>
              <div className="flex items-center gap-4 sm:col-span-2 text-xs text-neutral-300">
                <label className="flex items-center gap-1.5">
                  <span className="text-neutral-400">Digits:</span>
                  <select
                    value={digits}
                    onChange={(e) => setDigits(Number(e.target.value) === 8 ? 8 : 6)}
                    className="px-2 py-1 rounded bg-neutral-950 border border-neutral-700 text-xs"
                  >
                    <option value={6}>6 digits (standard)</option>
                    <option value={8}>8 digits</option>
                  </select>
                </label>
                <label className="flex items-center gap-1.5">
                  <span className="text-neutral-400">Period:</span>
                  <select
                    value={period}
                    onChange={(e) => setPeriod(Number(e.target.value))}
                    className="px-2 py-1 rounded bg-neutral-950 border border-neutral-700 text-xs"
                  >
                    <option value={30}>30s (standard)</option>
                    <option value={60}>60s</option>
                  </select>
                </label>
              </div>
            </div>
          )}

          {formErr && (
            <p role="alert" className="text-xs text-red-400">
              {formErr}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={resetForm}
              className="px-3 py-1.5 rounded-md border border-neutral-700 text-xs text-neutral-300 hover:bg-neutral-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || (addTab === "uri" ? !uriInput.trim() : !secret.trim())}
              className="px-3.5 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-xs font-semibold text-white"
            >
              {saving ? "Saving…" : "Save encrypted"}
            </button>
          </div>
        </form>
      )}

      {/* Account grid */}
      {loading ? (
        <div className="py-10 text-center text-xs text-neutral-500">Decrypting authenticator…</div>
      ) : filtered.length === 0 ? (
        <div className="py-12 px-6 text-center rounded-xl border border-dashed border-neutral-800 bg-neutral-900/30 space-y-2">
          <ShieldCheck className="w-7 h-7 mx-auto text-neutral-600" />
          <div className="text-sm font-medium text-neutral-200">
            {accounts.length === 0 ? "No offline 2FA codes yet" : "No matching 2FA accounts"}
          </div>
          <p className="text-xs text-neutral-500 max-w-md mx-auto">
            Store your authenticator secrets encrypted inside this secure folder. Codes are generated 100% offline,
            copy with 20-second clipboard auto-clear, and lock automatically with the vault.
          </p>
        </div>
      ) : (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {filtered.map((item) => {
            let code = "------";
            try {
              code = generateTotp(item.secret, nowSecs, item.digits, item.period);
            } catch {
              /* malformed secret */
            }
            const remaining = totpRemainingSeconds(nowSecs, item.period);
            const pct = Math.round((remaining / item.period) * 100);
            const urgent = remaining <= 5;
            const warn = remaining <= 10 && !urgent;
            const barColor = urgent ? "bg-red-500" : warn ? "bg-amber-400" : "bg-emerald-500";
            const textColor = urgent ? "text-red-400" : warn ? "text-amber-300" : "text-emerald-400";
            const isCopied = copiedId === item.id;

            return (
              <div
                key={item.id}
                className="rounded-xl border border-neutral-800 bg-neutral-900/70 hover:border-neutral-700 p-3.5 flex flex-col justify-between gap-3 transition-colors"
              >
                <div className="flex items-start justify-between gap-2 min-w-0">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-neutral-100 truncate">{item.issuer}</div>
                    {item.account && (
                      <div className="text-[11px] text-neutral-400 truncate">{item.account}</div>
                    )}
                  </div>
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setQrAccount(item)}
                      title="Show offline QR code"
                      aria-label={`Show QR code for ${item.issuer}`}
                      className="p-1 rounded text-neutral-500 hover:text-neutral-200 hover:bg-neutral-800"
                    >
                      <QrCode className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(item)}
                      title="Remove account"
                      aria-label={`Remove ${item.issuer}`}
                      className="p-1 rounded text-neutral-500 hover:text-red-400 hover:bg-neutral-800"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => void handleCopy(item, code)}
                  title="Click to copy (clipboard clears in 20s)"
                  className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-neutral-950 border border-neutral-800 hover:border-emerald-600/60 transition-colors cursor-pointer group"
                >
                  <span
                    className={`font-mono text-xl font-semibold tracking-wider tabular-nums ${
                      urgent ? "text-red-300" : "text-neutral-100"
                    }`}
                  >
                    {formatTotpCode(code)}
                  </span>
                  <span className="flex items-center gap-1.5 text-[11px] font-mono">
                    <span className={textColor}>{remaining}s</span>
                    {isCopied ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5 text-neutral-500 group-hover:text-neutral-200" />
                    )}
                  </span>
                </button>

                <div className="h-1 w-full rounded-full bg-neutral-800 overflow-hidden">
                  <div
                    className={`h-full ${barColor} transition-all duration-500 ease-linear`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Offline QR Export Modal */}
      {qrAccount && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`QR code for ${qrAccount.issuer}`}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65"
          onMouseDown={() => setQrAccount(null)}
        >
          <div
            className="w-full max-w-sm bg-neutral-900 border border-neutral-800 rounded-xl shadow-2xl p-5 space-y-4 text-center"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between text-left">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-neutral-100 truncate">{qrAccount.issuer}</h3>
                {qrAccount.account && (
                  <p className="text-[11px] text-neutral-400 truncate">{qrAccount.account}</p>
                )}
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setQrAccount(null)}
                className="p-1 text-neutral-500 hover:text-neutral-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex justify-center">
              <QrCanvas
                value={buildOtpauthUri(
                  qrAccount.issuer,
                  qrAccount.account,
                  qrAccount.secret,
                  qrAccount.digits,
                  qrAccount.period,
                )}
                size={196}
              />
            </div>
            <code className="block px-3 py-2 rounded-lg bg-neutral-950 border border-neutral-800 font-mono text-[11px] text-emerald-300 break-all select-all">
              {formatSecretGroups(qrAccount.secret)}
            </code>
            <p className="text-[11px] text-neutral-500">
              Scan offline with another device. Keep this screen private.
            </p>
          </div>
        </div>
      )}
    </div>
  );
};
