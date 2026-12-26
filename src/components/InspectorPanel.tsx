import React, { useEffect, useMemo, useReducer, useState } from "react";
import { Check, Copy, ExternalLink, FolderOpen, MousePointerClick, Pencil, Trash2, X } from "lucide-react";
import { openFile, revealFile } from "../api";
import { formatBytes, formatDate, getKindIcon } from "../format";
import { getCachedThumb, requestThumbs, subscribeThumbs } from "../thumbLoader";
import { FileRow, Kind, Tag } from "../types";
import { TagInput } from "./TagInput";

interface InspectorPanelProps {
  files: FileRow[];
  tags: Tag[];
  onAddTag: (tag: Tag, fileIds: number[]) => void | Promise<void>;
  onRemoveTag: (tag: Tag, fileIds: number[]) => void | Promise<void>;
  onCreateTag: (name: string, category: string | null) => Promise<Tag | void>;
  onOpenFolder?: (file: FileRow) => void;
  onRename?: (file: FileRow) => void;
  onTrash?: (fileIds: number[]) => void;
  onClose: () => void;
}

const KIND_WORDS: Record<Kind | "none", [string, string]> = {
  image: ["image", "images"],
  video: ["video", "videos"],
  audio: ["audio file", "audio files"],
  pdf: ["PDF", "PDFs"],
  doc: ["document", "documents"],
  archive: ["archive", "archives"],
  code: ["code file", "code files"],
  other: ["other file", "other files"],
  none: ["other file", "other files"],
};

