import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  CalendarDays,
  ChevronRight,
  FileType2,
  Folder,
  FolderTree,
  Layers,
  Loader2,
  Plus,
  Ruler,
  Tag as TagIcon,
  Workflow,
  X,
} from "lucide-react";
import { applyOrganize, errorMessage, planOrganize } from "../api";
import { newRule } from "../rules";
import { FileRow, OrganizeMode, OrganizeOptions, OrganizeRule, PlanItem, Report, Tag } from "../types";
import { RulesEditor } from "./RulesEditor";

interface OrganizeModalProps {
  open: boolean;
  files: FileRow[];
  tags: Tag[];
  /** Rule selected when the dialog opens. */
  defaultMode?: OrganizeMode;
  /** Tags to put first in the priority list (e.g. the tags being viewed). */
  preferredTagIds?: number[];
  onClose: () => void;
  onDone: (report: Report) => void;
}

const RULES: { mode: OrganizeMode; label: string; hint: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { mode: "ByTag", label: "Tag", hint: "One folder per tag", icon: TagIcon },
  { mode: "ByKind", label: "Kind", hint: "Images, Documents, Videos…", icon: Layers },
  { mode: "ByDate", label: "Month", hint: "2026-09, 2026-10…", icon: CalendarDays },
  { mode: "ByExt", label: "Extension", hint: "jpg, pdf, mp4…", icon: FileType2 },
  { mode: "BySize", label: "Size", hint: "Small, Medium, Large, Huge", icon: Ruler },
  { mode: "ByRules", label: "Your rules", hint: "Name patterns, types, sizes, dates, tags → folders", icon: Workflow },
];

const SKIP_TEXT: Record<string, string> = {
  skipSameName: "Already in the right folder",
  skipExists: "A file with the same name is already there",
  skipNoTag: "Has none of the chosen tags — stays where it is",
  skipNoRule: "Matches no rule — stays where it is",
};

/** Splits on either separator so Windows and POSIX paths both work. */
const splitPath = (p: string) => p.split(/[\\/]+/).filter((x, i) => x !== "" || i === 0);
const dirOf = (p: string) => {
  const parts = splitPath(p);
  return parts.slice(0, -1).join("/");
};

