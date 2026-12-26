import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  File,
  FileCode,
  FileText,
  Film,
  FolderOpen,
  FolderTree,
  HardDrive,
  Image as ImageIcon,
  Loader2,
  Music,
  Package,
  Plus,
  Shapes,
  Sparkles,
  Square,
  Star,
  Tag as TagIcon,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { FileThumb } from "../components/FileThumb";
import { GroupPicture, PICTURE, groupPicture, nextPicture } from "../components/GroupPicture";
import { Toggle } from "../components/Toggle";
import { errorMessage, getConfig, isTauri, listTags, openDirectory, pickFolder, planTidy, setConfig, tidyPlaces, tidyRecover } from "../api";
import { formatBytes } from "../format";
import { useCatalogChanged, useToast } from "../toast";
import { forgetTidy, startTidy, stopTidy, undoLastTidy, useTidy } from "../tidyStore";
import type { Kind, StayReason, Tag, TidyGroup, TidyGroupPreview, TidyHow, TidyPlace, TidyPlan, TidyRequest } from "../types";

const LAST_KEY = "arkiv_organize_last";
/** The drive and way of sorting used last time. */
const loadLast = (): { rootId?: number; how?: TidyHow } => {
  try {
    return JSON.parse(localStorage.getItem(LAST_KEY) || "{}") || {};
  } catch {
    return {};
  }
};

const NONE: TidyGroup[] = [];
const NO_TAGS: Tag[] = [];
const NO_IDS: number[] = [];

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
/** "1 file is" / "3 files are" */
const isAre = (n: number, one: string, verb1: string, verbN: string) => `${plural(n, one)} ${n === 1 ? verb1 : verbN}`;
const baseName = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;

/** Picture and color for each kind of group. */
const GROUP_LOOK: Record<string, { icon: React.ComponentType<{ className?: string }>; tint: string }> = {
  image: { icon: ImageIcon, tint: "bg-sky-500/15 text-sky-400" },
  video: { icon: Film, tint: "bg-violet-500/15 text-violet-400" },
  audio: { icon: Music, tint: "bg-pink-500/15 text-pink-400" },
  doc: { icon: FileText, tint: "bg-amber-500/15 text-amber-400" },
  archive: { icon: Archive, tint: "bg-orange-500/15 text-orange-400" },
  code: { icon: FileCode, tint: "bg-lime-500/15 text-lime-400" },
  program: { icon: Package, tint: "bg-teal-500/15 text-teal-400" },
  other: { icon: File, tint: "bg-neutral-500/15 text-neutral-300" },
  date: { icon: CalendarDays, tint: "bg-emerald-500/15 text-emerald-400" },
  tag: { icon: TagIcon, tint: "bg-emerald-500/15 text-emerald-400" },
  group: { icon: Star, tint: "bg-emerald-500/15 text-emerald-400" },
  others: { icon: Shapes, tint: "bg-neutral-500/15 text-neutral-300" },
};

const HOW: { id: TidyHow; icon: React.ComponentType<{ className?: string }>; tint: string; title: string; text: string }[] = [
  { id: "type", icon: FolderTree, tint: "bg-sky-500/15 text-sky-400", title: "By type", text: "Pictures, Videos, Music, Documents…" },
  { id: "date", icon: CalendarDays, tint: "bg-violet-500/15 text-violet-400", title: "By date", text: "A folder for each year and month" },
  { id: "tag", icon: TagIcon, tint: "bg-pink-500/15 text-pink-400", title: "By tag", text: "A folder for each of your tags" },
  { id: "groups", icon: Star, tint: "bg-amber-500/15 text-amber-400", title: "My groups", text: "Make your own folders" },
];

const STAY_TEXT: Record<StayReason, { title: string; why: string }> = {
  alreadySorted: { title: "Already sorted", why: "They are in the sorted folder already." },
  appOrProject: {
    title: "Programs and projects",
    why: "Kept together so they still work (apps, games, code projects, photo libraries).",
  },
  hidden: { title: "Hidden and system files", why: "Plus downloads that are not finished yet." },
  missing: { title: "Not on the drive", why: "Arkiv knew about them, but they are not there right now." },
  noGroup: { title: "Don't fit a group", why: "Turn on “Everything else” to sort them too." },
};

/** What can go into one of "My groups". */
const KIND_CHOICES: { kind: Kind; label: string }[] = [
  { kind: "image", label: "Pictures" },
  { kind: "video", label: "Videos" },
  { kind: "audio", label: "Music" },
  { kind: "doc", label: "Documents" },
  { kind: "pdf", label: "PDFs" },
  { kind: "archive", label: "Zip files" },
  { kind: "code", label: "Code" },
];

const STARTERS: TidyGroup[] = [
  { name: "Photos & videos", icon: PICTURE.photos, kinds: ["image", "video"], extensions: [], tagIds: [], words: [] },
  { name: "Music", icon: PICTURE.music, kinds: ["audio"], extensions: [], tagIds: [], words: [] },
  { name: "Papers", icon: PICTURE.papers, kinds: ["doc", "pdf"], extensions: [], tagIds: [], words: [] },
  { name: "School", icon: PICTURE.school, kinds: [], extensions: [], tagIds: [], words: ["homework", "school", "class"] },
];

