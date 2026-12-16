import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  FilePlus,
  Folder,
  FolderInput,
  FolderLock,
  FolderOpen,
  FolderPlus,
  KeyRound,
  Loader2,
  Lock,
  LockOpen,
  MoreHorizontal,
  PenLine,
  Plus,
  Search,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  addToVault,
  beginVaultTotp,
  changeVaultPassword,
  checkVault,
  createKeyfile,
  createVault,
  deleteFromVault,
  disableVaultTotp,
  enableVaultTotp,
  errorMessage,
  exportFromVault,
  forgetVault,
  isTauri,
  listVault,
  listVaults,
  lockAllVaults,
  lockVault,
  moveInVault,
  pickFile,
  pickFiles,
  pickFolder,
  previewAddFiles,
  previewVaultEntry,
  regenerateVaultRecoveryCodes,
  renameInVault,
  renameVault,
  unlockVault,
  vaultInfo,
} from "../api";
import { Confirm } from "../components/Confirm";
import { TotpSetupModal } from "../components/TotpSetupModal";
import { VaultAuthenticator } from "../components/VaultAuthenticator";
import { copySensitive, generatePassphrase } from "../security";
import { formatBytes, getKindIcon } from "../format";
import { useToast } from "../toast";
import type { Kind, VaultEntry, VaultInfo, VaultStrength, VaultSuite } from "../types";

// ==================== Helpers ====================

/** Fired after the vaults were locked from elsewhere (auto-lock, unplug). */
export const VAULTS_LOCKED = "arkiv-vaults-locked";
const AUTOLOCK_KEY = "arkiv_vault_autolock_min";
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
const setAutoLockMinutes = (n: number) => {
  try {
    localStorage.setItem(AUTOLOCK_KEY, String(n));
  } catch {
    /* ignore */
  }
};

const EXT_KIND: Record<string, Kind> = {};
(
  [
    ["image", "jpg jpeg png gif webp bmp heic tif tiff svg raw cr2 nef arw dng"],
    ["video", "mp4 mov mkv avi webm m4v wmv"],
    ["audio", "mp3 wav flac aac ogg m4a opus"],
    ["pdf", "pdf"],
    ["doc", "doc docx odt rtf txt md xls xlsx ods csv ppt pptx odp pages numbers key"],
    ["archive", "zip 7z rar tar gz bz2 xz zst arkiv"],
    ["code", "js ts tsx jsx py rs go java c cpp h cs rb php sh json yml yaml toml xml html css"],
  ] as [Kind, string][]
).forEach(([k, exts]) => exts.split(" ").forEach((e) => (EXT_KIND[e] = k)));

const extOf = (name: string) => (name.includes(".") ? name.split(".").pop()!.toLowerCase() : "");
export const kindOfName = (name: string): Kind => EXT_KIND[extOf(name)] || "other";

const IMAGE_MIME: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
};
const TEXT_EXT = new Set("txt md csv log json yml yaml toml xml html css js ts tsx py rs go sh ini cfg conf".split(" "));

/**
 * Rough guessing strength in bits: length × log2(character set), with a
 * penalty for repeats. Only meant to steer people away from weak passwords.
 */
export const passwordBits = (pw: string): number => {
  if (!pw) return 0;
  let set = 0;
  if (/[a-z]/.test(pw)) set += 26;
  if (/[A-Z]/.test(pw)) set += 26;
  if (/[0-9]/.test(pw)) set += 10;
  if (/[^a-zA-Z0-9]/.test(pw)) set += 33;
  const unique = new Set(pw).size;
  const effectiveLen = Math.min(pw.length, unique * 2);
  return Math.round(effectiveLen * Math.log2(Math.max(set, 2)));
};

export const strengthLabel = (bits: number): { label: string; tone: string; pct: number } => {
  if (bits < 40) return { label: "Weak", tone: "bg-red-500", pct: 20 };
  if (bits < 60) return { label: "Fair", tone: "bg-amber-500", pct: 45 };
  if (bits < 80) return { label: "Strong", tone: "bg-emerald-500", pct: 75 };
  return { label: "Excellent", tone: "bg-emerald-400", pct: 100 };
};

const fmtDate = (secs: number) => (secs ? new Date(secs * 1000).toLocaleDateString() : "–");

const joinFolder = (a: string, b: string) => [a, b].filter(Boolean).join("/");

// ==================== Auto-lock ====================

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

// ==================== Small building blocks ====================

const Modal: React.FC<{
  title: string;
  icon?: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
  wide?: boolean;
  labelId?: string;
}> = ({ title, icon, onClose, children, wide, labelId = "vault-modal-title" }) => {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelId}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65"
      onMouseDown={onClose}
    >
      <div
        className={`w-full ${wide ? "max-w-3xl" : "max-w-md"} max-h-[90vh] overflow-y-auto bg-neutral-900 border border-neutral-800 rounded-xl shadow-2xl`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-neutral-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5 min-w-0">
            {icon}
            <h2 id={labelId} className="text-sm font-semibold text-neutral-100 truncate">
              {title}
            </h2>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} className="p-1 rounded text-neutral-500 hover:text-neutral-200">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
};

const inputCls =
  "w-full px-3 py-2 rounded-md bg-neutral-950 border border-neutral-700 text-sm text-neutral-100 placeholder-neutral-600 focus:outline-none focus:border-emerald-600";
const btn =
  "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-neutral-700 text-xs text-neutral-300 hover:text-white hover:bg-neutral-800 disabled:opacity-50";
const btnPrimary =
  "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white disabled:opacity-50";

const PasswordInput: React.FC<{
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  autoFocus?: boolean;
  showMeter?: boolean;
  autoComplete?: string;
}> = ({ id, label, value, onChange, autoFocus, showMeter, autoComplete = "current-password" }) => {
  const [show, setShow] = useState(false);
  const s = strengthLabel(passwordBits(value));
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-xs text-neutral-400">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          type={show ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoFocus={autoFocus}
          autoComplete={autoComplete}
          spellCheck={false}
          className={`${inputCls} pr-9`}
        />
        <button
          type="button"
          onClick={() => setShow((v) => !v)}
          aria-label={show ? "Hide password" : "Show password"}
          className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-neutral-500 hover:text-neutral-200"
        >
          {show ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
        </button>
      </div>
      {showMeter && value && (
        <div className="flex items-center gap-2" aria-live="polite">
          <div className="flex-1 h-1 rounded bg-neutral-800 overflow-hidden">
            <div className={`h-full ${s.tone}`} style={{ width: `${s.pct}%` }} />
          </div>
          <span className="text-[10px] text-neutral-400 w-16 text-right">{s.label}</span>
        </div>
      )}
    </div>
  );
};

