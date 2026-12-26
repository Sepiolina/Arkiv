import React, { useEffect, useState } from "react";
import { Overlay } from "./Overlay";
import { AlertTriangle, Flame, Loader2, X } from "lucide-react";
import { errorMessage } from "../api";
import { formatBytes } from "../format";
import { openLook } from "../quickLook";
import type { FileRow, ShredMethod, ShredReport } from "../types";
import { FileThumb } from "./FileThumb";

export interface ShredDialogProps {
  open: boolean;
  /** e.g. "Safely delete 3 files?" */
  title: string;
  /** What will be destroyed, for the list in the dialog. */
  items: { name: string; size?: number; file?: FileRow }[];
  /** Totals when known (folders are counted by the backend). */
  summary?: { files: number; folders?: number; bytes: number };
  /** Items that will be skipped, with why. */
  refused?: [string, string][];
  run: (method: ShredMethod, onProgress: (done: number, total: number, name: string) => void) => Promise<ShredReport>;
  onClose: () => void;
  onDone: (report: ShredReport) => void;
}

export const describeShred = (r: ShredReport) => {
  const parts = [`${r.files.toLocaleString()} ${r.files === 1 ? "file" : "files"}`];
  if (r.folders) parts.push(`${r.folders.toLocaleString()} ${r.folders === 1 ? "folder" : "folders"}`);
  return `Safely deleted ${parts.join(" and ")} (${formatBytes(r.bytes)})`;
};

/**
 * Confirmation for safe delete (overwrite, then delete). Unlike the trash it
 * cannot be undone, so it asks for an explicit acknowledgement and explains
 * what overwriting can and cannot do.
 */
export const ShredDialog: React.FC<ShredDialogProps> = ({ open, title, items, summary, refused, run, onClose, onDone }) => {
  const [method, setMethod] = useState<ShredMethod>("quick");
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setAck(false);
      setBusy(false);
      setProgress(null);
      setError(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, busy, onClose]);

  if (!open) return null;

  const bytes = summary?.bytes ?? items.reduce((n, i) => n + (i.size || 0), 0);
  const fileCount = summary?.files ?? items.length;
  const nothing = fileCount === 0 && !(summary?.folders);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await run(method, (done, total, name) => setProgress({ done, total, name }));
      onDone(r);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  const pct = progress && progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0;

  return (
    <Overlay
      aria-labelledby="shred-title"
      onMouseDown={() => !busy && onClose()}
    >
      <div
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto bg-neutral-900 border border-neutral-800 rounded-xl shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-neutral-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-red-950/80 border border-red-800/80 text-red-400 flex items-center justify-center">
              <Flame className="w-4 h-4" />
            </div>
            <h2 id="shred-title" className="text-sm font-semibold text-neutral-100">
              {title}
            </h2>
          </div>
          {!busy && (
            <button type="button" aria-label="Close" onClick={onClose} className="p-1 rounded text-neutral-500 hover:text-neutral-200">
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="p-5 space-y-4">
          <p className="text-xs text-neutral-300">
            {fileCount.toLocaleString()} {fileCount === 1 ? "file" : "files"}
            {summary?.folders ? ` in ${summary.folders.toLocaleString()} ${summary.folders === 1 ? "folder" : "folders"}` : ""} ·{" "}
            {formatBytes(bytes)}. Their contents are overwritten, then they are renamed and deleted.{" "}
            <strong className="text-neutral-100">This can't be undone</strong>, not even from History.
          </p>

          {items.length > 0 && (
            <ul className="tabular-nums max-h-40 overflow-y-auto rounded-md border border-neutral-800 bg-neutral-950/60 px-3 py-2 text-[12px] text-neutral-400 space-y-0.5">
              {items.slice(0, 50).map((i, k) => (
                <li key={k} className="flex items-center justify-between gap-3">
                  {i.file && (
                    <FileThumb
                      file={i.file}
                      className="w-8 h-8 rounded"
                      onLook={() => openLook(items.flatMap((x) => x.file ?? []), i.file)}
                    />
                  )}
                  <span className="truncate flex-1" title={i.name}>
                    {i.name}
                  </span>
                  {i.size != null && <span className="shrink-0 text-neutral-500">{formatBytes(i.size)}</span>}
                </li>
              ))}
              {items.length > 50 && <li>…and {(items.length - 50).toLocaleString()} more</li>}
            </ul>
          )}

          {refused && refused.length > 0 && (
            <div className="text-[12px] text-amber-300 space-y-0.5">
              {refused.map(([p, why]) => (
                <div key={p}>
                  Skipped <span className="tabular-nums ">{p}</span>: {why}
                </div>
              ))}
            </div>
          )}

          <fieldset className="space-y-2" disabled={busy}>
            <legend className="text-xs text-neutral-400 mb-1.5">Method</legend>
            {(
              [
                ["quick", "Quick: 1 pass of random data", "Enough for any modern drive. Fastest."],
                ["thorough", "Thorough: 3 passes (zeros, ones, random)", "Takes three times as long. For older hard disks or policies that require it."],
              ] as [ShredMethod, string, string][]
            ).map(([id, label, hint]) => (
              <label
                key={id}
                className={`flex gap-2.5 p-2.5 rounded-md border cursor-pointer ${
                  method === id ? "border-red-800 bg-red-950/20" : "border-neutral-800 hover:border-neutral-700"
                }`}
              >
                <input type="radio" name="shred-method" checked={method === id} onChange={() => setMethod(id)} className="mt-0.5 accent-red-500" />
                <span>
                  <span className="block text-xs font-medium text-neutral-100">{label}</span>
                  <span className="block text-[12px] text-neutral-400">{hint}</span>
                </span>
              </label>
            ))}
          </fieldset>

          <div className="flex gap-2 p-2.5 rounded-md border border-neutral-800 bg-neutral-950/60 text-[12px] text-neutral-400">
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400" />
            <span>
              On SSDs and USB sticks the drive may keep old copies in spare blocks, and APFS, Btrfs or ZFS can too. Backups,
              snapshots and cloud sync may also hold copies. For sensitive data, also keep the drive encrypted (BitLocker,
              FileVault, LUKS), or store such files in a secure folder from the start.
            </span>
          </div>

          {busy ? (
            <div role="status" className="space-y-1.5">
              <div className="h-1.5 rounded bg-neutral-800 overflow-hidden">
                <div className="h-full bg-red-500 transition-[width]" style={{ width: `${pct}%` }} />
              </div>
              <div className="flex justify-between text-[12px] text-neutral-400">
                <span className="truncate">{progress?.name ? `Overwriting ${progress.name}` : "Working…"}</span>
                <span>{pct}%</span>
              </div>
            </div>
          ) : (
            <label className="flex gap-2.5 p-3 rounded-md border border-red-900/70 bg-red-950/20 text-xs text-red-100 cursor-pointer">
              <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-0.5 accent-red-500" />
              <span>I understand these files will be destroyed and can't be recovered.</span>
            </label>
          )}

          {error && (
            <p role="alert" className="text-xs text-red-400">
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              className="px-3 py-1.5 rounded-md border border-neutral-700 text-xs text-neutral-300 hover:text-white hover:bg-neutral-800 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void start()}
              disabled={!ack || busy || nothing}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-red-600 hover:bg-red-500 text-xs font-semibold text-white disabled:opacity-50"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Flame className="w-3.5 h-3.5" />}
              {busy ? "Deleting safely…" : "Delete safely"}
            </button>
          </div>
        </div>
      </div>
    </Overlay>
  );
};
