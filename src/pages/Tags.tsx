import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { lookAtChosen, useSpaceToLook } from "../quickLook";
import { usePageActive } from "../components/KeepAlive";
import {
  ChevronRight,
  FolderTree,
  Inbox,
  LayoutGrid,
  List,
  PanelRight,
  Plus,
  Search as SearchIcon,
  Settings2,
  Tag as TagIcon,
  Tags as TagsIcon,
  Trash2,
  X,
} from "lucide-react";
import {
  createTag,
  deleteTag,
  errorMessage,
  isTauri,
  listTags,
  search,
  tagFiles,
  tagFilesMany,
  trashFiles,
  untagFiles,
  updateTag,
} from "../api";
import { Confirm } from "../components/Confirm";
import { ErrorState } from "../components/ErrorState";
import { GridSkeleton, TableSkeleton } from "../components/Skeleton";
import { InspectorPanel } from "../components/InspectorPanel";
import { describeReport, useCatalogChanged, useToast } from "../toast";
import { FileGrid } from "../components/FileGrid";
import { FileTable } from "../components/FileTable";
import { OrganizeModal } from "../components/OrganizeModal";
import { SelectionTagsPopover } from "../components/SelectionTagsPopover";
import { TagManagerModal } from "../components/TagManagerModal";
import { TagPicker } from "../components/TagPicker";
import { isFileDrag, readFileDrop } from "../dnd";
import { formatBytes } from "../format";
import { FileRow, Filters, Kind, SortKey, Tag } from "../types";

type View =
  | { kind: "overview" }
  | { kind: "untagged" }
  | { kind: "tags"; ids: number[]; mode: "any" | "all" };

interface TagsPageProps {
  /** Tags to open with (e.g. "show across all folders" from Browse). */
  initialTagIds?: number[];
  /** Changes each time another page asks for these tags, also for the same ones. */
  initialNonce?: number;
  /** Jump to a file's folder in Browse. */
  onOpenFolder?: (volumeId: number, folderPath: string) => void;
}

const KINDS: { value: Kind | ""; label: string }[] = [
  { value: "", label: "All kinds" },
  { value: "image", label: "Images" },
  { value: "video", label: "Videos" },
  { value: "audio", label: "Audio" },
  { value: "doc", label: "Documents" },
  { value: "pdf", label: "PDFs" },
  { value: "archive", label: "Archives" },
  { value: "code", label: "Code" },
  { value: "other", label: "Other" },
];

const GENERAL = "";
const categoryLabel = (c: string) => c || "General";

