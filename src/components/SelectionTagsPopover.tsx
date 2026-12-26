import React, { useEffect, useMemo, useRef } from "react";
import { X } from "lucide-react";
import { FileRow, Tag } from "../types";

interface SelectionTagsPopoverProps {
  files: FileRow[];
  tags: Tag[];
  onRemove: (tag: Tag, fileIds: number[]) => void;
  onClose: () => void;
}

/** Tags present on the selected files, with how many carry each, and a remove button. */
export const SelectionTagsPopover: React.FC<SelectionTagsPopoverProps> = ({ files, tags, onRemove, onClose }) => {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation(); // don't also clear the selection
      onClose();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const present = useMemo(() => {
    const m = new Map<number, number[]>();
    for (const f of files) for (const t of f.tagIds || []) m.set(t, [...(m.get(t) || []), f.id]);
    return Array.from(m.entries())
      .map(([id, ids]) => ({ tag: tags.find((t) => t.id === id), ids }))
      .filter((x): x is { tag: Tag; ids: number[] } => !!x.tag)
      .sort((a, b) => b.ids.length - a.ids.length || a.tag.name.localeCompare(b.tag.name));
  }, [files, tags]);

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="Tags on selected files"
      className="w-72 max-h-80 overflow-y-auto rounded-lg border border-neutral-700 bg-neutral-900 shadow-2xl p-2"
    >
      <div className="px-1.5 pb-2 text-xs font-medium text-neutral-300">
        Tags on {files.length} selected {files.length === 1 ? "file" : "files"}
      </div>
      {present.length === 0 ? (
        <p className="px-1.5 pb-1.5 text-xs text-neutral-500">None of the selected files are tagged.</p>
      ) : (
        <ul className="space-y-0.5">
          {present.map(({ tag, ids }) => (
            <li key={tag.id} className="flex items-center gap-2 px-1.5 py-1 rounded hover:bg-neutral-800/70 text-xs">
              <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: tag.color || "#10b981" }} />
              <span className="flex-1 min-w-0 truncate text-neutral-200">
                {tag.category ? <span className="text-neutral-500">{tag.category} / </span> : null}
                {tag.name}
              </span>
              <span className="text-[12px] text-neutral-500 tabular-nums">
                {ids.length === files.length ? "all" : `${ids.length} of ${files.length}`}
              </span>
              <button
                type="button"
                onClick={() => onRemove(tag, ids)}
                className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[12px] text-neutral-400 hover:text-red-300 hover:bg-red-950/50"
                aria-label={`Remove ${tag.name} from ${ids.length} files`}
              >
                <X className="w-3 h-3" />
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
