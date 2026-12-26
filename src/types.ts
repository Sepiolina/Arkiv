export type Kind = "image" | "video" | "audio" | "pdf" | "doc" | "archive" | "code" | "other";
/** "best": what fits the searched text best comes first (search only). */
export type SortKey = "name" | "size" | "modified" | "kind" | "ext" | "best";
export type Page =
  | "browse"
  | "search"
  | "tags"
  | "organize"
  | "cleanup"
  | "compare"
  | "drives"
  | "transfer"
  | "vault"
  | "history"
  | "games"
  | "gallery"
  | "settings";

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
  /** Same-size files were also compared by content (desktop "Verify contents"). */
  verifiedContents?: boolean;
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
  /** Absolute location on disk (desktop backend). */
  absPath?: string;
  rootId?: number;
  tagIds?: number[];
}

export interface FilePreview {
  /** `data:` URL */
  image?: string | null;
  width?: number | null;
  height?: number | null;
  text?: string | null;
  textCut: boolean;
}

export interface FolderEntry {
  name: string;
  /** Volume-relative path of the folder. */
  path: string;
  /** Files anywhere below this folder. */
  fileCount: number;
  totalBytes: number;
}

export interface FilePage {
  rows: FileRow[];
  cursor: string | null; // null = no more pages
  /** Total matching rows across all pages (desktop backend). */
  total?: number;
  totalBytes?: number;
  /** Immediate sub-folders of the browsed folder (desktop backend). */
  folders?: FolderEntry[];
  /** Nothing fits what was typed; these almost do (search only). */
  close?: boolean;
}

/** A folder whose own name fits what was searched for. */
export interface FolderHit {
  volumeId: number;
  name: string;
  path: string;
  fileCount: number;
}

export interface QuickFind {
  files: FileRow[];
  folders: FolderHit[];
  total: number;
  close: boolean;
}

export type GalleryShow = "all" | "photos" | "animated" | "videos";

export interface GalleryFilter {
  show: GalleryShow;
  text: string;
  /** Only what is directly in this folder. */
  folder: { volumeId: number; path: string } | null;
  /** Also icons and the pictures of programs. */
  withAppFiles: boolean;
}

export interface GalleryMonth {
  year: number;
  /** 1 to 12 */
  month: number;
  count: number;
}

export interface GalleryIndex {
  /** Newest first. */
  ids: number[];
  /** How `ids` falls apart into months, in the same order. */
  months: GalleryMonth[];
  photos: number;
  animated: number;
  videos: number;
  /** Icons and pictures of programs that were left out. */
  leftOut: number;
  /** Files Arkiv hasn't looked into yet, for the day they were taken. */
  unread: number;
}

export interface GalleryFile extends FileRow {
  /** What the clock on the wall said, in seconds as if it were UTC. */
  taken: number;
  width: number | null;
  height: number | null;
  /** A GIF or other picture that moves. */
  moving: boolean;
}

export interface GalleryFolder {
  volumeId: number;
  path: string;
  name: string;
  drive: string | null;
  count: number;
  /** Its newest files. */
  cover: number[];
  newest: number;
}

export interface Game {
  id: number;
  name: string;
  path: string;
  /** Options given to the program when it starts. */
  args: string;
  favorite: boolean;
  added: number;
  lastPlayed: number | null;
  timesPlayed: number;
  /** "away": its drive isn't plugged in. "missing": the file isn't there any more. */
  state: "ready" | "away" | "missing";
  drive: string | null;
}

export type GameChange = Partial<Pick<Game, "name" | "path" | "args" | "favorite">>;

export interface GamePicture {
  url: string;
  /** Fills the card, not the program's icon. */
  cover: boolean;
}

export interface FoundGame {
  path: string;
  name: string;
  game: boolean;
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
  /** Only files that have no tags at all. */
  untagged?: boolean;
  volumeId: number | null;
}

export interface DupGroup {
  hash: string;          // hex
  size: number;
  count: number;
  wasted: number;        // size * (count - 1)
  files: FileRow[];
  /** Those of `files` that belong to the system or a program, not to the person. */
  systemIds?: number[];
}

export interface DupProgress {
  phase: "scanning" | "metadata" | "fingerprinting" | "hashing" | "finalizing" | "cancelled" | "done";
  done: number;
  total: number;
  bytesDone: number;
  bytesTotal: number;
  cachedCount: number;
}

export interface DupPage {
  groups: DupGroup[];
  cursor: string | null;
  cancelled?: boolean;
  durationMs?: number;
}

