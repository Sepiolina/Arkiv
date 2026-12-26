import React, { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, ChevronRight, Plus, Save, Trash2, X } from "lucide-react";
import { errorMessage, getConfig, setConfig } from "../api";
import { KIND_FOLDERS, PLACEHOLDERS, newRule } from "../rules";
import type { Kind, OrganizeRule, RuleChain, Tag } from "../types";

interface RulesEditorProps {
  rules: OrganizeRule[];
  onRulesChange: (rules: OrganizeRule[]) => void;
  unmatchedFolder: string | null;
  onUnmatchedChange: (folder: string | null) => void;
  tags: Tag[];
}

const KINDS = Object.keys(KIND_FOLDERS) as Kind[];
const MB = 1024 * 1024;

const inputCls =
  "w-full px-2 py-1 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-100 focus:outline-hidden focus:border-emerald-500";

/** Epoch ms ⇄ yyyy-mm-dd (UTC, like the engine). */
const toDateInput = (ms?: number | null) => (ms == null ? "" : new Date(ms).toISOString().slice(0, 10));
const fromDateInput = (v: string) => (v ? Date.parse(`${v}T00:00:00Z`) : null);
const toMb = (b?: number | null) => (b == null ? "" : String(+(b / MB).toFixed(3)));
const fromMb = (v: string) => (v.trim() === "" || Number.isNaN(Number(v)) ? null : Math.round(Number(v) * MB));

/** One-line description of a rule's conditions. */
export const describeRule = (r: OrganizeRule, tags: Tag[]): string => {
  const parts: string[] = [];
  if (r.namePattern?.trim()) parts.push(`name ~ /${r.namePattern.trim()}/`);
  if (r.extensions?.length) parts.push(r.extensions.map((e) => `.${e.replace(/^\./, "")}`).join(" "));
  if (r.kinds?.length) parts.push(r.kinds.map((k) => KIND_FOLDERS[k]).join(", "));
  if (r.minSize != null) parts.push(`≥ ${toMb(r.minSize)} MB`);
  if (r.maxSize != null) parts.push(`≤ ${toMb(r.maxSize)} MB`);
  if (r.modifiedAfter != null) parts.push(`from ${toDateInput(r.modifiedAfter)}`);
  if (r.modifiedBefore != null) parts.push(`before ${toDateInput(r.modifiedBefore)}`);
  if (r.tagIds?.length) parts.push(`#${r.tagIds.map((id) => tags.find((t) => t.id === id)?.name || id).join(" #")}`);
  return parts.length ? parts.join(" · ") : "Any file";
};