const splitList = (s: string) =>
  s
    .split(/[,\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);

const card = "rounded-xl border border-neutral-800 bg-neutral-900/60";
const chip = (on: boolean) =>
  `px-2.5 py-1 rounded-full border text-[12px] transition-colors ${
    on ? "border-emerald-500/70 bg-emerald-500/15 text-emerald-300" : "border-neutral-700 text-neutral-400 hover:text-neutral-200 hover:border-neutral-600"
  }`;

const StepTitle: React.FC<{ n: number; title: string; hint?: string }> = ({ n, title, hint }) => (
  <div className="flex items-baseline gap-3">
    <span className="w-7 h-7 shrink-0 rounded-full bg-emerald-600 text-white text-sm font-semibold flex items-center justify-center translate-y-1">
      {n}
    </span>
    <div>
      <h2 className="text-base font-semibold text-neutral-100">{title}</h2>
      {hint && <p className="text-xs text-neutral-500">{hint}</p>}
    </div>
  </div>
);

/** Files worth showing a small picture of. */
const pictureKind = (name: string): Kind | null =>
  /\.(jpe?g|jfif|png|gif|webp|bmp|tiff?|heic|heif|avif|svg)$/i.test(name)
    ? "image"
    : /\.(mp4|mov|mkv|avi|webm|m4v|wmv)$/i.test(name)
    ? "video"
    : /\.pdf$/i.test(name)
    ? "pdf"
    : null;

const GroupCard: React.FC<{ g: TidyGroupPreview }> = ({ g }) => {
  const look = GROUP_LOOK[g.key] || GROUP_LOOK.group;
  const Icon = look.icon;
  // The first names and ids belong together.
  const pictures = g.sampleIds.flatMap((id, i) => {
    const kind = pictureKind(g.samples[i] ?? "");
    return kind ? [{ id, name: g.samples[i], kind, hasThumb: true, offline: false }] : [];
  });
  return (
    <div className={`${card} p-3 flex gap-3 min-w-0`} data-testid="tidy-group">
      <div
        className={`w-11 h-11 shrink-0 rounded-lg flex items-center justify-center ${g.icon ? groupPicture(g.icon).tint : look.tint}`}
        style={g.color ? { backgroundColor: `${g.color}26`, color: g.color } : undefined}
      >
        {g.icon ? <GroupPicture icon={g.icon} className="w-5 h-5" /> : <Icon className="w-5 h-5" />}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-sm font-semibold text-neutral-100 truncate">{g.name}</span>
          <span className="text-xs text-neutral-300 shrink-0 tabular-nums">{g.files.toLocaleString()}</span>
        </div>
        <div className="text-[12px] text-neutral-500 truncate" title={g.samples.join(", ")}>
          {g.samples.slice(0, 3).join(", ")}
          {g.files > 3 ? "…" : ""}
        </div>
        <div className="tabular-nums text-[11px] text-neutral-600 truncate" title={g.folder}>
          {g.folder} · {formatBytes(g.bytes)}
        </div>
        {pictures.length > 0 && (
          <div className="mt-2 flex gap-1.5" aria-hidden="true">
            {pictures.map((p) => (
              <FileThumb key={p.id} file={p} className="w-11 h-11 rounded-md" iconClassName="w-5 h-5 text-neutral-500" />
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

interface OrganizeProps {
  /** Go to Drives (to add a drive when there is none). */
  onGoDrives?: () => void;
}

/** Sort a whole drive into a few big folders, in three easy steps. */
export const Organize: React.FC<OrganizeProps> = ({ onGoDrives }) => {
  const toast = useToast();
  const tidy = useTidy();

  const [places, setPlaces] = useState<TidyPlace[] | null>(null);
  const [tagList, setTags] = useState<Tag[] | null>(null);
  const tags = tagList || NO_TAGS;
  const [rootId, setRootId] = useState<number | null>(null);
  const [inside, setInside] = useState<string | null>(null);
  const [how, setHow] = useState<TidyHow>(() => {
    const h = loadLast().how;
    return h && HOW.some((x) => x.id === h) ? h : "type";
  });
  const [yearsOnly, setYearsOnly] = useState(false);
  const [tagIds, setTagIds] = useState<number[]>([]);
  const [groups, setGroups] = useState<TidyGroup[]>([]);
  const [groupsLoaded, setGroupsLoaded] = useState(false);
  const [everythingElse, setEverythingElse] = useState(false);
  const [keepFolders, setKeepFolders] = useState(true);
  const [removeEmpty, setRemoveEmpty] = useState(true);
  const [folderName, setFolderName] = useState("Sorted");
  const [plan, setPlan] = useState<TidyPlan | null>(null);
  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [showAllGroups, setShowAllGroups] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const planSeq = useRef(0);
  // Files, drives or tags changed: look again, with the same choices.
  useCatalogChanged(() => setRefresh((n) => n + 1));

  // Load drives, tags and saved groups; repair a tidy a crash cut off.
  useEffect(() => {
    tidyPlaces()
      .then((p) => {
        setPlaces(p);
        const ok = p.filter((x) => x.available && x.files > 0);
        const last = loadLast().rootId;
        const pick = ok.length === 1 ? ok[0].rootId : ok.find((x) => x.rootId === last)?.rootId;
        if (pick !== undefined) setRootId((cur) => cur ?? pick);
      })
      .catch((e) => {
        setPlaces([]);
        toast.error(`Couldn't read your drives: ${errorMessage(e)}`);
      });
    listTags()
      .then((t) => {
        setTags(t);
        // "By tag" needs tags.
        if (t.length === 0) setHow((h) => (h === "tag" ? "type" : h));
      })
      .catch(() => setTags([]));
    getConfig()
      .then((c) => setGroups(c.tidyGroups || []))
      .catch(() => setGroups([]))
      .finally(() => setGroupsLoaded(true));
    tidyRecover()
      .then((r) => {
        if (r && r.kept > 0) {
          toast.success(`Last time Arkiv stopped while sorting. ${plural(r.kept, "file")} had been sorted; you can undo them in History.`);
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh]);

  useEffect(() => {
    if (rootId === null) return;
    try {
      localStorage.setItem(LAST_KEY, JSON.stringify({ rootId, how }));
    } catch {
      /* private window */
    }
  }, [rootId, how]);

  // Remember "My groups".
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const updateGroups = (next: TidyGroup[]) => {
    setGroups(next);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      getConfig()
        .then((c) => setConfig({ ...c, tidyGroups: next }))
        .catch((e) => toast.error(`Couldn't save your groups: ${errorMessage(e)}`));
    }, 600);
  };

  const place = places?.find((p) => p.rootId === rootId) || null;
  // Only what the chosen way of sorting uses, so other edits don't re-plan.
  const usedGroups = how === "groups" ? groups : NONE;
  const usedTags = how === "tag" ? tagIds : NO_IDS;
  const others = (how === "tag" || how === "groups") && everythingElse;
  const request: TidyRequest | null = useMemo(() => {
    if (rootId === null) return null;
    return {
      rootId,
      inside,
      how,
      yearsOnly: how === "date" && yearsOnly,
      tagIds: usedTags,
      groups: usedGroups,
      keepFolders,
      folderName: folderName.trim() || "Sorted",
      othersFolder: others ? "Everything else" : null,
      removeEmptyFolders: removeEmpty,
    };
  }, [rootId, inside, how, yearsOnly, usedTags, usedGroups, keepFolders, folderName, others, removeEmpty]);

  // Look again whenever a choice changes (shortly after the last change).
  useEffect(() => {
    if (!request || tidy.running || tidy.result) return;
    if (request.how === "groups" && (!groupsLoaded || !usedGroups.some((g) => g.name.trim()))) {
      setPlan(null);
      setPlanError(null);
      return;
    }
    const seq = ++planSeq.current;
    setPlanning(true);
    const t = setTimeout(() => {
      planTidy(request)
        .then((p) => {
          if (seq !== planSeq.current) return;
          setPlan(p);
          setPlanError(null);
        })
        .catch((e) => {
          if (seq !== planSeq.current) return;
          setPlan(null);
          setPlanError(errorMessage(e));
        })
        .finally(() => {
          if (seq === planSeq.current) setPlanning(false);
        });
    }, 250);
    return () => clearTimeout(t);
  }, [request, groupsLoaded, usedGroups, tidy.running, tidy.result, refresh]);

  const chooseFolder = async () => {
    const p = await pickFolder("Pick a folder to tidy");
    if (!p) return;
    const norm = (x: string) => x.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    const owner = (places || [])
      .filter((pl) => norm(p) === norm(pl.path) || norm(p).startsWith(`${norm(pl.path)}/`))
      .sort((a, b) => b.path.length - a.path.length)[0];
    if (!owner) {
      toast.error("That folder isn't in your Library yet. Add its drive in Drives first.");
      return;
    }
    setRootId(owner.rootId);
    setInside(norm(p) === norm(owner.path) ? null : p);
  };

  const go = async () => {
    if (!plan) return;
    const r = await startTidy(plan);
    if (r && !r.cancelled && r.failed === 0 && r.moved > 0) toast.success(`Sorted ${plural(r.moved, "file")}.`);
  };

  const undo = async () => {
    const r = await undoLastTidy();
    if (!r) return;
    if (r.failed > 0) toast.error(`Put back ${r.ok.toLocaleString()} files. ${r.messages[0] || ""}`);
    else toast.success(`Everything is back where it was (${plural(r.ok, "file")}).`);
  };

  const again = () => {
    forgetTidy();
    setPlan(null);
    setRefresh((n) => n + 1);
  };

  // ---------- Running ----------
  if (tidy.running) {
    const p = tidy.running.progress;
    const pct = p && p.total ? Math.floor((p.done / p.total) * 100) : 0;
    return (
      <Shell>
        <div className={`${card} p-6 space-y-4`} aria-live="polite">
          <div className="flex items-center gap-3">
            <Loader2 className="w-6 h-6 text-emerald-400 animate-spin" />
            <div>
              <div className="text-lg font-semibold text-neutral-100">
                {p?.phase === "cleaning" ? "Cleaning up empty folders…" : tidy.running.stopping ? "Stopping…" : "Sorting your files…"}
              </div>
              <div className="text-xs text-neutral-500">
                {p ? `${p.done.toLocaleString()} of ${p.total.toLocaleString()} files · ${formatBytes(p.bytesDone)} of ${formatBytes(p.bytesTotal)}` : "Starting…"}
              </div>
            </div>
          </div>
          <div
            className="h-4 rounded-full bg-neutral-800 overflow-hidden"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
            aria-label="Sorting progress"
          >
            <div className="h-full bg-emerald-500 transition-[width] duration-300" style={{ width: `${pct}%` }} />
          </div>
          <div className="text-[12px] text-neutral-500 truncate h-4">{p?.current}</div>
          <div className="flex items-center justify-between gap-3">
            <p className="text-[12px] text-neutral-500">You can use the rest of Arkiv meanwhile. If you stop, what is sorted stays sorted, and Undo puts it back.</p>
            <button
              type="button"
              onClick={() => void stopTidy()}
              disabled={tidy.running.stopping}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-neutral-700 text-xs text-neutral-200 hover:bg-neutral-800 disabled:opacity-50"
            >
              <Square className="w-3.5 h-3.5" /> Stop
            </button>
          </div>
        </div>
      </Shell>
    );
  }

  // ---------- Finished ----------
  if (tidy.result) {
    const { report, plan: done } = tidy.result;
    const folders = done.groups.length;
    const undone = tidy.undone;
    return (
      <Shell>
        <div className={`${card} p-6 space-y-4`} aria-live="polite">
          {undone ? (
            <div className="flex items-start gap-3">
              <Undo2 className="w-8 h-8 text-emerald-400 shrink-0" />
              <div>
                <div className="text-lg font-semibold text-neutral-100">Everything is back where it was.</div>
                <div className="text-xs text-neutral-500">
                  {plural(undone.ok, "file")} put back
                  {undone.failed ? `, ${undone.failed.toLocaleString()} couldn't be: ${undone.messages[0] || ""}` : "."}
                </div>
              </div>
            </div>
          ) : report.moved === 0 ? (
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-8 h-8 text-amber-400 shrink-0" />
              <div>
                <div className="text-lg font-semibold text-neutral-100">Nothing was moved.</div>
                <div className="text-xs text-neutral-500">{report.messages[0] || "The files changed since you looked. Look again and try once more."}</div>
              </div>
            </div>
          ) : (
            <div className="flex items-start gap-3">
              {report.cancelled ? (
                <AlertTriangle className="w-8 h-8 text-amber-400 shrink-0" />
              ) : (
                <CheckCircle2 className="w-8 h-8 text-emerald-400 shrink-0" />
              )}
              <div className="min-w-0">
                <div className="text-lg font-semibold text-neutral-100">{report.cancelled ? "Stopped." : "All tidy!"}</div>
                <div className="text-sm text-neutral-300">
                  {report.cancelled
                    ? `${plural(report.moved, "file")} sorted. The rest stayed where they were.`
                    : `${isAre(report.moved, "file", "is", "are")} now in ${plural(folders, "folder")} inside “${baseName(report.dest)}”.`}
                </div>
                <ul className="mt-1 text-[12px] text-neutral-500 space-y-0.5">
                  {report.renamed > 0 && <li>{plural(report.renamed, "file")} got a number, like “photo (2).jpg”, because the name was taken. Nothing was overwritten.</li>}
                  {report.removedFolders > 0 && <li>{plural(report.removedFolders, "empty folder")} tidied away.</li>}
                  {report.skipped > 0 && <li>{isAre(report.skipped, "file", "was", "were")} gone or changed since you looked, so left alone.</li>}
                  {report.failed > 0 && <li className="text-amber-400">{plural(report.failed, "file")} couldn't be moved: {report.messages[0]}</li>}
                </ul>
              </div>
            </div>
          )}
          {!undone && report.moved > 0 && (
            <div className="grid sm:grid-cols-3 gap-2">
              {done.groups.slice(0, 6).map((g) => (
                <GroupCard key={g.folder} g={g} />
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {!undone && report.moved > 0 && (
              <>
                {isTauri() && (
                  <button
                    type="button"
                    onClick={() => void openDirectory(report.dest).catch((e) => toast.error(errorMessage(e)))}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-sm font-medium text-white"
                  >
                    <FolderOpen className="w-4 h-4" /> Open “{baseName(report.dest)}”
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void undo()}
                  disabled={tidy.undoing}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-neutral-700 text-sm text-neutral-200 hover:bg-neutral-800 disabled:opacity-50"
                >
                  {tidy.undoing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Undo2 className="w-4 h-4" />}
                  {tidy.undoing ? "Putting back…" : "Undo, put it all back"}
                </button>
              </>
            )}
            <button
              type="button"
              onClick={again}
              disabled={tidy.undoing}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-neutral-700 text-sm text-neutral-300 hover:bg-neutral-800 disabled:opacity-50"
            >
              <Sparkles className="w-4 h-4" /> Tidy something else
            </button>
          </div>
          {!undone && report.moved > 0 && (
            <p className="text-[12px] text-neutral-500">Changed your mind later? It's in History, where Undo works too.</p>
          )}
          {report.messages.length > 1 && (
            <details className="text-[12px] text-neutral-500">
              <summary className="cursor-pointer">Details</summary>
              <ul className="tabular-nums mt-1 space-y-0.5">
                {report.messages.map((m, i) => (
                  <li key={i} className="break-all">
                    {m}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      </Shell>
    );
  }

  // ---------- Choose ----------
  const usable = (places || []).filter((p) => p.files > 0);
  const shownGroups = plan ? (showAllGroups ? plan.groups : plan.groups.slice(0, 9)) : [];

  return (
    <Shell>
      {tidy.error && (
        <div className="rounded-lg border border-red-900/60 bg-red-950/30 p-3 text-xs text-red-300 flex items-start gap-2" role="alert">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span className="flex-1">{tidy.error}</span>
          <button type="button" onClick={forgetTidy} aria-label="Dismiss" className="text-red-300/70 hover:text-red-200">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 1. Where */}
      <section className="space-y-3" aria-label="Step 1: which drive">
        <StepTitle n={1} title="Which drive?" />
        {places === null ? (
          <div className="flex items-center gap-2 text-xs text-neutral-500">
            <Loader2 className="w-3.5 h-3.5 animate-spin" /> Looking…
          </div>
        ) : usable.length === 0 ? (
          <div className={`${card} p-6 text-center space-y-2`}>
            <HardDrive className="w-8 h-8 text-neutral-600 mx-auto" />
            <p className="text-sm text-neutral-200">No drives in your Library yet</p>
            <p className="text-xs text-neutral-500">Add a drive or folder and scan it, then come back here.</p>
            {onGoDrives && (
              <button
                type="button"
                onClick={onGoDrives}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-sm font-medium text-white"
              >
                <HardDrive className="w-4 h-4" /> Go to Drives
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2" role="radiogroup" aria-label="Drive">
              {usable.map((p) => {
                const on = p.rootId === rootId;
                return (
                  <button
                    key={p.rootId}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    disabled={!p.available}
                    onClick={() => {
                      setRootId(p.rootId);
                      setInside(null);
                    }}
                    className={`text-left rounded-xl border p-3.5 flex items-center gap-3 transition-colors disabled:opacity-50 ${
                      on ? "border-emerald-500 bg-emerald-500/10 ring-1 ring-emerald-500/50" : "border-neutral-800 bg-neutral-900/60 hover:border-neutral-600"
                    }`}
                  >
                    <HardDrive className={`w-7 h-7 shrink-0 ${on ? "text-emerald-400" : "text-neutral-500"}`} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold text-neutral-100 truncate">{p.name}</span>
                      <span className="block text-[12px] text-neutral-400">
                        {p.available ? `${plural(p.files, "file")} · ${formatBytes(p.bytes)}` : "Not plugged in"}
                      </span>
                      <span className="tabular-nums block text-[11px] text-neutral-600 truncate" title={p.path}>
                        {p.path}
                      </span>
                    </span>
                    {on && <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />}
                  </button>
                );
              })}
            </div>
            <div className="flex items-center gap-2 text-[12px] text-neutral-500">
              {inside ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-neutral-800 text-neutral-200">
                  <FolderOpen className="w-3.5 h-3.5" /> Only “{baseName(inside)}”
                  <button type="button" onClick={() => setInside(null)} aria-label="Whole drive" className="text-neutral-400 hover:text-white">
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ) : (
                isTauri() && (
                  <button type="button" onClick={() => void chooseFolder()} className="underline underline-offset-2 hover:text-neutral-300">
                    Only one folder of it…
                  </button>
                )
              )}
            </div>
          </>
        )}
      </section>

      {/* 2. How */}
      {place && (
        <section className="space-y-3" aria-label="Step 2: how to sort">
          <StepTitle n={2} title="How do you want it sorted?" />
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2" role="radiogroup" aria-label="Sort by">
            {HOW.map((h) => {
              const on = h.id === how;
              const noTags = h.id === "tag" && tags.length === 0;
              return (
                <button
                  key={h.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  disabled={noTags}
                  title={noTags ? "Make some tags first (Tags page)" : undefined}
                  onClick={() => setHow(h.id)}
                  className={`text-left rounded-xl border p-3.5 transition-colors disabled:opacity-40 ${
                    on ? "border-emerald-500 bg-emerald-500/10 ring-1 ring-emerald-500/50" : "border-neutral-800 bg-neutral-900/60 hover:border-neutral-600"
                  }`}
                >
                  <span className={`w-9 h-9 rounded-lg flex items-center justify-center ${h.tint}`} aria-hidden>
                    <h.icon className="w-5 h-5" />
                  </span>
                  <span className="block mt-2 text-sm font-semibold text-neutral-100">{h.title}</span>
                  <span className="block text-[12px] text-neutral-400">{noTags ? "Make some tags first" : h.text}</span>
                </button>
              );
            })}
          </div>

          {how === "date" && (
            <div className="flex gap-2" role="radiogroup" aria-label="Date folders">
              <button type="button" role="radio" aria-checked={!yearsOnly} className={chip(!yearsOnly)} onClick={() => setYearsOnly(false)}>
                Year, then month
              </button>
              <button type="button" role="radio" aria-checked={yearsOnly} className={chip(yearsOnly)} onClick={() => setYearsOnly(true)}>
                Just years
              </button>
            </div>
          )}

          {how === "tag" && tags.length > 0 && (
            <div className={`${card} p-3 space-y-3`}>
              <div className="text-xs text-neutral-300">Which tags get a folder?</div>
              <div className="flex flex-wrap gap-1.5">
                <button type="button" className={chip(tagIds.length === 0)} onClick={() => setTagIds([])} aria-pressed={tagIds.length === 0}>
                  All tags
                </button>
                {tags.map((t) => {
                  const on = tagIds.includes(t.id);
                  return (
                    <button
                      key={t.id}
                      type="button"
                      aria-pressed={on}
                      className={chip(on)}
                      onClick={() => setTagIds(on ? tagIds.filter((x) => x !== t.id) : [...tagIds, t.id])}
                    >
                      <span className="inline-block w-2 h-2 rounded-full mr-1.5" style={{ backgroundColor: t.color || "#10b981" }} />
                      {t.name}
                    </button>
                  );
                })}
              </div>
              {tagIds.length > 1 && <p className="text-[12px] text-neutral-500">A file with two of these tags goes to the one you picked first.</p>}
              <Toggle on={everythingElse} onChange={setEverythingElse} label="Put files without these tags in “Everything else”" />
            </div>
          )}

          {how === "groups" && (
            <GroupsEditor groups={groups} tags={tags} onChange={updateGroups} everythingElse={everythingElse} onEverythingElse={setEverythingElse} />
          )}
        </section>
      )}

      {/* 3. Look, then go */}
      {place && (how !== "groups" || groups.some((g) => g.name.trim())) && (
        <section className="space-y-3" aria-label="Step 3: look and tidy up">
          <StepTitle n={3} title="Look, then tidy up" hint="Nothing moves until you press the green button." />
          {planError ? (
            <div className="rounded-lg border border-amber-900/60 bg-amber-950/20 p-3 text-xs text-amber-300 flex items-start gap-2" role="alert">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              {planError}
            </div>
          ) : !plan ? (
            <div className="flex items-center gap-2 text-xs text-neutral-500">
              <Loader2 className="w-3.5 h-3.5 animate-spin" /> Working out where everything goes…
            </div>
          ) : (
            <div className={`space-y-3 transition-opacity ${planning ? "opacity-60" : ""}`}>
              {plan.movingFiles === 0 ? (
                <div className={`${card} p-5 flex items-center gap-3`}>
                  <CheckCircle2 className="w-7 h-7 text-emerald-400 shrink-0" />
                  <div>
                    <div className="text-sm font-semibold text-neutral-100">Nothing to sort here. It's already tidy!</div>
                    <div className="text-xs text-neutral-500">{plural(plan.totalFiles, "file")} looked at.</div>
                  </div>
                </div>
              ) : (
                <>
                  <p className="text-sm text-neutral-300" data-testid="tidy-summary">
                    <strong className="text-neutral-100">{plural(plan.movingFiles, "file")}</strong> ({formatBytes(plan.movingBytes)}) go into{" "}
                    <strong className="text-neutral-100">{plural(plan.groups.length, "folder")}</strong> inside “{baseName(plan.dest)}”:
                  </p>
                  <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2">
                    {shownGroups.map((g) => (
                      <GroupCard key={g.folder} g={g} />
                    ))}
                  </div>
                  {plan.groups.length > 9 && (
                    <button type="button" onClick={() => setShowAllGroups((v) => !v)} className="text-[12px] text-neutral-400 underline underline-offset-2 hover:text-neutral-200">
                      {showAllGroups ? "Show fewer" : `Show all ${plan.groups.length} folders`}
                    </button>
                  )}
                  {plan.examples.length > 0 && (
                    <div className="text-[12px] text-neutral-500 space-y-0.5">
                      <div>For example:</div>
                      {plan.examples.slice(0, 2).map((e) => (
                        <div key={e.from} className="tabular-nums flex items-center gap-1.5 min-w-0">
                          <span className="truncate" title={e.from}>
                            {e.from}
                          </span>
                          <ArrowRight className="w-3 h-3 shrink-0 text-emerald-500" />
                          <span className="truncate text-neutral-300" title={e.to}>
                            {e.to}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  {plan.renamed > 0 && (
                    <p className="text-[12px] text-neutral-500">
                      {isAre(plan.renamed, "file", "shares", "share")} a name with another file, so {plan.renamed === 1 ? "it gets" : "they get"} a number, like “photo (2).jpg”. Nothing is overwritten.
                    </p>
                  )}
                </>
              )}

              {plan.staying.length > 0 && (
                <details className={`${card} p-3`}>
                  <summary className="cursor-pointer text-xs text-neutral-300 select-none">
                    {plural(plan.staying.reduce((n, s) => n + s.files, 0), "file")} stay where they are
                  </summary>
                  <ul className="mt-2 space-y-1.5">
                    {plan.staying.map((s) => (
                      <li key={s.reason} className="text-[12px]">
                        <span className="text-neutral-200">
                          {STAY_TEXT[s.reason].title}: {s.files.toLocaleString()}
                        </span>{" "}
                        <span className="text-neutral-500">{STAY_TEXT[s.reason].why}</span>
                        <div className="text-neutral-600 truncate">{s.samples.slice(0, 4).join(", ")}</div>
                      </li>
                    ))}
                  </ul>
                </details>
              )}

              <div>
                <button
                  type="button"
                  onClick={() => setMoreOpen((v) => !v)}
                  aria-expanded={moreOpen}
                  className="inline-flex items-center gap-1 text-[12px] text-neutral-400 hover:text-neutral-200"
                >
                  {moreOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />} More options
                </button>
                {moreOpen && (
                  <div className={`${card} mt-2 p-3 space-y-3`}>
                    <label className="block">
                      <span className="block text-xs text-neutral-200">Put everything in a folder called</span>
                      <input
                        value={folderName}
                        onChange={(e) => setFolderName(e.target.value)}
                        onBlur={() => !folderName.trim() && setFolderName("Sorted")}
                        className="mt-1 w-56 px-2.5 py-1.5 rounded-md bg-neutral-950 border border-neutral-700 text-xs text-neutral-100 focus:outline-none focus:border-emerald-500"
                        aria-label="Folder name"
                      />
                    </label>
                    <Toggle
                      on={keepFolders}
                      onChange={setKeepFolders}
                      label="Keep each file's folder inside its group"
                      hint="Keeps albums and projects together: Pictures/Holiday 2019/IMG_0001.jpg. Off: all in one big folder."
                    />
                    <Toggle on={removeEmpty} onChange={setRemoveEmpty} label="Tidy away folders that end up empty" hint="Undo brings them back." />
                  </div>
                )}
              </div>

              {plan.movingFiles > 0 && (
                <div className="pt-1 space-y-2">
                  <button
                    type="button"
                    onClick={() => void go()}
                    disabled={planning}
                    className="inline-flex items-center gap-2.5 px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-base font-semibold text-white shadow-lg shadow-emerald-900/30 disabled:opacity-60"
                  >
                    <Sparkles className="w-5 h-5" /> Tidy up {plural(plan.movingFiles, "file")}
                  </button>
                  <p className="text-[12px] text-neutral-500">Nothing is deleted or overwritten. One click puts it all back.</p>
                </div>
              )}
            </div>
          )}
        </section>
      )}
    </Shell>
  );
};

const Shell: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div id="page-organize" className="flex-1 overflow-y-auto bg-neutral-950 text-neutral-200">
    <div className="max-w-5xl mx-auto p-5 space-y-6">
      <div>
        <h1 className="text-base font-semibold text-neutral-100">Organize a drive</h1>
        <p className="text-xs text-neutral-500">Sort files into a few big folders. You see everything first, and one click puts it all back.</p>
      </div>
      {children}
    </div>
  </div>
);

/** "My groups": name, picture, and what goes in. */
const GroupsEditor: React.FC<{
  groups: TidyGroup[];
  tags: Tag[];
  onChange: (g: TidyGroup[]) => void;
  everythingElse: boolean;
  onEverythingElse: (v: boolean) => void;
}> = ({ groups, tags, onChange, everythingElse, onEverythingElse }) => {
  const patch = (i: number, p: Partial<TidyGroup>) => onChange(groups.map((g, j) => (j === i ? { ...g, ...p } : g)));
  const move = (i: number, d: -1 | 1) => {
    const next = [...groups];
    const [g] = next.splice(i, 1);
    next.splice(i + d, 0, g);
    onChange(next);
  };
  const have = new Set(groups.map((g) => g.name.trim().toLowerCase()));
  const starters = STARTERS.filter((s) => !have.has(s.name.toLowerCase()));
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  return (
    <div className="space-y-2">
      {groups.map((g, i) => (
        <div key={i} className={`${card} p-3 space-y-2.5`} data-testid="tidy-group-editor">
          <div className="flex items-center gap-2">
            <button
              type="button"
              title="Change the picture"
              aria-label="Change the picture"
              onClick={() => patch(i, { icon: nextPicture(g.icon) })}
              className={`w-9 h-9 shrink-0 rounded-lg flex items-center justify-center hover:ring-1 hover:ring-neutral-500 ${groupPicture(g.icon).tint}`}
            >
              <GroupPicture icon={g.icon} className="w-5 h-5" />
            </button>
            <input
              value={g.name}
              onChange={(e) => patch(i, { name: e.target.value })}
              placeholder="Name of the folder"
              aria-label="Group name"
              className="flex-1 min-w-0 px-2.5 py-1.5 rounded-md bg-neutral-950 border border-neutral-700 text-sm text-neutral-100 focus:outline-none focus:border-emerald-500"
            />
            <button type="button" onClick={() => move(i, -1)} disabled={i === 0} aria-label="Move up" title="Move up (wins over the ones below)" className="p-1.5 text-neutral-500 hover:text-neutral-200 disabled:opacity-30">
              <ChevronUp className="w-4 h-4" />
            </button>
            <button type="button" onClick={() => move(i, 1)} disabled={i === groups.length - 1} aria-label="Move down" className="p-1.5 text-neutral-500 hover:text-neutral-200 disabled:opacity-30">
              <ChevronDown className="w-4 h-4" />
            </button>
            <button type="button" onClick={() => onChange(groups.filter((_, j) => j !== i))} aria-label="Remove group" title="Remove group" className="p-1.5 text-neutral-500 hover:text-red-400">
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
          <div className="text-[12px] text-neutral-500">What goes in? (any of these)</div>
          <div className="flex flex-wrap gap-1.5">
            {KIND_CHOICES.map((k) => (
              <button key={k.kind} type="button" aria-pressed={g.kinds.includes(k.kind)} className={chip(g.kinds.includes(k.kind))} onClick={() => patch(i, { kinds: toggle(g.kinds, k.kind) })}>
                {k.label}
              </button>
            ))}
            {tags.map((t) => (
              <button key={t.id} type="button" aria-pressed={g.tagIds.includes(t.id)} className={chip(g.tagIds.includes(t.id))} onClick={() => patch(i, { tagIds: toggle(g.tagIds, t.id) })}>
                <TagIcon className="inline w-3 h-3 mr-1 -mt-0.5" style={{ color: t.color || undefined }} />
                {t.name}
              </button>
            ))}
          </div>
          <div className="grid sm:grid-cols-2 gap-2">
            <ListInput label="Words in the name" placeholder="invoice, homework" value={g.words} onChange={(words) => patch(i, { words })} />
            <ListInput label="File endings" placeholder="psd, blend" value={g.extensions} onChange={(extensions) => patch(i, { extensions })} />
          </div>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-1.5">
        {starters.map((s) => (
          <button key={s.name} type="button" onClick={() => onChange([...groups, { ...s }])} className={chip(false)}>
            <GroupPicture icon={s.icon} className="inline w-3 h-3 mr-1 -mt-0.5" />
            {s.name}
          </button>
        ))}
        <button
          type="button"
          onClick={() => onChange([...groups, { name: "", icon: PICTURE.star, kinds: [], extensions: [], tagIds: [], words: [] }])}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-dashed border-neutral-600 text-[12px] text-neutral-300 hover:border-neutral-400"
        >
          <Plus className="w-3 h-3" /> Make a group
        </button>
      </div>
      {groups.length === 0 && <p className="text-[12px] text-neutral-500">Tap a ready-made group above, or make your own.</p>}
      {groups.length > 1 && <p className="text-[12px] text-neutral-500">If a file fits two groups, the one higher up wins.</p>}
      {groups.length > 0 && <Toggle on={everythingElse} onChange={onEverythingElse} label="Put files that fit no group in “Everything else”" />}
    </div>
  );
};

/** A comma-separated list that stays easy to type into. */
const ListInput: React.FC<{ label: string; placeholder: string; value: string[]; onChange: (v: string[]) => void }> = ({ label, placeholder, value, onChange }) => {
  const [text, setText] = useState(value.join(", "));
  const last = useRef(value);
  useEffect(() => {
    if (value.join(",") !== last.current.join(",")) setText(value.join(", "));
    last.current = value;
  }, [value]);
  return (
    <label className="block">
      <span className="block text-[12px] text-neutral-500">{label}</span>
      <input
        value={text}
        placeholder={placeholder}
        onChange={(e) => {
          setText(e.target.value);
          const next = splitList(e.target.value);
          last.current = next;
          onChange(next);
        }}
        className="mt-0.5 w-full px-2.5 py-1.5 rounded-md bg-neutral-950 border border-neutral-700 text-xs text-neutral-100 focus:outline-none focus:border-emerald-500"
      />
    </label>
  );
};
