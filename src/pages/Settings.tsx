import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  ChevronDown,
  Download,
  FolderInput,
  FolderLock,
  FolderOpen,
  HardDrive,
  Lock,
  Moon,
  Palette,
  Plus,
  Search as SearchIcon,
  Settings as SettingsIcon,
  ShieldCheck,
  Sun,
  Unplug,
  Upload,
  Usb,
  X,
} from "lucide-react";
import {
  addCustomExemptPath,
  createArchive,
  errorMessage,
  exportDatabaseBackup,
  extractArchive,
  getConfig,
  getStorageInfo,
  importDatabaseBackup,
  isTauri,
  openAppDirectory,
  openDirectory,
  pickFile,
  pickFolder,
  pickStorageFolder,
  prepareUnplug,
  removeCustomExemptPath,
  search,
  setExemptSelfHomeDir,
  updateStorageLocation,
} from "../api";
import { CatalogSecurityPanel } from "../components/CatalogSecurityPanel";
import { Button, Fact, field, Label, PathBox, Row, Section, Switch } from "../components/SettingsUI";
import { useTheme } from "../context/ThemeContext";
import { formatBytes } from "../format";
import { useToast } from "../toast";
import type { Config, FileRow, Filters, StorageInfo } from "../types";

type Tab = "general" | "storage" | "scanning" | "security" | "archives";
const TABS: { id: Tab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: "general", label: "General", icon: SettingsIcon },
  { id: "storage", label: "Storage & USB", icon: Usb },
  { id: "scanning", label: "Scanning", icon: FolderLock },
  { id: "security", label: "Security", icon: ShieldCheck },
  { id: "archives", label: "Archives", icon: Archive },
];
const TAB_KEY = "arkiv_settings_tab";

/** Arkiv's own files that are always left out. */
const INTERNAL = [".arkiv_thumbs", ".arkiv_cache.json"];
/** Often worth leaving out; offered with one click. */
const SUGGESTED = ["node_modules", ".git", "System Volume Information", "$Recycle.Bin", "Temp", "target"];

const NO_FILTERS: Filters = {
  kind: null,
  ext: null,
  minSize: null,
  maxSize: null,
  modifiedAfter: null,
  tagId: null,
  tagIds: [],
  tagMode: "any",
  untagged: false,
  volumeId: null,
};