export const OrganizeModal: React.FC<OrganizeModalProps> = ({
  open,
  files,
  tags,
  defaultMode = "ByKind",
  preferredTagIds = [],
  onClose,
  onDone,
}) => {
  const [mode, setMode] = useState<OrganizeMode>(defaultMode);
  const [dest, setDest] = useState("organized");
  const [priority, setPriority] = useState<number[]>([]);
  const [nestByCategory, setNestByCategory] = useState(false);
  const [collectUntagged, setCollectUntagged] = useState(false);
  const [untaggedName, setUntaggedName] = useState("Untagged");
  // ByRules: kept while the dialog component lives, so reopening keeps the chain.
  const [rules, setRules] = useState<OrganizeRule[]>(() => [
    { ...newRule(1), name: "Photos", kinds: ["image"], folder: "Photos/{year}/{month}" },
  ]);
  const [unmatchedFolder, setUnmatchedFolder] = useState<string | null>(null);
  const rulesKey = JSON.stringify([rules, unmatchedFolder]);

  const [plan, setPlan] = useState<PlanItem[] | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [planning, setPlanning] = useState(false);
  const [applying, setApplying] = useState(false);
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set());

  const fileIds = useMemo(() => files.map((f) => f.id), [files]);
  // Stable key so a parent re-render with an equal selection doesn't re-plan.
  const idsKey = fileIds.join(",");
  const fileById = useMemo(() => new Map(files.map((f) => [f.id, f])), [files]);

  // How many of the selected files carry each tag.
  const tagUsage = useMemo(() => {
    const m = new Map<number, number>();
    for (const f of files) for (const t of f.tagIds || []) m.set(t, (m.get(t) || 0) + 1);
    return m;
  }, [files]);

  // Reset whenever the dialog opens for a new selection.
  useEffect(() => {
    if (!open) return;
    setMode(defaultMode);
    setPlan(null);
    setPlanError(null);
    setOpenGroups(new Set());
    const preferred = preferredTagIds.filter((id) => tagUsage.has(id));
    const rest = Array.from(tagUsage.entries())
      .filter(([id]) => !preferred.includes(id) && tags.some((t) => t.id === id))
      .sort((a, b) => b[1] - a[1])
      .map(([id]) => id);
    setPriority([...preferred, ...rest]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Live preview: re-plan shortly after any setting changes.
  useEffect(() => {
    if (!open || fileIds.length === 0) return;
    if (mode === "ByTag" && priority.length === 0) {
      setPlan(null);
      setPlanError(
        tagUsage.size === 0
          ? "None of the selected files have tags yet. Tag them first, or pick another rule."
          : "Add at least one tag to make folders from."
      );
      return;
    }
    let cancelled = false;
    setPlanning(true);
    const timer = setTimeout(async () => {
      try {
        const options: OrganizeOptions | null =
          mode === "ByTag"
            ? { tagIds: priority, nestByCategory, untaggedFolder: collectUntagged ? untaggedName : null }
            : mode === "ByRules"
              ? { rules, unmatchedFolder }
              : null;
        const p = await planOrganize(fileIds, mode, dest, options);
        if (!cancelled) {
          setPlan(p);
          setPlanError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setPlan(null);
          setPlanError(errorMessage(err));
        }
      } finally {
        if (!cancelled) setPlanning(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, idsKey, mode, dest, priority, nestByCategory, collectUntagged, untaggedName, tagUsage.size, rulesKey]);

  // Group planned moves by destination folder; collect skips by reason.
  const { groups, base, skips, moveCount } = useMemo(() => {
    const groups = new Map<string, PlanItem[]>();
    const skips = new Map<string, PlanItem[]>();
    let moveCount = 0;
    for (const item of plan || []) {
      if (item.status === "move") {
        moveCount++;
        const d = dirOf(item.to);
        groups.set(d, [...(groups.get(d) || []), item]);
      } else {
        skips.set(item.status, [...(skips.get(item.status) || []), item]);
      }
    }
    // Common parent of all target folders, shown once instead of on every row.
    const dirs = Array.from(groups.keys()).map((d) => d.split("/"));
    let common: string[] = dirs[0] ? [...dirs[0]] : [];
    for (const d of dirs) {
      let i = 0;
      while (i < common.length && i < d.length && common[i] === d[i]) i++;
      common = common.slice(0, i);
    }
    if (dirs.length === 1) common = common.slice(0, -1);
    const sorted = Array.from(groups.entries()).sort((a, b) => b[1].length - a[1].length);
    return { groups: sorted, base: common.join("/"), skips, moveCount };
  }, [plan]);

  const relFolder = (d: string) => (base && d.startsWith(base) ? d.slice(base.length).replace(/^\//, "") : d) || "/";

  const handleApply = async () => {
    if (!plan || moveCount === 0) return;
    setApplying(true);
    try {
      const report = await applyOrganize(plan);
      onDone(report);
    } catch (err) {
      setPlanError(errorMessage(err));
    } finally {
      setApplying(false);
    }
  };

  const movePriority = (idx: number, delta: number) => {
    setPriority((prev) => {
      const next = [...prev];
      const j = idx + delta;
      if (j < 0 || j >= next.length) return prev;
      [next[idx], next[j]] = [next[j], next[idx]];
      return next;
    });
  };

  const unusedTags = tags
    .filter((t) => !priority.includes(t.id))
    .sort((a, b) => (tagUsage.get(b.id) || 0) - (tagUsage.get(a.id) || 0) || a.name.localeCompare(b.name));

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="organize-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
      onKeyDown={(e) => e.key === "Escape" && onClose()}
    >
      <div className="w-full max-w-4xl max-h-[88vh] flex flex-col bg-neutral-900 border border-neutral-800 rounded-xl shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-neutral-800 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <FolderTree className="w-4 h-4 text-emerald-400" />
            <h3 id="organize-title" className="text-sm font-semibold text-neutral-100">
              Sort {files.length.toLocaleString()} {files.length === 1 ? "file" : "files"} into folders
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1 rounded text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 grid md:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
          {/* Settings */}
          <div className="p-5 space-y-5 overflow-y-auto border-b md:border-b-0 md:border-r border-neutral-800">
            <fieldset>
              <legend className="text-xs font-medium text-neutral-300 mb-2">Make a folder for each</legend>
              <div className="grid grid-cols-2 gap-1.5">
                {RULES.map((r) => {
                  const Icon = r.icon;
                  const active = mode === r.mode;
                  return (
                    <button
                      key={r.mode}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setMode(r.mode)}
                      className={`flex items-start gap-2 p-2.5 rounded-lg border text-left transition-colors ${
                        active
                          ? "bg-emerald-950/50 border-emerald-700 text-emerald-200"
                          : "bg-neutral-950/40 border-neutral-800 text-neutral-300 hover:border-neutral-700"
                      } ${r.mode === "ByTag" || r.mode === "ByRules" ? "col-span-2" : ""}`}
                    >
                      <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${active ? "text-emerald-400" : "text-neutral-500"}`} />
                      <span className="min-w-0">
                        <span className="block text-xs font-medium">{r.label}</span>
                        <span className="block text-[11px] text-neutral-500 truncate">{r.hint}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </fieldset>

            {mode === "ByTag" && (
              <div className="space-y-4">
                <div>
                  <div className="flex items-baseline justify-between mb-1.5">
                    <span className="text-xs font-medium text-neutral-300">Tag folders, in priority order</span>
                    <span className="text-[11px] text-neutral-500">{priority.length} chosen</span>
                  </div>
                  <p className="text-[11px] text-neutral-500 mb-2">
                    A file with several of these tags goes into the first one's folder.
                  </p>
                  <ol className="space-y-1">
                    {priority.map((id, idx) => {
                      const t = tags.find((x) => x.id === id);
                      if (!t) return null;
                      return (
                        <li
                          key={id}
                          className="flex items-center gap-2 pl-2 pr-1 py-1 rounded-md bg-neutral-950/60 border border-neutral-800 text-xs"
                        >
                          <span className="w-4 text-[10px] text-neutral-500 tabular-nums text-right">{idx + 1}</span>
                          <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: t.color || "#10b981" }} />
                          <span className="flex-1 min-w-0 truncate text-neutral-200">
                            {nestByCategory && t.category ? (
                              <span className="text-neutral-500">{t.category} / </span>
                            ) : null}
                            {t.name}
                          </span>
                          <span className="text-[11px] text-neutral-500 tabular-nums">{tagUsage.get(id) || 0}</span>
                          <button
                            type="button"
                            onClick={() => movePriority(idx, -1)}
                            disabled={idx === 0}
                            aria-label={`Move ${t.name} up`}
                            className="p-0.5 rounded text-neutral-500 hover:text-neutral-200 disabled:opacity-30"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => movePriority(idx, 1)}
                            disabled={idx === priority.length - 1}
                            aria-label={`Move ${t.name} down`}
                            className="p-0.5 rounded text-neutral-500 hover:text-neutral-200 disabled:opacity-30"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setPriority((p) => p.filter((x) => x !== id))}
                            aria-label={`Remove ${t.name}`}
                            className="p-0.5 rounded text-neutral-500 hover:text-red-400"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                  {unusedTags.length > 0 && (
                    <label className="mt-2 flex items-center gap-2 text-xs text-neutral-400">
                      <Plus className="w-3.5 h-3.5" />
                      <select
                        value=""
                        onChange={(e) => {
                          const id = Number(e.target.value);
                          if (id) setPriority((p) => [...p, id]);
                        }}
                        className="flex-1 px-2 py-1 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-200"
                      >
                        <option value="">Add a tag…</option>
                        {unusedTags.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.category ? `${t.category} / ` : ""}
                            {t.name} ({tagUsage.get(t.id) || 0} of these files)
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>

                <label className="flex items-start gap-2 text-xs text-neutral-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={nestByCategory}
                    onChange={(e) => setNestByCategory(e.target.checked)}
                    className="mt-0.5 accent-emerald-500"
                  />
                  <span>
                    Group tag folders by category
                    <span className="block text-[11px] text-neutral-500">e.g. Places/Oslo instead of Oslo</span>
                  </span>
                </label>

                <div className="space-y-1.5">
                  <label className="flex items-start gap-2 text-xs text-neutral-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={collectUntagged}
                      onChange={(e) => setCollectUntagged(e.target.checked)}
                      className="mt-0.5 accent-emerald-500"
                    />
                    <span>
                      Collect files without these tags
                      <span className="block text-[11px] text-neutral-500">Otherwise they stay where they are</span>
                    </span>
                  </label>
                  {collectUntagged && (
                    <input
                      type="text"
                      value={untaggedName}
                      onChange={(e) => setUntaggedName(e.target.value)}
                      aria-label="Folder for files without tags"
                      className="ml-6 w-[calc(100%-1.5rem)] px-2.5 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-100 focus:outline-hidden focus:border-emerald-500"
                    />
                  )}
                </div>
              </div>
            )}

            {mode === "ByRules" && (
              <RulesEditor
                rules={rules}
                onRulesChange={setRules}
                unmatchedFolder={unmatchedFolder}
                onUnmatchedChange={setUnmatchedFolder}
                tags={tags}
              />
            )}

            <div>
              <label htmlFor="organize-dest" className="text-xs font-medium text-neutral-300 block mb-1.5">
                Inside this folder
              </label>
              <input
                id="organize-dest"
                type="text"
                value={dest}
                onChange={(e) => setDest(e.target.value)}
                placeholder="organized"
                className="w-full px-2.5 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs font-mono text-neutral-100 focus:outline-hidden focus:border-emerald-500"
              />
              <p className="mt-1 text-[11px] text-neutral-500">
                Relative to each file's indexed folder. Leave empty to sort in place, or type a full path.
              </p>
            </div>
          </div>

          {/* Live preview */}
          <div className="flex flex-col min-h-0 bg-neutral-950/40">
            <div className="px-5 py-2.5 border-b border-neutral-800 flex items-center justify-between text-xs shrink-0">
              <span className="font-medium text-neutral-300">Preview</span>
              {planning ? (
                <span className="flex items-center gap-1.5 text-neutral-500">
                  <Loader2 className="w-3 h-3 animate-spin" /> Updating
                </span>
              ) : plan ? (
                <span className="text-neutral-500 tabular-nums">
                  {moveCount} to move · {groups.length} {groups.length === 1 ? "folder" : "folders"}
                </span>
              ) : null}
            </div>
            <div className="flex-1 min-h-[220px] overflow-y-auto p-3 space-y-1 font-mono text-[11px]">
              {planError ? (
                <div className="m-2 p-3 rounded-lg border border-amber-800/70 bg-amber-950/40 text-amber-200 font-sans text-xs">
                  {planError}
                </div>
              ) : !plan ? null : (
                <>
                  {base && (
                    <div className="px-2 pb-1.5 text-neutral-500 truncate" title={base}>
                      {base}/
                    </div>
                  )}
                  {groups.map(([folder, items]) => {
                    const isOpen = openGroups.has(folder);
                    return (
                      <div key={folder}>
                        <button
                          type="button"
                          aria-expanded={isOpen}
                          onClick={() =>
                            setOpenGroups((prev) => {
                              const n = new Set(prev);
                              if (n.has(folder)) n.delete(folder);
                              else n.add(folder);
                              return n;
                            })
                          }
                          className="w-full flex items-center gap-1.5 px-2 py-1.5 rounded hover:bg-neutral-800/60 text-left"
                        >
                          <ChevronRight
                            className={`w-3 h-3 text-neutral-500 shrink-0 transition-transform ${isOpen ? "rotate-90" : ""}`}
                          />
                          <Folder className="w-3.5 h-3.5 text-amber-400/90 shrink-0" />
                          <span className="flex-1 min-w-0 truncate text-neutral-200" title={folder}>
                            {relFolder(folder)}
                          </span>
                          <span className="text-neutral-500 tabular-nums">{items.length}</span>
                        </button>
                        {isOpen && (
                          <ul className="ml-9 mb-1 border-l border-neutral-800 pl-2.5 space-y-0.5">
                            {items.slice(0, 200).map((it) => (
                              <li key={it.fileId} className="truncate text-neutral-400" title={it.from}>
                                {fileById.get(it.fileId)?.name || splitPath(it.to).pop()}
                              </li>
                            ))}
                            {items.length > 200 && <li className="text-neutral-600">and {items.length - 200} more</li>}
                          </ul>
                        )}
                      </div>
                    );
                  })}

                  {skips.size > 0 && (
                    <div className="mt-3 pt-3 border-t border-neutral-800 space-y-1.5 font-sans">
                      {Array.from(skips.entries()).map(([status, items]) => (
                        <details key={status} className="px-2 text-xs text-neutral-400">
                          <summary className="cursor-pointer select-none">
                            <span className="tabular-nums text-neutral-300">{items.length}</span> skipped:{" "}
                            {SKIP_TEXT[status] || status}
                          </summary>
                          <ul className="mt-1 ml-4 font-mono text-[11px] space-y-0.5">
                            {items.slice(0, 100).map((it) => (
                              <li key={it.fileId} className="truncate text-neutral-500" title={it.from}>
                                {fileById.get(it.fileId)?.name || splitPath(it.from).pop()}
                              </li>
                            ))}
                          </ul>
                        </details>
                      ))}
                    </div>
                  )}

                  {moveCount === 0 && skips.size > 0 && (
                    <p className="px-2 pt-2 font-sans text-xs text-neutral-500">Nothing to move with these settings.</p>
                  )}
                </>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-neutral-800 flex items-center justify-between gap-3 shrink-0">
          <span className="text-[11px] text-neutral-500">You can undo this from Settings › History.</span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded text-xs bg-neutral-800 text-neutral-300 hover:bg-neutral-700"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleApply}
              disabled={!plan || moveCount === 0 || planning || applying}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded text-xs bg-emerald-600 text-white hover:bg-emerald-500 font-medium disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {applying && <Loader2 className="w-3 h-3 animate-spin" />}
              {moveCount > 0 ? `Move ${moveCount} ${moveCount === 1 ? "file" : "files"}` : "Move files"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
