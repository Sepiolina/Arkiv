import React, { useCallback, useEffect, useMemo, useState } from "react";
import { usePageShown } from "../components/KeepAlive";
import {
  AlertTriangle,
  ArrowRightLeft,
  Flame,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Usb,
} from "lucide-react";
import {
  addRoot,
  browse,
  errorMessage,
  getStorageInfo,
  isTauri,
  listDrives,
  listRoots,
  mountDrive,
  pickLocalDirectory,
  prepareUnplug,
  removeRoot,
  scanRootWithProgress,
  scanSystemDrives,
  unmountDrive,
} from "../api";
import { ListSkeleton } from "../components/Skeleton";
import { Confirm } from "../components/Confirm";
import { DriveWipeWizard, isInside, loadWizardState } from "../components/DriveWipeWizard";
import { IntegrityHistoryPanel } from "../components/IntegrityHistoryPanel";
import { formatBytes } from "../format";
import { useToast } from "../toast";
import type { DriveInfo, Root, StorageInfo } from "../types";

interface DrivesProps {
  /** Open a drive (and folder) in the Library. */
  onOpen: (volumeId: number, path: string) => void;
  /** Open Transfer with this drive (or folder) as what to copy. */
  onTransfer?: (source: string) => void;
}

/** "just now", "5 minutes ago", "3 days ago". */
export const timeAgo = (ms: number | null | undefined, now = Date.now()): string => {
  if (!ms) return "never";
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return "just now";
  const units: [number, string][] = [
    [60, "minute"],
    [3600, "hour"],
    [86400, "day"],
    [86400 * 30, "month"],
    [86400 * 365, "year"],
  ];
  let unit = units[0];
  for (const u of units) if (s >= u[0]) unit = u;
  const n = Math.floor(s / unit[0]);
  return `${n} ${unit[1]}${n === 1 ? "" : "s"} ago`;
};

interface DriveTotals {
  files: number;
  bytes: number;
}

/** Path of `root` inside its drive, for opening it in the Library. */
const pathInDrive = (root: Root, drive?: DriveInfo) => {
  const mount = (drive?.mountPath || "").replace(/[\\/]+$/, "");
  const p = root.relPath;
  if (mount && p.toLowerCase().startsWith(mount.toLowerCase())) {
    return p.slice(mount.length).replace(/^[\\/]+/, "").replace(/\\/g, "/");
  }
  return p.replace(/^[\\/]+/, "").replace(/\\/g, "/");
};