export const Settings: React.FC = () => {
  const toast = useToast();
  const [tab, setTab] = useState<Tab>(() => {
    const kept = localStorage.getItem(TAB_KEY) as Tab | null;
    return TABS.some((t) => t.id === kept) ? kept! : "general";
  });
  const [config, setConfig] = useState<Config | null>(null);
  const [info, setInfo] = useState<StorageInfo | null>(null);

  useEffect(() => {
    void Promise.all([getConfig(), getStorageInfo().catch(() => null)]).then(([c, i]) => {
      setConfig(c);
      setInfo(i);
    });
  }, []);

  const show = (t: Tab) => {
    setTab(t);
    try {
      localStorage.setItem(TAB_KEY, t);
    } catch {}
  };
  /** Runs a change, takes the new state, and says how it went. */
  const apply = async (change: () => Promise<{ config: Config; storageInfo: StorageInfo }>, done?: string) => {
    try {
      const r = await change();
      setConfig(r.config);
      setInfo(r.storageInfo);
      if (done) toast.success(done);
      return true;
    } catch (e) {
      toast.error(errorMessage(e));
      return false;
    }
  };
  const open = async (path: string) => {
    try {
      await openDirectory(path);
    } catch (e) {
      toast.error(`Couldn't open ${path}: ${errorMessage(e)}`);
    }
  };

  const tabKeys = (e: React.KeyboardEvent) => {
    const at = TABS.findIndex((t) => t.id === tab);
    const to = e.key === "ArrowRight" ? at + 1 : e.key === "ArrowLeft" ? at - 1 : e.key === "Home" ? 0 : e.key === "End" ? TABS.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    const next = TABS[(to + TABS.length) % TABS.length];
    show(next.id);
    document.getElementById(`settings-tab-${next.id}`)?.focus();
  };

  return (
    <div id="page-settings" className="flex-1 min-h-0 overflow-y-auto bg-neutral-950 text-neutral-200">
      <div className="max-w-3xl mx-auto px-5 pb-10">
        <div className="sticky top-0 z-20 bg-neutral-950 pt-5 pb-3">
          <h1 className="text-lg font-semibold text-neutral-100">Settings</h1>
          <div
            role="tablist"
            aria-label="Settings"
            onKeyDown={tabKeys}
            className="mt-3 flex flex-wrap gap-1 p-1 rounded-xl bg-neutral-900 border border-neutral-800"
          >
            {TABS.map((t) => {
              const on = t.id === tab;
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  id={`settings-tab-${t.id}`}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  aria-controls={`settings-panel-${t.id}`}
                  tabIndex={on ? 0 : -1}
                  onClick={() => show(t.id)}
                  className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-[13px] font-medium whitespace-nowrap cursor-pointer transition-colors ${
                    on ? "bg-neutral-800 text-neutral-100" : "text-neutral-400 hover:text-neutral-100 hover:bg-neutral-850"
                  }`}
                >
                  <Icon className={`w-4 h-4 ${on ? "text-emerald-400" : ""}`} />
                  {t.label}
                  {t.id === "storage" && config?.portable && (
                    <span className="px-1.5 rounded-full text-[11px] bg-emerald-950 text-emerald-300 border border-emerald-800">Portable</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div id={`settings-panel-${tab}`} role="tabpanel" aria-labelledby={`settings-tab-${tab}`} className="space-y-5 pt-2">
          {tab === "general" && <General />}
          {tab === "storage" && config && <Storage config={config} info={info} apply={apply} open={open} />}
          {tab === "scanning" && config && <Scanning config={config} info={info} apply={apply} open={open} />}
          {tab === "security" && <CatalogSecurityPanel />}
          {tab === "archives" && <Archives />}
        </div>
      </div>
    </div>
  );
};

type Apply = (change: () => Promise<{ config: Config; storageInfo: StorageInfo }>, done?: string) => Promise<boolean>;

// ============================== General ==============================

const General: React.FC = () => {
  const { theme, toggleTheme } = useTheme();
  const toast = useToast();
  const restore = useRef<HTMLInputElement>(null);
  const choice = (on: boolean) =>
    `inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-[13px] font-medium cursor-pointer transition-colors ${
      on ? "bg-neutral-800 text-neutral-100 shadow-sm" : "text-neutral-400 hover:text-neutral-100"
    }`;

  const saveBackup = () => {
    const blob = new Blob([exportDatabaseBackup()], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `arkiv_backup_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("Backup saved.");
  };
  const restoreBackup = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    void file.text().then((text) => {
      const r = importDatabaseBackup(text);
      if (r.success) {
        toast.success("Backup restored.");
        setTimeout(() => window.location.reload(), 600);
      } else toast.error(`That file is not an Arkiv backup (${r.message}).`);
    });
  };

  return (
    <>
      <Section id="section-look" icon={Palette} title="Look">
        <Row
          title="Theme"
          description={
            <>
              Press <kbd className="px-1.5 py-px rounded border border-neutral-700 bg-neutral-850 font-mono text-[12px]">T</kbd> anywhere to switch.
            </>
          }
          control={
            <div role="group" aria-label="Theme" className="flex gap-0.5 p-0.5 rounded-lg bg-neutral-950 border border-neutral-800">
              <button type="button" aria-pressed={theme === "dark"} onClick={() => theme !== "dark" && toggleTheme()} className={choice(theme === "dark")}>
                <Moon className="w-4 h-4" /> Dark
              </button>
              <button type="button" aria-pressed={theme === "light"} onClick={() => theme !== "light" && toggleTheme()} className={choice(theme === "light")}>
                <Sun className="w-4 h-4" /> Light
              </button>
            </div>
          }
        />
      </Section>

      <Section id="section-backup" icon={Download} title="Backup">
        {isTauri() ? (
          <Row
            title="Your catalog is one file"
            description={
              <>
                It is called <code className="font-mono text-neutral-200">arkiv_catalog.db</code> and lies in Arkiv's data folder. To keep a backup,
                close Arkiv and copy that file somewhere safe. If the catalog is encrypted, the copy is too. Your files themselves are never inside it.
              </>
            }
            control={
              <Button icon={FolderOpen} onClick={() => void openDataFolder(toast)}>
                Open data folder
              </Button>
            }
          />
        ) : (
          <Row
            title="Save or restore this preview's data"
            description="Drives, folders, tags and files of this browser preview, as one file."
            control={
              <>
                <Button icon={Download} onClick={saveBackup}>
                  Save backup
                </Button>
                <Button icon={Upload} onClick={() => restore.current?.click()}>
                  Restore…
                </Button>
                <input ref={restore} type="file" accept=".json" onChange={restoreBackup} className="hidden" aria-hidden="true" tabIndex={-1} />
              </>
            }
          />
        )}
      </Section>
    </>
  );
};

const openDataFolder = async (toast: ReturnType<typeof useToast>) => {
  try {
    const i = await getStorageInfo();
    await openDirectory(i.resolvedStoragePath);
  } catch (e) {
    toast.error(errorMessage(e));
  }
};

// ============================== Storage & USB ==============================

const Storage: React.FC<{ config: Config; info: StorageInfo | null; apply: Apply; open: (p: string) => Promise<void> }> = ({
  config,
  info,
  apply,
  open,
}) => {
  const toast = useToast();
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState(config.dataDir);
  const [busy, setBusy] = useState(false);
  const where = info?.resolvedStoragePath || config.dataDir;
  const usual = config.dataDir === "data" && !config.customHomeDir;

  const moveTo = async (dir: string) => {
    const target = dir.trim();
    if (!target) return;
    setBusy(true);
    if (await apply(() => updateStorageLocation(target, config.portable, config.customHomeDir), "Arkiv now keeps its data in the new folder.")) {
      setTyping(false);
      setTyped(target);
    }
    setBusy(false);
  };
  const choose = async () => {
    const picked = await pickStorageFolder().catch(() => null);
    if (picked) await moveTo(picked);
  };

  return (
    <>
      {info?.locationWarning && (
        <div role="alert" className="flex gap-2.5 p-4 rounded-xl border border-amber-800/70 bg-amber-950/40 text-[13px] leading-relaxed text-amber-200">
          <Usb className="w-4 h-4 mt-0.5 shrink-0 text-amber-400" />
          {info.locationWarning}
        </div>
      )}

      <Section
        id="section-data-folder"
        icon={HardDrive}
        title="Where Arkiv keeps its data"
        description="The catalog, your settings and the small pictures. Your own files stay where they are."
      >
        <Row title="Data folder">
          <PathBox path={where} onOpen={() => void open(where)} label="Open the data folder" />
          <div className="flex flex-wrap gap-x-5 gap-y-1">
            {info &&
              (info.storageWritable ? (
                <Fact tone="ok">Arkiv can save here</Fact>
              ) : (
                <Fact tone="warn">Arkiv can't save here. Choose another folder.</Fact>
              ))}
            {info && <Fact tone="plain">{info.isRemovableUsb ? "On a USB drive" : "On this computer"}</Fact>}
            {info && !info.storageExists && <Fact tone="plain">Made when Arkiv first saves</Fact>}
          </div>
          <div className="flex flex-wrap gap-2 pt-1">
            {isTauri() && (
              <Button icon={FolderInput} onClick={() => void choose()} disabled={busy} id="btn-browse-storage-folder">
                Choose another folder…
              </Button>
            )}
            <Button tone="quiet" aria-expanded={typing} onClick={() => setTyping((t) => !t)}>
              <ChevronDown className={`w-4 h-4 transition-transform ${typing ? "" : "-rotate-90"}`} />
              Type a path
            </Button>
            {!usual && (
              <Button tone="quiet" onClick={() => void moveTo("data")} disabled={busy}>
                Back to the usual place
              </Button>
            )}
          </div>
          {typing && (
            <form
              className="flex flex-wrap sm:flex-nowrap gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void moveTo(typed);
              }}
            >
              <input
                id="input-custom-storage-path"
                aria-label="Data folder path"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                placeholder="For example E:\ArkivData"
                className={`${field} font-mono`}
                autoFocus
              />
              <Button type="submit" tone="primary" disabled={busy || !typed.trim()}>
                {busy ? "Moving…" : "Use this folder"}
              </Button>
            </form>
          )}
        </Row>
      </Section>

      <Section id="section-portable" icon={Usb} title="Run from a USB drive">
        <Row
          title="Portable mode"
          description="Keep everything in a data folder next to Arkiv. Unplug the drive and carry on on another computer; nothing is left behind on this one."
          control={
            <Switch
              id="toggle-portable-mode"
              label="Portable mode"
              on={config.portable}
              onChange={(on) =>
                void apply(
                  () => updateStorageLocation(config.dataDir, on, config.customHomeDir),
                  on ? "Portable mode is on. Arkiv now keeps its data next to the app." : "Portable mode is off. Arkiv keeps its data on this computer again.",
                )
              }
            />
          }
        />
        {(config.portable || info?.isRemovableUsb) && (
          <Row
            title="Unplug safely"
            description="Saves and closes the catalog and locks secure folders, so the drive can be taken out."
            control={
              <Button
                icon={Unplug}
                onClick={() =>
                  void prepareUnplug().catch((e) => toast.error(errorMessage(e)))
                }
              >
                Prepare to unplug
              </Button>
            }
          />
        )}
      </Section>

      <details className="group rounded-xl border border-neutral-800 bg-neutral-900">
        <summary className="flex items-center gap-2 px-5 py-3.5 text-sm font-medium text-neutral-300 cursor-pointer select-none list-none [&::-webkit-details-marker]:hidden">
          <ChevronDown className="w-4 h-4 transition-transform -rotate-90 group-open:rotate-0" />
          Where Arkiv itself is
        </summary>
        <div className="border-t border-neutral-800">
          <Row title="App folder" description="Where the Arkiv program lies.">
            <PathBox
              path={info?.homeDir ?? ""}
              onOpen={() => void openAppDirectory().catch((e) => toast.error(errorMessage(e)))}
              label="Open the app folder"
            />
          </Row>
          {config.customHomeDir && (
            <Row
              title="A different data folder was set by hand"
              description={<code className="font-mono break-all">{config.customHomeDir}</code>}
              control={
                <Button
                  tone="quiet"
                  onClick={() => void apply(() => updateStorageLocation(config.dataDir, config.portable, null), "Arkiv uses its usual data folder again.")}
                >
                  Stop using it
                </Button>
              }
            />
          )}
        </div>
      </details>
    </>
  );
};

