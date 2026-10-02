export type Kind = "image" | "video" | "audio" | "pdf" | "doc" | "archive" | "code" | "other";
export type SortKey = "name" | "size" | "modified" | "kind" | "ext";
export type Page = "browse" | "search" | "duplicates" | "compare" | "stats" | "settings";

export type DiffStatus = "identical" | "modified" | "only_in_a" | "only_in_b";

export interface CompareItem {
  relPath: string;
  name: string;
  sizeA: number | null;
  sizeB: number | null;
  mtimeA: number | null;
  mtimeB: number | null;
  hashA: string | null;
  hashB: string | null;
  status: DiffStatus;
}

export interface CompareSummary {
  totalA: number;
  totalB: number;
  identical: number;
  modified: number;
  onlyA: number;
  onlyB: number;
}

export interface CompareResult {
  pathA: string;
  pathB: string;
  summary: CompareSummary;
  items: CompareItem[];
}

export interface FileRow {
  id: number;
  volumeId: number;
  relPath: string;
  parentPath: string;
  name: string;
  ext: string | null;
  size: number;
  mtimeNs: number;
  kind: Kind | null;
  hasThumb: boolean;
  missing: boolean;
  offline: boolean;      // volume not mounted
  contentHash?: string | null;
  tagIds?: number[];
}

export interface FilePage {
  rows: FileRow[];
  cursor: string | null; // null = no more pages
}

export interface Filters {
  kind: Kind | null;
  ext: string | null;
  minSize: number | null;
  maxSize: number | null;
  modifiedAfter: number | null;
  tagId: number | null;
  tagIds?: number[];
  tagMode?: "all" | "any";
  volumeId: number | null;
}

export interface DupGroup {
  hash: string;          // hex
  size: number;
  count: number;
  wasted: number;        // size * (count - 1)
  files: FileRow[];
}

export interface DupPage { groups: DupGroup[]; cursor: string | null; }

export interface KindStat { kind: Kind; count: number; bytes: number; }
export interface Stats {
  totalFiles: number;
  totalBytes: number;
  byKind: KindStat[];
  largest: FileRow[];    // top 50
}

export interface Root { id: number; volumeId: number; relPath: string; alias: string | null; mounted: boolean; }
export interface Tag {
  id: number;
  name: string;
  category?: string | null;
  color: string | null;
  count?: number;
}

export interface TagCategorySummary {
  category: string; // "" for general / uncategorized
  label: string;    // "General" for ""
  tags: Tag[];
  count: number;
}

export interface Progress {
  done: number;
  total: number | null;
  bytesDone: number;
  current: string;
  phase: string;         // "walking" | "indexing" | "completed" | "cancelled" | "error"
  jobId?: string;
}

export interface ScanProgress {
  done: number;
  total: number;
  bytesDone: number;
  current: string;
  phase: "walking" | "hashing" | "indexing" | "completed" | "cancelled" | "error";
  jobId?: string;
}

export type OrganizeMode = "ByKind" | "ByDate" | "ByExt" | "BySize";
export type PlanStatus = "move" | "skipSameName" | "skipExists";
export interface PlanItem { fileId: number; from: string; to: string; status: PlanStatus; }
export interface Report { ok: number; skipped: number; failed: number; batch: string; messages: string[]; }
export interface BatchMoveRecord { fileId: number; originalPath: string; newPath: string; }
export interface BatchInfo {
  batch: string;
  ts: number;
  action: string;
  count: number;
  undone: boolean;
  items?: BatchMoveRecord[];
}

export interface DriveInfo {
  id: number;
  uuid: string;
  label: string | null;
  mountPath: string | null;
  totalBytes?: number;
  availableBytes?: number;
}

export interface Config {
  portable: boolean;
  dataDir: string;
  theme?: string;
  autoScanOnMount?: boolean;
  exemptSelfHomeDir?: boolean;
  customHomeDir?: string | null;
  customExemptPaths?: string[];
}

export interface StorageInfo {
  homeDir: string;
  dataDir: string;
  resolvedStoragePath: string;
  isPortable: boolean;
  exemptSelfHomeDir: boolean;
  isRemovableUsb: boolean;
  exemptedPaths: string[];
  storageExists: boolean;
  storageWritable: boolean;
}

export interface VerifyReport {
  checked: number;
  ok: number;
  changed: number;
  missing: number;
  unreadable: number;
  changedIds?: number[];
  missingIds?: number[];
  unreadableIds?: number[];
}

export type IntegrityStatus = "pass" | "fail";

export interface IntegrityHistoryRecord {
  id: string;
  rootId?: number;
  directoryPath: string;
  directoryName: string;
  timestamp: number; // epoch milliseconds
  status: IntegrityStatus;
  checkedCount: number;
  okCount: number;
  changedCount: number;
  missingCount: number;
  unreadableCount: number;
  algorithm: string; // "BLAKE3" | "SHA-256"
  durationMs: number;
  changedPaths?: string[];
  missingPaths?: string[];
}

