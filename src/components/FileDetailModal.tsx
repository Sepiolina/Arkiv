import React, { useEffect, useReducer, useState } from "react";
import {
  Check,
  Clock,
  Copy,
  ExternalLink,
  FileCode,
  Folder,
  HardDrive,
  Hash,
  Tag as TagIcon,
  Trash2,
  X,
} from "lucide-react";
import { openFile, revealFile } from "../api";
import { formatBytes, formatDate, getKindIcon } from "../format";
import { getCachedThumb, requestThumbs, subscribeThumbs } from "../thumbLoader";
import { FileRow, Tag as TagType } from "../types";
import { TagPicker } from "./TagPicker";

interface FileDetailModalProps {
  file: FileRow | null;
  onClose: () => void;
  tags?: TagType[];
  onAddTag?: (fileId: number, tagId: number) => void;
  onRemoveTag?: (fileId: number, tagId: number) => void;
  onTrash?: (fileId: number) => void;
  onNavigateToFolder?: (folderPath: string) => void;
}

export const FileDetailModal: React.FC<FileDetailModalProps> = ({
  file,
  onClose,
  tags = [],
  onAddTag,
  onRemoveTag,
  onTrash,
  onNavigateToFolder,
}) => {
  const [copiedPath, setCopiedPath] = useState(false);
  const [copiedHash, setCopiedHash] = useState(false);
  const [tagPickerOpen, setTagPickerOpen] = useState(false);
  const [, bumpThumbs] = useReducer((x: number) => x + 1, 0);

  useEffect(() => subscribeThumbs(bumpThumbs), []);

  useEffect(() => {
    if (file && file.hasThumb && !file.offline && !file.missing) {
      requestThumbs([file.id]);
    }
  }, [file]);

  // Escape closes the picker first, then the dialog.
  useEffect(() => {
    if (!file) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (tagPickerOpen) setTagPickerOpen(false);
      else onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [file, tagPickerOpen, onClose]);

  if (!file) return null;

  const Icon = getKindIcon(file.kind);
  const thumbUrl = file.hasThumb && !file.offline && !file.missing ? getCachedThumb(file.id) : null;

  const fullPath = file.parentPath
    ? `${file.parentPath}/${file.name}`.replace(/\/+/g, "/")
    : file.name;

  const handleCopyPath = async () => {
    try {
      await navigator.clipboard.writeText(fullPath);
      setCopiedPath(true);
      setTimeout(() => setCopiedPath(false), 1800);
    } catch {
      // fallback
    }
  };

  const handleCopyHash = async () => {
    if (!file.contentHash) return;
    try {
      await navigator.clipboard.writeText(file.contentHash);
      setCopiedHash(true);
      setTimeout(() => setCopiedHash(false), 1800);
    } catch {
      // fallback
    }
  };

  // Find tags assigned to this file
  const assignedTags = tags.filter((t) => (file.tagIds || []).includes(t.id));

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs select-none"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-neutral-900 border border-neutral-800 rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh] animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-neutral-800 flex items-start justify-between gap-3 bg-neutral-900/90">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-lg bg-neutral-800 border border-neutral-700/80 flex items-center justify-center text-emerald-400 shrink-0">
              <Icon className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3
                className="text-sm font-semibold text-neutral-100 truncate"
                title={file.name}
              >
                {file.name}
              </h3>
              <div className="flex items-center gap-2 text-xs text-neutral-400 mt-0.5">
                <span className="uppercase font-mono text-[10px] tracking-wider text-neutral-400">
                  {file.kind || "other"}
                </span>
                <span aria-hidden="true" className="text-neutral-600">·</span>
                <span className="font-mono tabular-nums">{formatBytes(file.size)}</span>
                {file.offline && (
                  <>
                    <span aria-hidden="true" className="text-neutral-600">·</span>
                    <span className="text-neutral-400 italic">Offline</span>
                  </>
                )}
                {file.missing && (
                  <>
                    <span aria-hidden="true" className="text-neutral-600">·</span>
                    <span className="text-red-400 font-medium">Missing</span>
                  </>
                )}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800 transition-colors"
            title="Close (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content Body */}
        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          {/* Image Thumbnail Preview */}
          {thumbUrl && (
            <div className="rounded-lg bg-neutral-950/80 border border-neutral-800 p-1.5 flex items-center justify-center">
              <img
                src={thumbUrl}
                alt={file.name}
                className="max-h-48 w-full object-contain rounded"
              />
            </div>
          )}

          {/* Path Card */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-neutral-400">
              <span className="flex items-center gap-1.5">
                <Folder className="w-3.5 h-3.5 text-neutral-500" />
                Folder & Location
              </span>
              <div className="flex items-center gap-2">
                {onNavigateToFolder && file.parentPath && (
                  <button
                    type="button"
                    onClick={() => {
                      onNavigateToFolder(file.parentPath || "");
                      onClose();
                    }}
                    className="flex items-center gap-1 text-emerald-400 hover:text-emerald-300 transition-colors cursor-pointer text-[11px]"
                    title={`Jump to folder: ${file.parentPath}`}
                  >
                    <Folder className="w-3 h-3" />
                    <span>Go to folder</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleCopyPath}
                  className="flex items-center gap-1 text-neutral-400 hover:text-emerald-400 transition-colors cursor-pointer"
                >
                  {copiedPath ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-400" />
                      <span className="text-emerald-400 font-medium">Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>Copy path</span>
                    </>
                  )}
                </button>
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-neutral-950/80 border border-neutral-800 font-mono text-[11px] text-neutral-300 break-all select-all">
              {fullPath}
            </div>
          </div>

          {/* Properties Grid */}
          <div className="grid grid-cols-2 gap-2.5">
            <div className="p-2.5 rounded-lg bg-neutral-950/50 border border-neutral-800/80">
              <div className="text-[10px] text-neutral-500 uppercase tracking-wider mb-1">
                Exact Size
              </div>
              <div className="font-mono tabular-nums text-neutral-200 font-medium">
                {file.size.toLocaleString()} bytes
              </div>
            </div>

            <div className="p-2.5 rounded-lg bg-neutral-950/50 border border-neutral-800/80">
              <div className="text-[10px] text-neutral-500 uppercase tracking-wider mb-1 flex items-center gap-1">
                <Clock className="w-3 h-3" />
                Modified
              </div>
              <div className="font-mono tabular-nums text-neutral-200">
                {formatDate(file.mtimeNs)}
              </div>
            </div>

            <div className="p-2.5 rounded-lg bg-neutral-950/50 border border-neutral-800/80">
              <div className="text-[10px] text-neutral-500 uppercase tracking-wider mb-1 flex items-center gap-1">
                <HardDrive className="w-3 h-3" />
                Volume ID
              </div>
              <div className="font-mono tabular-nums text-neutral-200">
                Volume #{file.volumeId}
              </div>
            </div>

            <div className="p-2.5 rounded-lg bg-neutral-950/50 border border-neutral-800/80">
              <div className="text-[10px] text-neutral-500 uppercase tracking-wider mb-1 flex items-center gap-1">
                <FileCode className="w-3 h-3" />
                File ID
              </div>
              <div className="font-mono tabular-nums text-neutral-200">
                #{file.id}
              </div>
            </div>
          </div>

          {/* Checksum / Hash */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-neutral-400">
              <span className="flex items-center gap-1.5">
                <Hash className="w-3.5 h-3.5 text-neutral-500" />
                BLAKE3 Content Hash
              </span>
              {file.contentHash && (
                <button
                  type="button"
                  onClick={handleCopyHash}
                  className="flex items-center gap-1 text-neutral-400 hover:text-emerald-400 transition-colors cursor-pointer"
                >
                  {copiedHash ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-400" />
                      <span className="text-emerald-400 font-medium">Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>Copy hash</span>
                    </>
                  )}
                </button>
              )}
            </div>
            <div className="p-2.5 rounded-lg bg-neutral-950/80 border border-neutral-800 font-mono text-[11px] text-neutral-300 break-all select-all">
              {file.contentHash || (
                <span className="text-neutral-500 italic">
                  Not computed yet (hash is generated during duplicate scans or deep indexing)
                </span>
              )}
            </div>
          </div>

          {/* Assigned Tags */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] font-medium text-neutral-400">
              <span className="flex items-center gap-1.5">
                <TagIcon className="w-3.5 h-3.5 text-neutral-500" />
                Tags ({assignedTags.length})
              </span>
              {onAddTag && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setTagPickerOpen((p) => !p)}
                    className="text-emerald-400 hover:text-emerald-300 transition-colors cursor-pointer font-medium"
                  >
                    + Add Tag
                  </button>
                  {tagPickerOpen && (
                    <div className="absolute right-0 top-full mt-2 z-50">
                      <TagPicker
                        tags={tags}
                        onSelectTag={(t) => {
                          onAddTag(file.id, t.id);
                          setTagPickerOpen(false);
                        }}
                        onClose={() => setTagPickerOpen(false)}
                        title="Add Tag to File"
                      />
                    </div>
                  )}
                </div>
              )}
            </div>

            {assignedTags.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {assignedTags.map((t) => (
                  <div
                    key={t.id}
                    className="flex items-center gap-1.5 px-2 py-1 rounded bg-neutral-950 border border-neutral-800 text-[11px] text-neutral-200"
                  >
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: t.color || "#10b981" }}
                    />
                    <span>{t.name}</span>
                    {onRemoveTag && (
                      <button
                        type="button"
                        onClick={() => onRemoveTag(file.id, t.id)}
                        className="text-neutral-500 hover:text-red-400 ml-0.5 cursor-pointer"
                        title="Remove tag"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-[11px] text-neutral-500 italic">
                No tags assigned. Click &quot;+ Add Tag&quot; to categorize this file.
              </div>
            )}
          </div>
        </div>

        {/* Actions Footer */}
        <div className="px-5 py-3 border-t border-neutral-800 bg-neutral-900/90 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => openFile(file.id)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-neutral-200 text-xs font-medium transition-colors cursor-pointer"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>Open</span>
            </button>
            <button
              type="button"
              onClick={() => revealFile(file.id)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-neutral-200 text-xs font-medium transition-colors cursor-pointer"
            >
              <Folder className="w-3.5 h-3.5" />
              <span>Reveal in Folder</span>
            </button>
          </div>

          {onTrash && (
            <button
              type="button"
              onClick={() => onTrash(file.id)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-red-400 hover:text-red-300 hover:bg-red-950/40 border border-neutral-800 hover:border-red-900 text-xs font-medium transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Trash</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