export interface KindStat { kind: Kind; count: number; bytes: number; }
export interface Stats {
  totalFiles: number;
  totalBytes: number;
  byKind: KindStat[];
  largest: FileRow[];    // top 50
  /** Top 50 without system and app files. */
  largestOwn?: FileRow[];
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

export type OrganizeMode = "ByKind" | "ByDate" | "ByExt" | "BySize" | "ByTag" | "ByRules";
export type PlanStatus = "move" | "skipSameName" | "skipExists" | "skipNoTag" | "skipNoRule";

/** One rule of a "Sort into folders" chain; empty conditions match everything. */
export interface OrganizeRule {
  name: string;
  enabled: boolean;
  /** Regular expression on the file name, case-insensitive. */
  namePattern?: string | null;
  /** Any of these extensions (no dot needed). */
  extensions?: string[];
  kinds?: Kind[];
  minSize?: number | null;
  maxSize?: number | null;
  /** Epoch milliseconds, inclusive. */
  modifiedAfter?: number | null;
  /** Epoch milliseconds, exclusive. */
  modifiedBefore?: number | null;
  /** The file has any of these tags. */
  tagIds?: number[];
  /** Folder template, e.g. "Photos/{year}/{month}". */
  folder: string;
}

export interface RuleChain {
  name: string;
  rules: OrganizeRule[];
  /** Folder for files no rule matches; null leaves them in place. */
  unmatchedFolder?: string | null;
}
export interface OrganizeOptions {
  /** Tags that become folders, highest priority first (empty = all tags). */
  tagIds?: number[];
  /** Put tag folders inside a folder named after the tag's category. */
  nestByCategory?: boolean;
  /** Folder for files with none of the tags; null/empty leaves them in place. */
  untaggedFolder?: string | null;
  /** ByRules: the chain, first matching rule wins. */
  rules?: OrganizeRule[];
  /** ByRules: folder template for files no rule matches. */
  unmatchedFolder?: string | null;
}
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
  /** Registered by the user rather than detected. */
  custom?: boolean;
  /** Identity stored on the drive (recognised under any drive letter). */
  volumeKey?: string | null;
  /** Last time the drive was connected (epoch ms). */
  lastSeen?: number | null;
  /** Plugged in right now. */
  connected?: boolean;
}

export interface Config {
  portable: boolean;
  dataDir: string;
  theme?: string;
  autoScanOnMount?: boolean;
  exemptSelfHomeDir?: boolean;
  customHomeDir?: string | null;
  customExemptPaths?: string[];
  /** Saved "Sort into folders" rule chains. */
  ruleChains?: RuleChain[] | null;
  /** Saved "Organize → My groups". */
  tidyGroups?: TidyGroup[] | null;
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
  /** Why portable mode can't work from where the app runs, in plain words. */
  locationWarning?: string | null;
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
  algorithm: string; // always "BLAKE3"
  durationMs: number;
  changedPaths?: string[];
  missingPaths?: string[];
}


/** State of the on-disk catalog (encryption at rest). */
export interface CatalogStatus {
  path: string;
  exists: boolean;
  encrypted: boolean;
  /** Encrypted and not unlocked yet: nothing can be read or changed. */
  locked: boolean;
  /** Unencrypted copies of catalog data still on disk (shredded when encryption is enabled). */
  plaintextLeftovers: string[];
  /** Set when the catalog could not be opened and the app runs in memory only. */
  error: string | null;
  /** Set when the latest transaction commit failed. */
  saveError?: string | null;
  /** True in the browser preview, which has no encrypted database. */
  browserPreview?: boolean;
  /** Closed so its drive can be unplugged; reopen to continue. */
  closed?: boolean;
  /** Offline TOTP 2-step verification is active on this encrypted catalog. */
  totpEnabled?: boolean;
  /** Number of unused single-use recovery codes remaining. */
  recoveryCodesRemaining?: number;
  /** Remaining brute-force cooldown seconds before another unlock attempt is allowed. */
  lockoutRemainingSecs?: number;
}

// ==================== Offline TOTP 2FA & Authenticator ====================

export interface TotpSetup {
  secret: string;
  uri: string;
  issuer: string;
  account: string;
  digits: number;
  period: number;
}

export interface TotpRecoveryResult {
  recoveryCodes: string[];
}

export interface VaultTotpAccount {
  id: string;
  issuer: string;
  account: string;
  secret: string;
  digits: number;
  period: number;
  added: number;
}

// ==================== Secure folders ====================

export interface VaultInfo {
  path: string;
  id: string;
  label: string;
  /** "xchacha20poly1305" | "aes256gcm+xchacha20poly1305" */
  suite: string;
  suiteLabel: string;
  kdfMemoryMib: number;
  kdfPasses: number;
  usesKeyfile: boolean;
  /** True when offline TOTP 2-step verification is enabled on this vault. */
  usesTotp?: boolean;
  /** Unused recovery codes left when `usesTotp` is true. */
  recoveryCodesRemaining?: number;
  /** Remaining brute-force cooldown seconds before another unlock attempt is allowed. */
  lockoutRemainingSecs?: number;
  unlocked: boolean;
  entries: number;
  created: number;
  /** False when the drive holding it is not connected. */
  available: boolean;
}

export interface VaultEntry {
  id: string;
  name: string;
  /** "" for the top level, "/"-separated. */
  folder: string;
  size: number;
  /** Unix seconds. */
  modified: number;
  added: number;
}

export interface VaultAddReport {
  added: VaultEntry[];
  failed: [string, string][];
  originalsRemoved: number;
}

export interface VaultCheck {
  checked: number;
  damaged: string[];
}

export type VaultSuite = "standard" | "cascade";
export type VaultStrength = "standard" | "maximum";

// ==================== Safe delete ====================

