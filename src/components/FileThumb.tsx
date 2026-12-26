import React, { useEffect, useSyncExternalStore } from "react";
import { getKindIcon } from "../format";
import { peekThumb, requestThumbs, subscribeThumbs } from "../thumbLoader";
import type { FileRow } from "../types";
import { Skeleton } from "./Skeleton";

export type ThumbFile = Pick<FileRow, "id" | "name" | "kind" | "hasThumb" | "offline">;

/** The small picture of a file: undefined while loading, null when there is none. */
export const useThumb = (file: ThumbFile | null | undefined): string | null | undefined => {
  const id = file?.hasThumb ? file.id : null;
  const url = useSyncExternalStore(subscribeThumbs, () => (id === null ? null : peekThumb(id)));
  const offline = !!file?.offline;
  useEffect(() => {
    if (id !== null) requestThumbs([id], offline);
  }, [id, offline]);
  return url;
};

/**
 * What a file looks like, in a box of the given size: its picture, or the icon
 * for its kind. The box never changes size. With `onLook` it opens the big look.
 */
export const FileThumb: React.FC<{
  file: ThumbFile;
  /** Size and shape of the box. */
  className?: string;
  iconClassName?: string;
  /** Looks of the box when there is only an icon to show. */
  emptyClassName?: string;
  fit?: "cover" | "contain";
  onLook?: () => void;
}> = ({ file, className = "w-9 h-9 rounded-md", iconClassName = "w-4 h-4 text-neutral-500", emptyClassName = "", fit = "cover", onLook }) => {
  const url = useThumb(file);
  const Icon = getKindIcon(file.kind);
  const inside = url ? (
    <img
      src={url}
      alt=""
      decoding="async"
      draggable={false}
      className={`thumb-in w-full h-full ${fit === "cover" ? "object-cover" : "object-contain"}`}
    />
  ) : url === undefined ? (
    <Skeleton className="w-full h-full" />
  ) : (
    <Icon className={iconClassName} />
  );
  const box = `shrink-0 flex items-center justify-center overflow-hidden ${className} ${
    url !== null ? "bg-neutral-950 ring-1 ring-neutral-700/70" : emptyClassName
  }`;
  if (!onLook) return <span className={box}>{inside}</span>;
  return (
    <button
      type="button"
      title="Look closer"
      aria-label={`Look at ${file.name}`}
      onClick={(e) => {
        e.stopPropagation();
        onLook();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      className={`${box} cursor-zoom-in hover:ring-1 hover:ring-emerald-500 transition-shadow`}
    >
      {inside}
    </button>
  );
};
