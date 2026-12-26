import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, FolderInput, Folder, Images, Loader2, Search as SearchIcon, Tag as TagIcon, Trash2, X } from "lucide-react";
import {
  createTag,
  errorMessage,
  galleryFiles,
  galleryFolders,
  galleryIndex,
  listTags,
  moveFiles,
  openFile,
  readGallery,
  renameFile,
  revealFile,
  tagFiles,
  trashFiles,
} from "../api";
import { Confirm } from "../components/Confirm";
import { ContextMenu } from "../components/ContextMenu";
import { Empty } from "../components/Empty";
import { ErrorState } from "../components/ErrorState";
import { FileDetailModal } from "../components/FileDetailModal";
import { FileThumb } from "../components/FileThumb";
import { GalleryGrid, type GalleryGridHandle } from "../components/GalleryGrid";
import { GalleryViewer } from "../components/GalleryViewer";
import { usePageActive } from "../components/KeepAlive";
import { MoveModal } from "../components/MoveModal";
import { RenameModal } from "../components/RenameModal";
import { GridSkeleton, Skeleton } from "../components/Skeleton";
import { TagPicker } from "../components/TagPicker";
import { useSpaceToLook } from "../quickLook";
import { describeReport, notifyCatalogChanged, useCatalogChanged, useToast } from "../toast";
import type { FileRow, GalleryFile, GalleryFilter, GalleryFolder, GalleryIndex, GalleryShow, Report, Tag } from "../types";

const SHOWS: [GalleryShow, string][] = [
  ["all", "All"],
  ["photos", "Photos"],
  ["animated", "Animated"],
  ["videos", "Videos"],
];
const SIZES: [string, number][] = [
  ["Small", 104],
  ["Medium", 156],
  ["Large", 236],
];
const START: GalleryFilter = { show: "all", text: "", folder: null, withAppFiles: false };
const SIZE_KEY = "arkiv_gallery_size";
const FOLDERS_AT_ONCE = 60;
/** Most files fetched in one go. */
const CHUNK = 500;

/** Something is open on top, which has its own keys. */
const dialogOpen = () => !!document.querySelector('[aria-modal="true"], [role="menu"]');