export type ShredMethod = "quick" | "thorough";

export interface ShredReport {
  files: number;
  folders: number;
  bytes: number;
  failed: [string, string][];
}

export interface ShredPreview {
  files: number;
  folders: number;
  bytes: number;
  refused: [string, string][];
}

export interface TrashSummary {
  files: number;
  bytes: number;
  locations: string[];
}

// ==================== Move Arkiv / empty a drive ====================

export interface ArkivLocation {
  home: string;
  program: string;
  dataDir: string;
  portable: boolean;
  bytes: number;
  /** A copy made by Arkiv (can be removed after moving back). */
  isCopy: boolean;
}

export type OnConflict = "skip" | "keepBoth";

export interface TransferOptions {
  sources: string[];
  dest: string;
  /** One source folder: put what's inside it straight into dest. */
  contentsOnly?: boolean;
  onConflict?: OnConflict;
  /** Files copied at once; 1 for hard disks, 0 = default. */
  workers?: number;
}

export interface TransferPlan {
  files: number;
  bytes: number;
  newFiles: number;
  newBytes: number;
  doneFiles: number;
  doneBytes: number;
  checkFiles: number;
  checkBytes: number;
  conflictFiles: number;
  conflictBytes: number;
  conflictExamples: string[];
  unreadable: [string, string][];
  needed: number;
  available: number | null;
  enoughSpace: boolean;
  targets: string[];
}

export interface TransferProgress {
  stage: "copy" | "check";
  filesDone: number;
  filesTotal: number;
  bytesDone: number;
  bytesTotal: number;
  failed: number;
  current: string;
  bytesPerSec: number;
  etaSecs: number | null;
  elapsedSecs: number;
}

export interface TransferReport {
  dest: string;
  copiedFiles: number;
  copiedBytes: number;
  alreadyFiles: number;
  alreadyBytes: number;
  skipped: string[];
  skippedCount: number;
  keptBoth: number;
  failed: [string, string][];
  failedCount: number;
  cancelled: boolean;
  seconds: number;
}

export interface TransferDrive {
  mount: string;
  label: string;
  totalBytes: number | null;
  availableBytes: number | null;
  /** The OS or the user's folders live here (a place to copy to, not from). */
  system: boolean;
}

export interface TransferPlaces {
  drives: TransferDrive[];
  home: string | null;
}

export interface TransferCheckReport {
  dest: string;
  checked: number;
  bytes: number;
  mismatched: string[];
  missing: string[];
  unreadable: [string, string][];
  cancelled: boolean;
  seconds: number;
}

export interface WipeReport {
  shred: ShredReport;
  freeSpaceOverwritten: number;
  catalogEntriesRemoved: number;
}

export interface RelocateProgress {
  stage: "arkiv" | "copy" | "shred" | "free";
  done: number;
  total: number;
  name: string;
}

// ==================== Organize (tidy up a drive) ====================

/** How files are grouped. */
export type TidyHow = "type" | "date" | "tag" | "groups";

/** A group the user made. A file belongs if it matches any of the lists. */
export interface TidyGroup {
  name: string;
  icon?: string | null;
  kinds: Kind[];
  extensions: string[];
  tagIds: number[];
  words: string[];
}

export interface TidyRequest {
  rootId: number;
  /** Only this folder inside the drive (absolute path). */
  inside?: string | null;
  how: TidyHow;
  yearsOnly?: boolean;
  tagIds?: number[];
  groups?: TidyGroup[];
  keepFolders?: boolean;
  folderName?: string;
  othersFolder?: string | null;
  removeEmptyFolders?: boolean;
}

export interface TidyGroupPreview {
  name: string;
  /** Relative to the chosen place, "/"-separated. */
  folder: string;
  /** "image" | "video" | … | "date" | "tag" | "group" | "others" */
  key: string;
  icon?: string | null;
  color?: string | null;
  files: number;
  bytes: number;
  samples: string[];
  sampleIds: number[];
}

export type StayReason = "alreadySorted" | "noGroup" | "appOrProject" | "hidden" | "missing";

export interface TidyStay {
  reason: StayReason;
  files: number;
  bytes: number;
  samples: string[];
}

export interface TidyPlan {
  planId: string;
  place: string;
  dest: string;
  totalFiles: number;
  movingFiles: number;
  movingBytes: number;
  groups: TidyGroupPreview[];
  staying: TidyStay[];
  renamed: number;
  examples: { from: string; to: string }[];
}

export interface TidyProgress {
  done: number;
  total: number;
  bytesDone: number;
  bytesTotal: number;
  current: string;
  phase: "moving" | "cleaning" | "done";
}

export interface TidyReport {
  batch: string;
  dest: string;
  moved: number;
  movedBytes: number;
  skipped: number;
  failed: number;
  renamed: number;
  removedFolders: number;
  cancelled: boolean;
  seconds: number;
  messages: string[];
}

export interface TidyPlace {
  rootId: number;
  name: string;
  path: string;
  files: number;
  bytes: number;
  available: boolean;
}

export interface TidyRecovery {
  batch: string;
  kept: number;
  dropped: number;
  messages: string[];
}