export const Tags: React.FC<TagsPageProps> = ({ initialTagIds, initialNonce, onOpenFolder }) => {
  const [tags, setTags] = useState<Tag[]>([]);
  const [view, setView] = useState<View>(() =>
    initialTagIds && initialTagIds.length ? { kind: "tags", ids: initialTagIds, mode: "any" } : { kind: "overview" }
  );
  const [untaggedTotal, setUntaggedTotal] = useState<number | null>(null);

  // File list for the current view
  const [files, setFiles] = useState<FileRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [total, setTotal] = useState<{ count: number; bytes: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const requestSeq = useRef(0);

  const [text, setText] = useState("");
  const [kind, setKind] = useState<Kind | "">("");
  const [viewMode, setViewMode] = useState<"table" | "grid">("table");
  const [sortKey, setSortKey] = useState<SortKey>("name");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("asc");

  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [lastSelectedId, setLastSelectedId] = useState<number | null>(null);

  // Rail state
  const [railQuery, setRailQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [newTagText, setNewTagText] = useState("");
  const [dropTarget, setDropTarget] = useState<number | null>(null);

  // Popovers & dialogs
  const [addTagsOpen, setAddTagsOpen] = useState(false);
  const [removeTagsOpen, setRemoveTagsOpen] = useState(false);
  const [organizeOpen, setOrganizeOpen] = useState(false);
  const [confirmTrashOpen, setConfirmTrashOpen] = useState(false);
  const [managerOpen, setManagerOpen] = useState(false);
  const toast = useToast();
  const flash = (msg: string, ms = 4000) => (ms >= 8000 ? toast.error(msg) : toast.success(msg));
  const [panelOpen, setPanelOpen] = useState<boolean>(() => {
    try {
      const v = localStorage.getItem("arkiv_details_panel");
      if (v !== null) return v === "true";
    } catch {}
    return typeof window !== "undefined" && window.innerWidth >= 1280;
  });
  const togglePanel = () =>
    setPanelOpen((o) => {
      try {
        localStorage.setItem("arkiv_details_panel", String(!o));
      } catch {}
      return !o;
    });

  // ---------- Data ----------

  const refreshTags = useCallback(async () => {
    try {
      setTags(await listTags());
    } catch (err) {
      flash(`Couldn't load tags: ${errorMessage(err)}`, 8000);
    }
  }, []);

  const refreshUntaggedCount = useCallback(async () => {
    try {
      const res = await search("", { ...emptyFilters(), untagged: true }, "name", null);
      setUntaggedTotal(typeof res.total === "number" ? res.total : res.rows.length);
    } catch {
      setUntaggedTotal(null);
    }
  }, []);

  useEffect(() => {
    refreshTags();
    refreshUntaggedCount();
  }, [refreshTags, refreshUntaggedCount]);

  // Opening from Browse with a different set of tags.
  const initialKey = (initialTagIds || []).join(",");
  useEffect(() => {
    if (initialTagIds && initialTagIds.length) setView({ kind: "tags", ids: initialTagIds, mode: "any" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialKey, initialNonce]);

  const viewFilters = (): Filters | null => {
    const base = { ...emptyFilters(), kind: kind || null };
    if (view.kind === "untagged") return { ...base, untagged: true };
    if (view.kind === "tags") return { ...base, tagIds: view.ids, tagMode: view.mode };
    return null;
  };

  const loadFiles = async (reset = true) => {
    const filters = viewFilters();
    if (!filters) return;
    if (!reset && (loadingMore || cursor === null)) return;
    const seq = reset ? ++requestSeq.current : requestSeq.current;
    if (reset) {
      setLoading(true);
      setLoadError(null);
      setLoadMoreError(null);
    } else {
      setLoadingMore(true);
      setLoadMoreError(null);
    }
    try {
      const res = await search(text.trim(), filters, sortKey, reset ? null : cursor, sortOrder);
      if (seq !== requestSeq.current) return;
      const rows = isTauri() ? res.rows : sortRows(res.rows, sortKey, sortOrder);
      setFiles((prev) => (reset ? rows : [...prev, ...rows]));
      setCursor(res.cursor);
      if (reset) {
        setTotal({
          count: typeof res.total === "number" ? res.total : rows.length,
          bytes: typeof res.totalBytes === "number" ? res.totalBytes : rows.reduce((n, f) => n + f.size, 0),
        });
      }
    } catch (err) {
      if (seq === requestSeq.current) {
        const msg = errorMessage(err);
        if (reset) setLoadError(msg);
        else setLoadMoreError(msg);
      }
    } finally {
      if (seq === requestSeq.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  };

  const viewKey = view.kind === "tags" ? `tags:${view.mode}:${view.ids.join(",")}` : view.kind;
  useEffect(() => {
    setSelectedIds(new Set());
    setLastSelectedId(null);
    if (view.kind === "overview") {
      setFiles([]);
      setTotal(null);
      return;
    }
    const t = setTimeout(() => loadFiles(true), text ? 200 : 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewKey, kind, sortKey, sortOrder, text]);

  // An undo elsewhere changed the catalog.
  useCatalogChanged(() => {
    afterTagChange();
  });

  /** Reload after tags changed, keeping the selection for files still in view. */
  const afterTagChange = async () => {
    await Promise.all([refreshTags(), refreshUntaggedCount()]);
    if (view.kind === "overview") return;
    await loadFiles(true);
  };
  useEffect(() => {
    // Prune selection to rows that are still listed.
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const present = new Set(files.map((f) => f.id));
      const next = new Set(Array.from(prev).filter((id) => present.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [files]);

  // ---------- Derived ----------

  const tagById = useMemo(() => new Map(tags.map((t) => [t.id, t])), [tags]);

  const grouped = useMemo(() => {
    const q = railQuery.trim().toLowerCase();
    const m = new Map<string, Tag[]>();
    for (const t of tags) {
      if (q && !t.name.toLowerCase().includes(q) && !(t.category || "").toLowerCase().includes(q)) continue;
      const c = t.category?.trim() || GENERAL;
      m.set(c, [...(m.get(c) || []), t]);
    }
    return Array.from(m.entries()).sort(([a], [b]) =>
      a === GENERAL ? 1 : b === GENERAL ? -1 : a.localeCompare(b, undefined, { sensitivity: "base" })
    );
  }, [tags, railQuery]);

  const selectedFiles = useMemo(() => files.filter((f) => selectedIds.has(f.id)), [files, selectedIds]);
  const activeTagIds = view.kind === "tags" ? view.ids : [];

  // ---------- Actions ----------

  const openTag = (tagId: number, additive: boolean) => {
    setView((v) => {
      if (additive && v.kind === "tags") {
        const ids = v.ids.includes(tagId) ? v.ids.filter((x) => x !== tagId) : [...v.ids, tagId];
        return ids.length ? { ...v, ids } : { kind: "overview" };
      }
      return { kind: "tags", ids: [tagId], mode: v.kind === "tags" ? v.mode : "any" };
    });
  };

  const handleDropOnTag = async (tag: Tag, fileIds: number[]) => {
    try {
      await tagFiles(fileIds, tag.id);
      flash(`Tagged ${fileIds.length} ${fileIds.length === 1 ? "file" : "files"} with "${tag.name}"`);
      await afterTagChange();
    } catch (err) {
      flash(`Tagging failed: ${errorMessage(err)}`, 8000);
    }
  };

  const handleAddTags = async (chosen: Tag[]) => {
    const ids = Array.from(selectedIds);
    if (!ids.length || !chosen.length) return;
    try {
      await tagFilesMany(
        ids,
        chosen.map((t) => t.id)
      );
      flash(`Added ${chosen.map((t) => `"${t.name}"`).join(", ")} to ${ids.length} ${ids.length === 1 ? "file" : "files"}`);
      await afterTagChange();
    } catch (err) {
      flash(`Tagging failed: ${errorMessage(err)}`, 8000);
    }
  };

  /** Details panel: add one tag quietly (the chips update in place). */
  const handleAddTagTo = async (tag: Tag, fileIds: number[]) => {
    try {
      await tagFiles(fileIds, tag.id);
      await afterTagChange();
    } catch (err) {
      flash(`Tagging failed: ${errorMessage(err)}`, 8000);
    }
  };

  const handleRemoveTag = async (tag: Tag, fileIds: number[]) => {
    try {
      await untagFiles(fileIds, tag.id);
      flash(`Removed "${tag.name}" from ${fileIds.length} ${fileIds.length === 1 ? "file" : "files"}`);
      await afterTagChange();
    } catch (err) {
      flash(`Couldn't remove tag: ${errorMessage(err)}`, 8000);
    }
  };

  const handleCreateFromRail = async () => {
    const raw = newTagText.trim();
    if (!raw) return;
    // "Category/Tag" creates the tag inside a category.
    const slash = raw.indexOf("/");
    const category = slash > 0 ? raw.slice(0, slash).trim() : null;
    const name = slash > 0 ? raw.slice(slash + 1).trim() : raw;
    if (!name) return;
    try {
      const created = await createTag(name, category, null);
      setNewTagText("");
      await refreshTags();
      // Tag the current selection straight away — the common "new tag for these" flow.
      if (selectedIds.size > 0) {
        await tagFiles(Array.from(selectedIds), created.id);
        flash(`Created "${created.name}" and tagged ${selectedIds.size} selected ${selectedIds.size === 1 ? "file" : "files"}`);
        await afterTagChange();
      } else {
        flash(`Created tag "${created.name}"`);
      }
    } catch (err) {
      flash(`Couldn't create tag: ${errorMessage(err)}`, 8000);
    }
  };

  const handleTrash = async () => {
    const ids = Array.from(selectedIds);
    try {
      const report = await trashFiles(ids);
      toast.success(describeReport("Moved", report).replace(/^(Moved \d+ files?)/, "$1 to trash"), {
        undoBatch: report.ok ? report.batch : undefined,
      });
      setSelectedIds(new Set());
      await afterTagChange();
    } catch (err) {
      flash(`Trash failed: ${errorMessage(err)}`, 8000);
    } finally {
      setConfirmTrashOpen(false);
    }
  };

  const handleToggleSelect = (id: number, isShift?: boolean) => {
    if (isShift && lastSelectedId !== null) {
      const a = files.findIndex((f) => f.id === lastSelectedId);
      const b = files.findIndex((f) => f.id === id);
      if (a !== -1 && b !== -1) {
        const range = files.slice(Math.min(a, b), Math.max(a, b) + 1);
        setSelectedIds((prev) => new Set([...prev, ...range.map((f) => f.id)]));
        return;
      }
    }
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setLastSelectedId(id);
  };

  const selectOnly = (f: FileRow) => {
    setSelectedIds(new Set([f.id]));
    setLastSelectedId(f.id);
  };

  const handleSelectAll = (select: boolean) => {
    setSelectedIds(select ? new Set(files.map((f) => f.id)) : new Set());
    setLastSelectedId(null);
  };

  const handleSort = (key: SortKey) => {
    if (sortKey === key) setSortOrder((o) => (o === "asc" ? "desc" : "asc"));
    else {
      setSortKey(key);
      setSortOrder("asc");
    }
  };

  // Keyboard: Ctrl/⌘+A, Esc, Delete
  const anyDialog = addTagsOpen || removeTagsOpen || organizeOpen || confirmTrashOpen || managerOpen;
  const pageActive = usePageActive();
  useSpaceToLook(() => lookAtChosen(files, selectedIds));
  useEffect(() => {
    if (!pageActive) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT")) return;
      if (anyDialog || view.kind === "overview") return;
      if (e.key === "i" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        togglePanel();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        handleSelectAll(true);
      } else if (e.key === "Escape" && selectedIds.size) {
        handleSelectAll(false);
      } else if (e.key === "Delete" && selectedIds.size) {
        e.preventDefault();
        setConfirmTrashOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anyDialog, view.kind, selectedIds.size, files]);

  // Drop handlers for tag rows and overview cards.
  const tagDropProps = (tag: Tag) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      if (dropTarget !== tag.id) setDropTarget(tag.id);
    },
    onDragLeave: () => setDropTarget((cur) => (cur === tag.id ? null : cur)),
    onDrop: (e: React.DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      setDropTarget(null);
      const ids = readFileDrop(e);
      if (ids.length) handleDropOnTag(tag, ids);
    },
  });

  // ---------- Render ----------

  const title =
    view.kind === "untagged" ? "Untagged files" : view.kind === "overview" ? "All tags" : null;

  return (
    <div id="page-tags" className="flex-1 flex min-h-0 bg-neutral-950 text-neutral-200">
      {/* Tag rail */}
      <aside className="w-64 shrink-0 border-r border-neutral-800 bg-neutral-900/40 flex flex-col min-h-0">
        <div className="p-2.5 border-b border-neutral-800">
          <div className="relative">
            <SearchIcon className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-neutral-500 pointer-events-none" />
            <input
              type="text"
              value={railQuery}
              onChange={(e) => setRailQuery(e.target.value)}
              placeholder="Find a tag"
              aria-label="Find a tag"
              className="w-full pl-7 pr-2 py-1.5 text-xs bg-neutral-900 border border-neutral-700/80 rounded focus:outline-hidden focus:border-emerald-500 text-neutral-200 placeholder:text-neutral-500"
            />
          </div>
        </div>

        <nav className="flex-1 overflow-y-auto p-1.5 space-y-0.5 text-xs" aria-label="Tags">
          <RailButton
            active={view.kind === "overview"}
            onClick={() => setView({ kind: "overview" })}
            icon={<TagsIcon className="w-3.5 h-3.5" />}
            label="All tags"
            count={tags.length}
          />
          <RailButton
            active={view.kind === "untagged"}
            onClick={() => setView({ kind: "untagged" })}
            icon={<Inbox className="w-3.5 h-3.5" />}
            label="Untagged"
            count={untaggedTotal ?? undefined}
          />

          {grouped.map(([cat, list]) => {
            const isCollapsed = collapsed.has(cat) && !railQuery;
            return (
              <div key={cat || "_general"} className="pt-2">
                <button
                  type="button"
                  aria-expanded={!isCollapsed}
                  onClick={() =>
                    setCollapsed((prev) => {
                      const n = new Set(prev);
                      if (n.has(cat)) n.delete(cat);
                      else n.add(cat);
                      return n;
                    })
                  }
                  className="w-full flex items-center gap-1 px-1.5 py-1 text-[12px] font-medium text-neutral-500 hover:text-neutral-300"
                >
                  <ChevronRight className={`w-3 h-3 transition-transform ${isCollapsed ? "" : "rotate-90"}`} />
                  <span className="flex-1 text-left truncate">{categoryLabel(cat)}</span>
                  <span className="tabular-nums">{list.length}</span>
                </button>
                {!isCollapsed &&
                  list.map((t) => {
                    const active = activeTagIds.includes(t.id);
                    const isDrop = dropTarget === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={(e) => openTag(t.id, e.ctrlKey || e.metaKey || e.shiftKey)}
                        title={`${t.name} — click to view, Ctrl-click to combine, drop files to tag`}
                        aria-pressed={active}
                        {...tagDropProps(t)}
                        className={`w-full flex items-center gap-2 pl-5 pr-2 py-1.5 rounded-md transition-colors ${
                          isDrop
                            ? "bg-emerald-900/60 ring-1 ring-emerald-500 text-emerald-100"
                            : active
                            ? "bg-neutral-800 text-neutral-100"
                            : "text-neutral-300 hover:bg-neutral-800/60"
                        }`}
                      >
                        <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: t.color || "#10b981" }} />
                        <span className="flex-1 min-w-0 truncate text-left">{t.name}</span>
                        <span className="text-[12px] text-neutral-500 tabular-nums">{t.count ?? 0}</span>
                      </button>
                    );
                  })}
              </div>
            );
          })}

          {tags.length > 0 && grouped.length === 0 && (
            <p className="px-2 py-3 text-neutral-500">No tags match "{railQuery}".</p>
          )}
        </nav>

        <div className="p-2.5 border-t border-neutral-800 space-y-2">
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={newTagText}
              onChange={(e) => setNewTagText(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleCreateFromRail()}
              placeholder={selectedIds.size ? `New tag for ${selectedIds.size} selected` : "New tag, or Category/Tag"}
              aria-label="New tag name"
              className="flex-1 min-w-0 px-2 py-1.5 text-xs bg-neutral-900 border border-neutral-700/80 rounded focus:outline-hidden focus:border-emerald-500 text-neutral-200 placeholder:text-neutral-500"
            />
            <button
              type="button"
              onClick={handleCreateFromRail}
              disabled={!newTagText.trim()}
              aria-label="Create tag"
              className="p-1.5 rounded bg-emerald-600 text-white hover:bg-emerald-500 disabled:opacity-40"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
          <button
            type="button"
            onClick={() => setManagerOpen(true)}
            className="w-full flex items-center justify-center gap-1.5 px-2 py-1.5 rounded text-xs text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800"
          >
            <Settings2 className="w-3.5 h-3.5" />
            Rename, recolor and group tags
          </button>
        </div>
      </aside>

      {/* Main */}
      <section className="flex-1 flex flex-col min-w-0 min-h-0">
        {/* Header */}
        <header className="px-4 py-2.5 border-b border-neutral-800 bg-neutral-900/50 flex flex-wrap items-center gap-x-3 gap-y-2 shrink-0">
          <div className="flex items-center gap-1.5 min-w-0 flex-1 flex-wrap">
            {title ? (
              <h1 className="text-sm font-semibold text-neutral-100">{title}</h1>
            ) : (
              <>
                {activeTagIds.map((id, i) => {
                  const t = tagById.get(id);
                  if (!t) return null;
                  return (
                    <React.Fragment key={id}>
                      {i > 0 && view.kind === "tags" && (
                        <button
                          type="button"
                          onClick={() =>
                            setView((v) => (v.kind === "tags" ? { ...v, mode: v.mode === "any" ? "all" : "any" } : v))
                          }
                          title="Switch between files with any of these tags and files with all of them"
                          className="px-1.5 py-0.5 rounded text-[12px] font-medium text-amber-300 hover:bg-neutral-800"
                        >
                          {view.mode === "all" ? "and" : "or"}
                        </button>
                      )}
                      <span className="flex items-center gap-1.5 pl-2 pr-1 py-0.5 rounded-full border border-neutral-700 bg-neutral-900 text-xs text-neutral-100">
                        <span className="w-2 h-2 rounded-full" style={{ backgroundColor: t.color || "#10b981" }} />
                        {t.category && <span className="text-neutral-500">{t.category} /</span>}
                        <span className="font-medium">{t.name}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setView((v) => {
                              if (v.kind !== "tags") return v;
                              const ids = v.ids.filter((x) => x !== id);
                              return ids.length ? { ...v, ids } : { kind: "overview" };
                            })
                          }
                          aria-label={`Stop filtering by ${t.name}`}
                          className="p-0.5 rounded-full text-neutral-500 hover:text-neutral-100 hover:bg-neutral-700"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    </React.Fragment>
                  );
                })}
                {activeTagIds.length === 1 && (
                  <span className="text-[12px] text-neutral-500 ml-1">Ctrl-click another tag to combine</span>
                )}
              </>
            )}
            {total && view.kind !== "overview" && (
              <span className="text-xs text-neutral-500 tabular-nums ml-1">
                {total.count.toLocaleString()} {total.count === 1 ? "file" : "files"} · {formatBytes(total.bytes)}
              </span>
            )}
          </div>

          {view.kind !== "overview" && (
            <div className="flex items-center gap-1.5">
              <div className="relative">
                <SearchIcon className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-neutral-500 pointer-events-none" />
                <input
                  type="text"
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  data-page-filter
                  placeholder="Filter by name"
                  aria-label="Filter by name"
                  className="pl-7 pr-2 py-1 text-xs bg-neutral-900 border border-neutral-700/80 rounded w-36 focus:outline-hidden focus:border-emerald-500 text-neutral-200 placeholder:text-neutral-500"
                />
              </div>
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as Kind | "")}
                aria-label="Kind"
                className="px-2 py-1 text-xs bg-neutral-900 border border-neutral-700/80 rounded text-neutral-200"
              >
                {KINDS.map((k) => (
                  <option key={k.value} value={k.value}>
                    {k.label}
                  </option>
                ))}
              </select>
              <div className="flex items-center bg-neutral-800 rounded border border-neutral-700 p-0.5">
                <button
                  type="button"
                  onClick={() => setViewMode("table")}
                  aria-label="List view"
                  className={`p-1 rounded ${viewMode === "table" ? "bg-neutral-700 text-emerald-400" : "text-neutral-400 hover:text-neutral-200"}`}
                >
                  <List className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("grid")}
                  aria-label="Grid view"
                  className={`p-1 rounded ${viewMode === "grid" ? "bg-neutral-700 text-emerald-400" : "text-neutral-400 hover:text-neutral-200"}`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                </button>
              </div>
              <button
                type="button"
                onClick={togglePanel}
                aria-pressed={panelOpen}
                title={panelOpen ? "Hide details (i)" : "Show details (i)"}
                className={`p-1.5 rounded border transition-colors ${
                  panelOpen
                    ? "bg-neutral-800 border-neutral-600 text-emerald-400"
                    : "bg-neutral-800 border-neutral-700 text-neutral-400 hover:text-neutral-200"
                }`}
              >
                <PanelRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </header>

        {/* Selection bar */}
        {selectedIds.size > 0 && (
          <div className="h-10 px-4 bg-emerald-950/40 border-b border-emerald-900/60 flex items-center justify-between gap-2 text-xs text-emerald-200 shrink-0">
            <div className="flex items-center gap-2">
              <span>
                <span className="font-semibold tabular-nums">{selectedIds.size}</span> selected
              </span>
              <button
                type="button"
                onClick={() => handleSelectAll(false)}
                className="text-neutral-400 hover:text-neutral-200 text-[12px] underline"
              >
                Clear
              </button>
              <span className="hidden lg:inline text-[12px] text-neutral-500">Drag onto a tag on the left to add it</span>
            </div>
            <div className="flex items-center gap-1.5">
              <div className="relative">
                <ActionButton
                  icon={<TagIcon className="w-3.5 h-3.5 text-emerald-400" />}
                  label="Add tags"
                  primary={view.kind === "untagged"}
                  onClick={() => {
                    setRemoveTagsOpen(false);
                    setAddTagsOpen((o) => !o);
                  }}
                />
                {addTagsOpen && (
                  <div className="absolute right-0 top-full mt-2 z-50">
                    <TagPicker
                      tags={tags}
                      multiSelect
                      onSelectTag={(t) => {
                        handleAddTags([t]);
                        setAddTagsOpen(false);
                      }}
                      onApplyMultiTags={(chosen) => {
                        handleAddTags(chosen);
                        setAddTagsOpen(false);
                      }}
                      onCreateTag={async (n, c, col) => {
                        const t = await createTag(n, c, col);
                        await refreshTags();
                        return t;
                      }}
                      onOpenManager={() => {
                        setAddTagsOpen(false);
                        setManagerOpen(true);
                      }}
                      onClose={() => setAddTagsOpen(false)}
                      title={`Tag ${selectedIds.size} files`}
                    />
                  </div>
                )}
              </div>
              <div className="relative">
                <ActionButton
                  icon={<X className="w-3.5 h-3.5 text-neutral-400" />}
                  label="Remove tags"
                  onClick={() => {
                    setAddTagsOpen(false);
                    setRemoveTagsOpen((o) => !o);
                  }}
                />
                {removeTagsOpen && (
                  <div className="absolute right-0 top-full mt-2 z-50">
                    <SelectionTagsPopover
                      files={selectedFiles}
                      tags={tags}
                      onRemove={(t, ids) => handleRemoveTag(t, ids)}
                      onClose={() => setRemoveTagsOpen(false)}
                    />
                  </div>
                )}
              </div>
              <ActionButton
                icon={<FolderTree className="w-3.5 h-3.5 text-emerald-400" />}
                label="Sort into folders"
                onClick={() => setOrganizeOpen(true)}
              />
              <button
                type="button"
                onClick={() => setConfirmTrashOpen(true)}
                className="flex items-center gap-1 px-2.5 py-1 rounded bg-red-950/80 hover:bg-red-900 border border-red-800 text-red-300"
              >
                <Trash2 className="w-3 h-3" />
                <span>Trash</span>
              </button>
            </div>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 flex min-h-0">
        <div className="flex-1 flex flex-col min-w-0 min-h-0 p-3 overflow-hidden">
          {view.kind === "overview" ? (
            <Overview
              grouped={grouped}
              untaggedTotal={untaggedTotal}
              dropTarget={dropTarget}
              tagDropProps={tagDropProps}
              onOpenTag={(id) => openTag(id, false)}
              onOpenUntagged={() => setView({ kind: "untagged" })}
              onCreate={() => document.querySelector<HTMLInputElement>('input[aria-label="New tag name"]')?.focus()}
              hasTags={tags.length > 0}
            />
          ) : loading && files.length === 0 ? (
            viewMode === "grid" ? <GridSkeleton /> : <TableSkeleton />
          ) : loadError && files.length === 0 ? (
            <ErrorState
              title="Couldn't load files"
              message={loadError}
              onRetry={() => loadFiles(true)}
            />
          ) : files.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-2 text-center text-neutral-400">
              {view.kind === "untagged" ? (
                <>
                  <Inbox className="w-8 h-8 text-neutral-600" />
                  <p className="text-sm text-neutral-200">Every indexed file has a tag</p>
                  <p className="text-xs text-neutral-500 max-w-xs">
                    New files appear here after a scan, ready to be tagged.
                  </p>
                </>
              ) : (
                <>
                  <SearchIcon className="w-8 h-8 text-neutral-600" />
                  <p className="text-xs">
                    {text || kind
                      ? "No files match the name or kind filter."
                      : view.kind === "tags" && view.mode === "all" && view.ids.length > 1
                      ? "No file has all of these tags. Switch \"and\" to \"or\" to see files with any of them."
                      : "No files have this tag yet. Select files in Browse or Untagged and drag them onto the tag."}
                  </p>
                  {(text || kind) && (
                    <button
                      type="button"
                      onClick={() => {
                        setText("");
                        setKind("");
                      }}
                      className="px-2.5 py-1 text-xs text-emerald-400 hover:text-emerald-300 font-medium"
                    >
                      Clear filters
                    </button>
                  )}
                </>
              )}
            </div>
          ) : (
            <>
              {loadError && files.length > 0 && (
                <div className="mb-2 shrink-0">
                  <ErrorState
                    compact
                    title="Couldn't load files"
                    message={loadError}
                    onRetry={() => loadFiles(true)}
                  />
                </div>
              )}
              {viewMode === "table" ? (
                <FileTable
                  files={files}
                  tags={tags}
                  selectedIds={selectedIds}
                  onToggleSelect={handleToggleSelect}
                  onSelectAll={handleSelectAll}
                  onRowClick={selectOnly}
                  sortKey={sortKey}
                  sortOrder={sortOrder}
                  onSort={handleSort}
                  hasMore={cursor !== null}
                  onLoadMore={() => loadFiles(false)}
                  isLoadingMore={loadingMore}
                  loadMoreError={loadMoreError}
                  onRetryLoadMore={() => {
                    setLoadMoreError(null);
                    loadFiles(false);
                  }}
                  refreshing={loading}
                  onTrashSingle={(id) => {
                    setSelectedIds(new Set([id]));
                    setConfirmTrashOpen(true);
                  }}
                  onOpenFolder={(path) => {
                    const f = files.find((x) => x.parentPath === path);
                    if (f && onOpenFolder) onOpenFolder(f.volumeId, path);
                  }}
                />
              ) : (
                <FileGrid
                  files={files}
                  tags={tags}
                  selectedIds={selectedIds}
                  onToggleSelect={handleToggleSelect}
                  onRowClick={selectOnly}
                  hasMore={cursor !== null}
                  onLoadMore={() => loadFiles(false)}
                  isLoadingMore={loadingMore}
                  loadMoreError={loadMoreError}
                  onRetryLoadMore={() => {
                    setLoadMoreError(null);
                    loadFiles(false);
                  }}
                  refreshing={loading}
                />
              )}
            </>
          )}
        </div>
        {panelOpen && view.kind !== "overview" && (
          <InspectorPanel
            files={selectedFiles}
            tags={tags}
            onAddTag={(t, ids) => handleAddTagTo(t, ids)}
            onRemoveTag={(t, ids) => handleRemoveTag(t, ids)}
            onCreateTag={async (name, category) => {
              const t = await createTag(name, category, null);
              await refreshTags();
              return t;
            }}
            onOpenFolder={onOpenFolder ? (f) => onOpenFolder(f.volumeId, f.parentPath || "") : undefined}
            onTrash={(ids) => {
              setSelectedIds(new Set(ids));
              setConfirmTrashOpen(true);
            }}
            onClose={togglePanel}
          />
        )}
        </div>
      </section>

      <OrganizeModal
        open={organizeOpen}
        files={selectedFiles}
        tags={tags}
        defaultMode="ByTag"
        preferredTagIds={activeTagIds}
        onClose={() => setOrganizeOpen(false)}
        onDone={async (report) => {
          setOrganizeOpen(false);
          toast.success(describeReport("Sorted", report), { undoBatch: report.ok ? report.batch : undefined });
          setSelectedIds(new Set());
          await loadFiles(true);
        }}
      />

      <Confirm
        open={confirmTrashOpen}
        title={selectedIds.size > 1 ? `Move ${selectedIds.size} files to trash?` : "Move file to trash?"}
        description="The files are moved to Arkiv's safe trash on the same drive. You can restore them from Settings › History."
        confirmLabel={selectedIds.size > 1 ? `Trash ${selectedIds.size} files` : "Trash file"}
        cancelLabel="Cancel"
        isDestructive
        iconType="destructive"
        itemsCount={selectedIds.size}
        itemsPreview={selectedFiles.map((f) => ({ name: f.name, size: f.size, file: f }))}
        onConfirm={handleTrash}
        onCancel={() => setConfirmTrashOpen(false)}
      />

      <TagManagerModal
        isOpen={managerOpen}
        tags={tags}
        onClose={() => setManagerOpen(false)}
        onCreateTag={async (n, c, col) => {
          const t = await createTag(n, c, col);
          await refreshTags();
          return t;
        }}
        onUpdateTag={async (id, n, c, col) => {
          const t = await updateTag(id, n, c, col);
          await refreshTags();
          return t;
        }}
        onDeleteTag={async (id) => {
          await deleteTag(id);
          setView((v) => {
            if (v.kind !== "tags") return v;
            const ids = v.ids.filter((x) => x !== id);
            return ids.length ? { ...v, ids } : { kind: "overview" };
          });
          await afterTagChange();
        }}
        onRefresh={refreshTags}
      />
    </div>
  );
};

// ---------- Pieces ----------

const RailButton: React.FC<{
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  count?: number;
}> = ({ active, onClick, icon, label, count }) => (
  <button
    type="button"
    onClick={onClick}
    aria-current={active ? "page" : undefined}
    className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-md transition-colors ${
      active ? "bg-neutral-800 text-neutral-100" : "text-neutral-300 hover:bg-neutral-800/60"
    }`}
  >
    <span className={active ? "text-emerald-400" : "text-neutral-500"}>{icon}</span>
    <span className="flex-1 text-left">{label}</span>
    {count !== undefined && <span className="text-[12px] text-neutral-500 tabular-nums">{count.toLocaleString()}</span>}
  </button>
);

const ActionButton: React.FC<{ icon: React.ReactNode; label: string; onClick: () => void; primary?: boolean }> = ({
  icon,
  label,
  onClick,
  primary,
}) => (
  <button
    type="button"
    onClick={onClick}
    className={`flex items-center gap-1.5 px-2.5 py-1 rounded border text-xs font-medium transition-colors ${
      primary
        ? "bg-emerald-700 border-emerald-600 text-white hover:bg-emerald-600"
        : "bg-neutral-900 hover:bg-neutral-850 border-neutral-700 text-neutral-200"
    }`}
  >
    {icon}
    <span>{label}</span>
  </button>
);

const Overview: React.FC<{
  grouped: [string, Tag[]][];
  untaggedTotal: number | null;
  dropTarget: number | null;
  tagDropProps: (t: Tag) => Record<string, unknown>;
  onOpenTag: (id: number) => void;
  onOpenUntagged: () => void;
  onCreate: () => void;
  hasTags: boolean;
}> = ({ grouped, untaggedTotal, dropTarget, tagDropProps, onOpenTag, onOpenUntagged, onCreate, hasTags }) => {
  if (!hasTags) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 text-center">
        <TagsIcon className="w-9 h-9 text-neutral-600" />
        <div>
          <p className="text-sm text-neutral-200">No tags yet</p>
          <p className="mt-1 text-xs text-neutral-500 max-w-sm">
            Tags let you group files from any folder or drive — a project, a person, a trip — and later sort them into
            real folders.
          </p>
        </div>
        <button
          type="button"
          onClick={onCreate}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded text-xs bg-emerald-600 text-white hover:bg-emerald-500 font-medium"
        >
          <Plus className="w-3.5 h-3.5" />
          Create your first tag
        </button>
      </div>
    );
  }
  return (
    <div className="flex-1 overflow-y-auto pr-1 space-y-5">
      {untaggedTotal !== null && untaggedTotal > 0 && (
        <button
          type="button"
          onClick={onOpenUntagged}
          className="w-full flex items-center gap-3 px-4 py-3 rounded-lg border border-dashed border-neutral-700 bg-neutral-900/40 hover:bg-neutral-800/60 text-left"
        >
          <Inbox className="w-5 h-5 text-amber-400/90 shrink-0" />
          <span className="flex-1 min-w-0">
            <span className="block text-sm text-neutral-100">
              {untaggedTotal.toLocaleString()} {untaggedTotal === 1 ? "file has" : "files have"} no tags
            </span>
            <span className="block text-xs text-neutral-500">Go through them and tag what matters</span>
          </span>
          <ChevronRight className="w-4 h-4 text-neutral-500" />
        </button>
      )}
      {grouped.map(([cat, list]) => (
        <section key={cat || "_general"}>
          <h2 className="mb-2 text-xs font-medium text-neutral-400">
            {categoryLabel(cat)} <span className="text-neutral-600 tabular-nums">{list.length}</span>
          </h2>
          <div className="grid gap-2 grid-cols-[repeat(auto-fill,minmax(180px,1fr))]">
            {list.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => onOpenTag(t.id)}
                title="Open — or drop files here to tag them"
                {...tagDropProps(t)}
                className={`relative overflow-hidden flex flex-col items-start gap-0.5 pl-4 pr-3 py-2.5 rounded-lg border text-left transition-colors ${
                  dropTarget === t.id
                    ? "border-emerald-500 bg-emerald-950/50 ring-1 ring-emerald-500"
                    : "border-neutral-800 bg-neutral-900/60 hover:bg-neutral-800/70 hover:border-neutral-700"
                }`}
              >
                <span className="absolute left-0 top-0 bottom-0 w-1" style={{ backgroundColor: t.color || "#10b981" }} />
                <span className="w-full truncate text-sm text-neutral-100">{t.name}</span>
                <span className="text-[12px] text-neutral-500 tabular-nums">
                  {(t.count ?? 0).toLocaleString()} {t.count === 1 ? "file" : "files"}
                </span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
};

// ---------- Helpers ----------

const emptyFilters = (): Filters => ({
  kind: null,
  ext: null,
  minSize: null,
  maxSize: null,
  modifiedAfter: null,
  tagId: null,
  volumeId: null,
});

/** Browser-preview fallback only; the desktop backend sorts server-side. */
const sortRows = (rows: FileRow[], key: SortKey, order: "asc" | "desc") => {
  const dir = order === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    let c = 0;
    if (key === "size") c = a.size - b.size;
    else if (key === "modified") c = a.mtimeNs - b.mtimeNs;
    else if (key === "kind") c = (a.kind || "").localeCompare(b.kind || "");
    else if (key === "ext") c = (a.ext || "").localeCompare(b.ext || "");
    if (c === 0) c = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    return c * dir;
  });
};

export default Tags;