export const Gallery: React.FC = () => {
  const toast = useToast();
  const active = usePageActive();
  const [filter, setFilter] = useState<GalleryFilter>(START);
  const [text, setText] = useState("");
  const [byFolder, setByFolder] = useState(false);
  const [index, setIndex] = useState<GalleryIndex | null>(null);
  const [folders, setFolders] = useState<GalleryFolder[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [size, setSize] = useState(() => {
    const kept = Number(localStorage.getItem(SIZE_KEY));
    return SIZES.some(([, s]) => s === kept) ? kept : SIZES[1][1];
  });
  const [chosen, setChosen] = useState<ReadonlySet<number>>(new Set());
  const lastChosen = useRef<number | null>(null);
  const grid = useRef<GalleryGridHandle>(null);

  // ---------- The files themselves, fetched as they come on screen ----------
  const known = useRef(new Map<number, GalleryFile>());
  /** What was fetched since the last change; the rest is shown until it is fetched again. */
  const fresh = useRef(new Set<number>());
  const asked = useRef(new Set<number>());
  const [, redraw] = useState(0);
  const need = useCallback(async (ids: number[]) => {
    const missing = ids.filter((id) => !fresh.current.has(id) && !asked.current.has(id));
    const generation = fresh.current;
    for (let i = 0; i < missing.length; i += CHUNK) {
      const some = missing.slice(i, i + CHUNK);
      const waiting = asked.current;
      some.forEach((id) => waiting.add(id));
      try {
        for (const f of await galleryFiles(some)) known.current.set(f.id, f);
        some.forEach((id) => generation.add(id));
        redraw((n) => n + 1);
      } catch (e) {
        console.error("Gallery files:", e);
      } finally {
        some.forEach((id) => waiting.delete(id));
      }
    }
  }, []);
  const file = (id: number) => known.current.get(id);

  // ---------- The list ----------
  const seq = useRef(0);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    setBusy(true);
    try {
      const wantFolders = byFolder && !filter.folder;
      const [next, dirs] = await Promise.all([galleryIndex(filter), wantFolders ? galleryFolders(filter) : null]);
      if (mine !== seq.current) return;
      fresh.current = new Set();
      asked.current = new Set();
      setIndex(next);
      if (dirs) setFolders(dirs);
      setError(null);
      // Files that are gone can't stay chosen.
      setChosen((prev) => {
        if (!prev.size) return prev;
        const there = new Set(next.ids);
        const kept = [...prev].filter((id) => there.has(id));
        return kept.length === prev.size ? prev : new Set(kept);
      });
    } catch (e) {
      if (mine === seq.current) setError(errorMessage(e));
    } finally {
      if (mine === seq.current) setBusy(false);
    }
  }, [filter, byFolder]);
  useEffect(() => void load(), [load]);
  const loadNow = useRef(load);
  loadNow.current = load;

  const [changes, setChanges] = useState(0);
  useCatalogChanged(() => {
    void load();
    setChanges((n) => n + 1);
  });

  useEffect(() => {
    if (text === filter.text) return;
    const t = setTimeout(() => setFilter((f) => ({ ...f, text })), 200);
    return () => clearTimeout(t);
  }, [text, filter.text]);

  // ---------- When was each photo taken? Read quietly, only while looking ----------
  const unread = (index?.unread ?? 0) > 0;
  useEffect(() => {
    if (!active || !unread) return;
    let on = true;
    (async () => {
      setReading(true);
      let shown = Date.now();
      // Often at first, then seldom: a list that keeps moving is no help.
      let pause = 2500;
      try {
        for (;;) {
          const r = await readGallery();
          if (!on) return;
          if (r.done) break;
          if (Date.now() - shown > pause) {
            await loadNow.current();
            shown = Date.now();
            pause = Math.min(30_000, pause * 1.6);
          }
        }
        if (on) await loadNow.current();
      } catch (e) {
        console.error("Reading photo dates:", e);
      } finally {
        if (on) setReading(false);
      }
    })();
    return () => {
      on = false;
      setReading(false);
    };
  }, [active, unread, changes]);

  // ---------- The large view ----------
  const [look, setLook] = useState<{ id: number; at: number } | null>(null);
  const ids = index?.ids ?? [];
  const lookAt = useMemo(() => {
    if (!look || !ids.length) return -1;
    const i = ids.indexOf(look.id);
    // It was deleted: go on with the one that took its place.
    return i >= 0 ? i : Math.min(look.at, ids.length - 1);
  }, [look, ids]);
  const openAt = useCallback((at: number) => index && setLook({ id: index.ids[at], at }), [index]);
  useEffect(() => {
    if (lookAt >= 0) void need(ids.slice(Math.max(0, lookAt - 3), lookAt + 8));
  }, [lookAt, ids, need]);
  useEffect(() => {
    if (look && index && !index.ids.length) setLook(null);
  }, [look, index]);
  const closeLook = () => {
    setLook(null);
    if (lookAt >= 0) grid.current?.show(lookAt);
  };
  useSpaceToLook(() => {
    if (!index || !chosen.size) return;
    const at = index.ids.findIndex((id) => chosen.has(id));
    if (at >= 0) openAt(at);
  });

  // ---------- Choosing ----------
  const choose = useCallback(
    (at: number, range: boolean) => {
      if (!index) return;
      const id = index.ids[at];
      const from = range && lastChosen.current !== null ? index.ids.indexOf(lastChosen.current) : -1;
      setChosen((prev) => {
        const next = new Set(prev);
        if (from >= 0) for (const x of index.ids.slice(Math.min(from, at), Math.max(from, at) + 1)) next.add(x);
        else if (!next.delete(id)) next.add(id);
        return next;
      });
      if (from < 0) lastChosen.current = id;
    },
    [index],
  );
  const chooseMonth = useCallback(
    (from: number, count: number, on: boolean) => {
      if (!index) return;
      setChosen((prev) => {
        const next = new Set(prev);
        for (const id of index.ids.slice(from, from + count)) if (on) next.add(id);
          else next.delete(id);
        return next;
      });
    },
    [index],
  );
  const chooseNone = () => {
    setChosen(new Set());
    lastChosen.current = null;
  };
  const change = (next: Partial<GalleryFilter>) => {
    chooseNone();
    setFilter((f) => ({ ...f, ...next }));
  };

  // ---------- Doing something with them ----------
  const [tags, setTags] = useState<Tag[]>([]);
  const [menu, setMenu] = useState<{ x: number; y: number; file: FileRow } | null>(null);
  const [tagging, setTagging] = useState(false);
  const [moving, setMoving] = useState(false);
  const [renaming, setRenaming] = useState<FileRow | null>(null);
  const [detail, setDetail] = useState<FileRow | null>(null);
  /** The files to put in the trash: the chosen ones, or the one being looked at. */
  const [trash, setTrash] = useState<number[] | null>(null);
  const refreshTags = useCallback(async () => setTags(await listTags().catch(() => [])), []);
  useEffect(() => void refreshTags(), [refreshTags, changes]);

  const rows = (wanted: Iterable<number>) => [...wanted].flatMap((id) => known.current.get(id) ?? []);
  const report = (what: string, r: Report) => {
    const tell = r.failed > 0 ? toast.error : toast.success;
    tell(describeReport(what, r), { undoBatch: r.ok > 0 ? r.batch : undefined });
  };
  const trashNow = async () => {
    const which = trash ?? [];
    setTrash(null);
    try {
      report("Moved to safe trash:", await trashFiles(which));
      setChosen((prev) => new Set([...prev].filter((id) => !which.includes(id))));
      notifyCatalogChanged();
    } catch (e) {
      toast.error(`Trash failed: ${errorMessage(e)}`);
    }
  };
  const moveNow = async (destination: string) => {
    setMoving(false);
    try {
      report(`Moved to "${destination || "root"}":`, await moveFiles([...chosen], destination));
      chooseNone();
      notifyCatalogChanged();
    } catch (e) {
      toast.error(`Move failed: ${errorMessage(e)}`);
    }
  };
  const tagNow = async (which: Tag[]) => {
    setTagging(false);
    const count = chosen.size;
    try {
      for (const t of which) await tagFiles([...chosen], t.id);
      toast.success(`Tagged ${count.toLocaleString()} ${count === 1 ? "file" : "files"} with ${which.map((t) => `"${t.name}"`).join(", ")}`);
      notifyCatalogChanged();
    } catch (e) {
      toast.error(`Tagging failed: ${errorMessage(e)}`);
    }
  };
  const newTag = async (name: string, category: string | null, color: string | null) => {
    const t = await createTag(name, category, color);
    await refreshTags();
    return t;
  };
  const onMenu = useCallback((f: GalleryFile, e: React.MouseEvent) => {
    setChosen((prev) => (prev.has(f.id) ? prev : new Set([f.id])));
    lastChosen.current = f.id;
    setMenu({ x: e.clientX, y: e.clientY, file: f });
  }, []);

  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if ((e.target as HTMLElement)?.closest?.("input, textarea, select") || dialogOpen() || tagging) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
      e.preventDefault();
      if (index && !(byFolder && !filter.folder)) setChosen(new Set(index.ids));
    } else if (e.key === "Delete" && chosen.size) {
      e.preventDefault();
      setTrash([...chosen]);
    } else if (e.key === "Escape") {
      if (chosen.size) chooseNone();
      else if (filter.folder) change({ folder: null });
    }
  };
  useEffect(() => {
    if (!active) return;
    const h = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [active]);

  // ---------- Showing ----------
  const inFolders = byFolder && !filter.folder;
  const counts: Record<GalleryShow, number> = {
    all: (index?.photos ?? 0) + (index?.animated ?? 0) + (index?.videos ?? 0),
    photos: index?.photos ?? 0,
    animated: index?.animated ?? 0,
    videos: index?.videos ?? 0,
  };
  const pill = (on: boolean) =>
    `px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
      on ? "bg-neutral-800 text-neutral-100" : "text-neutral-400 hover:text-neutral-200"
    }`;
  const group = "flex items-center gap-0.5 p-0.5 rounded-lg bg-neutral-900 border border-neutral-800 shrink-0";
  const action =
    "flex items-center gap-1.5 px-2.5 py-1 rounded bg-neutral-900 hover:bg-neutral-850 border border-neutral-700 text-neutral-200 text-xs font-medium cursor-pointer transition-colors";
  const narrowed = filter.text.trim() !== "" || filter.show !== "all" || filter.folder !== null;
  const folderName = filter.folder && (filter.folder.path.split("/").pop() || "Top of the drive");
  const trashCount = trash?.length ?? 0;

  return (
    <div id="page-gallery" className="flex-1 flex flex-col min-h-0 bg-neutral-950 text-neutral-200">
      <div className="px-4 py-3 border-b border-neutral-800 bg-neutral-900/40 flex flex-wrap items-center gap-x-3 gap-y-2 shrink-0">
        <div className="relative flex items-center flex-1 min-w-[11rem]">
          <SearchIcon className="w-4 h-4 text-neutral-500 absolute left-3 pointer-events-none" />
          <input
            data-page-filter
            type="text"
            aria-label="Find in the gallery"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && text) {
                e.stopPropagation();
                setText("");
              }
            }}
            placeholder="Find by name or folder…"
            className="w-full pl-9 pr-9 py-1.5 rounded-lg bg-neutral-900 border border-neutral-700/80 text-xs text-neutral-100 placeholder-neutral-500 focus:outline-hidden focus:border-emerald-500 transition-colors"
          />
          {text && (
            <button type="button" aria-label="Clear" onClick={() => setText("")} className="absolute right-2.5 text-neutral-500 hover:text-neutral-200 cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        <div role="group" aria-label="What to show" className={group}>
          {SHOWS.map(([show, name]) => (
            <button key={show} type="button" aria-pressed={filter.show === show} onClick={() => change({ show })} className={pill(filter.show === show)}>
              {name}
              {index && <span className="ml-1.5 text-[11px] text-neutral-500 tabular-nums">{counts[show].toLocaleString()}</span>}
            </button>
          ))}
        </div>
        <div role="group" aria-label="Arranged by" className={group}>
          <button type="button" aria-pressed={!byFolder} onClick={() => (setByFolder(false), change({ folder: null }))} className={pill(!byFolder)}>
            By date
          </button>
          <button type="button" aria-pressed={byFolder} onClick={() => (setByFolder(true), change({ folder: null }))} className={pill(byFolder)}>
            By folder
          </button>
        </div>
        {!inFolders && (
          <div role="group" aria-label="Size of the pictures" className={group}>
            {SIZES.map(([name, s]) => (
              <button
                key={s}
                type="button"
                aria-pressed={size === s}
                aria-label={name}
                title={`${name} pictures`}
                onClick={() => {
                  setSize(s);
                  try {
                    localStorage.setItem(SIZE_KEY, String(s));
                  } catch {}
                }}
                className={pill(size === s)}
              >
                {name[0]}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* One line, always as high: choosing must not push the pictures away from under the mouse. */}
      {chosen.size > 0 ? (
        <div className="h-10 px-4 bg-emerald-950/40 border-b border-emerald-900/60 flex items-center justify-between gap-2 text-xs text-emerald-200 shrink-0">
          <div className="flex items-center gap-2 tabular-nums">
            <span>
              <span className="font-semibold">{chosen.size.toLocaleString()}</span> chosen
            </span>
            <button type="button" onClick={chooseNone} className="text-neutral-400 hover:text-neutral-200 text-[12px] underline cursor-pointer">
              Clear
            </button>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative">
              <button type="button" aria-expanded={tagging} onClick={() => setTagging((t) => !t)} className={action}>
                <TagIcon className="w-3 h-3 text-emerald-400" /> Tag
              </button>
              {tagging && (
                <div className="absolute right-0 top-full mt-2 z-40">
                  <TagPicker
                    tags={tags}
                    multiSelect
                    onSelectTag={(t) => void tagNow([t])}
                    onApplyMultiTags={(some) => void tagNow(some)}
                    onCreateTag={newTag}
                    onClose={() => setTagging(false)}
                    title={`Tag ${chosen.size.toLocaleString()} ${chosen.size === 1 ? "file" : "files"}`}
                  />
                </div>
              )}
            </div>
            <button type="button" onClick={() => void need([...chosen]).then(() => setMoving(true))} className={action}>
              <FolderInput className="w-3.5 h-3.5 text-emerald-400" /> Move
            </button>
            <button
              type="button"
              onClick={() => setTrash([...chosen])}
              className="flex items-center gap-1 px-2.5 py-1 rounded bg-red-950/80 hover:bg-red-900 border border-red-800 text-red-300 transition-colors cursor-pointer"
            >
              <Trash2 className="w-3 h-3" /> Trash
            </button>
          </div>
        </div>
      ) : (
        <div className="h-10 px-4 border-b border-transparent flex items-center gap-x-3 whitespace-nowrap overflow-hidden text-[12px] text-neutral-500 tabular-nums shrink-0">
          {filter.folder && (
            <button
              type="button"
              onClick={() => change({ folder: null })}
              title={filter.folder.path || undefined}
              className="flex items-center gap-1.5 text-neutral-200 hover:text-emerald-400 font-medium cursor-pointer min-w-0"
            >
              <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate max-w-[18rem]">{folderName}</span>
            </button>
          )}
          {reading ? (
            <span role="status" className="flex items-center gap-1.5">
              <Loader2 className="w-3 h-3 animate-spin" />
              Looking up when your photos were taken
              {index && index.unread > 0 && ` (${index.unread.toLocaleString()} to go)`}
            </span>
          ) : (
            index && <span>{inFolders ? `${(folders?.length ?? 0).toLocaleString()} ${folders?.length === 1 ? "folder" : "folders"}` : "Newest first"}</span>
          )}
          {index && (index.leftOut > 0 || filter.withAppFiles) && (
            <button
              type="button"
              aria-pressed={filter.withAppFiles}
              onClick={() => change({ withAppFiles: !filter.withAppFiles })}
              className="ml-auto underline hover:text-neutral-200 cursor-pointer"
            >
              {filter.withAppFiles ? "Leave out icons and app pictures" : `Also show ${index.leftOut.toLocaleString()} icons and app pictures`}
            </button>
          )}
        </div>
      )}

      {error && index && (
        <div className="px-4 pb-2 shrink-0">
          <ErrorState compact title="Couldn't load the gallery" message={error} onRetry={() => void load()} />
        </div>
      )}
      {error && !index ? (
        <ErrorState title="Couldn't load the gallery" message={error} onRetry={() => void load()} />
      ) : !index || (inFolders && !folders) ? (
        <div className="flex-1 min-h-0 flex p-3">
          <GridSkeleton />
        </div>
      ) : !index.ids.length ? (
        <Empty
          icon={Images}
          title={narrowed ? "Nothing like that here" : "No pictures yet"}
          description={
            narrowed ? "Other words or \"All\" may show more." : "Add a folder or a drive with photos in the Library. They show up here by themselves."
          }
          action={
            narrowed
              ? {
                  label: "Show everything",
                  onClick: () => {
                    setText("");
                    change({ ...START, withAppFiles: filter.withAppFiles });
                  },
                }
              : undefined
          }
        />
      ) : inFolders ? (
        <Folders folders={folders!} file={file} onNeed={need} onOpen={(f) => change({ folder: { volumeId: f.volumeId, path: f.path } })} />
      ) : (
        <div className={`flex-1 min-h-0 flex transition-opacity ${busy && !reading ? "opacity-80" : ""}`}>
          <GalleryGrid
            // Another list starts at its top.
            key={JSON.stringify(filter)}
            ref={grid}
            index={index}
            size={size}
            file={file}
            onNeed={need}
            chosen={chosen}
            onOpen={openAt}
            onChoose={choose}
            onChooseMonth={chooseMonth}
            onMenu={onMenu}
          />
        </div>
      )}

      {look && lookAt >= 0 && (
        <GalleryViewer
          total={ids.length}
          index={lookAt}
          file={file(ids[lookAt])}
          next={file(ids[lookAt + 1])}
          onIndex={openAt}
          onClose={closeLook}
          onDelete={(f) => {
            setLook({ id: f.id, at: lookAt });
            setTrash([f.id]);
          }}
          covered={trash !== null}
        />
      )}

      <Confirm
        open={trash !== null}
        title={trashCount === 1 ? "Move this file to the trash?" : `Move ${trashCount.toLocaleString()} files to the trash?`}
        description={`${trashCount === 1 ? "It goes" : "They go"} to Arkiv's safe trash. You can undo this anytime from the notification or History.`}
        confirmLabel={trashCount === 1 ? "Move to trash" : `Move ${trashCount.toLocaleString()} to trash`}
        cancelLabel="Cancel"
        isDestructive
        iconType="destructive"
        itemsCount={trashCount}
        itemsPreview={rows((trash ?? []).slice(0, 200)).map((f) => ({ name: f.name, size: trashCount <= 200 ? f.size : undefined, file: f }))}
        onConfirm={() => void trashNow()}
        onCancel={() => setTrash(null)}
      />
      <MoveModal
        open={moving}
        onClose={() => setMoving(false)}
        selectedFiles={moving ? rows(chosen) : []}
        availableFolders={moving ? [...new Set([...known.current.values()].map((f) => f.parentPath).filter(Boolean))] : []}
        onConfirmMove={moveNow}
      />
      <RenameModal
        open={renaming !== null}
        file={renaming}
        onClose={() => setRenaming(null)}
        onConfirmRename={async (id, name) => {
          await renameFile(id, name);
          toast.success(`Renamed to "${name}"`);
          notifyCatalogChanged();
        }}
      />
      <FileDetailModal file={detail} onClose={() => setDetail(null)} tags={tags} onTrash={(id) => (setDetail(null), setTrash([id]))} />
      <ContextMenu
        open={menu !== null}
        position={{ x: menu?.x ?? 0, y: menu?.y ?? 0 }}
        onClose={() => setMenu(null)}
        targetFile={menu?.file ?? null}
        selectedCount={chosen.size}
        onLook={(f) => openAt(ids.indexOf(f.id))}
        onViewDetails={setDetail}
        onRename={setRenaming}
        onMove={() => void need([...chosen]).then(() => setMoving(true))}
        onDelete={() => setTrash([...chosen])}
        onTag={() => setTagging(true)}
        onOpen={(f) => openFile(f.id)}
        onReveal={(f) => revealFile(f.id)}
      />
    </div>
  );
};

/** One card per folder, with its newest pictures on the cover. */
const Folders: React.FC<{
  folders: GalleryFolder[];
  file: (id: number) => GalleryFile | undefined;
  onNeed: (ids: number[]) => void;
  onOpen: (folder: GalleryFolder) => void;
}> = ({ folders, file, onNeed, onOpen }) => {
  const [limit, setLimit] = useState(FOLDERS_AT_ONCE);
  const shown = useMemo(() => folders.slice(0, limit), [folders, limit]);
  useEffect(() => {
    onNeed(shown.flatMap((f) => f.cover));
  }, [shown, onNeed]);
  return (
    <div
      className="flex-1 min-h-0 overflow-y-auto px-4 pb-4 pt-1"
      onScroll={(e) => {
        const el = e.currentTarget;
        if (limit < folders.length && el.scrollTop + el.clientHeight * 2 > el.scrollHeight) setLimit((n) => n + FOLDERS_AT_ONCE);
      }}
    >
      <ul className="grid gap-4" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(168px, 1fr))" }}>
        {shown.map((f) => (
          <li key={`${f.volumeId}:${f.path}`}>
            <button
              type="button"
              onClick={() => onOpen(f)}
              title={[f.drive, f.path].filter(Boolean).join(" · ")}
              className="group block w-full text-left cursor-pointer rounded-xl"
            >
              <div
                className={`grid gap-0.5 aspect-square rounded-xl overflow-hidden bg-neutral-900 border border-neutral-800 group-hover:border-neutral-600 transition-colors ${
                  f.cover.length >= 4 ? "grid-cols-2 grid-rows-2" : ""
                }`}
              >
                {(f.cover.length >= 4 ? f.cover : f.cover.slice(0, 1)).map((id) => {
                  const g = file(id);
                  return g ? (
                    <FileThumb key={id} file={g} className="w-full h-full min-h-0" iconClassName="w-7 h-7 text-neutral-500" emptyClassName="bg-neutral-900" />
                  ) : (
                    <Skeleton key={id} className="w-full h-full" />
                  );
                })}
              </div>
              <span className="mt-1.5 flex items-center gap-1.5 text-[13px] font-medium text-neutral-100">
                <Folder className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                <span className="truncate">{f.name}</span>
              </span>
              <span className="block truncate text-[12px] text-neutral-500 tabular-nums">
                {f.count.toLocaleString()} {f.count === 1 ? "file" : "files"}
                {f.drive && f.drive !== f.name && ` · ${f.drive}`}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
};