// ============================== Scanning ==============================

const Scanning: React.FC<{ config: Config; info: StorageInfo | null; apply: Apply; open: (p: string) => Promise<void> }> = ({
  config,
  info,
  apply,
  open,
}) => {
  const [adding, setAdding] = useState("");
  const skipOwn = config.exemptSelfHomeDir !== false;
  const mine = (config.customExemptPaths ?? []).filter((p) => !INTERNAL.includes(p));
  const own = useMemo(() => {
    if (!info || !skipOwn) return [];
    const out: { path: string; what: string }[] = [];
    const add = (path: string | null | undefined, what: string) => {
      if (path && !out.some((o) => o.path === path)) out.push({ path, what });
    };
    add(info.homeDir, "Arkiv");
    add(info.resolvedStoragePath, "Its data");
    add(config.customHomeDir, "Its data");
    return out;
  }, [info, skipOwn, config.customHomeDir]);

  const add = async (p: string) => {
    const clean = p.trim();
    if (!clean) return;
    if (await apply(() => addCustomExemptPath(clean), `“${clean}” will be skipped when scanning.`)) setAdding("");
  };
  const browse = async () => {
    const picked = await pickFolder("Choose a folder to skip").catch(() => null);
    if (picked) await add(picked);
  };

  return (
    <Section
      id="section-skip"
      icon={FolderLock}
      title="Leave out when scanning"
      description="What Arkiv doesn't put in the catalog. Nothing is deleted: these are only not listed."
    >
      <Row
        title={
          <span className="flex items-center gap-2">
            Skip Arkiv's own folders
            <span className="px-1.5 py-px rounded-full text-[11px] font-medium bg-emerald-950 text-emerald-300 border border-emerald-800">Recommended</span>
          </span>
        }
        description="When you scan a whole drive, Arkiv leaves out itself, its catalog and its small pictures."
        control={
          <Switch
            id="toggle-exempt-self-home"
            label="Skip Arkiv's own folders"
            on={skipOwn}
            onChange={(on) =>
              void apply(
                () => setExemptSelfHomeDir(on),
                on ? "Arkiv's own folders are skipped again." : "Arkiv's own folders will be scanned too.",
              )
            }
          />
        }
      >
        {own.length > 0 && (
          <ul className="space-y-1.5" aria-label="Arkiv's own folders">
            {own.map((o) => (
              <li key={o.path} className="flex items-center gap-2">
                <span className="w-16 shrink-0 text-[12px] text-neutral-500">{o.what}</span>
                <div className="flex-1 min-w-0">
                  <PathBox path={o.path} onOpen={() => void open(o.path)} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </Row>

      <Row title="Also leave out" description="Folders by name, wherever they are (like node_modules), or one folder by its full path.">
        {mine.length > 0 ? (
          <ul className="flex flex-wrap gap-2" aria-label="Also left out">
            {mine.map((p) => (
              <li key={p} className="inline-flex items-center gap-1 max-w-full pl-3 pr-1 py-1 rounded-full bg-neutral-850 border border-neutral-700">
                <span className="text-[13px] font-mono text-neutral-100 break-all">{p}</span>
                <button
                  type="button"
                  aria-label={`Stop leaving out ${p}`}
                  title="Scan it again"
                  onClick={() => void apply(() => removeCustomExemptPath(p), `“${p}” will be scanned again.`)}
                  className="p-1 rounded-full text-neutral-400 hover:text-red-400 hover:bg-neutral-800 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-neutral-500">Nothing else yet.</p>
        )}
        <form
          className="flex flex-wrap sm:flex-nowrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void add(adding);
          }}
        >
          <input
            id="input-custom-exempt-path"
            aria-label="Folder name or path to leave out"
            value={adding}
            onChange={(e) => setAdding(e.target.value)}
            placeholder="A folder name or path"
            className={field}
          />
          {isTauri() && (
            <Button icon={FolderOpen} onClick={() => void browse()}>
              Choose…
            </Button>
          )}
          <Button type="submit" tone="primary" icon={Plus} disabled={!adding.trim()} id="btn-add-custom-exempt">
            Add
          </Button>
        </form>
        {SUGGESTED.some((s) => !mine.includes(s)) && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[12px] text-neutral-500 mr-1">Often left out:</span>
            {SUGGESTED.filter((s) => !mine.includes(s)).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => void add(s)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-dashed border-neutral-600 text-[12px] font-mono text-neutral-300 hover:border-emerald-500 hover:text-emerald-400 cursor-pointer transition-colors"
              >
                <Plus className="w-3 h-3" />
                {s}
              </button>
            ))}
          </div>
        )}
      </Row>
    </Section>
  );
};

// ============================== Archives ==============================

const ensureArkiv = (p: string) => (/\.arkiv$/i.test(p.trim()) ? p.trim() : `${p.trim()}.arkiv`);
const inFolder = (folder: string, name: string) => `${folder.replace(/[\\/]+$/, "")}${folder.includes("\\") ? "\\" : "/"}${name}`;

const Archives: React.FC = () => {
  const toast = useToast();
  // Making one
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<FileRow[]>([]);
  const [chosen, setChosen] = useState<Map<number, FileRow>>(new Map());
  const [out, setOut] = useState("");
  const [password, setPassword] = useState("");
  const [making, setMaking] = useState(false);
  // Opening one
  const [archive, setArchive] = useState("");
  const [dest, setDest] = useState("");
  const [openPassword, setOpenPassword] = useState("");
  const [opening, setOpening] = useState(false);

  useEffect(() => {
    let on = true;
    const t = setTimeout(() => {
      search(query, NO_FILTERS, "name", null)
        .then((r) => on && setFound(r.rows.slice(0, 200)))
        .catch(() => on && setFound([]));
    }, 200);
    return () => {
      on = false;
      clearTimeout(t);
    };
  }, [query]);

  const toggle = (f: FileRow) =>
    setChosen((prev) => {
      const next = new Map(prev);
      if (!next.delete(f.id)) next.set(f.id, f);
      return next;
    });
  const chosenBytes = [...chosen.values()].reduce((n, f) => n + f.size, 0);

  const make = async (e: React.FormEvent) => {
    e.preventDefault();
    setMaking(true);
    try {
      const path = await createArchive([...chosen.keys()], ensureArkiv(out), password || null);
      toast.success(`Archive saved: ${path || ensureArkiv(out)}`);
      setChosen(new Map());
      setPassword("");
    } catch (err) {
      toast.error(`Couldn't make the archive: ${errorMessage(err)}`);
    } finally {
      setMaking(false);
    }
  };
  const unpack = async (e: React.FormEvent) => {
    e.preventDefault();
    setOpening(true);
    try {
      const path = await extractArchive(archive.trim(), dest.trim(), openPassword || null);
      toast.success(`Files put in ${path || dest}`);
      setOpenPassword("");
    } catch (err) {
      toast.error(`Couldn't open the archive: ${errorMessage(err)}`);
    } finally {
      setOpening(false);
    }
  };

  return (
    <>
      <Section
        id="section-archive-make"
        icon={Archive}
        title="Make an archive"
        description="Pack files into one .arkiv file. With a password, nobody can open it without that password."
      >
        <Row title="Files to put in it" description="Find them by name and tick them. In the Library you can also choose files and press Archive.">
          <div className="relative">
            <SearchIcon className="w-4 h-4 text-neutral-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              aria-label="Find files for the archive"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find files by name…"
              className={`${field} pl-9`}
            />
          </div>
          <ul className="max-h-56 overflow-y-auto rounded-lg border border-neutral-800 bg-neutral-950 divide-y divide-neutral-850" aria-label="Files">
            {found.length === 0 ? (
              <li className="px-3 py-3 text-[13px] text-neutral-500">{query ? "Nothing found." : "No files in the catalog yet."}</li>
            ) : (
              found.map((f) => (
                <li key={f.id}>
                  <label className="flex items-center gap-3 px-3 py-2 cursor-pointer hover:bg-neutral-900">
                    <input type="checkbox" checked={chosen.has(f.id)} onChange={() => toggle(f)} className="w-4 h-4 accent-emerald-600 shrink-0" />
                    <span className="flex-1 min-w-0 truncate text-[13px] text-neutral-100" title={f.relPath}>
                      {f.name}
                      <span className="ml-2 text-neutral-500">{f.parentPath}</span>
                    </span>
                    <span className="text-[12px] text-neutral-500 tabular-nums shrink-0">{formatBytes(f.size)}</span>
                  </label>
                </li>
              ))
            )}
          </ul>
          <div className="flex items-center gap-3 text-[13px] tabular-nums">
            <span className={chosen.size ? "text-neutral-100 font-medium" : "text-neutral-500"}>
              {chosen.size ? `${chosen.size.toLocaleString()} ${chosen.size === 1 ? "file" : "files"} chosen · ${formatBytes(chosenBytes)}` : "No files chosen yet"}
            </span>
            {chosen.size > 0 && (
              <button type="button" onClick={() => setChosen(new Map())} className="text-neutral-400 hover:text-neutral-100 underline cursor-pointer">
                Clear
              </button>
            )}
          </div>
        </Row>
        <Row title="Save it as">
          <form id="form-make-archive" onSubmit={make} className="space-y-3">
            <div className="flex flex-wrap sm:flex-nowrap gap-2">
              <input
                aria-label="Archive file to make"
                value={out}
                onChange={(e) => setOut(e.target.value)}
                placeholder="For example D:\Backups\photos.arkiv"
                className={`${field} font-mono`}
              />
              {isTauri() && (
                <Button
                  icon={FolderOpen}
                  onClick={async () => {
                    const folder = await pickFolder("Where to save the archive").catch(() => null);
                    if (folder) setOut(inFolder(folder, "archive.arkiv"));
                  }}
                >
                  Choose folder…
                </Button>
              )}
            </div>
            <div>
              <Label htmlFor="archive-password" hint="Optional. Without one, it is only made smaller.">
                Password
              </Label>
              <input
                id="archive-password"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={field}
              />
            </div>
            <Button type="submit" tone="primary" icon={password ? Lock : Archive} disabled={making || !chosen.size || !out.trim()} id="btn-create-archive">
              {making ? "Making the archive…" : password ? "Make encrypted archive" : "Make archive"}
            </Button>
          </form>
        </Row>
      </Section>

      <Section id="section-archive-open" icon={FolderOpen} title="Open an archive" description="Take the files out of an .arkiv file again.">
        <Row title="">
          <form onSubmit={unpack} className="space-y-3">
            <div>
              <Label htmlFor="archive-file">Archive file</Label>
              <div className="flex flex-wrap sm:flex-nowrap gap-2">
                <input id="archive-file" value={archive} onChange={(e) => setArchive(e.target.value)} placeholder="The .arkiv file" className={`${field} font-mono`} />
                {isTauri() && (
                  <Button
                    icon={FolderOpen}
                    onClick={async () => {
                      const f = await pickFile("Choose an .arkiv file").catch(() => null);
                      if (f) setArchive(f);
                    }}
                  >
                    Choose…
                  </Button>
                )}
              </div>
            </div>
            <div>
              <Label htmlFor="archive-dest">Put the files in</Label>
              <div className="flex flex-wrap sm:flex-nowrap gap-2">
                <input id="archive-dest" value={dest} onChange={(e) => setDest(e.target.value)} placeholder="A folder" className={`${field} font-mono`} />
                {isTauri() && (
                  <Button
                    icon={FolderOpen}
                    onClick={async () => {
                      const f = await pickFolder("Where to put the files").catch(() => null);
                      if (f) setDest(f);
                    }}
                  >
                    Choose…
                  </Button>
                )}
              </div>
            </div>
            <div>
              <Label htmlFor="archive-open-password" hint="If it has one">
                Password
              </Label>
              <input
                id="archive-open-password"
                type="password"
                autoComplete="current-password"
                value={openPassword}
                onChange={(e) => setOpenPassword(e.target.value)}
                className={field}
              />
            </div>
            <Button type="submit" tone="primary" icon={FolderOpen} disabled={opening || !archive.trim() || !dest.trim()} id="btn-extract-archive">
              {opening ? "Opening…" : "Open archive"}
            </Button>
          </form>
        </Row>
      </Section>
      <p className="px-1 text-[12px] text-neutral-500">
        How archives are protected: compressed with zstd, encrypted with AES-256-GCM, the key made from your password with Argon2id. A changed or cut-off
        archive is noticed, not opened.
      </p>
    </>
  );
};
