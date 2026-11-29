// Rule chains for "Sort into folders" — the browser-preview engine and the
// helpers the rules editor shares. Mirrors crates/arkiv-core/src/rules.rs
// (the desktop app always plans with the Rust engine).
//
// One known difference: patterns run on JavaScript's regex engine here and on
// Rust's `regex` crate on desktop. Common syntax (anchors, classes, \d, groups,
// alternation) behaves the same; look-around and back-references are not
// supported by Rust and are rejected there.

import type { FileRow, Kind, OrganizeRule, Tag } from "./types";

export const PLACEHOLDERS = ["year", "month", "day", "ext", "kind", "size", "tag", "category"] as const;

export const KIND_FOLDERS: Record<Kind, string> = {
  image: "Images",
  video: "Videos",
  audio: "Audio",
  pdf: "PDFs",
  doc: "Documents",
  archive: "Archives",
  code: "Code",
  other: "Other",
};

const MB = 1024 * 1024;
export const sizeFolder = (size: number): string =>
  size < MB
    ? "Small (under 1 MB)"
    : size < 100 * MB
      ? "Medium (1-100 MB)"
      : size < 1024 * MB
        ? "Large (100 MB-1 GB)"
        : "Huge (over 1 GB)";

/** Same rules as the Rust `folder_name_for`: one safe path segment. */
export const safeSegment = (label: string): string => {
  const s = label
    .trim()
    .replace(/[\/\\:*?"<>|\x00-\x1f]/g, "_")
    .replace(/^[. ]+|[. ]+$/g, "");
  return s || "_";
};

export const ruleLabel = (i: number, r: OrganizeRule) =>
  r.name?.trim() ? `Rule ${i + 1} (“${r.name.trim()}”)` : `Rule ${i + 1}`;

type Piece = { text: string } | { v: (typeof PLACEHOLDERS)[number] };

const parseTemplate = (t: string): Piece[][] => {
  const segments: Piece[][] = [];
  for (const raw of t.split(/[\/\\]/)) {
    const seg = raw.trim();
    if (!seg) continue;
    const pieces: Piece[] = [];
    let rest = seg;
    for (;;) {
      const open = rest.indexOf("{");
      if (open < 0) break;
      if (open > 0) pieces.push({ text: rest.slice(0, open) });
      const close = rest.indexOf("}", open + 1);
      if (close < 0) throw new Error(`unclosed '{' in folder “${t}”`);
      const name = rest.slice(open + 1, close).trim().toLowerCase();
      const v = PLACEHOLDERS.find((p) => p === name);
      if (!v) throw new Error(`unknown placeholder {${name}} (use ${PLACEHOLDERS.map((p) => `{${p}}`).join(", ")})`);
      pieces.push({ v });
      rest = rest.slice(close + 1);
    }
    if (rest) pieces.push({ text: rest });
    segments.push(pieces);
  }
  return segments;
};

export interface CompiledRule {
  index: number;
  matches: (f: FileRow) => boolean;
  folderFor: (f: FileRow, tags: Map<number, Tag>) => string;
}

/** Check and prepare a chain; errors name the rule, like the Rust engine. */
export const compileRules = (rules: OrganizeRule[]): CompiledRule[] => {
  const out: CompiledRule[] = [];
  rules.forEach((r, index) => {
    if (r.enabled === false) return;
    const fail = (m: string): never => {
      throw new Error(`${ruleLabel(index, r)}: ${m}`);
    };
    let re: RegExp | null = null;
    const pat = r.namePattern?.trim();
    if (pat) {
      try {
        re = new RegExp(pat, "iu");
      } catch (e) {
        fail(`invalid name pattern: ${(e as Error).message}`);
      }
    }
    if (r.minSize != null && r.maxSize != null && r.minSize > r.maxSize) fail("the minimum size is larger than the maximum");
    if (r.modifiedAfter != null && r.modifiedBefore != null && r.modifiedAfter >= r.modifiedBefore)
      fail("“modified after” must be before “modified before”");
    let segments: Piece[][] = [];
    try {
      segments = parseTemplate(r.folder || "");
    } catch (e) {
      fail((e as Error).message);
    }
    const exts = new Set((r.extensions || []).map((e) => e.trim().replace(/^\./, "").toLowerCase()).filter(Boolean));
    const kinds = r.kinds || [];
    const tagIds = r.tagIds || [];

    out.push({
      index,
      matches: (f) => {
        if (re && !re.test(f.name)) return false;
        if (exts.size > 0 && !exts.has((f.ext || "").toLowerCase())) return false;
        if (kinds.length > 0 && !(f.kind && kinds.includes(f.kind))) return false;
        if (r.minSize != null && f.size < r.minSize) return false;
        if (r.maxSize != null && f.size > r.maxSize) return false;
        const ms = Math.floor(f.mtimeNs / 1e6);
        if (r.modifiedAfter != null && ms < r.modifiedAfter) return false;
        if (r.modifiedBefore != null && ms >= r.modifiedBefore) return false;
        if (tagIds.length > 0 && !tagIds.some((t) => (f.tagIds || []).includes(t))) return false;
        return true;
      },
      folderFor: (f, tags) => {
        const fileTags = f.tagIds || [];
        const tagId = tagIds.length === 0 ? fileTags.find((t) => tags.has(t)) : tagIds.find((t) => fileTags.includes(t) && tags.has(t));
        const tag = tagId != null ? tags.get(tagId) : undefined;
        // UTC, like the desktop engine.
        const d = new Date(Math.max(0, Math.floor(f.mtimeNs / 1e6)));
        const value = (v: (typeof PLACEHOLDERS)[number]): string => {
          switch (v) {
            case "year":
              return String(d.getUTCFullYear());
            case "month":
              return String(d.getUTCMonth() + 1).padStart(2, "0");
            case "day":
              return String(d.getUTCDate()).padStart(2, "0");
            case "ext":
              return f.ext?.trim() ? f.ext.trim().toLowerCase() : "no_ext";
            case "kind":
              return KIND_FOLDERS[f.kind || "other"] || "Other";
            case "size":
              return sizeFolder(f.size);
            case "tag":
              return tag?.name || "Untagged";
            case "category":
              return tag?.category?.trim() ? tag.category : "Uncategorized";
          }
        };
        return segments.map((seg) => safeSegment(seg.map((p) => ("text" in p ? p.text : value(p.v))).join(""))).join("/");
      },
    });
  });
  if (out.length === 0) throw new Error("Add at least one enabled rule");
  return out;
};

/** A fresh rule for the editor. */
export const newRule = (n: number): OrganizeRule => ({
  name: `Rule ${n}`,
  enabled: true,
  namePattern: "",
  extensions: [],
  kinds: [],
  minSize: null,
  maxSize: null,
  modifiedAfter: null,
  modifiedBefore: null,
  tagIds: [],
  folder: "",
});
