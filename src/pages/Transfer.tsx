import React, { useEffect, useMemo, useRef, useState } from "react";
import { usePageShown } from "../components/KeepAlive";
import {
  AlertTriangle,
  ArrowDown,
  CheckCircle2,
  ClipboardCopy,
  FilePlus,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Loader2,
  Play,
  RotateCcw,
  ShieldCheck,
  Square,
  X,
} from "lucide-react";
import { errorMessage, isTauri, openDirectory, pickFiles, pickFolder, planTransfer, transferPlaces } from "../api";
import { formatBytes, formatDuration } from "../format";
import { useToast } from "../toast";
import {
  forgetTransferResult,
  loadLastTransfer,
  startCheck,
  startTransfer,
  stopTransfer,
  useTransfer,
} from "../transferStore";
import type { OnConflict, TransferOptions, TransferPlaces, TransferPlan, TransferProgress } from "../types";

/** A typical sustained speed for a USB 3 SSD, for estimates before starting. */
const ASSUMED_SPEED = 400_000_000;

export const baseName = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;

/** A full path on any system: "/…", "C:\\…" or "\\\\server\\share". */
export const isFullPath = (p: string) => /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(p.trim());

const exampleDest = (home: string | null | undefined) => {
  const h = home ?? "C:\\Users\\you";
  return `${h.replace(/[\\/]+$/, "")}${h.includes("\\") ? "\\" : "/"}Backup`;
};

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

const card = "rounded-lg border border-neutral-800 bg-neutral-900/60 p-4 space-y-3";
const btn =
  "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-neutral-700 text-xs text-neutral-200 hover:text-white hover:bg-neutral-800 disabled:opacity-50 disabled:pointer-events-none";
const btnPrimary =
  "inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white disabled:opacity-50 disabled:pointer-events-none";

const copyList = async (lines: string[], toast: ReturnType<typeof useToast>) => {
  try {
    await navigator.clipboard.writeText(lines.join("\n"));
    toast.success("Copied the list.");
  } catch {
    toast.error("Couldn't copy to the clipboard.");
  }
};

interface TransferProps {
  /** Start with this folder or drive as what to copy (e.g. from the Drives page). */
  preset?: { source: string; nonce: number } | null;
  /** Go to Drives, to empty and wipe the drive that was copied. */
  onWipeDrive?: () => void;
}

