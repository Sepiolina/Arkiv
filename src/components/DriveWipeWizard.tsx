import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ArrowRight, Check, Copy, Flame, FolderOpen, HardDrive, Laptop, Loader2, RotateCcw, X } from "lucide-react";
import {
  arkivLocation,
  copyArkiv,
  errorMessage,
  isTauri,
  pickFolder,
  planTransfer,
  switchToArkivCopy,
  wipeCheck,
  wipeDrive,
} from "../api";
import { formatBytes, formatDuration } from "../format";
import { useToast } from "../toast";
import { getTransferState, startTransfer, stopTransfer, useTransfer } from "../transferStore";
import type { ArkivLocation, DriveInfo, RelocateProgress, ShredMethod, TransferOptions, TransferPlan } from "../types";

/**
 * Guided "empty and wipe a drive" for a drive Arkiv may be running from:
 *
 * 1. Copy Arkiv to this computer and switch to that copy.
 * 2. Copy the drive's files to this computer (each file verified).
 * 3. Wipe the drive (shred everything, optionally overwrite free space).
 * 4. Copy Arkiv back onto the drive and switch to it.
 *
 * Progress is remembered (per drive) so the wizard picks up where it left
 * off after Arkiv restarts as the copy.
 */

const STATE_KEY = "arkiv_wipe_wizard";

export interface WizardState {
  driveId: number;
  mount: string;
  label: string;
  /** Step 1: where the copy of Arkiv on this computer is. */
  pcCopy?: string;
  /** Step 2: where the files went (or "skipped"). */
  filesTo?: string;
  filesCopied?: number;
  filesFailed?: number;
  /** Files the user chose to leave behind after they failed to copy. */
  filesLeftBehind?: number;
  /** Step 3 finished. */
  wiped?: boolean;
  /** Step 4: where Arkiv was copied on the drive. */
  driveCopy?: string;
}

export const loadWizardState = (): WizardState | null => {
  try {
    const raw = localStorage.getItem(STATE_KEY);
    return raw ? (JSON.parse(raw) as WizardState) : null;
  } catch {
    return null;
  }
};
const saveWizardState = (s: WizardState | null) => {
  try {
    if (s) localStorage.setItem(STATE_KEY, JSON.stringify(s));
    else localStorage.removeItem(STATE_KEY);
  } catch {
    /* per-viewer convenience */
  }
};