/** Details and tags for the current selection, docked beside the file list. */
export const InspectorPanel: React.FC<InspectorPanelProps> = ({
  files,
  tags,
  onAddTag,
  onRemoveTag,
  onCreateTag,
  onOpenFolder,
  onRename,
  onTrash,
  onClose,
}) => {
  const ids = useMemo(() => files.map((f) => f.id), [files]);

  // Tag → files that carry it, among the selection.
  const present = useMemo(() => {
    const m = new Map<number, number[]>();
    for (const f of files) for (const t of f.tagIds || []) m.set(t, [...(m.get(t) || []), f.id]);
    return Array.from(m.entries())
      .map(([id, fileIds]) => ({ tag: tags.find((t) => t.id === id), fileIds }))
      .filter((x): x is { tag: Tag; fileIds: number[] } => !!x.tag)
      .sort((a, b) => b.fileIds.length - a.fileIds.length || a.tag.name.localeCompare(b.tag.name));
  }, [files, tags]);
  // Tags every selected file already has: nothing to add.
  const onAll = useMemo(
    () => new Set(present.filter((p) => p.fileIds.length === files.length).map((p) => p.tag.id)),
    [present, files.length]
  );

  return (
    <aside
      aria-label="Details"
      className="panel-in w-72 xl:w-80 shrink-0 border-l border-neutral-800 bg-neutral-900/50 flex flex-col min-h-0"
    >
      <div className="h-10 px-3 border-b border-neutral-800 flex items-center justify-between shrink-0">
        <span className="text-xs font-medium text-neutral-300">
          {files.length > 1 ? `${files.length.toLocaleString()} files selected` : "Details"}
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Hide details panel"
          title="Hide details (i)"
          className="p-1 rounded text-neutral-500 hover:text-neutral-100 hover:bg-neutral-800"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto">
        {files.length === 0 ? (
          <EmptyState />
        ) : files.length === 1 ? (
          <SingleFile file={files[0]} onOpenFolder={onOpenFolder} />
        ) : (
          <ManyFiles files={files} />
        )}

        {files.length > 0 && (
          <section className="px-4 py-4 border-t border-neutral-800">
            <h3 className="mb-2 text-xs font-medium text-neutral-300">Tags</h3>
            {present.length > 0 ? (
              <ul className="flex flex-wrap gap-1.5 mb-2.5">
                {present.map(({ tag, fileIds }) => {
                  const partial = fileIds.length < files.length;
                  return (
                    <li
                      key={tag.id}
                      className={`group flex items-center gap-1.5 pl-2 pr-1 py-0.5 rounded-full border text-xs ${
                        partial
                          ? "border-dashed border-neutral-600 text-neutral-300"
                          : "border-neutral-700 bg-neutral-800/70 text-neutral-100"
                      }`}
                      title={tag.category ? `${tag.category} / ${tag.name}` : tag.name}
                    >
                      <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: tag.color || "#10b981" }} />
                      <span className="max-w-[9rem] truncate">{tag.name}</span>
                      {partial && (
                        <button
                          type="button"
                          onClick={() => onAddTag(tag, ids)}
                          title={`Add "${tag.name}" to the other ${files.length - fileIds.length}`}
                          className="text-[11px] tabular-nums text-neutral-500 hover:text-emerald-300"
                        >
                          {fileIds.length}/{files.length}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onRemoveTag(tag, fileIds)}
                        aria-label={`Remove ${tag.name}${files.length > 1 ? ` from ${fileIds.length} files` : ""}`}
                        className="p-0.5 rounded-full text-neutral-500 hover:text-red-300 hover:bg-neutral-700"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mb-2.5 text-xs text-neutral-500">
                {files.length > 1 ? "None of these files are tagged." : "No tags yet."}
              </p>
            )}
            <TagInput
              tags={tags}
              exclude={onAll}
              onPick={(t) => onAddTag(t, ids)}
              onCreate={onCreateTag}
              placeholder={files.length > 1 ? `Tag all ${files.length} files` : "Add a tag"}
            />
            {present.some((p) => p.fileIds.length < files.length) && (
              <p className="mt-2 text-[12px] text-neutral-500">
                Dashed tags are on some of the files. Click the count to add to the rest.
              </p>
            )}
          </section>
        )}
      </div>

      {files.length > 0 && (
        <div className="p-3 border-t border-neutral-800 flex items-center gap-1.5 shrink-0">
          {files.length === 1 && (
            <>
              <PanelButton icon={<ExternalLink className="w-3.5 h-3.5" />} label="Open" onClick={() => openFile(files[0].id)} />
              <PanelButton
                icon={<FolderOpen className="w-3.5 h-3.5" />}
                label="Show in folder"
                onClick={() => revealFile(files[0].id)}
              />
              {onRename && (
                <PanelButton
                  icon={<Pencil className="w-3.5 h-3.5" />}
                  label="Rename"
                  iconOnly
                  onClick={() => onRename(files[0])}
                />
              )}
            </>
          )}
          {onTrash && (
            <button
              type="button"
              onClick={() => onTrash(ids)}
              aria-label={files.length > 1 ? `Move ${files.length} files to trash` : "Move to trash"}
              title="Move to trash (Del)"
              className="ml-auto p-1.5 rounded-md text-neutral-400 hover:text-red-300 hover:bg-red-950/60"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}
    </aside>
  );
};

const PanelButton: React.FC<{ icon: React.ReactNode; label: string; onClick: () => void; iconOnly?: boolean }> = ({
  icon,
  label,
  onClick,
  iconOnly,
}) => (
  <button
    type="button"
    onClick={onClick}
    aria-label={label}
    title={label}
    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-neutral-700 bg-neutral-800/60 text-xs text-neutral-200 hover:bg-neutral-800"
  >
    {icon}
    {!iconOnly && <span>{label}</span>}
  </button>
);

const EmptyState: React.FC = () => (
  <div className="px-5 py-10 text-center">
    <MousePointerClick className="w-7 h-7 mx-auto text-neutral-600" />
    <p className="mt-3 text-xs text-neutral-300">Select a file to see its details and tags</p>
    <ul className="mt-4 space-y-1.5 text-[12px] text-neutral-500 text-left max-w-[15rem] mx-auto">
      <li>Shift-click or Ctrl-click to select several, then tag them all at once.</li>
      <li>Double-click a file to open it.</li>
      <li>Drag files onto a folder to move them.</li>
    </ul>
  </div>
);

const SingleFile: React.FC<{ file: FileRow; onOpenFolder?: (f: FileRow) => void }> = ({ file, onOpenFolder }) => {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  const [copied, setCopied] = useState<"path" | "hash" | null>(null);
  useEffect(() => subscribeThumbs(bump), []);
  useEffect(() => {
    if (file.hasThumb && !file.offline && !file.missing) requestThumbs([file.id]);
  }, [file.id, file.hasThumb, file.offline, file.missing]);

  const thumb = getCachedThumb(file.id);
  const Icon = getKindIcon(file.kind);
  const fullPath = file.absPath || (file.parentPath ? `${file.parentPath}/${file.name}` : file.name);

  const copy = async (what: "path" | "hash", value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(what);
      setTimeout(() => setCopied(null), 1600);
    } catch {
      /* clipboard unavailable */
    }
  };

  return (
    <div className="px-4 pt-4 pb-3 space-y-4">
      <div className="aspect-[4/3] rounded-lg border border-neutral-800 bg-neutral-950 flex items-center justify-center overflow-hidden">
        {thumb ? (
          <img src={thumb} alt="" className="w-full h-full object-contain" />
        ) : (
          <Icon className="w-12 h-12 text-neutral-600" />
        )}
      </div>

      <div>
        <h2 className="text-sm font-medium text-neutral-100 break-all leading-snug select-text">{file.name}</h2>
        <p className="mt-0.5 text-xs text-neutral-500">
          {formatBytes(file.size)}
          {file.ext ? ` · .${file.ext.toLowerCase()}` : ""}
          {file.missing && <span className="text-red-400"> · missing on disk</span>}
          {file.offline && <span> · drive not connected</span>}
        </p>
      </div>

      <dl className="space-y-2.5 text-xs">
        <div>
          <dt className="text-neutral-500">Folder</dt>
          <dd className="mt-0.5 flex items-start gap-1.5">
            {onOpenFolder ? (
              <button
                type="button"
                onClick={() => onOpenFolder(file)}
                title="Go to this folder"
                className="tabular-nums min-w-0 text-left text-[12px] text-neutral-200 break-all hover:text-emerald-300 hover:underline"
              >
                {file.parentPath || "/"}
              </button>
            ) : (
              <span className="tabular-nums min-w-0 text-[12px] text-neutral-200 break-all">{file.parentPath || "/"}</span>
            )}
            <button
              type="button"
              onClick={() => copy("path", fullPath)}
              aria-label="Copy full path"
              title="Copy full path"
              className="shrink-0 p-0.5 rounded text-neutral-500 hover:text-neutral-200"
            >
              {copied === "path" ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
            </button>
          </dd>
        </div>
        <div>
          <dt className="text-neutral-500">Modified</dt>
          <dd className="mt-0.5 text-neutral-200">{formatDate(file.mtimeNs)}</dd>
        </div>
        <div>
          <dt className="text-neutral-500">Exact size</dt>
          <dd className="mt-0.5 text-neutral-200 tabular-nums">{file.size.toLocaleString()} bytes</dd>
        </div>
        {file.contentHash && (
          <div>
            <dt className="text-neutral-500">Content hash</dt>
            <dd className="mt-0.5 flex items-center gap-1.5">
              <span className="min-w-0 truncate font-mono text-[12px] text-neutral-400" title={file.contentHash}>
                {file.contentHash}
              </span>
              <button
                type="button"
                onClick={() => copy("hash", file.contentHash!)}
                aria-label="Copy content hash"
                className="shrink-0 p-0.5 rounded text-neutral-500 hover:text-neutral-200"
              >
                {copied === "hash" ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              </button>
            </dd>
          </div>
        )}
      </dl>
    </div>
  );
};

const ManyFiles: React.FC<{ files: FileRow[] }> = ({ files }) => {
  const bytes = files.reduce((n, f) => n + (f.size || 0), 0);
  const kinds = useMemo(() => {
    const m = new Map<string, number>();
    for (const f of files) m.set(f.kind || "none", (m.get(f.kind || "none") || 0) + 1);
    return Array.from(m.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([k, n]) => `${n.toLocaleString()} ${KIND_WORDS[k as Kind | "none"][n === 1 ? 0 : 1]}`);
  }, [files]);
  const folders = new Set(files.map((f) => f.parentPath)).size;

  return (
    <div className="px-4 pt-4 pb-3 space-y-3">
      <div>
        <p className="text-sm font-medium text-neutral-100 tabular-nums">{formatBytes(bytes)}</p>
        <p className="mt-0.5 text-xs text-neutral-400">{kinds.join(", ")}</p>
        {folders > 1 && <p className="mt-0.5 text-xs text-neutral-500">From {folders} folders</p>}
      </div>
      <ul className="tabular-nums space-y-0.5 text-[12px] text-neutral-400">
        {files.slice(0, 6).map((f) => (
          <li key={f.id} className="truncate" title={f.name}>
            {f.name}
          </li>
        ))}
        {files.length > 6 && <li className="text-neutral-600 font-sans">and {files.length - 6} more</li>}
      </ul>
    </div>
  );
};