/** Copy lots of files from one drive to another: resumable, checked, with time left. */
export const Transfer: React.FC<TransferProps> = ({ preset, onWipeDrive }) => {
  const toast = useToast();
  const t = useTransfer();
  const last = useMemo(() => loadLastTransfer(), []);
  const [sources, setSources] = useState<string[]>(() => (preset ? [preset.source] : (last?.sources ?? [])));
  const [dest, setDest] = useState<string>(() => (preset ? "" : (last?.dest ?? "")));
  const [ownFolder, setOwnFolder] = useState<boolean>(() => (preset ? true : !last?.contentsOnly));
  const [onConflict, setOnConflict] = useState<OnConflict>(() => last?.onConflict ?? "skip");
  const [hardDisk, setHardDisk] = useState<boolean>(() => last?.workers === 1);
  const [places, setPlaces] = useState<TransferPlaces | null>(null);
  const [plan, setPlan] = useState<TransferPlan | null>(null);
  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [replan, setReplan] = useState(0);
  const planSeq = useRef(0);
  const fromLast = !preset && !!last && sources === last.sources;

  useEffect(() => {
    if (!preset) return;
    setSources([preset.source]);
    setDest("");
    setOwnFolder(true);
  }, [preset]);

  const loadPlaces = () =>
    transferPlaces()
      .then(setPlaces)
      .catch(() => setPlaces(null));
  useEffect(() => {
    void loadPlaces();
  }, []);
  // Drives and files may have changed while the user was elsewhere.
  usePageShown(() => {
    void loadPlaces();
    setReplan((n) => n + 1);
  });
  const destOk = isFullPath(dest);

  const options: TransferOptions | null = useMemo(
    () =>
      sources.length && isFullPath(dest)
        ? {
            sources,
            dest: dest.trim(),
            contentsOnly: sources.length === 1 && !ownFolder,
            onConflict,
            workers: hardDisk ? 1 : 0,
          }
        : null,
    [sources, dest, ownFolder, onConflict, hardDisk],
  );

  // Work out what would happen whenever the choice changes (and after each run).
  useEffect(() => {
    if (!options || t.running) {
      if (!options) setPlan(null);
      return;
    }
    const seq = ++planSeq.current;
    setPlanning(true);
    setPlanError(null);
    const timer = setTimeout(() => {
      planTransfer(options)
        .then((p) => seq === planSeq.current && setPlan(p))
        .catch((e) => {
          if (seq !== planSeq.current) return;
          setPlan(null);
          setPlanError(errorMessage(e));
        })
        .finally(() => seq === planSeq.current && setPlanning(false));
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options, replan, !!t.running]);

  const addSource = (p: string | null | undefined) => {
    if (!p) return;
    setSources((s) => (s.includes(p) ? s : [...s, p]));
  };
  const chooseFolder = async () => addSource(await pickFolder("Choose a folder (or a whole drive) to copy"));
  const chooseFiles = async () => {
    const files = await pickFiles("Choose files to copy");
    setSources((s) => [...s, ...files.filter((f) => !s.includes(f))]);
  };
  const chooseDest = async () => {
    const p = await pickFolder("Where should the files go?");
    if (p) setDest(p);
  };

  const start = async () => {
    if (!options) return;
    const r = await startTransfer(options);
    if (!r) return;
    if (r.cancelled) toast.success("Stopped. Start again to pick up where it left off.");
    else if (r.failedCount || r.skippedCount) toast.error(`Done, but ${plural(r.failedCount + r.skippedCount, "file")} weren't copied. See the list below.`);
    else toast.success(`All files are copied and checked (${formatBytes(r.copiedBytes + r.alreadyBytes)}).`);
  };

  const externalDrives = (places?.drives ?? []).filter((d) => !d.system);
  const allDone = !!plan && plan.files > 0 && plan.newFiles + plan.checkFiles + plan.conflictFiles === 0;
  const running = t.running;
  const busy = !!running;
  const plannedDest = t.report?.dest ?? t.check?.dest ?? dest;
  const estimate = plan ? (plan.newBytes + plan.checkBytes) / ASSUMED_SPEED : 0;

  return (
    <div id="page-transfer" className="flex-1 overflow-y-auto bg-neutral-950 text-neutral-200">
      <div className="max-w-5xl mx-auto p-5 space-y-4">
        <div>
          <h1 className="text-base font-semibold text-neutral-100">Transfer</h1>
          <p className="text-xs text-neutral-500">
            Copy lots of files between drives, for example from a USB SSD to this computer. Every copy is checked against the
            original, nothing is overwritten, and if it stops (or you stop it), starting again picks up where it left off.
          </p>
        </div>

        {!isTauri() && (
          <p className="text-xs text-amber-300">Preview: the browser pretends to copy a 1 TB drive. Copying real files needs the desktop app.</p>
        )}

        {/* What is happening now, or how the last run went: first, so it's always in view */}
        {running && <RunningPanel kind={running.kind} p={running.progress} stopping={running.stopping} />}

        {t.error && (
          <p role="alert" className="text-xs text-red-300 flex items-start gap-2 px-1">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" /> {t.error}
          </p>
        )}

        {/* Result of the last run */}
        {!running && t.report && (
          <section aria-labelledby="tr-result" className={card}>
            <div className="flex items-start gap-3">
              {t.report.cancelled ? (
                <Square className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              ) : t.report.failedCount + t.report.skippedCount > 0 ? (
                <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              ) : (
                <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
              )}
              <div className="flex-1 space-y-1">
                <h2 id="tr-result" className="text-sm font-semibold text-neutral-100">
                  {t.report.cancelled
                    ? "Stopped"
                    : t.report.failedCount + t.report.skippedCount > 0
                      ? "Finished, with files left over"
                      : "Everything is copied and checked"}
                </h2>
                <p className="text-xs text-neutral-300">
                  Copied {plural(t.report.copiedFiles, "file")} ({formatBytes(t.report.copiedBytes)}) in{" "}
                  {formatDuration(t.report.seconds)}
                  {t.report.alreadyFiles > 0 && `; ${plural(t.report.alreadyFiles, "file")} were already there`}
                  {t.report.keptBoth > 0 && `; ${t.report.keptBoth.toLocaleString()} kept next to a different file of the same name`}.
                </p>
                {t.report.cancelled ? (
                  <p className="text-xs text-neutral-400">Start again to copy the rest; finished files are skipped.</p>
                ) : (
                  !t.check && (
                    <p className="text-xs text-neutral-400">Before you empty the original drive, run “Check all copies”: it reads every copy again.</p>
                  )
                )}
              </div>
            </div>
            <ProblemList
              title={`${plural(t.report.failedCount, "file")} could not be copied`}
              hint="Start again to retry them. If a file keeps failing, the drive may have a bad spot there, or the name may not be allowed here."
              lines={t.report.failed.map(([p, e]) => `${p}: ${e}`)}
              more={t.report.failedCount - t.report.failed.length}
            />
            <ProblemList
              title={`${plural(t.report.skippedCount, "file")} skipped: a different file of the same name is already there`}
              hint="Choose “Keep both” and start again to copy them too."
              lines={t.report.skipped}
              more={t.report.skippedCount - t.report.skipped.length}
            />
            {!t.check && <ResultActions dest={plannedDest} />}
          </section>
        )}

        {!running && t.check && (
          <section aria-labelledby="tr-check" className={card}>
            {(() => {
              const c = t.check;
              const bad = c.mismatched.length + c.missing.length + c.unreadable.length;
              return (
                <>
                  <div className="flex items-start gap-3">
                    {bad ? (
                      <AlertTriangle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
                    ) : (
                      <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                    )}
                    <div className="flex-1">
                      <h2 id="tr-check" className="text-sm font-semibold text-neutral-100">
                        {c.cancelled
                          ? "Check stopped"
                          : bad
                            ? `${plural(bad, "copy", "copies")} need attention`
                            : `All ${plural(c.checked, "copy", "copies")} match the originals`}
                      </h2>
                      <p className="text-xs text-neutral-400">
                        Re-read {formatBytes(c.bytes)} in {formatDuration(c.seconds)} and compared each file with what was copied.
                        {!bad && !c.cancelled && " It's safe to empty the original drive."}
                      </p>
                    </div>
                  </div>
                  <ProblemList
                    title={`${plural(c.mismatched.length, "copy", "copies")} changed since copying`}
                    hint="Delete these copies and start the transfer again to copy them afresh, or check them if you edited them on purpose."
                    lines={c.mismatched}
                  />
                  <ProblemList title={`${plural(c.missing.length, "copy", "copies")} missing`} hint="Start the transfer again to copy them." lines={c.missing} />
                  <ProblemList
                    title={`${plural(c.unreadable.length, "copy", "copies")} couldn't be read`}
                    lines={c.unreadable.map(([p, e]) => `${p}: ${e}`)}
                  />
                  <ResultActions dest={c.dest} checked />
                  {!bad && !c.cancelled && onWipeDrive && (
                    <p className="text-xs text-neutral-400">
                      Next, if you want the drive empty:{" "}
                      <button type="button" className="text-emerald-300 hover:text-emerald-200 underline underline-offset-2" onClick={onWipeDrive}>
                        wipe it from Drives
                      </button>
                      .
                    </p>
                  )}
                </>
              );
            })()}
          </section>
        )}


        {/* From */}
        <section aria-labelledby="tr-from" className={card}>
          <div className="flex items-center justify-between gap-2">
            <h2 id="tr-from" className="text-sm font-semibold text-neutral-100">
              Copy
            </h2>
            {fromLast && !running && !t.report && !t.check && <span className="text-[12px] text-neutral-500">Filled in from your last transfer</span>}
          </div>
          {sources.length > 0 ? (
            <ul className="space-y-1">
              {sources.map((s) => (
                <li key={s} className="flex items-center gap-2 text-xs bg-neutral-950/60 border border-neutral-800 rounded px-2.5 py-1.5">
                  <FolderOpen className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
                  <span className="tabular-nums truncate flex-1 text-[12px]" title={s}>
                    {s}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${s}`}
                    disabled={busy}
                    onClick={() => setSources((x) => x.filter((y) => y !== s))}
                    className="p-0.5 text-neutral-500 hover:text-neutral-200 disabled:opacity-40"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-neutral-500">Choose a whole drive, folders or files.</p>
          )}
          {externalDrives.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-[12px] text-neutral-500">Plugged in now</p>
              <div className="flex flex-wrap gap-2">
                {externalDrives.map((d) => {
                  const used = d.totalBytes && d.availableBytes != null ? d.totalBytes - d.availableBytes : null;
                  const added = sources.includes(d.mount);
                  return (
                    <button
                      key={d.mount}
                      type="button"
                      className={`${btn} ${added ? "border-emerald-700 text-emerald-200" : ""}`}
                      disabled={busy || added}
                      onClick={() => addSource(d.mount)}
                      title={d.mount}
                    >
                      <HardDrive className="w-3.5 h-3.5" /> {added ? "Added: " : "All of "}
                      {d.label}
                      {used !== null && <span className="text-neutral-500">· {formatBytes(used)} used</span>}
                    </button>
                  );
                })}
                <button type="button" className={btn} disabled={busy} onClick={() => void loadPlaces()} aria-label="Look for drives again">
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btn} disabled={busy} onClick={() => void chooseFolder()}>
              <FolderPlus className="w-3.5 h-3.5" /> Add folder…
            </button>
            <button type="button" className={btn} disabled={busy} onClick={() => void chooseFiles()}>
              <FilePlus className="w-3.5 h-3.5" /> Add files…
            </button>
          </div>
        </section>

        <div className="flex justify-center text-neutral-600">
          <ArrowDown className="w-4 h-4" />
        </div>

        {/* To */}
        <section aria-labelledby="tr-to" className={card}>
          <h2 id="tr-to" className="text-sm font-semibold text-neutral-100">
            To
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              aria-label="Destination folder"
              value={dest}
              disabled={busy}
              spellCheck={false}
              placeholder="Choose a folder, or paste its path"
              onChange={(e) => setDest(e.target.value)}
              className="tabular-nums flex-1 min-w-[12rem] bg-neutral-950 border border-neutral-700 rounded-md px-2.5 py-1.5 text-[12px] text-neutral-100 placeholder:text-neutral-500 placeholder:font-sans focus:outline-none focus:border-emerald-600"
            />
            <button type="button" className={btn} disabled={busy} onClick={() => void chooseDest()}>
              <FolderOpen className="w-3.5 h-3.5" /> Choose…
            </button>
          </div>
          {dest.trim() !== "" && !destOk && (
            <p className="text-[12px] text-amber-300">Use a full path, like {exampleDest(places?.home)}.</p>
          )}
          {!dest && places?.home && (
            <button type="button" className={`${btn} text-[12px]`} disabled={busy} onClick={() => setDest(places.home!)}>
              Use my home folder <span className="tabular-nums text-neutral-500">{places.home}</span>
            </button>
          )}
          {sources.length === 1 && (
            <label className="flex items-start gap-2 text-xs text-neutral-300">
              <input type="checkbox" className="mt-0.5" checked={ownFolder} disabled={busy} onChange={(e) => setOwnFolder(e.target.checked)} />
              <span>
                Put it in its own folder
                <span className="block text-[12px] text-neutral-500">
                  {ownFolder
                    ? `Files go into “${baseName(sources[0])}” inside the folder above.`
                    : "What's inside goes straight into the folder above."}
                </span>
              </span>
            </label>
          )}
          <details className="text-xs text-neutral-300" open={hardDisk || undefined}>
            <summary className="cursor-pointer text-[12px] text-neutral-500 hover:text-neutral-300">More options</summary>
            <label className="mt-2 flex items-center gap-2">
              <input type="checkbox" checked={hardDisk} disabled={busy} onChange={(e) => setHardDisk(e.target.checked)} />
              Copying from or to a spinning hard disk (one file at a time is faster there)
            </label>
          </details>
        </section>

        {/* Plan / run */}
        {!running &&
          options && (
            <section aria-labelledby="tr-plan" className={card} aria-busy={planning}>
              <h2 id="tr-plan" className="sr-only">
                What will happen
              </h2>
              {planning && !plan ? (
                <p className="text-xs text-neutral-400 flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" /> Looking through the files… (a full drive can take a minute)
                </p>
              ) : planError ? (
                <p className="text-xs text-red-300 flex items-start gap-2">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" /> {planError}
                </p>
              ) : plan ? (
                <PlanSummary plan={plan} estimate={estimate} planning={planning} />
              ) : null}
              {plan && (plan.conflictFiles > 0 || plan.checkFiles > 0 || (t.report?.skippedCount ?? 0) > 0) && (
                <fieldset className="text-xs text-neutral-300 space-y-1 border-t border-neutral-800 pt-3">
                  <legend className="text-[12px] text-neutral-400 mb-1">If a different file with the same name is already there</legend>
                  <label className="flex items-center gap-2">
                    <input type="radio" name="conflict" checked={onConflict === "skip"} onChange={() => setOnConflict("skip")} />
                    Leave it, and skip this one (you get a list)
                  </label>
                  <label className="flex items-center gap-2">
                    <input type="radio" name="conflict" checked={onConflict === "keepBoth"} onChange={() => setOnConflict("keepBoth")} />
                    Keep both: copy this one as “name (2)”
                  </label>
                </fieldset>
              )}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {allDone ? (
                  !t.report &&
                  !t.check && (
                    <button type="button" className={btnPrimary} onClick={() => void startCheck(dest.trim())}>
                      <ShieldCheck className="w-3.5 h-3.5" /> Check all copies
                    </button>
                  )
                ) : (
                  <button
                    type="button"
                    className={btnPrimary}
                    disabled={!plan || planning || !plan.enoughSpace}
                    onClick={() => void start()}
                  >
                    <Play className="w-3.5 h-3.5" />
                    {plan && plan.doneFiles > 0 ? "Resume" : "Start copying"}
                    {plan && plan.newFiles + plan.checkFiles > 0 ? ` ${formatBytes(plan.newBytes + plan.checkBytes)}` : ""}
                  </button>
                )}
                <button type="button" className={btn} disabled={planning} onClick={() => setReplan((n) => n + 1)}>
                  <RotateCcw className="w-3.5 h-3.5" /> Look again
                </button>
              </div>
            </section>
          )}

        <p className="text-[12px] text-neutral-500 px-1">
          The originals are never changed or removed. A small log ({".arkiv-transfer.log"}) in the destination folder records what was
          copied and checked; it's what lets a transfer resume, and what “Check copies” compares against.
        </p>
      </div>
    </div>
  );
};

const Row: React.FC<{ label: string; value: React.ReactNode; tone?: string }> = ({ label, value, tone }) => (
  <div className="flex justify-between gap-3 text-xs">
    <dt className="text-neutral-400">{label}</dt>
    <dd className={tone ?? "text-neutral-200"}>{value}</dd>
  </div>
);

const PlanSummary: React.FC<{ plan: TransferPlan; estimate: number; planning: boolean }> = ({ plan, estimate, planning }) => {
  const work = plan.newFiles + plan.checkFiles + plan.conflictFiles;
  const usedPct = plan.available ? Math.min(100, (plan.needed / plan.available) * 100) : 0;
  return (
    <div className={`space-y-2 ${planning ? "opacity-60" : ""}`}>
      <dl className="space-y-1">
        <Row label="In total" value={`${plural(plan.files, "file")} · ${formatBytes(plan.bytes)}`} />
        {plan.doneFiles > 0 && (
          <Row label="Already copied and checked" value={`${plural(plan.doneFiles, "file")} · ${formatBytes(plan.doneBytes)}`} tone="text-emerald-300" />
        )}
        {(plan.newFiles > 0 || plan.doneFiles === 0) && (
          <Row label="To copy" value={`${plural(plan.newFiles, "file")} · ${formatBytes(plan.newBytes)}`} />
        )}
        {plan.checkFiles > 0 && (
          <Row
            label="Already there, will be compared"
            value={`${plural(plan.checkFiles, "file")} · ${formatBytes(plan.checkBytes)}`}
          />
        )}
        {plan.conflictFiles > 0 && (
          <Row label="Different file of the same name there" value={plural(plan.conflictFiles, "file")} tone="text-amber-300" />
        )}
        {plan.unreadable.length > 0 && <Row label="Couldn't be read" value={plural(plan.unreadable.length, "item")} tone="text-red-300" />}
        {plan.available !== null && (
          <Row
            label="Free space there"
            value={`${formatBytes(plan.available)}${plan.enoughSpace ? "" : ` (needs ${formatBytes(plan.needed)})`}`}
            tone={plan.enoughSpace ? undefined : "text-red-300"}
          />
        )}
      </dl>
      {plan.available !== null && plan.needed > 0 && (
        <div className="h-1.5 rounded bg-neutral-800 overflow-hidden" title={`Uses ${usedPct.toFixed(0)}% of the free space`}>
          <div className={`h-full ${plan.enoughSpace ? "bg-emerald-600" : "bg-red-500"}`} style={{ width: `${usedPct}%` }} />
        </div>
      )}
      {plan.targets.length > 0 && (
        <p className="text-[12px] text-neutral-500 truncate" title={plan.targets.join("\n")}>
          Into {plan.targets.join(", ")}
        </p>
      )}
      {!plan.enoughSpace && <p className="text-xs text-red-300">Not enough free space. Free some up, or copy fewer folders at a time.</p>}
      {work === 0 && plan.files > 0 && <p className="text-xs text-emerald-300">Everything is already copied and checked.</p>}
      {work > 0 && estimate > 30 && (
        <p className="text-[12px] text-neutral-500">
          Roughly {formatDuration(estimate)} at a typical USB SSD speed; the real time shows once it runs. Keep the drive plugged
          in; Arkiv keeps the computer from sleeping meanwhile.
        </p>
      )}
      {plan.conflictExamples.length > 0 && (
        <details className="text-[12px] text-neutral-400">
          <summary className="cursor-pointer">Which files have a namesake there</summary>
          <ul className="tabular-nums mt-1 space-y-0.5">
            {plan.conflictExamples.map((x) => (
              <li key={x} className="truncate">
                {x}
              </li>
            ))}
            {plan.conflictFiles > plan.conflictExamples.length && <li>…and {plan.conflictFiles - plan.conflictExamples.length} more</li>}
          </ul>
        </details>
      )}
    </div>
  );
};

const RunningPanel: React.FC<{ kind: "copy" | "check"; p: TransferProgress | null; stopping: boolean }> = ({ kind, p, stopping }) => {
  const pct = p && p.bytesTotal ? (p.bytesDone / p.bytesTotal) * 100 : 0;
  return (
    <section aria-labelledby="tr-running" className={card}>
      <div className="flex items-center justify-between gap-3">
        <h2 id="tr-running" className="text-sm font-semibold text-neutral-100 flex items-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
          {stopping ? "Stopping…" : kind === "copy" ? "Copying and checking" : "Checking copies"}
        </h2>
        <button type="button" className={btn} disabled={stopping} onClick={() => void stopTransfer()}>
          <Square className="w-3.5 h-3.5" /> Stop
        </button>
      </div>
      <div
        className="h-2.5 rounded bg-neutral-800 overflow-hidden"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.floor(pct)}
        aria-label={kind === "copy" ? "Copy progress" : "Check progress"}
      >
        <div className="h-full bg-emerald-500 transition-[width] duration-200" style={{ width: `${pct}%` }} />
      </div>
      {p ? (
        <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <div>
            <dt className="text-neutral-500 text-[12px]">Done</dt>
            <dd className="text-neutral-100 font-medium">{Math.floor(pct)}%</dd>
          </div>
          <div>
            <dt className="text-neutral-500 text-[12px]">Time left</dt>
            <dd className="text-neutral-100 font-medium">{p.etaSecs === null ? "working it out…" : formatDuration(p.etaSecs)}</dd>
          </div>
          <div>
            <dt className="text-neutral-500 text-[12px]">Speed</dt>
            <dd className="text-neutral-100 font-medium">{p.bytesPerSec ? `${formatBytes(p.bytesPerSec)}/s` : "…"}</dd>
          </div>
          <div>
            <dt className="text-neutral-500 text-[12px]">Files</dt>
            <dd className="text-neutral-100 font-medium">
              {p.filesDone.toLocaleString()} / {p.filesTotal.toLocaleString()}
            </dd>
          </div>
        </dl>
      ) : (
        <p className="text-xs text-neutral-400">Looking through the files…</p>
      )}
      {p && (
        <p className="text-[12px] text-neutral-500">
          {formatBytes(p.bytesDone)} of {formatBytes(p.bytesTotal)}
          {p.failed > 0 && <span className="text-amber-300"> · {plural(p.failed, "problem")} so far</span>}
          {p.current && (
            <>
              {" · "}
              <span className="tabular-nums ">{p.current}</span>
            </>
          )}
        </p>
      )}
      <p className="text-[12px] text-neutral-500">
        You can use the rest of Arkiv meanwhile. Stopping is safe: what's copied stays copied, and starting again continues from there.
      </p>
    </section>
  );
};

const ProblemList: React.FC<{ title: string; hint?: string; lines: string[]; more?: number }> = ({ title, hint, lines, more = 0 }) => {
  const toast = useToast();
  if (!lines.length) return null;
  return (
    <details className="rounded border border-amber-900/50 bg-amber-950/20 px-3 py-2 text-xs">
      <summary className="cursor-pointer text-amber-200">{title}</summary>
      {hint && <p className="mt-1 text-[12px] text-neutral-400">{hint}</p>}
      <ul className="tabular-nums mt-2 max-h-48 overflow-y-auto text-[12px] text-neutral-300 space-y-0.5">
        {lines.map((l) => (
          <li key={l} className="break-all">
            {l}
          </li>
        ))}
        {more > 0 && <li className="text-neutral-500">…and {more.toLocaleString()} more</li>}
      </ul>
      <button type="button" className={`${btn} mt-2`} onClick={() => void copyList(lines, toast)}>
        <ClipboardCopy className="w-3.5 h-3.5" /> Copy list
      </button>
    </details>
  );
};

const ResultActions: React.FC<{ dest: string; checked?: boolean }> = ({ dest, checked }) => {
  const toast = useToast();
  return (
    <div className="flex flex-wrap gap-2">
      <button type="button" className={checked ? btn : btnPrimary} onClick={() => void startCheck(dest)}>
        <ShieldCheck className="w-3.5 h-3.5" /> {checked ? "Check again" : "Check all copies"}
      </button>
      {isTauri() && (
        <button
          type="button"
          className={btn}
          onClick={() => openDirectory(dest).catch((e) => toast.error(errorMessage(e)))}
        >
          <FolderOpen className="w-3.5 h-3.5" /> Open folder
        </button>
      )}
      <button type="button" className={btn} onClick={forgetTransferResult}>
        <X className="w-3.5 h-3.5" /> Dismiss
      </button>
    </div>
  );
};
