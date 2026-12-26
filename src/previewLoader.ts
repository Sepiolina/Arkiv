import { previewFile } from "./api";
import type { FilePreview, FileRow } from "./types";

type Which = Pick<FileRow, "id" | "size" | "mtimeNs">;

// The last few, so stepping back is instant. These can be large: keep only a few.
const KEEP = 5;
const recent = new Map<string, Promise<FilePreview>>();

/** The large look at a file. Asked again when the file has changed. */
export const loadPreview = (file: Which): Promise<FilePreview> => {
  const key = `${file.id}|${file.size}|${file.mtimeNs}`;
  let p = recent.get(key);
  if (!p) {
    p = previewFile(file.id);
    p.catch(() => recent.delete(key));
  }
  recent.delete(key);
  recent.set(key, p);
  while (recent.size > KEEP) recent.delete(recent.keys().next().value!);
  return p;
};

/** Files whose beginning can be read as text (same list as `is_text` in preview.rs). */
export const isTextFile = (name: string) =>
  /\.(txt|md|markdown|log|csv|tsv|json|xml|ya?ml|toml|ini|cfg|conf|srt|vtt|html?|css|jsx?|tsx?|py|rs|go|java|kt|c|h|cpp|hpp|cs|rb|php|swift|sh|bat|ps1|sql|lua|r|tex|nfo|url|ics|vcf)$/i.test(
    name
  );