export const RulesEditor: React.FC<RulesEditorProps> = ({ rules, onRulesChange, unmatchedFolder, onUnmatchedChange, tags }) => {
  const [expanded, setExpanded] = useState<number | null>(rules.length === 1 ? 0 : null);
  const [chains, setChains] = useState<RuleChain[]>([]);
  const [chainName, setChainName] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    getConfig()
      .then((c) => setChains(c.ruleChains || []))
      .catch(() => setChains([]));
  }, []);

  const update = (i: number, patch: Partial<OrganizeRule>) =>
    onRulesChange(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= rules.length) return;
    const next = [...rules];
    [next[i], next[j]] = [next[j], next[i]];
    onRulesChange(next);
    if (expanded === i) setExpanded(j);
  };

  const add = () => {
    onRulesChange([...rules, newRule(rules.length + 1)]);
    setExpanded(rules.length);
  };

  const saveChains = async (next: RuleChain[], message: string) => {
    try {
      const c = await getConfig();
      await setConfig({ ...c, ruleChains: next });
      setChains(next);
      setNotice(message);
    } catch (e) {
      setNotice(`Could not save: ${errorMessage(e)}`);
    }
  };

  const saveChain = () => {
    const name = chainName.trim();
    if (!name || rules.length === 0) return;
    const chain: RuleChain = { name, rules, unmatchedFolder };
    const exists = chains.some((c) => c.name === name);
    saveChains(exists ? chains.map((c) => (c.name === name ? chain : c)) : [...chains, chain], exists ? `Updated “${name}”` : `Saved “${name}”`);
  };

  const loadChain = (name: string) => {
    const c = chains.find((x) => x.name === name);
    if (!c) return;
    onRulesChange(c.rules.map((r) => ({ ...newRule(1), ...r })));
    onUnmatchedChange(c.unmatchedFolder ?? null);
    setChainName(c.name);
    setExpanded(null);
    setNotice(null);
  };

  return (
    <div className="space-y-3" data-testid="rules-editor">
      {/* Saved chains */}
      <div className="flex flex-wrap items-center gap-1.5">
        <select
          aria-label="Load a saved rule chain"
          value=""
          onChange={(e) => loadChain(e.target.value)}
          disabled={chains.length === 0}
          className="flex-1 min-w-[8rem] px-2 py-1 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-200 disabled:opacity-50"
        >
          <option value="">{chains.length ? "Load saved rules…" : "No saved rules yet"}</option>
          {chains.map((c) => (
            <option key={c.name} value={c.name}>
              {c.name} ({c.rules.length})
            </option>
          ))}
        </select>
        <input
          aria-label="Name for these rules"
          value={chainName}
          onChange={(e) => setChainName(e.target.value)}
          placeholder="Name"
          className="w-28 px-2 py-1 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-100"
        />
        <button
          type="button"
          onClick={saveChain}
          disabled={!chainName.trim() || rules.length === 0}
          className="flex items-center gap-1 px-2 py-1 rounded text-xs bg-neutral-800 text-neutral-200 hover:bg-neutral-700 disabled:opacity-40"
        >
          <Save className="w-3 h-3" /> Save
        </button>
        {chains.some((c) => c.name === chainName.trim()) && (
          <button
            type="button"
            aria-label={`Delete saved rules ${chainName.trim()}`}
            onClick={() => saveChains(chains.filter((c) => c.name !== chainName.trim()), `Deleted “${chainName.trim()}”`)}
            className="p-1 rounded text-neutral-500 hover:text-red-400"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
      {notice && <p className="text-[12px] text-neutral-500">{notice}</p>}

      <p className="text-[12px] text-neutral-500">Each file goes to the folder of the first rule it matches, top to bottom.</p>

      <ol className="space-y-1.5">
        {rules.map((r, i) => {
          const open = expanded === i;
          const unusedTags = tags.filter((t) => !(r.tagIds || []).includes(t.id));
          return (
            <li
              key={i}
              className={`rounded-md border ${r.enabled ? "border-neutral-800 bg-neutral-950/60" : "border-neutral-800/60 bg-neutral-950/30 opacity-60"}`}
            >
              <div className="flex items-center gap-1.5 px-2 py-1.5">
                <input
                  type="checkbox"
                  checked={r.enabled}
                  onChange={(e) => update(i, { enabled: e.target.checked })}
                  aria-label={`Use ${r.name || `rule ${i + 1}`}`}
                  className="accent-emerald-500"
                />
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => setExpanded(open ? null : i)}
                  className="flex-1 min-w-0 flex items-center gap-1 text-left"
                >
                  <ChevronRight className={`w-3 h-3 text-neutral-500 shrink-0 transition-transform ${open ? "rotate-90" : ""}`} />
                  <span className="min-w-0">
                    <span className="block text-xs text-neutral-200 truncate">
                      {r.name || `Rule ${i + 1}`} <span className="text-neutral-500">→</span>{" "}
                      <span className="font-mono text-emerald-300/90">{r.folder.trim() || "(destination)"}</span>
                    </span>
                    {!open && <span className="block text-[12px] text-neutral-500 truncate">{describeRule(r, tags)}</span>}
                  </span>
                </button>
                <button type="button" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move rule ${i + 1} up`} className="p-0.5 rounded text-neutral-500 hover:text-neutral-200 disabled:opacity-30">
                  <ArrowUp className="w-3 h-3" />
                </button>
                <button type="button" onClick={() => move(i, 1)} disabled={i === rules.length - 1} aria-label={`Move rule ${i + 1} down`} className="p-0.5 rounded text-neutral-500 hover:text-neutral-200 disabled:opacity-30">
                  <ArrowDown className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onRulesChange(rules.filter((_, j) => j !== i));
                    setExpanded(null);
                  }}
                  aria-label={`Delete rule ${i + 1}`}
                  className="p-0.5 rounded text-neutral-500 hover:text-red-400"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>

              {open && (
                <div className="px-3 pb-3 pt-1 space-y-2.5 border-t border-neutral-800">
                  <label className="block text-[12px] text-neutral-400">
                    Name
                    <input value={r.name} onChange={(e) => update(i, { name: e.target.value })} className={`${inputCls} mt-1`} />
                  </label>

                  <div>
                    <label className="block text-[12px] text-neutral-400">
                      Folder
                      <input
                        value={r.folder}
                        onChange={(e) => update(i, { folder: e.target.value })}
                        placeholder="Photos/{year}/{month}"
                        className={`${inputCls} mt-1 font-mono`}
                      />
                    </label>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {PLACEHOLDERS.map((p) => (
                        <button
                          key={p}
                          type="button"
                          onClick={() => update(i, { folder: `${r.folder}{${p}}` })}
                          className="px-1.5 py-0.5 rounded bg-neutral-800 text-[11px] font-mono text-neutral-400 hover:text-emerald-300"
                        >
                          {`{${p}}`}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="pt-1 text-[12px] font-medium text-neutral-300">Matches files where (all that are set)</div>

                  <label className="block text-[12px] text-neutral-400">
                    Name matches (regular expression, any case)
                    <input
                      value={r.namePattern || ""}
                      onChange={(e) => update(i, { namePattern: e.target.value })}
                      placeholder="^IMG_\d+|screenshot"
                      className={`${inputCls} mt-1 font-mono`}
                    />
                  </label>

                  <label className="block text-[12px] text-neutral-400">
                    Extension is one of
                    <input
                      value={(r.extensions || []).join(", ")}
                      onChange={(e) =>
                        update(i, {
                          extensions: e.target.value
                            .split(/[,\s]+/)
                            .map((x) => x.trim())
                            .filter(Boolean),
                        })
                      }
                      placeholder="jpg, png, heic"
                      className={`${inputCls} mt-1 font-mono`}
                    />
                  </label>

                  <div className="text-[12px] text-neutral-400">
                    Kind is one of
                    <div className="mt-1 flex flex-wrap gap-1">
                      {KINDS.map((k) => {
                        const on = (r.kinds || []).includes(k);
                        return (
                          <button
                            key={k}
                            type="button"
                            aria-pressed={on}
                            onClick={() => update(i, { kinds: on ? (r.kinds || []).filter((x) => x !== k) : [...(r.kinds || []), k] })}
                            className={`px-1.5 py-0.5 rounded text-[12px] border ${on ? "border-emerald-700 bg-emerald-950/50 text-emerald-200" : "border-neutral-700 text-neutral-400 hover:border-neutral-600"}`}
                          >
                            {KIND_FOLDERS[k]}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <label className="block text-[12px] text-neutral-400">
                      At least (MB)
                      <input type="number" min={0} step="any" value={toMb(r.minSize)} onChange={(e) => update(i, { minSize: fromMb(e.target.value) })} className={`${inputCls} mt-1`} />
                    </label>
                    <label className="block text-[12px] text-neutral-400">
                      At most (MB)
                      <input type="number" min={0} step="any" value={toMb(r.maxSize)} onChange={(e) => update(i, { maxSize: fromMb(e.target.value) })} className={`${inputCls} mt-1`} />
                    </label>
                    <label className="block text-[12px] text-neutral-400">
                      Modified on or after
                      <input type="date" value={toDateInput(r.modifiedAfter)} onChange={(e) => update(i, { modifiedAfter: fromDateInput(e.target.value) })} className={`${inputCls} mt-1`} />
                    </label>
                    <label className="block text-[12px] text-neutral-400">
                      Modified before
                      <input type="date" value={toDateInput(r.modifiedBefore)} onChange={(e) => update(i, { modifiedBefore: fromDateInput(e.target.value) })} className={`${inputCls} mt-1`} />
                    </label>
                  </div>

                  <div className="text-[12px] text-neutral-400">
                    Has any of these tags
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      {(r.tagIds || []).map((id) => {
                        const t = tags.find((x) => x.id === id);
                        return (
                          <span key={id} className="flex items-center gap-1 pl-1.5 pr-0.5 py-0.5 rounded bg-neutral-800 text-[12px] text-neutral-200">
                            <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: t?.color || "#10b981" }} />
                            {t?.name || `#${id}`}
                            <button type="button" aria-label={`Remove tag ${t?.name || id}`} onClick={() => update(i, { tagIds: (r.tagIds || []).filter((x) => x !== id) })} className="p-0.5 text-neutral-500 hover:text-red-400">
                              <X className="w-2.5 h-2.5" />
                            </button>
                          </span>
                        );
                      })}
                      {unusedTags.length > 0 && (
                        <select
                          aria-label="Add a tag condition"
                          value=""
                          onChange={(e) => e.target.value && update(i, { tagIds: [...(r.tagIds || []), Number(e.target.value)] })}
                          className="px-1.5 py-0.5 rounded bg-neutral-800 border border-neutral-700 text-[12px] text-neutral-300"
                        >
                          <option value="">+ tag</option>
                          {unusedTags.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.category ? `${t.category} / ` : ""}
                              {t.name}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ol>

      <button type="button" onClick={add} className="flex items-center gap-1.5 text-xs text-emerald-400 hover:text-emerald-300">
        <Plus className="w-3.5 h-3.5" /> Add a rule
      </button>

      <div className="space-y-1.5 pt-1">
        <label className="flex items-start gap-2 text-xs text-neutral-300 cursor-pointer">
          <input
            type="checkbox"
            checked={unmatchedFolder !== null}
            onChange={(e) => onUnmatchedChange(e.target.checked ? "Other" : null)}
            className="mt-0.5 accent-emerald-500"
          />
          <span>
            Collect files no rule matches
            <span className="block text-[12px] text-neutral-500">Otherwise they stay where they are</span>
          </span>
        </label>
        {unmatchedFolder !== null && (
          <input
            aria-label="Folder for files no rule matches"
            value={unmatchedFolder}
            onChange={(e) => onUnmatchedChange(e.target.value)}
            className="ml-6 w-[calc(100%-1.5rem)] px-2 py-1 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-100 font-mono focus:outline-hidden focus:border-emerald-500"
          />
        )}
      </div>
    </div>
  );
};
