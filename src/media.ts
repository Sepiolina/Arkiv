import { isTauri } from "./api";
import type { FileRow } from "./types";

/** What the web view can draw or play as it is (same list as `media_type` in gallery.rs). */
const PICTURES = /\.(jpe?g|jfif|png|apng|gif|webp|bmp|ico|avif)$/i;
const VIDEOS = /\.(mp4|m4v|webm|mov|mkv)$/i;

type Which = Pick<FileRow, "id" | "name" | "mtimeNs" | "size">;

export const canDraw = (name: string) => PICTURES.test(name);
export const canPlay = (name: string) => VIDEOS.test(name);

/**
 * Address of the file itself, for `<img>` and `<video>`. Only the app has one:
 * the engine answers it, by id, and only for pictures and videos of the catalog.
 */
export const mediaUrl = (file: Which): string | null => {
  if (!isTauri() || !(canDraw(file.name) || canPlay(file.name))) return null;
  const { convertFileSrc } = (window as unknown as { __TAURI_INTERNALS__: { convertFileSrc?: (p: string, scheme: string) => string } })
    .__TAURI_INTERNALS__;
  // The rest is there so a changed file isn't shown as it was.
  return convertFileSrc ? `${convertFileSrc(String(file.id), "arkivmedia")}?v=${file.mtimeNs}-${file.size}` : null;
};