export const Drives: React.FC<DrivesProps> = ({ onOpen, onTransfer }) => {
  const toast = useToast();
  const [drives, setDrives] = useState<DriveInfo[]>([]);
  const [roots, setRoots] = useState<Root[]>([]);
  const [totals, setTotals] = useState<Record<number, DriveTotals>>({});
  const [storage, setStorage] = useState<StorageInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [wizardDrive, setWizardDrive] = useState<DriveInfo | null>(null);
  const [pendingWizard, setPendingWizard] = useState(() => loadWizardState());
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState<
    { kind: "forget"; drive: DriveInfo } | { kind: "remove"; root: Root } | null
  >(null);

  const setBusyFor = (key: string, msg: string | null) =>
    setBusy((b) => {
      const n = { ...b };
      if (msg) n[key] = msg;
      else delete n[key];
      return n;
    });

  const load = useCallback(async (refreshHardware = false) => {
    try {
      const [d, r, st] = await Promise.all([
        refreshHardware ? scanSystemDrives() : listDrives(),
        listRoots(),
        getStorageInfo().catch(() => null),
      ]);
      setDrives(d);
      setRoots(r);
      setStorage(st);
      // Catalog size per drive: the folder summary of its top level.
      const entries = await Promise.all(
        d.map(async (drive): Promise<[number, DriveTotals]> => {
          try {
            const page = await browse(drive.id, "", "name", null);
            const folders = page.folders || [];
            return [
              drive.id,
              {
                files: (page.total || 0) + folders.reduce((n, f) => n + f.fileCount, 0),
                bytes: (page.totalBytes || 0) + folders.reduce((n, f) => n + f.totalBytes, 0),
              },
            ];
          } catch {
            return [drive.id, { files: 0, bytes: 0 }];
          }
        }),
      );
      setTotals(Object.fromEntries(entries));
    } catch (e) {
      toast.error(`Couldn't read drives: ${errorMessage(e)}`);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void load();
  }, [load]);
  // Drives come and go while the user is elsewhere.
  usePageShown(() => void load());

  const rootsByDrive = useMemo(() => {
    const m = new Map<number, Root[]>();
    for (const r of roots) m.set(r.volumeId, [...(m.get(r.volumeId) || []), r]);
    return m;
  }, [roots]);

  const cataloged = drives.filter((d) => (rootsByDrive.get(d.id)?.length || 0) > 0 || (totals[d.id]?.files || 0) > 0);
  const others = drives.filter((d) => !cataloged.includes(d) && d.connected !== false);

  const scanRoot = async (root: Root) => {
    const key = `root-${root.id}`;
    setBusyFor(key, "Scanning…");
    try {
      const res = await scanRootWithProgress(root.id, (p) => {
        if (p.done) setBusyFor(key, `Scanning: ${p.done.toLocaleString()} files`);
      });
      toast.success(`${root.alias || "Folder"} scanned: ${res.scannedFiles.toLocaleString()} files`);
      await load();
    } catch (e) {
      toast.error(`Scan failed: ${errorMessage(e)}`);
    } finally {
      setBusyFor(key, null);
    }
  };

  /** Pick a folder (optionally on a given drive), add it and scan it. */
  const addFolder = async (busyKey = "add") => {
    setBusyFor(busyKey, "Choose a folder…");
    try {
      const dir = await pickLocalDirectory();
      if (!dir) {
        if (!isTauri()) toast.error("This browser can't open folders. Use Chrome or Edge, or the desktop app.");
        return;
      }
      if (!isTauri() && (await listDrives()).length === 0) await mountDrive("/", "This browser");
      const root = await addRoot(dir.path);
      setBusyFor(busyKey, `Scanning ${dir.name}…`);
      if (isTauri()) await scanRootWithProgress(root.id, () => {});
      toast.success(`Added “${dir.name}”`);
      await load();
    } catch (e) {
      toast.error(`Couldn't add the folder: ${errorMessage(e)}`);
    } finally {
      setBusyFor(busyKey, null);
    }
  };

  /** Catalog a whole detected drive. */
  const catalogDrive = async (d: DriveInfo) => {
    if (!d.mountPath) return;
    const key = `drive-${d.id}`;
    setBusyFor(key, "Adding…");
    try {
      const root = await addRoot(d.mountPath);
      setBusyFor(key, "Scanning…");
      await scanRootWithProgress(root.id, (p) => {
        if (p.done) setBusyFor(key, `Scanning: ${p.done.toLocaleString()} files`);
      });
      toast.success(`${d.label || d.mountPath} added to the catalog`);
      await load();
    } catch (e) {
      toast.error(`Couldn't add the drive: ${errorMessage(e)}`);
    } finally {
      setBusyFor(key, null);
    }
  };

  const doConfirm = async () => {
    if (!confirm) return;
    try {
      if (confirm.kind === "forget") {
        await unmountDrive(confirm.drive.id);
        toast.success(`Forgot ${confirm.drive.label || "the drive"}. Its files on the drive are untouched.`);
      } else {
        await removeRoot(confirm.root.id);
        toast.success(`Stopped cataloging ${confirm.root.alias || "the folder"}. Its files are untouched.`);
      }
      setConfirm(null);
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <div id="page-drives" className="flex-1 overflow-y-auto bg-neutral-950 text-neutral-200">
      <div className="max-w-5xl mx-auto p-5 space-y-5">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-base font-semibold text-neutral-100">Drives</h1>
            <p className="text-xs text-neutral-500">
              Everything in your catalog, by drive. Unplugged drives stay browsable and searchable.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void load(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-neutral-700 text-xs text-neutral-300 hover:text-white hover:bg-neutral-800"
              title="Look for newly connected drives"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Check for drives
            </button>
            <button
              type="button"
              onClick={() => void addFolder()}
              disabled={!!busy.add}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white disabled:opacity-60"
            >
              {busy.add ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FolderPlus className="w-3.5 h-3.5" />}
              {busy.add || "Add a folder"}
            </button>
          </div>
        </div>

        {/* Where Arkiv runs from */}
        {storage?.locationWarning && (
          <div role="alert" className="flex gap-2.5 p-3 rounded-lg border border-amber-800/70 bg-amber-950/40 text-xs text-amber-200">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{storage.locationWarning}</span>
          </div>
        )}
        {storage?.isPortable && (
          <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-lg border border-emerald-900/70 bg-emerald-950/30">
            <div className="flex items-start gap-2.5 min-w-0">
              <Usb className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div className="text-xs font-medium text-neutral-100">Arkiv is running portably</div>
                <div className="text-[12px] text-neutral-400 truncate" title={storage.homeDir}>
                  The app and its catalog are on {storage.homeDir}. Plug it into any computer and carry on.
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void prepareUnplug()}
              className="shrink-0 px-3 py-1.5 rounded-md border border-emerald-700 text-xs font-medium text-emerald-200 hover:bg-emerald-900/40"
            >
              Prepare to unplug
            </button>
          </div>
        )}
        {storage?.isPortable && (() => {
          const home = drives.find((d) => d.mountPath && d.mountPath !== "/" && isInside(storage.homeDir, d.mountPath));
          return home ? (
            <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg border border-neutral-800 bg-neutral-900/40">
              <p className="text-[12px] text-neutral-400">
                Want to clean this drive completely? Arkiv can move itself and your files to this computer, wipe the drive, then
                move back.
              </p>
              <button
                type="button"
                onClick={() => setWizardDrive(home)}
                className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-neutral-700 text-xs text-neutral-200 hover:bg-neutral-800"
              >
                <Flame className="w-3.5 h-3.5 text-red-400" /> Empty and wipe {home.label || "this drive"}…
              </button>
            </div>
          ) : null;
        })()}
        {pendingWizard && !wizardDrive && (
          <div role="status" className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-lg border border-emerald-900/70 bg-emerald-950/30">
            <span className="text-xs text-neutral-200">You were emptying {pendingWizard.label}. Pick up where you left off.</span>
            <button
              type="button"
              onClick={() => {
                const d = drives.find((x) => x.id === pendingWizard.driveId) ||
                  ({ id: pendingWizard.driveId, label: pendingWizard.label, mountPath: pendingWizard.mount } as DriveInfo);
                setWizardDrive(d);
              }}
              className="shrink-0 px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white"
            >
              Continue
            </button>
          </div>
        )}

        {/* Cataloged drives */}
        {loading ? (
          <ListSkeleton rows={3} label="Reading drives" />
        ) : cataloged.length === 0 ? (
          <div className="p-6 rounded-lg border border-dashed border-neutral-800 text-center">
            <p className="text-sm text-neutral-200">Nothing cataloged yet</p>
            <p className="text-xs text-neutral-500 mt-1">
              Add a folder, or catalog one of the drives below. Your files are only read, never changed.
            </p>
          </div>
        ) : (
          <section aria-label="Cataloged drives" className="space-y-3">
            {cataloged.map((d) => {
              const connected = d.connected !== false;
              const t = totals[d.id];
              const driveRoots = rootsByDrive.get(d.id) || [];
              const used = d.totalBytes && d.availableBytes != null ? d.totalBytes - d.availableBytes : null;
              return (
                <article
                  key={d.id}
                  aria-label={d.label || d.mountPath || "Drive"}
                  className="rounded-lg border border-neutral-800 bg-neutral-900/60"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3 p-3.5">
                    <div className="flex items-start gap-3 min-w-0">
                      <div
                        className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 border ${
                          connected ? "bg-neutral-800 border-neutral-700 text-emerald-400" : "bg-neutral-900 border-neutral-800 text-neutral-500"
                        }`}
                      >
                        <HardDrive className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-medium text-neutral-100 truncate">{d.label || d.mountPath || "Drive"}</span>
                          {connected ? (
                            <span className="px-1.5 py-0.5 rounded-full text-[11px] bg-emerald-950/70 text-emerald-300 border border-emerald-900">
                              Connected
                            </span>
                          ) : (
                            <span className="px-1.5 py-0.5 rounded-full text-[11px] bg-neutral-800 text-neutral-400 border border-neutral-700">
                              Not connected · last seen {timeAgo(d.lastSeen)}
                            </span>
                          )}
                        </div>
                        <div className="tabular-nums text-[12px] text-neutral-500 truncate">{d.mountPath}</div>
                        <div className="text-[12px] text-neutral-400 mt-0.5">
                          {t ? `${t.files.toLocaleString()} files · ${formatBytes(t.bytes)} in catalog` : "…"}
                          {connected && d.availableBytes != null && d.totalBytes ? (
                            <span className="text-neutral-500"> · {formatBytes(d.availableBytes)} free of {formatBytes(d.totalBytes)}</span>
                          ) : null}
                        </div>
                        {connected && used != null && d.totalBytes ? (
                          <div className="mt-1.5 h-1 w-48 max-w-full rounded-full bg-neutral-800 overflow-hidden">
                            <div className="h-full bg-emerald-600" style={{ width: `${Math.min(100, (used / d.totalBytes) * 100)}%` }} />
                          </div>
                        ) : null}
                        {!connected && (
                          <p className="text-[12px] text-neutral-500 mt-1">
                            You can still browse, search and tag what's cataloged. Plug it in to open files or scan again;
                            it is recognised under any drive letter.
                          </p>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => onOpen(d.id, "")}
                        className="flex items-center gap-1 px-2.5 py-1 rounded-md border border-neutral-700 text-xs text-neutral-200 hover:bg-neutral-800"
                      >
                        <FolderOpen className="w-3.5 h-3.5" /> Open in Library
                      </button>
                      {connected && d.mountPath && d.mountPath !== "/" && onTransfer && (
                        <button
                          type="button"
                          onClick={() => onTransfer(d.mountPath!)}
                          className="p-1.5 rounded-md text-neutral-500 hover:text-emerald-300 hover:bg-neutral-800"
                          aria-label={`Copy ${d.label || "drive"} to another drive`}
                          title="Copy everything on this drive to this computer (resumable, checked)"
                        >
                          <ArrowRightLeft className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {connected && d.mountPath && d.mountPath !== "/" && (
                        <button
                          type="button"
                          onClick={() => setWizardDrive(d)}
                          className="p-1.5 rounded-md text-neutral-500 hover:text-red-300 hover:bg-neutral-800"
                          aria-label={`Empty and wipe ${d.label || "drive"}`}
                          title="Empty and wipe this drive (moves Arkiv and your files to this computer first)"
                        >
                          <Flame className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {!connected && (
                        <button
                          type="button"
                          onClick={() => setConfirm({ kind: "forget", drive: d })}
                          className="p-1.5 rounded-md text-neutral-500 hover:text-red-400 hover:bg-neutral-800"
                          aria-label={`Forget ${d.label || "drive"}`}
                          title="Forget this drive and its catalog"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {driveRoots.length > 0 && (
                    <ul className="border-t border-neutral-800 divide-y divide-neutral-800/70">
                      {driveRoots.map((r) => {
                        const key = `root-${r.id}`;
                        return (
                          <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <FolderOpen className="w-3.5 h-3.5 text-amber-400/90 shrink-0" />
                              <span className="text-xs text-neutral-200 truncate">{r.alias || r.relPath}</span>
                              <span className="tabular-nums text-[12px] text-neutral-500 truncate hidden sm:inline">{r.relPath}</span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              {busy[key] ? (
                                <span className="flex items-center gap-1.5 text-[12px] text-neutral-400">
                                  <Loader2 className="w-3 h-3 animate-spin" /> {busy[key]}
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => void scanRoot(r)}
                                  disabled={!connected}
                                  title={connected ? "Find new, changed and removed files" : "Plug the drive in to scan"}
                                  className="flex items-center gap-1 px-2 py-0.5 rounded border border-neutral-700 text-[12px] text-neutral-300 hover:text-white hover:bg-neutral-800 disabled:opacity-40"
                                >
                                  <RefreshCw className="w-3 h-3" /> Scan
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => onOpen(d.id, pathInDrive(r, d))}
                                className="px-2 py-0.5 rounded text-[12px] text-neutral-400 hover:text-white hover:bg-neutral-800"
                              >
                                Open
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirm({ kind: "remove", root: r })}
                                aria-label={`Stop cataloging ${r.alias || r.relPath}`}
                                className="p-1 rounded text-neutral-500 hover:text-red-400 hover:bg-neutral-800"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </article>
              );
            })}
          </section>
        )}

        {/* Other drives */}
        {!loading && others.length > 0 && (
          <section aria-label="Other drives" className="space-y-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-neutral-500">Other drives on this computer</h2>
            <div className="grid sm:grid-cols-2 gap-2">
              {others.map((d) => {
                const key = `drive-${d.id}`;
                return (
                  <div key={d.id} className="flex items-center justify-between gap-2 p-2.5 rounded-lg border border-neutral-800 bg-neutral-900/40">
                    <div className="flex items-center gap-2 min-w-0">
                      <HardDrive className="w-4 h-4 text-neutral-500 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-xs text-neutral-200 truncate">{d.label || d.mountPath}</div>
                        <div className="text-[12px] text-neutral-500">
                          {d.availableBytes != null && d.totalBytes
                            ? `${formatBytes(d.availableBytes)} free of ${formatBytes(d.totalBytes)}`
                            : d.mountPath}
                        </div>
                      </div>
                    </div>
                    {busy[key] ? (
                      <span className="flex items-center gap-1.5 text-[12px] text-neutral-400">
                        <Loader2 className="w-3 h-3 animate-spin" /> {busy[key]}
                      </span>
                    ) : (
<div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => void catalogDrive(d)}
                        className="shrink-0 px-2.5 py-1 rounded-md border border-neutral-700 text-[12px] text-neutral-200 hover:bg-neutral-800"
                      >
                        Catalog this drive
                      </button>
                      {d.mountPath && d.mountPath !== "/" && onTransfer && (
                        <button
                          type="button"
                          onClick={() => onTransfer(d.mountPath!)}
                          className="p-1.5 rounded-md text-neutral-500 hover:text-emerald-300 hover:bg-neutral-800"
                          aria-label={`Copy ${d.label || "drive"} to another drive`}
                          title="Copy everything on this drive to this computer (resumable, checked)"
                        >
                          <ArrowRightLeft className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {d.mountPath && d.mountPath !== "/" && (
                        <button
                          type="button"
                          onClick={() => setWizardDrive(d)}
                          className="p-1.5 rounded-md text-neutral-500 hover:text-red-300 hover:bg-neutral-800"
                          aria-label={`Empty and wipe ${d.label || "drive"}`}
                          title="Empty and wipe this drive"
                        >
                          <Flame className="w-3.5 h-3.5" />
                        </button>
                      )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* File checks */}
        <section aria-label="Check files" className="space-y-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <h2 className="text-xs font-semibold uppercase tracking-wider text-neutral-500">Check files for damage</h2>
          </div>
          <IntegrityHistoryPanel />
        </section>
      </div>

      <Confirm
        open={!!confirm}
        title={confirm?.kind === "forget" ? "Forget this drive?" : "Stop cataloging this folder?"}
        description={
          confirm?.kind === "forget"
            ? `${confirm.drive.label || "The drive"} and its ${totals[confirm.drive.id]?.files.toLocaleString() || ""} cataloged files are removed from the catalog. Nothing on the drive itself is touched; you can add it again later.`
            : confirm?.kind === "remove"
              ? `${confirm.root.alias || "This folder"} is removed from the catalog. Nothing on disk is touched.`
              : ""
        }
        confirmLabel={confirm?.kind === "forget" ? "Forget drive" : "Stop cataloging"}
        isDestructive
        onConfirm={() => void doConfirm()}
        onCancel={() => setConfirm(null)}
      />
      {wizardDrive && (
        <DriveWipeWizard
          drive={wizardDrive}
          onClose={() => {
            setWizardDrive(null);
            setPendingWizard(loadWizardState());
          }}
          onChanged={() => void load()}
        />
      )}
    </div>
  );
};