const KeyfilePicker: React.FC<{
  value: string | null;
  onChange: (v: string | null) => void;
  allowCreate?: boolean;
  required?: boolean;
}> = ({ value, onChange, allowCreate, required }) => {
  const toast = useToast();
  const name = value ? value.split(/[\\/]/).pop() : null;
  return (
    <div className="space-y-1.5">
      <div className="text-xs text-neutral-400">
        Key file {required ? <span className="text-amber-300">(required)</span> : <span className="text-neutral-600">(optional)</span>}
      </div>
      {value ? (
        <div className="flex items-center gap-2 px-3 py-2 rounded-md border border-neutral-700 bg-neutral-950 text-xs">
          <KeyRound className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span className="truncate text-neutral-200" title={value}>
            {name}
          </span>
          <button type="button" onClick={() => onChange(null)} className="ml-auto text-neutral-500 hover:text-neutral-200" aria-label="Remove key file">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ) : (
        <div className="flex gap-2">
          <button
            type="button"
            className={btn}
            onClick={async () => {
              const p = await pickFile("Choose the key file");
              if (p) onChange(p);
              else if (!isTauri()) toast.error("Key files need the desktop app.");
            }}
          >
            <KeyRound className="w-3.5 h-3.5" /> Use a key file…
          </button>
          {allowCreate && (
            <button
              type="button"
              className={btn}
              onClick={async () => {
                try {
                  const p = await createKeyfile();
                  if (p) {
                    onChange(p);
                    toast.success("Key file created. Keep a copy somewhere safe and separate from the secure folder.");
                  }
                } catch (e) {
                  toast.error(errorMessage(e));
                }
              }}
            >
              <Plus className="w-3.5 h-3.5" /> Create a new key file…
            </button>
          )}
        </div>
      )}
    </div>
  );
};

// ==================== Create / unlock / password ====================

const Choice: React.FC<{ checked: boolean; onSelect: () => void; title: string; detail: string; name: string }> = ({
  checked,
  onSelect,
  title,
  detail,
  name: group,
}) => (
  <label
    className={`flex gap-2.5 p-2.5 rounded-md border cursor-pointer ${
      checked ? "border-emerald-700 bg-emerald-950/30" : "border-neutral-800 hover:border-neutral-700"
    }`}
  >
    <input type="radio" name={group} checked={checked} onChange={onSelect} className="mt-0.5 accent-emerald-500" />
    <span>
      <span className="block text-xs font-medium text-neutral-100">{title}</span>
      <span className="block text-[11px] text-neutral-400">{detail}</span>
    </span>
  </label>
);

const CreateVaultModal: React.FC<{ onClose: () => void; onCreated: (v: VaultInfo) => void }> = ({ onClose, onCreated }) => {
  const toast = useToast();
  const [parent, setParent] = useState<string | null>(isTauri() ? null : "/Preview");
  const [name, setName] = useState("Private");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [keyfile, setKeyfile] = useState<string | null>(null);
  const [suite, setSuite] = useState<VaultSuite>("standard");
  const [strength, setStrength] = useState<VaultStrength>("standard");
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sep = parent && parent.includes("\\") ? "\\" : "/";
  const target = parent ? `${parent.replace(/[\\/]+$/, "")}${sep}${name.trim()}` : null;
  const bits = passwordBits(pw);
  const problems = [
    !parent && "Choose where to put it.",
    !name.trim() && "Give it a name.",
    !keyfile && pw.length < 8 && "Use at least 8 characters (or add a key file).",
    pw !== pw2 && "The passwords don't match.",
    !understood && "Confirm that you understand there is no password reset.",
  ].filter(Boolean) as string[];

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (problems.length || !target) {
      setError(problems[0] || null);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const v = await createVault({ path: target, label: name, password: pw, keyfile, suite, strength });
      toast.success(`“${v.label}” is ready. Add files to encrypt them.`);
      onCreated(v);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="New secure folder" icon={<FolderLock className="w-4 h-4 text-emerald-400" />} onClose={onClose} wide>
      <form onSubmit={submit} className="space-y-5">
        <div className="grid sm:grid-cols-2 gap-5">
          <div className="space-y-4">
            <div className="space-y-1">
              <label htmlFor="vault-name" className="block text-xs text-neutral-400">
                Name
              </label>
              <input id="vault-name" className={inputCls} value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="space-y-1">
              <div className="text-xs text-neutral-400">Location</div>
              <div className="flex gap-2 items-center">
                <button
                  type="button"
                  className={btn}
                  onClick={async () => {
                    const p = await pickFolder("Where should the secure folder go?");
                    if (p) setParent(p);
                  }}
                >
                  <FolderOpen className="w-3.5 h-3.5" /> {parent ? "Change…" : "Choose…"}
                </button>
                <span className="text-[11px] font-mono text-neutral-400 truncate" title={target || ""}>
                  {target || "No location yet"}
                </span>
              </div>
              <p className="text-[11px] text-neutral-500">
                Put it on your USB stick or SSD to carry it with Arkiv. Only the encrypted files are stored there.
              </p>
            </div>
            <div className="space-y-2">
              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <PasswordInput id="vault-pw" label="Password" value={pw} onChange={setPw} showMeter autoComplete="new-password" autoFocus />
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    const g = generatePassphrase(5);
                    setPw(g);
                    setPw2(g);
                    const copied = await copySensitive(g, 30_000);
                    toast.success(
                      copied
                        ? "Strong passphrase generated & copied (clears in 30s)."
                        : "Strong passphrase generated. Save it somewhere safe.",
                    );
                  }}
                  title="Generate a strong random 5-word passphrase"
                  className={`${btn} h-[38px] shrink-0`}
                >
                  <Sparkles className="w-3.5 h-3.5 text-emerald-400" /> Generate
                </button>
              </div>
              <PasswordInput id="vault-pw2" label="Repeat password" value={pw2} onChange={setPw2} autoComplete="new-password" />
            </div>
            {pw && bits < 60 && !keyfile && (
              <p className="text-[11px] text-amber-300">
                Longer is stronger: four or five random words (“plank orbit maple sunny drift”) are hard to guess and easy to remember.
              </p>
            )}
            <KeyfilePicker value={keyfile} onChange={setKeyfile} allowCreate />
            <p className="text-[11px] text-neutral-500 -mt-2">
              With a key file, unlocking needs both the password and that file, like a physical key. Keep it away from the secure folder.
            </p>
          </div>

          <div className="space-y-4">
            <fieldset className="space-y-2">
              <legend className="text-xs text-neutral-400 mb-1.5">Encryption</legend>
              <Choice
                name="suite"
                checked={suite === "standard"}
                onSelect={() => setSuite("standard")}
                title="Strong: XChaCha20-Poly1305"
                detail="256-bit keys, fast on every computer."
              />
              <Choice
                name="suite"
                checked={suite === "cascade"}
                onSelect={() => setSuite("cascade")}
                title="Maximum: AES-256 + XChaCha20 cascade"
                detail="Two independent ciphers. Your files stay safe even if one is ever broken. A bit slower."
              />
            </fieldset>
            <fieldset className="space-y-2">
              <legend className="text-xs text-neutral-400 mb-1.5">Password protection (Argon2id)</legend>
              <Choice
                name="strength"
                checked={strength === "standard"}
                onSelect={() => setStrength("standard")}
                title="Standard: 256 MB"
                detail="Unlocks in about a second."
              />
              <Choice
                name="strength"
                checked={strength === "maximum"}
                onSelect={() => setStrength("maximum")}
                title="Maximum: 1 GB"
                detail="Makes guessing your password far costlier. Unlocking takes a few seconds and needs 1 GB of free memory."
              />
            </fieldset>
            <div className="flex gap-2 p-2.5 rounded-md border border-neutral-800 bg-neutral-950/60 text-[11px] text-neutral-400">
              <ShieldCheck className="w-4 h-4 shrink-0 text-emerald-400" />
              <span>
                Quantum-resistant: every key is a 256-bit symmetric key. Quantum computers can at best halve that strength, which
                still leaves 128 bits, far out of reach. File names, folders and sizes are encrypted too.
              </span>
            </div>
          </div>
        </div>

        <label className="flex gap-2.5 p-3 rounded-md border border-amber-800/70 bg-amber-950/30 text-xs text-amber-100 cursor-pointer">
          <input
            type="checkbox"
            checked={understood}
            onChange={(e) => setUnderstood(e.target.checked)}
            className="mt-0.5 accent-amber-500"
          />
          <span>
            I understand that if I forget the password{keyfile ? " or lose the key file" : ""}, these files cannot be recovered. Nobody,
            including Arkiv, can reset it.
          </span>
        </label>

        {error && (
          <p role="alert" className="text-xs text-red-400">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={btnPrimary} disabled={busy || problems.length > 0} title={problems[0]}>
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FolderLock className="w-3.5 h-3.5" />}
            {busy ? "Creating…" : "Create secure folder"}
          </button>
        </div>
      </form>
    </Modal>
  );
};

