import React, { useCallback, useEffect, useState } from "react";
import { FilePlus, Flame, FolderOpen, Loader2, Trash2 } from "lucide-react";
import { emptyTrash, errorMessage, isTauri, pickFiles, pickFolder, previewShred, shredPaths, trashSummary } from "../api";
import { ShredDialog, describeShred } from "../components/ShredDialog";
import { formatBytes } from "../format";
import { notifyCatalogChanged, useCatalogChanged, useToast } from "../toast";
import type { ShredPreview, TrashSummary } from "../types";

type Pending =
  | { kind: "paths"; paths: string[]; preview: ShredPreview }
  | { kind: "trash"; summary: TrashSummary }
  | null;

const baseName = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;

/** Destroy files for good: anything on disk, or what is in Arkiv's trash. */
export const SafeDelete: React.FC = () => {
  const toast = useToast();
  const [trash, setTrash] = useState<TrashSummary | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [picking, setPicking] = useState(false);

  const load = useCallback(async () => {
    try {
      setTrash(await trashSummary());
    } catch {
      setTrash(null);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  // The tab stays open in the background while files are trashed or restored.
  useCatalogChanged(() => void load());

  const choose = async (kind: "files" | "folder") => {
    if (!isTauri()) {
      toast.error("Safe delete of files on disk needs the desktop app.");
      return;
    }
    setPicking(true);
    try {
      const paths =
        kind === "files"
          ? await pickFiles("Choose files to delete safely")
          : await pickFolder("Choose a folder to delete safely").then((p) => (p ? [p] : []));
      if (!paths.length) return;
      setPending({ kind: "paths", paths, preview: await previewShred(paths) });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setPicking(false);
    }
  };

  const card = "rounded-lg border border-neutral-800 bg-neutral-900/60 p-4 space-y-3";
  const btn =
    "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-neutral-700 text-xs text-neutral-200 hover:text-white hover:bg-neutral-800 disabled:opacity-50";

  return (
    <div id="page-safe-delete" className="flex-1 overflow-y-auto">
      <div className="max-w-5xl mx-auto p-5 space-y-4">
        <section aria-labelledby="sd-trash" className={card}>
          <div className="flex items-start gap-3">
            <Trash2 className="w-5 h-5 text-neutral-400 shrink-0 mt-0.5" />
            <div className="flex-1">
              <h2 id="sd-trash" className="text-sm font-semibold text-neutral-100">
                Arkiv's trash
              </h2>
              <p className="text-xs text-neutral-400 mt-0.5">
                What you clean up waits here and can be undone in History. Empty the trash to delete it for good and get the space
                back.
              </p>
              <p className="text-xs text-neutral-200 mt-2">
                {trash === null
                  ? "…"
                  : trash.files === 0
                    ? "The trash is empty."
                    : `${trash.files.toLocaleString()} ${trash.files === 1 ? "file" : "files"} · ${formatBytes(trash.bytes)}`}
              </p>
            </div>
          </div>
          <div className="pl-8">
            <button
              type="button"
              className={btn}
              disabled={!trash || trash.files === 0}
              onClick={() => trash && setPending({ kind: "trash", summary: trash })}
            >
              <Flame className="w-3.5 h-3.5 text-red-400" /> Empty trash safely…
            </button>
          </div>
        </section>

        <section aria-labelledby="sd-disk" className={card}>
          <div className="flex items-start gap-3">
            <Flame className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
            <div>
              <h2 id="sd-disk" className="text-sm font-semibold text-neutral-100">
                Delete files or folders safely
              </h2>
              <p className="text-xs text-neutral-400 mt-0.5">
                Overwrites the contents before deleting, so undelete and recovery tools can't bring them back. Works on any file,
                cataloged or not. To shred files you're looking at in the Library, select them and press Shift+Del.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 pl-8">
            <button type="button" className={btn} onClick={() => void choose("files")} disabled={picking}>
              {picking ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FilePlus className="w-3.5 h-3.5" />} Choose files…
            </button>
            <button type="button" className={btn} onClick={() => void choose("folder")} disabled={picking}>
              <FolderOpen className="w-3.5 h-3.5" /> Choose a folder…
            </button>
          </div>
        </section>

        <p className="text-[12px] text-neutral-500 px-1">
          Arkiv never shreds whole drives, system or top-level personal folders (like Documents), or its own catalog.
        </p>
      </div>

      <ShredDialog
        open={pending !== null}
        title={
          pending?.kind === "trash"
            ? "Empty Arkiv's trash safely?"
            : pending?.kind === "paths" && pending.paths.length === 1
              ? `Delete “${baseName(pending.paths[0])}” safely?`
              : `Delete ${pending?.kind === "paths" ? pending.paths.length : 0} items safely?`
        }
        items={pending?.kind === "paths" ? pending.paths.map((p) => ({ name: p })) : []}
        summary={
          pending?.kind === "paths"
            ? { files: pending.preview.files, folders: pending.preview.folders, bytes: pending.preview.bytes }
            : pending?.kind === "trash"
              ? { files: pending.summary.files, bytes: pending.summary.bytes }
              : undefined
        }
        refused={pending?.kind === "paths" ? pending.preview.refused : undefined}
        run={(method, onProgress) =>
          pending?.kind === "trash" ? emptyTrash(method, onProgress) : shredPaths(pending?.kind === "paths" ? pending.paths : [], method, onProgress)
        }
        onClose={() => setPending(null)}
        onDone={(r) => {
          setPending(null);
          if (r.files || r.folders) toast.success(describeShred(r));
          if (r.failed.length) toast.error(`${r.failed.length} not deleted. ${r.failed[0][0]}: ${r.failed[0][1]}`);
          notifyCatalogChanged();
          void load();
        }}
      />
    </div>
  );
};
