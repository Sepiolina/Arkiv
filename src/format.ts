import type { FileRow, SortKey } from "./types";
import React from "react";
import {
  Archive,
  File,
  FileCode,
  FileText,
  Film,
  Image as ImageIcon,
  Music,
} from "lucide-react";
import { Kind } from "./types";

export function formatBytes(bytes: number, decimals = 1): string {
  if (!bytes || bytes <= 0) return "0 B";
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ["B", "KB", "MB", "GB", "TB", "PB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(dm))} ${sizes[i]}`;
}

export function formatDate(timestampOrNanos: number | string | Date): string {
  if (!timestampOrNanos) return "-";
  let date: Date;

  if (typeof timestampOrNanos === "number") {
    // If timestamp is in nanoseconds (> 1e14), convert to milliseconds
    // Accept nanoseconds (> 1e14), milliseconds, or seconds (< 1e11).
    const ms =
      timestampOrNanos > 1e14
        ? Math.floor(timestampOrNanos / 1e6)
        : timestampOrNanos < 1e11
        ? timestampOrNanos * 1000
        : timestampOrNanos;
    date = new Date(ms);
  } else {
    date = new Date(timestampOrNanos);
  }

  if (isNaN(date.getTime())) return "-";

  return date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function getKindIcon(kind: Kind | null | undefined): React.ComponentType<{ className?: string }> {
  switch (kind) {
    case "image":
      return ImageIcon;
    case "video":
      return Film;
    case "audio":
      return Music;
    case "pdf":
    case "doc":
      return FileText;
    case "archive":
      return Archive;
    case "code":
      return FileCode;
    default:
      return File;
  }
}

export const kindIcon = getKindIcon;

/** Client-side ordering that honours both the sort column and direction. */
export function sortFileRows(
  rows: FileRow[],
  sortKey: SortKey,
  order: "asc" | "desc"
): FileRow[] {
  const dir = order === "asc" ? 1 : -1;
  const byName = (a: FileRow, b: FileRow) =>
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  return [...rows].sort((a, b) => {
    let cmp = 0;
    switch (sortKey) {
      case "size":
        cmp = a.size - b.size;
        break;
      case "modified":
        cmp = a.mtimeNs - b.mtimeNs;
        break;
      case "kind":
        cmp = (a.kind || "").localeCompare(b.kind || "");
        break;
      case "ext":
        cmp = (a.ext || "").localeCompare(b.ext || "", undefined, { sensitivity: "base" });
        break;
    }
    if (cmp === 0) cmp = byName(a, b);
    return cmp * dir;
  });
}

/** "under a minute", "12 min", "3 h 05 min". */
export const formatDuration = (secs: number | null | undefined): string => {
  if (secs === null || secs === undefined || !isFinite(secs)) return "…";
  if (secs < 60) return "under a minute";
  const m = Math.round(secs / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h ${String(m % 60).padStart(2, "0")} min`;
};

/** Compact live ETA: "12s", "3m 05s", "1h 02m". */
export const formatEta = (secs: number | null | undefined): string => {
  if (secs === null || secs === undefined || !isFinite(secs) || secs < 0) return "…";
  const total = Math.max(0, Math.round(secs));
  if (total < 60) return `${total}s`;
  const m = Math.floor(total / 60);
  if (m < 60) return `${m}m ${String(total % 60).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${String(m % 60).padStart(2, "0")}m`;
};