const UnlockModal: React.FC<{ vault: VaultInfo; onClose: () => void; onUnlocked: (v: VaultInfo) => void }> = ({
  vault,
  onClose,
  onUnlocked,
}) => {
  const [pw, setPw] = useState("");
  const [keyfile, setKeyfile] = useState<string | null>(null);
  const [totpCode, setTotpCode] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [cooldown, setCooldown] = useState(vault.lockoutRemainingSecs || 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = window.setInterval(() => setCooldown((c) => (c <= 1 ? 0 : c - 1)), 1000);
    return () => window.clearInterval(id);
  }, [cooldown > 0]);

  const needsTotp = !!vault.usesTotp;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || cooldown > 0) return;
    setBusy(true);
    setError(null);
    try {
      onUnlocked(await unlockVault(vault.path, pw, keyfile, needsTotp ? totpCode.trim() : null));
    } catch (err) {
      const msg = errorMessage(err);
      setError(msg);
      const waitMatch = /try again in (\d+)\s*s/i.exec(msg);
      if (waitMatch) setCooldown(Number(waitMatch[1]));
      setPw("");
      setTotpCode("");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`Unlock “${vault.label}”`} icon={<Lock className="w-4 h-4 text-amber-400" />} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <PasswordInput id="unlock-pw" label="Password" value={pw} onChange={setPw} autoFocus />
        {vault.usesKeyfile && <KeyfilePicker value={keyfile} onChange={setKeyfile} required />}
        {needsTotp && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="unlock-totp" className="text-neutral-400 flex items-center gap-1">
                {useRecovery ? (
                  <>
                    <KeyRound className="w-3.5 h-3.5 text-amber-400" /> Recovery code
                  </>
                ) : (
                  <>
                    <Smartphone className="w-3.5 h-3.5 text-emerald-400" /> 6-digit authenticator code
                  </>
                )}
              </label>
              <button
                type="button"
                onClick={() => {
                  setUseRecovery((v) => !v);
                  setTotpCode("");
                }}
                className="text-[11px] text-emerald-400 hover:text-emerald-300"
              >
                {useRecovery ? "Use 6-digit code" : "Use recovery code"}
              </button>
            </div>
            <input
              id="unlock-totp"
              type="text"
              inputMode={useRecovery ? "text" : "numeric"}
              autoComplete="one-time-code"
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value)}
              placeholder={useRecovery ? "XXXX-XXXX" : "000 000"}
              className={`${inputCls} font-mono text-center ${useRecovery ? "uppercase tracking-widest" : "tracking-[0.25em]"}`}
            />
          </div>
        )}
        {cooldown > 0 && (
          <p role="status" className="text-xs text-amber-400">
            Too many failed attempts. Wait {cooldown}s before trying again.
          </p>
        )}
        {error && (
          <p role="alert" className="text-xs text-red-400">
            {error}
          </p>
        )}
        {busy && vault.kdfMemoryMib >= 1024 && <p className="text-[11px] text-neutral-500">Maximum protection: this takes a few seconds…</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className={btnPrimary}
            disabled={busy || cooldown > 0 || !pw || (vault.usesKeyfile && !keyfile) || (needsTotp && !totpCode.trim())}
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LockOpen className="w-3.5 h-3.5" />}
            {busy ? "Unlocking…" : cooldown > 0 ? `Wait ${cooldown}s` : "Unlock"}
          </button>
        </div>
      </form>
    </Modal>
  );
};

