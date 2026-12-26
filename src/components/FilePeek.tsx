import React, { useEffect, useState } from "react";
import { isTextFile, loadPreview } from "../previewLoader";
import { openLook } from "../quickLook";
import type { FileRow } from "../types";
import { FileThumb } from "./FileThumb";

/** The preview in a file's details: its picture, or how its text begins. Click for the big look. */
export const FilePeek: React.FC<{ file: FileRow; className: string }> = ({ file, className }) => {
  const readable = isTextFile(file.name) && !file.offline && !file.missing;
  const [text, setText] = useState<{ id: number; start: string | null } | null>(null);
  useEffect(() => {
    if (!readable) return;
    let on = true;
    loadPreview(file).then(
      (p) => on && setText({ id: file.id, start: p.text?.slice(0, 1200) ?? null }),
      () => on && setText({ id: file.id, start: null })
    );
    return () => {
      on = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readable, file.id, file.size, file.mtimeNs]);

  const start = readable && text?.id === file.id ? text.start : null;
  const box = `${className} rounded-lg border border-neutral-800 bg-neutral-950`;
  if (start)
    return (
      <button
        type="button"
        title="Look closer"
        aria-label={`Look at ${file.name}`}
        onClick={() => openLook([file])}
        className={`${box} block overflow-hidden text-left cursor-zoom-in hover:border-emerald-500 transition-colors`}
      >
        <span className="thumb-in block p-3 text-[11px] leading-relaxed text-neutral-300 font-mono whitespace-pre-wrap break-words">
          {start}
        </span>
      </button>
    );
  return <FileThumb file={file} fit="contain" className={box} iconClassName="w-12 h-12 text-neutral-600" onLook={() => openLook([file])} />;
};
