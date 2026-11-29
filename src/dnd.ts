/**
 * Drag-and-drop of catalog files inside the app (onto tags, tag cards and folders).
 * The payload is a list of file ids under a private MIME type so drops from
 * outside the app (e.g. the OS file manager) are ignored.
 */
export const FILES_MIME = "application/x-arkiv-files";

/** Start dragging: the whole selection if the grabbed file is part of it, otherwise just that file. */
export const startFileDrag = (e: React.DragEvent, fileId: number, selectedIds: Set<number>) => {
  const ids = selectedIds.has(fileId) ? Array.from(selectedIds) : [fileId];
  e.dataTransfer.setData(FILES_MIME, JSON.stringify(ids));
  e.dataTransfer.effectAllowed = "copyMove";

  // Small label instead of the browser's ghost of the whole row.
  const ghost = document.createElement("div");
  ghost.textContent = ids.length === 1 ? "1 file" : `${ids.length} files`;
  ghost.style.cssText =
    "position:fixed;top:-100px;left:-100px;padding:4px 10px;border-radius:999px;" +
    "background:#059669;color:#fff;font:600 12px system-ui,sans-serif;";
  document.body.appendChild(ghost);
  e.dataTransfer.setDragImage(ghost, 10, 10);
  setTimeout(() => ghost.remove(), 0);
};

export const isFileDrag = (e: React.DragEvent) => e.dataTransfer.types.includes(FILES_MIME);

export const readFileDrop = (e: React.DragEvent): number[] => {
  try {
    const ids = JSON.parse(e.dataTransfer.getData(FILES_MIME));
    return Array.isArray(ids) ? ids.filter((x) => typeof x === "number") : [];
  } catch {
    return [];
  }
};