const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
/** Is `child` the same as or inside `parent`? */
export const isInside = (child: string, parent: string) => {
  const c = norm(child);
  const p = norm(parent);
  return p === "" ? c.startsWith("/") : c === p || c.startsWith(p + "/");
};
const join = (dir: string, name: string) => {
  const sep = dir.includes("\\") ? "\\" : "/";
  return dir.replace(/[\\/]+$/, "") + sep + name;
};
const safeName = (s: string) => s.replace(/[\\/:*?"<>|]+/g, " ").trim() || "Drive";

const btn =
  "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-neutral-700 text-xs text-neutral-200 hover:text-white hover:bg-neutral-800 disabled:opacity-50";
const btnPrimary =
  "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white disabled:opacity-50";
const btnDanger =
  "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-red-600 hover:bg-red-500 text-xs font-semibold text-white disabled:opacity-50";

const ProgressBar: React.FC<{ p: RelocateProgress | null; label: string }> = ({ p, label }) => {
  const pct = p && p.total > 0 ? Math.min(100, Math.round((p.done / p.total) * 100)) : 0;
  return (
    <div role="status" className="space-y-1">
      <div className="h-1.5 rounded bg-neutral-800 overflow-hidden">
        <div className="h-full bg-emerald-500 transition-all" style={{ width: `${pct}%` }} />
      </div>
      <div className="flex justify-between gap-3 text-[11px] text-neutral-400">
        <span className="truncate">
          {label}
          {p?.name ? `: ${p.name}` : "…"}
        </span>
        <span className="shrink-0">
          {p && p.total ? `${formatBytes(p.done)} of ${formatBytes(p.total)}` : ""} {pct}%
        </span>
      </div>
    </div>
  );
};

const Step: React.FC<{
  n: number;
  title: string;
  done: boolean;
  active: boolean;
  icon: React.ReactNode;
  summary?: React.ReactNode;
  children?: React.ReactNode;
}> = ({ n, title, done, active, icon, summary, children }) => (
  <li
    aria-current={active ? "step" : undefined}
    className={`rounded-lg border p-3.5 ${active ? "border-emerald-800 bg-emerald-950/20" : "border-neutral-800 bg-neutral-900/40"}`}
  >
    <div className="flex items-start gap-3">
      <div
        className={`w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-semibold shrink-0 ${
          done ? "bg-emerald-600 text-white" : active ? "bg-neutral-100 text-neutral-900" : "bg-neutral-800 text-neutral-400"
        }`}
      >
        {done ? <Check className="w-3.5 h-3.5" /> : n}
      </div>
      <div className="flex-1 min-w-0 space-y-2">
        <div className="flex items-center gap-2">
          <span className="text-neutral-500">{icon}</span>
          <h3 className={`text-sm font-medium ${active || done ? "text-neutral-100" : "text-neutral-400"}`}>{title}</h3>
        </div>
        {summary && <div className="text-xs text-neutral-400">{summary}</div>}
        {active && children}
      </div>
    </div>
  </li>
);

export const DriveWipeWizard: React.FC<{ drive: DriveInfo; onClose: () => void; onChanged?: () => void }> = ({
  drive,
  onClose,
  onChanged,
}) => {
  const toast = useToast();
  const mount = drive.mountPath || "";
  const label = drive.label || mount;
  const [state, setState] = useState<WizardState>(() => {
    const s = loadWizardState();
    return s && s.driveId === drive.id ? s : { driveId: drive.id, mount, label };
  });
  const [loc, setLoc] = useState<ArkivLocation | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<RelocateProgress | null>(null);
  const [plan, setPlan] = useState<{ dest: string; plan: TransferPlan } | null>(null);
  /** Files the last copy run couldn't copy (they can be retried or left behind). */
  const [leftOver, setLeftOver] = useState<number>(0);
  const transfer = useTransfer();
  const tp = transfer.running?.kind === "copy" ? transfer.running.progress : null;
  const [refusal, setRefusal] = useState<string | null>(null);
  const [method, setMethod] = useState<ShredMethod>("quick");
  const [freeSpace, setFreeSpace] = useState(true);
  const [typed, setTyped] = useState("");
  const [removePcCopy, setRemovePcCopy] = useState(true);

  const update = (patch: Partial<WizardState>) =>
    setState((s) => {
      const n = { ...s, ...patch };
      saveWizardState(n);
      return n;
    });

  const refresh = useCallback(async () => {
    try {
      setLoc(await arkivLocation());
      setRefusal(await wipeCheck(mount));
    } catch (e) {
      setRefusal(errorMessage(e));
    }
  }, [mount]);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && !busy && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [busy, onClose]);

  const onDrive = loc ? isInside(loc.home, mount) || isInside(loc.dataDir, mount) : true;
  const step1 = !!loc && !onDrive;
  const step2 = !!state.filesTo;
  const step3 = !!state.wiped;
  const step4 = !!loc && step3 && isInside(loc.home, mount);
  const active = !step1 ? 1 : !step2 ? 2 : !step3 ? 3 : !step4 ? 4 : 5;

  const run = async (what: string, f: () => Promise<void>) => {
    setBusy(what);
    setProgress(null);
    try {
      await f();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
      setProgress(null);
    }
  };

  // ---- Step 1
  const copyToPc = () =>
    run("Copying Arkiv to this computer", async () => {
      const parent = await pickFolder("Where on this computer should the copy of Arkiv go?");
      if (!parent) return;
      if (isInside(parent, mount)) throw new Error("Pick a folder on this computer, not on the drive you want to empty.");
      const dest = join(parent, "Arkiv");
      await copyArkiv(dest, setProgress);
      update({ pcCopy: dest });
      toast.success("Arkiv and its catalog are copied to this computer.");
    });

  // ---- Step 2 (the resumable Transfer engine: a stopped copy picks up where it left off)
  const filesOptions = (dest: string): TransferOptions => ({ sources: [mount], dest, contentsOnly: true, onConflict: "keepBoth" });
  const chooseFilesDest = () =>
    run("Checking", async () => {
      const parent = await pickFolder("Where on this computer should the drive's files go?");
      if (!parent) return;
      if (isInside(parent, mount)) throw new Error("Pick a folder on this computer, not on the drive itself.");
      const dest = join(parent, `${safeName(label)} files`);
      setLeftOver(0);
      setPlan({ dest, plan: await planTransfer(filesOptions(dest)) });
    });
  const copyFiles = () =>
    run("Copying files", async () => {
      if (!plan) return;
      const r = await startTransfer(filesOptions(plan.dest));
      if (!r) throw new Error(getTransferState().error || "Another transfer is running. Wait for it to finish, or stop it on the Transfer page.");
      const copied = r.copiedFiles + r.alreadyFiles;
      if (r.cancelled) {
        toast.success("Stopped. Copy again to continue where it left off.");
      } else if (r.failedCount + r.skippedCount === 0) {
        update({ filesTo: plan.dest, filesCopied: copied, filesFailed: 0 });
        setPlan(null);
        toast.success(`All ${copied.toLocaleString()} files are copied and checked (${formatBytes(r.copiedBytes + r.alreadyBytes)}).`);
        return;
      } else {
        setLeftOver(r.failedCount + r.skippedCount);
        const first = r.failed[0] ? `${r.failed[0][0]}: ${r.failed[0][1]}` : `${r.skipped[0]}: skipped`;
        toast.error(`${r.failedCount + r.skippedCount} files could not be copied. First: ${first}`);
      }
      setPlan({ dest: plan.dest, plan: await planTransfer(filesOptions(plan.dest)) });
    });
  const leaveBehind = () => {
    if (!plan) return;
    update({ filesTo: plan.dest, filesCopied: plan.plan.doneFiles, filesFailed: 0, filesLeftBehind: leftOver });
    setPlan(null);
    setLeftOver(0);
  };

  // ---- Step 3
  const confirmWord = label.trim();
  const canWipe = !refusal && typed.trim() === confirmWord && !(state.filesFailed && state.filesFailed > 0 && state.filesTo !== "skipped");
  const wipe = () =>
    run("Wiping", async () => {
      const r = await wipeDrive(mount, method, freeSpace, setProgress);
      update({ wiped: true });
      onChanged?.();
      const parts = [`Shredded ${r.shred.files.toLocaleString()} files`];
      if (r.freeSpaceOverwritten) parts.push(`overwrote ${formatBytes(r.freeSpaceOverwritten)} of free space`);
      if (r.shred.failed.length) toast.error(`${r.shred.failed.length} items could not be wiped. First: ${r.shred.failed[0][0]}: ${r.shred.failed[0][1]}`);
      else toast.success(`${label} is empty. ${parts.join(", ")}.`);
    });

  // ---- Step 4
  const copyBack = () =>
    run("Copying Arkiv onto the drive", async () => {
      const dest = join(mount, "Arkiv");
      await copyArkiv(dest, setProgress);
      update({ driveCopy: dest });
      toast.success(`Arkiv is on ${label} again.`);
    });
  const finish = () =>
    run("Switching", async () => {
      if (!state.driveCopy) return;
      saveWizardState(null);
      await switchToArkivCopy(state.driveCopy, removePcCopy && !!loc?.isCopy);
    });

  const progressLabel = progress?.stage === "free" ? "Overwriting free space" : progress?.stage === "shred" ? "Shredding" : busy || "";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="wizard-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65"
      onMouseDown={() => !busy && onClose()}
    >
      <div
        className="w-full max-w-2xl max-h-[92vh] overflow-y-auto bg-neutral-900 border border-neutral-800 rounded-xl shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-neutral-800 flex items-center justify-between">
          <div>
            <h2 id="wizard-title" className="text-sm font-semibold text-neutral-100">
              Empty and wipe {label}
            </h2>
            <p className="text-[11px] text-neutral-500">
              Move Arkiv and your files to this computer, wipe the drive, then put Arkiv back. You can stop between steps.
            </p>
          </div>
          {!busy && (
            <button type="button" aria-label="Close" onClick={onClose} className="p-1 rounded text-neutral-500 hover:text-neutral-200">
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {!isTauri() && (
          <p className="mx-5 mt-4 text-xs text-amber-300">This needs the desktop app: the browser can't copy or wipe drives.</p>
        )}

        <ol className="p-5 space-y-3">
          {/* 1 */}
          <Step
            n={1}
            title="Run Arkiv from this computer"
            icon={<Laptop className="w-3.5 h-3.5" />}
            done={step1}
            active={active === 1}
            summary={
              step1
                ? `Arkiv runs from ${loc?.home}.`
                : state.pcCopy
                  ? `Copied to ${state.pcCopy}. Switch to it to continue.`
                  : `Arkiv runs from this drive (${loc?.home ?? "…"}), so it can't wipe it. Copy it (with its catalog, ${formatBytes(loc?.bytes || 0)}) to this computer first.`
            }
          >
            {busy && active === 1 ? (
              <ProgressBar p={progress} label={busy} />
            ) : state.pcCopy ? (
              <div className="flex flex-wrap gap-2">
                <button type="button" className={btnPrimary} onClick={() => void run("Switching", () => switchToArkivCopy(state.pcCopy!, false))}>
                  <ArrowRight className="w-3.5 h-3.5" /> Switch to the copy now
                </button>
                <span className="text-[11px] text-neutral-500 self-center">Arkiv restarts from this computer; open this guide again from Drives.</span>
              </div>
            ) : (
              <button type="button" className={btnPrimary} onClick={() => void copyToPc()} disabled={!!busy || !isTauri()}>
                <Copy className="w-3.5 h-3.5" /> Copy Arkiv to this computer…
              </button>
            )}
          </Step>

          {/* 2 */}
          <Step
            n={2}
            title="Copy the drive's files to this computer"
            icon={<FolderOpen className="w-3.5 h-3.5" />}
            done={step2}
            active={active === 2}
            summary={
              state.filesTo === "skipped"
                ? "Skipped: the files are not needed."
                : state.filesTo
                  ? `${(state.filesCopied || 0).toLocaleString()} files copied and verified to ${state.filesTo}${state.filesFailed ? `; ${state.filesFailed} failed` : ""}${state.filesLeftBehind ? `; ${state.filesLeftBehind} left behind on purpose` : ""}.`
                  : "Every file is read back and compared with the original before the drive is wiped. If the copy stops, it continues where it left off."
            }
          >
            {busy && active === 2 ? (
              <div className="space-y-2">
                <ProgressBar
                  p={tp ? { stage: "copy", done: tp.bytesDone, total: tp.bytesTotal, name: tp.current } : null}
                  label={transfer.running?.stopping ? "Stopping" : busy}
                />
                <div className="flex items-center justify-between gap-3 text-[11px] text-neutral-500">
                  <span>
                    {tp
                      ? `${tp.filesDone.toLocaleString()} of ${tp.filesTotal.toLocaleString()} files${tp.bytesPerSec ? ` · ${formatBytes(tp.bytesPerSec)}/s` : ""}${tp.etaSecs !== null && tp.bytesPerSec ? ` · about ${formatDuration(tp.etaSecs)} left` : ""}`
                      : "Looking through the drive…"}
                  </span>
                  <button type="button" className={btn} disabled={transfer.running?.stopping} onClick={() => void stopTransfer()}>
                    Stop
                  </button>
                </div>
              </div>
            ) : plan ? (
              <div className="space-y-2">
                <p className="text-xs text-neutral-300">
                  {plan.plan.files.toLocaleString()} files, {formatBytes(plan.plan.bytes)} → <span className="font-mono">{plan.dest}</span>
                  {plan.plan.available != null && <span className="text-neutral-500"> ({formatBytes(plan.plan.available)} free there)</span>}
                </p>
                {plan.plan.doneFiles > 0 && (
                  <p className="text-xs text-emerald-300">
                    {plan.plan.doneFiles.toLocaleString()} already copied and checked; {formatBytes(plan.plan.newBytes + plan.plan.checkBytes + plan.plan.conflictBytes)} left.
                  </p>
                )}
                {!plan.plan.enoughSpace && <p className="text-xs text-red-400">Not enough space there. Choose another place.</p>}
                {leftOver > 0 && (
                  <p className="text-xs text-amber-300">
                    {leftOver.toLocaleString()} files couldn't be copied. Copy again to retry them, see the list on the Transfer page, or
                    continue without them.
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  {plan.plan.newFiles + plan.plan.checkFiles + plan.plan.conflictFiles > 0 ? (
                    <button type="button" className={btnPrimary} onClick={() => void copyFiles()} disabled={!plan.plan.enoughSpace}>
                      <Copy className="w-3.5 h-3.5" />{" "}
                      {plan.plan.doneFiles > 0 ? "Continue copying" : `Copy ${plan.plan.files.toLocaleString()} files`}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={btnPrimary}
                      onClick={() => update({ filesTo: plan.dest, filesCopied: plan.plan.doneFiles, filesFailed: 0 })}
                    >
                      <Check className="w-3.5 h-3.5" /> All copied: continue
                    </button>
                  )}
                  {leftOver > 0 && (
                    <button type="button" className={btn} onClick={leaveBehind}>
                      Continue without them
                    </button>
                  )}
                  <button type="button" className={btn} onClick={() => void chooseFilesDest()}>
                    Choose another place…
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <button type="button" className={btnPrimary} onClick={() => void chooseFilesDest()} disabled={!!busy}>
                  <FolderOpen className="w-3.5 h-3.5" /> Choose where to put them…
                </button>
                <button type="button" className={btn} onClick={() => update({ filesTo: "skipped", filesCopied: 0, filesFailed: 0 })}>
                  I don't need the files
                </button>
              </div>
            )}
          </Step>

          {/* 3 */}
          <Step
            n={3}
            title={`Wipe ${label}`}
            icon={<Flame className="w-3.5 h-3.5" />}
            done={step3}
            active={active === 3}
            summary={step3 ? "The drive is empty; its contents were overwritten." : "Every file and folder on the drive is overwritten and deleted."}
          >
            {busy && active === 3 ? (
              <ProgressBar p={progress} label={progressLabel} />
            ) : (
              <div className="space-y-3">
                {refusal && (
                  <p role="alert" className="flex gap-2 text-xs text-amber-300">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" /> {refusal}
                  </p>
                )}
                {!!state.filesFailed && state.filesTo !== "skipped" && (
                  <p className="text-xs text-red-400">
                    {state.filesFailed} files were not copied in step 2. Copy them yourself first, then{" "}
                    <button type="button" className="underline" onClick={() => update({ filesFailed: 0 })}>
                      continue anyway
                    </button>
                    .
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  {(["quick", "thorough"] as ShredMethod[]).map((m) => (
                    <label key={m} className={`flex items-center gap-2 px-2.5 py-1.5 rounded-md border text-xs cursor-pointer ${method === m ? "border-red-800 bg-red-950/20 text-neutral-100" : "border-neutral-800 text-neutral-400"}`}>
                      <input type="radio" name="wipe-method" checked={method === m} onChange={() => setMethod(m)} className="accent-red-500" />
                      {m === "quick" ? "Quick: 1 pass" : "Thorough: 3 passes"}
                    </label>
                  ))}
                </div>
                <label className="flex gap-2 text-xs text-neutral-300">
                  <input type="checkbox" checked={freeSpace} onChange={(e) => setFreeSpace(e.target.checked)} className="mt-0.5 accent-red-500" />
                  <span>
                    Also overwrite the free space (recommended for SSDs and USB sticks)
                    <span className="block text-[11px] text-neutral-500">
                      Fills the drive with random data, then frees it again. This reaches blocks that held files deleted earlier. Takes about as
                      long as writing the whole drive once.
                    </span>
                  </span>
                </label>
                <p className="text-[11px] text-neutral-500">
                  SSDs keep some spare blocks that no program can reach. For a guaranteed clean drive, use the drive maker's “secure erase”
                  tool, or keep the drive encrypted from the start.
                </p>
                <div className="space-y-1">
                  <label htmlFor="wipe-confirm" className="block text-xs text-neutral-400">
                    Type <span className="font-mono text-neutral-100">{confirmWord}</span> to confirm
                  </label>
                  <input
                    id="wipe-confirm"
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                    className="w-full px-3 py-2 rounded-md bg-neutral-950 border border-neutral-700 text-sm text-neutral-100 focus:outline-none focus:border-red-700"
                  />
                </div>
                <button type="button" className={btnDanger} onClick={() => void wipe()} disabled={!canWipe || !!busy}>
                  <Flame className="w-3.5 h-3.5" /> Wipe {label}
                </button>
              </div>
            )}
          </Step>

          {/* 4 */}
          <Step
            n={4}
            title={`Put Arkiv back on ${label}`}
            icon={<HardDrive className="w-3.5 h-3.5" />}
            done={step4}
            active={active === 4}
            summary={
              step4
                ? `Arkiv runs from ${label} again.`
                : state.driveCopy
                  ? `Copied to ${state.driveCopy}.`
                  : `Copies Arkiv and its catalog to ${join(mount, "Arkiv")}.`
            }
          >
            {busy && active === 4 ? (
              <ProgressBar p={progress} label={busy} />
            ) : state.driveCopy ? (
              <div className="space-y-2">
                {loc?.isCopy && (
                  <label className="flex items-center gap-2 text-xs text-neutral-300">
                    <input type="checkbox" checked={removePcCopy} onChange={(e) => setRemovePcCopy(e.target.checked)} className="accent-emerald-500" />
                    Remove the copy of Arkiv on this computer afterwards (its catalog is shredded)
                  </label>
                )}
                <button type="button" className={btnPrimary} onClick={() => void finish()}>
                  <ArrowRight className="w-3.5 h-3.5" /> Switch to Arkiv on {label}
                </button>
              </div>
            ) : (
              <button type="button" className={btnPrimary} onClick={() => void copyBack()} disabled={!!busy}>
                <Copy className="w-3.5 h-3.5" /> Copy Arkiv to {label}
              </button>
            )}
          </Step>
        </ol>

        {active === 5 && (
          <p className="px-5 pb-4 text-xs text-emerald-300">All done.</p>
        )}
        <div className="px-5 pb-4 flex justify-between">
          <button
            type="button"
            className="inline-flex items-center gap-1.5 text-[11px] text-neutral-500 hover:text-neutral-300 disabled:opacity-50"
            disabled={!!busy}
            onClick={() => {
              saveWizardState(null);
              setState({ driveId: drive.id, mount, label });
              setPlan(null);
            }}
          >
            <RotateCcw className="w-3 h-3" /> Start over
          </button>
          <button type="button" className={btn} onClick={onClose} disabled={!!busy}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