const ManageVaultTotpModal: React.FC<{
  vault: VaultInfo;
  onClose: () => void;
  onChanged: () => void;
}> = ({ vault, onClose, onChanged }) => {
  const toast = useToast();
  const [action, setAction] = useState<"regen" | "disable">("regen");
  const [pw, setPw] = useState("");
  const [keyfile, setKeyfile] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newCodes, setNewCodes] = useState<string[] | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (action === "regen") {
        const res = await regenerateVaultRecoveryCodes(vault.path, code.trim());
        setNewCodes(res.recoveryCodes);
        onChanged();
      } else {
        await disableVaultTotp({ path: vault.path, password: pw, keyfile, code: code.trim() });
        toast.success("Offline 2-step verification (TOTP) disabled for this secure folder.");
        onChanged();
        onClose();
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="2-step verification (offline TOTP)" icon={<Smartphone className="w-4 h-4 text-emerald-400" />} onClose={onClose}>
      {newCodes ? (
        <div className="space-y-4">
          <p className="text-xs text-emerald-300">
            Generated 8 fresh recovery codes. Previous codes no longer work — save these offline now.
          </p>
          <div className="grid grid-cols-2 gap-1.5 p-3 rounded-lg bg-neutral-950 border border-neutral-800 font-mono text-xs text-neutral-100">
            {newCodes.map((c) => (
              <div key={c} className="px-2 py-1 rounded bg-neutral-900 border border-neutral-800 text-center">
                {c}
              </div>
            ))}
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className={btn}
              onClick={async () => {
                if (await copySensitive(newCodes.join("\n"), 30_000)) {
                  toast.success("Recovery codes copied (clears in 30s).");
                }
              }}
            >
              Copy all
            </button>
            <button type="button" className={btnPrimary} onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <p className="text-xs text-neutral-400">
            Offline 2-step verification is active ({vault.recoveryCodesRemaining ?? 0} recovery codes left).
          </p>
          <div className="flex gap-1 p-0.5 rounded-lg bg-neutral-950 border border-neutral-800 text-xs">
            <button
              type="button"
              onClick={() => setAction("regen")}
              className={`flex-1 py-1.5 rounded-md ${action === "regen" ? "bg-neutral-800 text-neutral-100 font-medium" : "text-neutral-400"}`}
            >
              New recovery codes
            </button>
            <button
              type="button"
              onClick={() => setAction("disable")}
              className={`flex-1 py-1.5 rounded-md ${action === "disable" ? "bg-red-950/60 text-red-200 font-medium" : "text-neutral-400"}`}
            >
              Disable 2FA
            </button>
          </div>
          {action === "disable" && (
            <>
              <PasswordInput id="totp-dis-pw" label="Vault password" value={pw} onChange={setPw} autoFocus />
              {vault.usesKeyfile && <KeyfilePicker value={keyfile} onChange={setKeyfile} required />}
            </>
          )}
          <div className="space-y-1">
            <label htmlFor="vault-totp-manage-code" className="block text-xs text-neutral-400">
              Current 6-digit authenticator code (or recovery code)
            </label>
            <input
              id="vault-totp-manage-code"
              type="text"
              inputMode="numeric"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="000 000"
              className={`${inputCls} font-mono text-center tracking-[0.25em]`}
            />
          </div>
          {error && (
            <p role="alert" className="text-xs text-red-400">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" className={btn} onClick={onClose}>
              Cancel
            </button>
            <button
              type="submit"
              className={btnPrimary}
              disabled={busy || !code.trim() || (action === "disable" && (!pw || (vault.usesKeyfile && !keyfile)))}
            >
              {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {action === "regen" ? "Generate new codes" : "Disable 2FA"}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
};

const ChangePasswordModal: React.FC<{ vault: VaultInfo; onClose: () => void; onDone: () => void }> = ({ vault, onClose, onDone }) => {
  const toast = useToast();
  const [pw, setPw] = useState("");
  const [keyfile, setKeyfile] = useState<string | null>(null);
  const [npw, setNpw] = useState("");
  const [npw2, setNpw2] = useState("");
  const [nkey, setNkey] = useState<string | null>(null);
  const [strength, setStrength] = useState<VaultStrength>(vault.kdfMemoryMib >= 1024 ? "maximum" : "standard");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const invalid =
    !pw || (vault.usesKeyfile && !keyfile) || npw !== npw2 || (!nkey && npw.length < 8) || !npw;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (invalid) return;
    setBusy(true);
    setError(null);
    try {
      await changeVaultPassword({ path: vault.path, password: pw, keyfile, newPassword: npw, newKeyfile: nkey, strength });
      toast.success("Password changed. Use the new one from now on.");
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Change password" icon={<KeyRound className="w-4 h-4 text-emerald-400" />} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <PasswordInput id="cp-old" label="Current password" value={pw} onChange={setPw} autoFocus />
        {vault.usesKeyfile && <KeyfilePicker value={keyfile} onChange={setKeyfile} required />}
        <hr className="border-neutral-800" />
        <PasswordInput id="cp-new" label="New password" value={npw} onChange={setNpw} showMeter autoComplete="new-password" />
        <PasswordInput id="cp-new2" label="Repeat new password" value={npw2} onChange={setNpw2} autoComplete="new-password" />
        <KeyfilePicker value={nkey} onChange={setNkey} allowCreate />
        <label className="flex items-center gap-2 text-xs text-neutral-300">
          <input
            type="checkbox"
            checked={strength === "maximum"}
            onChange={(e) => setStrength(e.target.checked ? "maximum" : "standard")}
            className="accent-emerald-500"
          />
          Maximum password protection (1 GB, slower to unlock)
        </label>
        <p className="text-[11px] text-neutral-500">Only the key is re-wrapped: this is instant, however many files the folder holds.</p>
        {error && (
          <p role="alert" className="text-xs text-red-400">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={btnPrimary} disabled={busy || invalid}>
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />} Change password
          </button>
        </div>
      </form>
    </Modal>
  );
};

// ==================== Adding files ====================

const AddModal: React.FC<{
  sources: string[];
  folder: string;
  onClose: () => void;
  onConfirm: (removeOriginals: boolean) => void;
}> = ({ sources, folder, onClose, onConfirm }) => {
  const [remove, setRemove] = useState(false);
  return (
    <Modal title={`Encrypt ${sources.length === 1 ? "1 item" : `${sources.length} items`}`} icon={<FilePlus className="w-4 h-4 text-emerald-400" />} onClose={onClose}>
      <div className="space-y-4">
        <ul className="max-h-32 overflow-y-auto text-[11px] font-mono text-neutral-400 space-y-0.5">
          {sources.slice(0, 50).map((s) => (
            <li key={s} className="truncate" title={s}>
              {s}
            </li>
          ))}
          {sources.length > 50 && <li>…and {sources.length - 50} more</li>}
        </ul>
        <p className="text-xs text-neutral-300">
          Into: <span className="font-mono text-neutral-100">{folder ? `/${folder}` : "the top level"}</span>. Folders keep their structure.
        </p>
        <label className="flex gap-2.5 p-3 rounded-md border border-neutral-800 text-xs text-neutral-200 cursor-pointer">
          <input type="checkbox" checked={remove} onChange={(e) => setRemove(e.target.checked)} className="mt-0.5 accent-emerald-500" />
          <span>
            Remove the unencrypted originals afterwards
            <span className="block text-[11px] text-neutral-500 mt-0.5">
              Each file is checked in its encrypted form before its original is overwritten and deleted. On SSDs and USB sticks
              the drive itself may keep old copies in spare blocks, so for highly sensitive files, also encrypt the whole drive
              (BitLocker, FileVault, LUKS).
            </span>
          </span>
        </label>
        <div className="flex justify-end gap-2">
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} onClick={() => onConfirm(remove)} autoFocus>
            <Lock className="w-3.5 h-3.5" /> {remove ? "Encrypt and remove originals" : "Encrypt"}
          </button>
        </div>
      </div>
    </Modal>
  );
};

const PromptModal: React.FC<{
  title: string;
  label: string;
  initial: string;
  confirmLabel: string;
  hint?: string;
  onClose: () => void;
  onSubmit: (v: string) => Promise<void>;
}> = ({ title, label, initial, confirmLabel, hint, onClose, onSubmit }) => {
  const [v, setV] = useState(initial);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await onSubmit(v);
            onClose();
          } catch (x) {
            setErr(errorMessage(x));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label htmlFor="vault-prompt" className="block text-xs text-neutral-400">
          {label}
        </label>
        <input id="vault-prompt" className={inputCls} value={v} onChange={(e) => setV(e.target.value)} autoFocus />
        {hint && <p className="text-[11px] text-neutral-500">{hint}</p>}
        {err && (
          <p role="alert" className="text-xs text-red-400">
            {err}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={btnPrimary} disabled={busy}>
            {confirmLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
};

// ==================== Preview ====================

const PreviewModal: React.FC<{ vault: VaultInfo; entry: VaultEntry; onClose: () => void }> = ({ vault, entry, onClose }) => {
  const [src, setSrc] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ext = extOf(entry.name);
  useEffect(() => {
    let url: string | null = null;
    const isImage = !!IMAGE_MIME[ext];
    const isText = TEXT_EXT.has(ext);
    if (!isImage && !isText) {
      setError("No preview for this kind of file. Save a decrypted copy to open it.");
      return;
    }
    if (isImage && entry.size > 32 * 1024 * 1024) {
      setError("Too large to preview. Save a decrypted copy to open it.");
      return;
    }
    previewVaultEntry(vault.path, entry.id, isImage ? 32 * 1024 * 1024 : 256 * 1024)
      .then((b64) => {
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        if (isImage) {
          // Kept in memory only; revoked on close.
          url = URL.createObjectURL(new Blob([bytes], { type: IMAGE_MIME[ext] }));
          setSrc(url);
        } else {
          setText(new TextDecoder().decode(bytes));
        }
      })
      .catch((e) => setError(errorMessage(e)));
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [vault.path, entry.id, entry.size, ext]);
  return (
    <Modal title={entry.name} onClose={onClose} wide>
      {error ? (
        <p className="text-xs text-neutral-400">{error}</p>
      ) : src ? (
        <img src={src} alt={entry.name} className="max-h-[70vh] mx-auto rounded" />
      ) : text !== null ? (
        <pre className="max-h-[70vh] overflow-auto text-[11px] text-neutral-200 whitespace-pre-wrap font-mono">{text}</pre>
      ) : (
        <div className="flex items-center gap-2 text-xs text-neutral-500">
          <Loader2 className="w-3.5 h-3.5 animate-spin" /> Decrypting…
        </div>
      )}
      <p className="mt-3 text-[11px] text-neutral-500">Decrypted in memory only. Nothing is written to disk.</p>
    </Modal>
  );
};

// ==================== Open vault ====================

type Dialog =
  | { kind: "add"; sources: string[] }
  | { kind: "move"; ids: string[] }
  | { kind: "rename"; entry: VaultEntry }
  | { kind: "renameVault" }
  | { kind: "password" }
  | { kind: "totpSetup" }
  | { kind: "totpManage" }
  | { kind: "delete"; ids: string[] }
  | { kind: "forget" }
  | { kind: "preview"; entry: VaultEntry }
  | null;

const OpenVault: React.FC<{ vault: VaultInfo; onChanged: () => void; onLocked: () => void }> = ({ vault, onChanged, onLocked }) => {
  const toast = useToast();
  const [tab, setTab] = useState<"files" | "totp">("files");
  const [entries, setEntries] = useState<VaultEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [folder, setFolder] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<Dialog>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      setEntries(await listVault(vault.path));
    } catch (e) {
      toast.error(errorMessage(e));
      onLocked();
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vault.path]);

  useEffect(() => {
    setFolder("");
    setSelected(new Set());
    setLoading(true);
    void load();
  }, [load]);

  const q = query.trim().toLowerCase();
  const { subfolders, files } = useMemo(() => {
    if (q) {
      return {
        subfolders: [] as { name: string; count: number; bytes: number }[],
        files: entries.filter((e) => e.name.toLowerCase().includes(q) || e.folder.toLowerCase().includes(q)),
      };
    }
    const subs = new Map<string, { count: number; bytes: number }>();
    const here: VaultEntry[] = [];
    const prefix = folder ? folder + "/" : "";
    for (const e of entries) {
      if (e.folder === folder) here.push(e);
      else if (!folder || e.folder.startsWith(prefix)) {
        const rest = folder ? e.folder.slice(prefix.length) : e.folder;
        const top = rest.split("/")[0];
        const s = subs.get(top) || { count: 0, bytes: 0 };
        s.count++;
        s.bytes += e.size;
        subs.set(top, s);
      }
    }
    return {
      subfolders: [...subs.entries()].map(([name, s]) => ({ name, ...s })).sort((a, b) => a.name.localeCompare(b.name)),
      files: here,
    };
  }, [entries, folder, q]);

  const totalBytes = useMemo(() => entries.reduce((n, e) => n + e.size, 0), [entries]);
  const selIds = [...selected];
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const allHere = files.length > 0 && files.every((f) => selected.has(f.id));

  const startAdd = async (kind: "files" | "folder") => {
    if (!isTauri()) {
      fileInput.current?.click();
      return;
    }
    const picked =
      kind === "files" ? await pickFiles("Choose files to encrypt") : await pickFolder("Choose a folder to encrypt").then((p) => (p ? [p] : []));
    if (picked.length) setDialog({ kind: "add", sources: picked });
  };

  const doAdd = async (sources: string[], removeOriginals: boolean) => {
    setDialog(null);
    setProgress("Starting…");
    try {
      const r = await addToVault(vault.path, sources, folder, removeOriginals, (done, total, name) =>
        setProgress(total ? `Encrypting ${Math.min(done + 1, total).toLocaleString()} of ${total.toLocaleString()}${name ? `: ${name}` : ""}` : "Encrypting…"),
      );
      const n = r.added.length;
      if (n) toast.success(`Encrypted ${n.toLocaleString()} ${n === 1 ? "file" : "files"}${r.originalsRemoved ? `; removed ${r.originalsRemoved.toLocaleString()} originals` : ""}`);
      if (r.failed.length) toast.error(`${r.failed.length} not added. ${r.failed[0][0]}: ${r.failed[0][1]}`);
      await load();
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setProgress(null);
    }
  };

  const doExport = async (ids: string[]) => {
    const dest = await pickFolder("Where should the decrypted copies go?");
    if (!dest) {
      if (!isTauri()) toast.error("Saving decrypted copies needs the desktop app.");
      return;
    }
    setProgress(`Decrypting ${ids.length.toLocaleString()} ${ids.length === 1 ? "file" : "files"}…`);
    try {
      const out = await exportFromVault(vault.path, ids, dest, true);
      toast.success(`Saved ${out.length.toLocaleString()} decrypted ${out.length === 1 ? "copy" : "copies"} to ${dest}. They are not protected there.`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setProgress(null);
    }
  };

  const doCheck = async () => {
    setMenu(false);
    setProgress("Checking every file…");
    try {
      const r = await checkVault(vault.path);
      if (r.damaged.length === 0) toast.success(`All ${r.checked.toLocaleString()} files are intact.`);
      else toast.error(`${r.damaged.length} of ${r.checked} files are damaged or were changed: ${r.damaged[0]}`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setProgress(null);
    }
  };

  const crumbs = folder ? folder.split("/") : [];

  return (
    <div className="flex-1 flex flex-col min-w-0">
      {/* Header */}
      <div className="px-5 pt-4 pb-3 border-b border-neutral-800 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <LockOpen className="w-4 h-4 text-emerald-400" />
              <h1 className="text-base font-semibold text-neutral-100 truncate">{vault.label}</h1>
              <span className="px-1.5 py-0.5 rounded-full text-[10px] bg-emerald-950/70 text-emerald-300 border border-emerald-900">Unlocked</span>
            </div>
            <p className="text-[11px] text-neutral-500 mt-0.5">
              {entries.length.toLocaleString()} files · {formatBytes(totalBytes)} · {vault.suiteLabel} · Argon2id {vault.kdfMemoryMib >= 1024 ? `${vault.kdfMemoryMib / 1024} GB` : `${vault.kdfMemoryMib} MB`}
              {vault.usesKeyfile ? " + key file" : ""}
              {vault.usesTotp ? " + offline 2FA" : ""}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" className={btnPrimary} onClick={() => void startAdd("files")} disabled={!!progress}>
              <FilePlus className="w-3.5 h-3.5" /> Add files
            </button>
            {isTauri() && (
              <button type="button" className={btn} onClick={() => void startAdd("folder")} disabled={!!progress}>
                <FolderPlus className="w-3.5 h-3.5" /> Add a folder
              </button>
            )}
            <button
              type="button"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-amber-700 text-xs font-medium text-amber-200 hover:bg-amber-950/40"
              onClick={async () => {
                await lockVault(vault.path);
                onLocked();
              }}
            >
              <Lock className="w-3.5 h-3.5" /> Lock
            </button>
            <div className="relative">
              <button type="button" className={btn} aria-label="More actions" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>
                <MoreHorizontal className="w-3.5 h-3.5" />
              </button>
              {menu && (
                <div role="menu" className="absolute right-0 mt-1 w-56 z-20 py-1 rounded-md border border-neutral-700 bg-neutral-900 shadow-xl text-xs" onMouseLeave={() => setMenu(false)}>
                  {[
                    {
                      label: vault.usesTotp ? "2-step verification (active)…" : "Set up 2-step verification (TOTP)…",
                      icon: Smartphone,
                      on: () => setDialog({ kind: vault.usesTotp ? "totpManage" : "totpSetup" }),
                    },
                    { label: "Change password…", icon: KeyRound, on: () => setDialog({ kind: "password" }) },
                    { label: "Rename…", icon: PenLine, on: () => setDialog({ kind: "renameVault" }) },
                    { label: "Check every file", icon: ShieldCheck, on: () => void doCheck() },
                    { label: "Remove from this list…", icon: X, on: () => setDialog({ kind: "forget" }) },
                  ].map((m) => (
                    <button
                      key={m.label}
                      role="menuitem"
                      type="button"
                      className="w-full flex items-center gap-2 px-3 py-1.5 text-left text-neutral-300 hover:bg-neutral-800 hover:text-white"
                      onClick={() => {
                        setMenu(false);
                        m.on();
                      }}
                    >
                      <m.icon className="w-3.5 h-3.5" /> {m.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Files vs Offline 2FA Authenticator tabs + breadcrumbs/search */}
        <div className="flex flex-wrap items-center gap-3 justify-between">
          <div className="flex items-center gap-3 min-w-0">
            <div className="inline-flex p-0.5 rounded-lg bg-neutral-950 border border-neutral-800 text-xs shrink-0" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={tab === "files"}
                onClick={() => setTab("files")}
                className={`px-2.5 py-1 rounded-md flex items-center gap-1.5 transition-colors ${
                  tab === "files" ? "bg-neutral-800 text-neutral-100 font-medium" : "text-neutral-400 hover:text-neutral-200"
                }`}
              >
                <Folder className="w-3.5 h-3.5" /> Files
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "totp"}
                onClick={() => setTab("totp")}
                className={`px-2.5 py-1 rounded-md flex items-center gap-1.5 transition-colors ${
                  tab === "totp" ? "bg-neutral-800 text-neutral-100 font-medium" : "text-neutral-400 hover:text-neutral-200"
                }`}
              >
                <Smartphone className="w-3.5 h-3.5 text-emerald-400" /> 2FA Codes (TOTP)
              </button>
            </div>
            {tab === "files" && (
              <nav aria-label="Folder" className="flex items-center gap-1 text-xs min-w-0">
                <button type="button" className={`hover:text-white ${folder ? "text-neutral-400" : "text-neutral-100 font-medium"}`} onClick={() => setFolder("")}>
                  {vault.label}
                </button>
                {crumbs.map((c, i) => (
                  <React.Fragment key={i}>
                    <ChevronRight className="w-3 h-3 text-neutral-600" />
                    <button
                      type="button"
                      className={`truncate hover:text-white ${i === crumbs.length - 1 ? "text-neutral-100 font-medium" : "text-neutral-400"}`}
                      onClick={() => setFolder(crumbs.slice(0, i + 1).join("/"))}
                    >
                      {c}
                    </button>
                  </React.Fragment>
                ))}
              </nav>
            )}
          </div>
          {tab === "files" && (
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-neutral-500" />
              <input
                type="search"
                aria-label="Find in this secure folder"
                placeholder="Find in this secure folder"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="pl-8 pr-3 py-1.5 w-60 rounded-md bg-neutral-950 border border-neutral-800 text-xs text-neutral-200 placeholder-neutral-600 focus:outline-none focus:border-emerald-700"
              />
            </div>
          )}
        </div>
      </div>

      {tab === "totp" ? (
        <div className="flex-1 overflow-y-auto p-5">
          <VaultAuthenticator vaultPath={vault.path} />
        </div>
      ) : (
        <>

      {/* Selection bar / progress */}
      {(selIds.length > 0 || progress) && (
        <div className="px-5 py-2 border-b border-neutral-800 bg-neutral-900/70 flex flex-wrap items-center gap-2 text-xs">
          {progress ? (
            <span className="flex items-center gap-2 text-neutral-300" role="status">
              <Loader2 className="w-3.5 h-3.5 animate-spin" /> {progress}
            </span>
          ) : (
            <>
              <span className="text-neutral-300 mr-1">{selIds.length.toLocaleString()} selected</span>
              <button type="button" className={btn} onClick={() => void doExport(selIds)}>
                <Download className="w-3.5 h-3.5" /> Save decrypted copy…
              </button>
              <button type="button" className={btn} onClick={() => setDialog({ kind: "move", ids: selIds })}>
                <FolderInput className="w-3.5 h-3.5" /> Move to folder…
              </button>
              {selIds.length === 1 && (
                <button
                  type="button"
                  className={btn}
                  onClick={() => {
                    const e = entries.find((x) => x.id === selIds[0]);
                    if (e) setDialog({ kind: "rename", entry: e });
                  }}
                >
                  <PenLine className="w-3.5 h-3.5" /> Rename…
                </button>
              )}
              <button type="button" className={`${btn} hover:!bg-red-950/50 hover:!text-red-200`} onClick={() => setDialog({ kind: "delete", ids: selIds })}>
                <Trash2 className="w-3.5 h-3.5" /> Delete
              </button>
              <button type="button" className="ml-auto text-neutral-500 hover:text-neutral-200" onClick={() => setSelected(new Set())}>
                Clear selection
              </button>
            </>
          )}
        </div>
      )}

      {/* Listing */}
      <div className="flex-1 overflow-y-auto">
        {loading ? (
          <div className="p-5 flex items-center gap-2 text-xs text-neutral-500">
            <Loader2 className="w-3.5 h-3.5 animate-spin" /> Decrypting the file list…
          </div>
        ) : entries.length === 0 ? (
          <div className="m-5 p-8 rounded-lg border border-dashed border-neutral-800 text-center space-y-2">
            <FolderLock className="w-8 h-8 mx-auto text-neutral-600" />
            <p className="text-sm text-neutral-200">This secure folder is empty</p>
            <p className="text-xs text-neutral-500 max-w-sm mx-auto">
              Add files or whole folders. Each one is encrypted, read back and checked before it is stored.
            </p>
            <button type="button" className={`${btnPrimary} mt-2`} onClick={() => void startAdd("files")}>
              <FilePlus className="w-3.5 h-3.5" /> Add files
            </button>
          </div>
        ) : (
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-neutral-950 text-neutral-500 text-left">
              <tr className="border-b border-neutral-800">
                <th className="w-9 pl-5 py-2">
                  <input
                    type="checkbox"
                    aria-label="Select all here"
                    checked={allHere}
                    onChange={() =>
                      setSelected((s) => {
                        const n = new Set(s);
                        files.forEach((f) => (allHere ? n.delete(f.id) : n.add(f.id)));
                        return n;
                      })
                    }
                    className="accent-emerald-500"
                  />
                </th>
                <th className="py-2 font-normal">Name</th>
                {q && <th className="py-2 font-normal">Folder</th>}
                <th className="py-2 font-normal text-right pr-4">Size</th>
                <th className="py-2 font-normal pr-5">Modified</th>
              </tr>
            </thead>
            <tbody>
              {subfolders.map((s) => (
                <tr
                  key={s.name}
                  className="border-b border-neutral-900 hover:bg-neutral-900/70 cursor-pointer"
                  onClick={() => setFolder(joinFolder(folder, s.name))}
                >
                  <td className="pl-5" />
                  <td className="py-2">
                    <span className="flex items-center gap-2 text-neutral-200">
                      <Folder className="w-3.5 h-3.5 text-amber-400/80" /> {s.name}
                      <span className="text-neutral-600">
                        {s.count.toLocaleString()} {s.count === 1 ? "file" : "files"}
                      </span>
                    </span>
                  </td>
                  <td className="py-2 text-right pr-4 text-neutral-500 tabular-nums">{formatBytes(s.bytes)}</td>
                  <td className="pr-5" />
                </tr>
              ))}
              {files.map((e) => {
                const Icon = getKindIcon(kindOfName(e.name));
                const damaged = !e.name;
                return (
                  <tr
                    key={e.id}
                    className={`border-b border-neutral-900 hover:bg-neutral-900/70 ${selected.has(e.id) ? "bg-emerald-950/20" : ""}`}
                    onDoubleClick={() => !damaged && setDialog({ kind: "preview", entry: e })}
                  >
                    <td className="pl-5 py-1.5">
                      <input
                        type="checkbox"
                        aria-label={`Select ${e.name || e.id}`}
                        checked={selected.has(e.id)}
                        onChange={() => toggle(e.id)}
                        className="accent-emerald-500"
                      />
                    </td>
                    <td className="py-1.5">
                      {damaged ? (
                        <span className="flex items-center gap-2 text-red-300">
                          <AlertTriangle className="w-3.5 h-3.5" /> Damaged entry {e.id.slice(0, 8)}
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="flex items-center gap-2 text-neutral-200 hover:text-white text-left"
                          onClick={() => setDialog({ kind: "preview", entry: e })}
                          title="Preview (decrypted in memory)"
                        >
                          <Icon className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
                          <span className="truncate">{e.name}</span>
                        </button>
                      )}
                    </td>
                    {q && <td className="py-1.5 text-neutral-500 font-mono truncate">{e.folder ? `/${e.folder}` : "/"}</td>}
                    <td className="py-1.5 text-right pr-4 text-neutral-400 tabular-nums">{formatBytes(e.size)}</td>
                    <td className="py-1.5 pr-5 text-neutral-500">{fmtDate(e.modified)}</td>
                  </tr>
                );
              })}
              {q && files.length === 0 && (
                <tr>
                  <td colSpan={5} className="p-5 text-neutral-500">
                    Nothing matches “{query}”.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>
        </>
      )}

      {/* Browser preview: pick files with the browser's own picker */}
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        data-testid="vault-file-input"
        onChange={async (ev) => {
          const list = Array.from(ev.target.files || []);
          ev.target.value = "";
          if (!list.length) return;
          const r = await previewAddFiles(vault.path, list, folder);
          toast.success(`Added ${r.added.length} ${r.added.length === 1 ? "file" : "files"} (browser preview: not encrypted)`);
          await load();
          onChanged();
        }}
      />

      {/* Dialogs */}
      {dialog?.kind === "add" && (
        <AddModal sources={dialog.sources} folder={folder} onClose={() => setDialog(null)} onConfirm={(rm) => void doAdd(dialog.sources, rm)} />
      )}
      {dialog?.kind === "move" && (
        <PromptModal
          title={`Move ${dialog.ids.length === 1 ? "1 file" : `${dialog.ids.length} files`}`}
          label="Folder inside the secure folder"
          initial={folder}
          hint="Use / for subfolders, e.g. Taxes/2025. Leave empty for the top level."
          confirmLabel="Move"
          onClose={() => setDialog(null)}
          onSubmit={async (f) => {
            await moveInVault(vault.path, dialog.ids, f);
            setSelected(new Set());
            await load();
          }}
        />
      )}
      {dialog?.kind === "rename" && (
        <PromptModal
          title="Rename"
          label="New name"
          initial={dialog.entry.name}
          confirmLabel="Rename"
          onClose={() => setDialog(null)}
          onSubmit={async (n) => {
            await renameInVault(vault.path, dialog.entry.id, n);
            await load();
          }}
        />
      )}
      {dialog?.kind === "renameVault" && (
        <PromptModal
          title="Rename secure folder"
          label="Name"
          initial={vault.label}
          confirmLabel="Rename"
          hint="Only the name shown in Arkiv changes; the folder on disk keeps its name."
          onClose={() => setDialog(null)}
          onSubmit={async (n) => {
            await renameVault(vault.path, n);
            onChanged();
          }}
        />
      )}
      {dialog?.kind === "password" && <ChangePasswordModal vault={vault} onClose={() => setDialog(null)} onDone={() => setDialog(null)} />}
      {dialog?.kind === "totpSetup" && (
        <TotpSetupModal
          title={`Set up 2FA for “${vault.label}”`}
          subtitle="Offline RFC 6238 TOTP · cryptographically bound to header"
          passwordLabel="Vault password"
          needsKeyfile={vault.usesKeyfile}
          onPickKeyfile={() => pickFile("Choose the vault key file")}
          onBegin={() => beginVaultTotp(vault.path)}
          onVerify={async ({ password, keyfile, secret, code }) => {
            const res = await enableVaultTotp({ path: vault.path, password, keyfile, secret, code });
            return res.recoveryCodes;
          }}
          onClose={() => setDialog(null)}
          onCompleted={() => {
            setDialog(null);
            toast.success("Offline 2-step verification (TOTP) is now active on this secure folder.");
            onChanged();
          }}
        />
      )}
      {dialog?.kind === "totpManage" && (
        <ManageVaultTotpModal
          vault={vault}
          onClose={() => setDialog(null)}
          onChanged={onChanged}
        />
      )}
      {dialog?.kind === "preview" && <PreviewModal vault={vault} entry={dialog.entry} onClose={() => setDialog(null)} />}
      <Confirm
        open={dialog?.kind === "delete"}
        title={`Delete ${dialog?.kind === "delete" && dialog.ids.length === 1 ? "1 file" : `${dialog?.kind === "delete" ? dialog.ids.length : 0} files`} for good?`}
        description="They are removed from the secure folder. This cannot be undone, and there is no trash for encrypted files."
        confirmLabel="Delete"
        isDestructive
        onCancel={() => setDialog(null)}
        onConfirm={async () => {
          if (dialog?.kind !== "delete") return;
          const ids = dialog.ids;
          setDialog(null);
          try {
            const n = await deleteFromVault(vault.path, ids);
            toast.success(`Deleted ${n} ${n === 1 ? "file" : "files"}`);
            setSelected(new Set());
            await load();
            onChanged();
          } catch (e) {
            toast.error(errorMessage(e));
          }
        }}
      />
      <Confirm
        open={dialog?.kind === "forget"}
        title={`Remove “${vault.label}” from this list?`}
        description="It is locked and taken off the list. Its encrypted files stay where they are; open it again any time with “Open…”."
        confirmLabel="Remove from list"
        onCancel={() => setDialog(null)}
        onConfirm={async () => {
          setDialog(null);
          await forgetVault(vault.path);
          onLocked();
          onChanged();
        }}
      />
    </div>
  );
};

// ==================== Page ====================

export const Vault: React.FC = () => {
  const toast = useToast();
  const [vaults, setVaults] = useState<VaultInfo[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [unlocking, setUnlocking] = useState<VaultInfo | null>(null);
  const [autoLock, setAutoLock] = useState(getAutoLockMinutes());

  const load = useCallback(async () => {
    try {
      const list = await listVaults();
      setVaults(list);
      setCurrent((c) => (c && list.some((v) => v.path === c) ? c : list[0]?.path ?? null));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void load();
    const h = () => void load();
    window.addEventListener(VAULTS_LOCKED, h);
    return () => window.removeEventListener(VAULTS_LOCKED, h);
  }, [load]);

  const vault = vaults.find((v) => v.path === current) || null;

  const openExisting = async () => {
    const p = await pickFolder("Choose a secure folder (the folder that holds arkiv-vault.json)");
    if (!p) {
      if (!isTauri()) toast.error("Opening folders needs the desktop app.");
      return;
    }
    try {
      const info = await vaultInfo(p);
      setUnlocking(info);
    } catch {
      toast.error("That folder isn't a secure folder. Pick the folder that contains arkiv-vault.json.");
    }
  };

  const onUnlocked = async (v: VaultInfo) => {
    setUnlocking(null);
    await load();
    setCurrent(v.path);
  };

  return (
    <div id="page-vault" className="flex-1 flex min-h-0 bg-neutral-950 text-neutral-200">
      {/* List of secure folders */}
      <aside aria-label="Secure folders" className="w-64 shrink-0 border-r border-neutral-800 flex flex-col">
        <div className="p-4 pb-3 space-y-2">
          <h2 className="text-sm font-semibold text-neutral-100">Secure folders</h2>
          <div className="flex gap-2">
            <button type="button" className={`${btnPrimary} flex-1 justify-center`} onClick={() => setCreating(true)}>
              <Plus className="w-3.5 h-3.5" /> New
            </button>
            <button type="button" className={`${btn} flex-1 justify-center whitespace-nowrap`} onClick={() => void openExisting()} title="Open an existing secure folder">
              <FolderOpen className="w-3.5 h-3.5" /> Open…
            </button>
          </div>
        </div>
        <ul className="flex-1 overflow-y-auto px-2 space-y-0.5">
          {vaults.map((v) => (
            <li key={v.path}>
              <button
                type="button"
                onClick={() => {
                  setCurrent(v.path);
                  if (v.available && !v.unlocked) setUnlocking(v);
                }}
                className={`w-full flex items-start gap-2.5 px-2.5 py-2 rounded-md text-left ${
                  v.path === current ? "bg-neutral-800/80" : "hover:bg-neutral-900"
                }`}
              >
                {v.unlocked ? (
                  <LockOpen className="w-4 h-4 mt-0.5 text-emerald-400 shrink-0" />
                ) : (
                  <Lock className={`w-4 h-4 mt-0.5 shrink-0 ${v.available ? "text-amber-400" : "text-neutral-600"}`} />
                )}
                <span className="min-w-0">
                  <span className="block text-xs font-medium text-neutral-100 truncate">{v.label}</span>
                  <span className="block text-[10px] text-neutral-500 truncate" title={v.path}>
                    {!v.available ? "Drive not connected" : `${v.entries.toLocaleString()} files · ${v.unlocked ? "unlocked" : "locked"}`}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
        <div className="p-4 border-t border-neutral-800 space-y-1.5">
          <label htmlFor="vault-autolock" className="block text-[11px] text-neutral-500">
            Lock automatically when idle
          </label>
          <select
            id="vault-autolock"
            value={autoLock}
            onChange={(e) => {
              const n = Number(e.target.value);
              setAutoLock(n);
              setAutoLockMinutes(n);
            }}
            className="w-full px-2 py-1.5 rounded-md bg-neutral-950 border border-neutral-800 text-xs text-neutral-200"
          >
            {[1, 5, 10, 30, 60].map((m) => (
              <option key={m} value={m}>
                After {m} {m === 1 ? "minute" : "minutes"}
              </option>
            ))}
            <option value={0}>Never</option>
          </select>
          {vaults.some((v) => v.unlocked) && (
            <button
              type="button"
              className={`${btn} w-full justify-center mt-1`}
              onClick={async () => {
                await lockAllVaults();
                await load();
              }}
            >
              <Lock className="w-3.5 h-3.5" /> Lock all
            </button>
          )}
        </div>
      </aside>

      {/* Content */}
      {loading ? (
        <div className="p-5 flex items-center gap-2 text-xs text-neutral-500">
          <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading…
        </div>
      ) : !vault ? (
        <div className="flex-1 overflow-y-auto">
          <div className="max-w-xl mx-auto p-8 space-y-5">
            <div className="w-12 h-12 rounded-xl bg-emerald-950/60 border border-emerald-900 flex items-center justify-center">
              <FolderLock className="w-6 h-6 text-emerald-400" />
            </div>
            <div>
              <h1 className="text-lg font-semibold text-neutral-100">Keep private files encrypted</h1>
              <p className="text-sm text-neutral-400 mt-1">
                A secure folder stores files encrypted, names included. Without your password nobody can open them, even if the USB
                stick or laptop is lost.
              </p>
            </div>
            <ul className="space-y-2 text-xs text-neutral-300">
              {[
                "256-bit XChaCha20-Poly1305, optionally cascaded with AES-256-GCM. Quantum-resistant.",
                "Argon2id password hardening makes guessing slow and expensive.",
                "Optional key file: unlocking then needs the password and the file.",
                "Every file is checked after encrypting; tampering is detected.",
                "Locks itself when you're away, and when you prepare to unplug.",
              ].map((t) => (
                <li key={t} className="flex gap-2">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" /> {t}
                </li>
              ))}
            </ul>
            <div className="flex gap-2">
              <button type="button" className={btnPrimary} onClick={() => setCreating(true)}>
                <Plus className="w-3.5 h-3.5" /> Create a secure folder
              </button>
              <button type="button" className={btn} onClick={() => void openExisting()}>
                <FolderOpen className="w-3.5 h-3.5" /> Open an existing one
              </button>
            </div>
          </div>
        </div>
      ) : !vault.available ? (
        <div className="flex-1 p-8 text-center space-y-2">
          <Lock className="w-8 h-8 mx-auto text-neutral-600" />
          <p className="text-sm text-neutral-200">“{vault.label}” is on a drive that isn't connected</p>
          <p className="text-xs text-neutral-500 font-mono">{vault.path}</p>
        </div>
      ) : vault.unlocked ? (
        <OpenVault
          key={vault.path}
          vault={vault}
          onChanged={() => void load()}
          onLocked={() => void load()}
        />
      ) : (
        <div className="flex-1 flex items-center justify-center p-8">
          <div className="text-center space-y-3">
            <Lock className="w-10 h-10 mx-auto text-amber-400" />
            <div>
              <p className="text-sm font-medium text-neutral-100">“{vault.label}” is locked</p>
              <p className="text-xs text-neutral-500 mt-0.5">
                {vault.entries.toLocaleString()} encrypted files · {vault.suiteLabel}
              </p>
            </div>
            <button type="button" className={btnPrimary} onClick={() => setUnlocking(vault)}>
              <LockOpen className="w-3.5 h-3.5" /> Unlock
            </button>
          </div>
        </div>
      )}

      {creating && (
        <CreateVaultModal
          onClose={() => setCreating(false)}
          onCreated={async (v) => {
            setCreating(false);
            await load();
            setCurrent(v.path);
          }}
        />
      )}
      {unlocking && <UnlockModal vault={unlocking} onClose={() => setUnlocking(null)} onUnlocked={(v) => void onUnlocked(v)} />}
    </div>
  );
};

export default Vault;
