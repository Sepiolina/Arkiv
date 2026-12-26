import React, { useMemo, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { Tag } from "../types";

interface TagInputProps {
  tags: Tag[];
  /** Tags to leave out of suggestions (already on every target file). */
  exclude?: Set<number>;
  onPick: (tag: Tag) => void;
  /** Create a tag from typed text ("Category/Name" sets a category). */
  onCreate: (name: string, category: string | null) => Promise<Tag | void>;
  placeholder?: string;
  autoFocus?: boolean;
}

/**
 * Type-to-tag: suggestions as you type, Enter applies the highlighted tag,
 * or creates a new one when nothing matches exactly.
 */
export const TagInput: React.FC<TagInputProps> = ({
  tags,
  exclude,
  onPick,
  onCreate,
  placeholder = "Add a tag",
  autoFocus,
}) => {
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const q = text.trim().toLowerCase();
  // Typed "Category/Name": match on the name part.
  const slash = text.indexOf("/");
  const typedCategory = slash > 0 ? text.slice(0, slash).trim() : null;
  const typedName = slash > 0 ? text.slice(slash + 1).trim() : text.trim();

  const suggestions = useMemo(() => {
    const pool = tags.filter((t) => !exclude?.has(t.id));
    if (!q) return [...pool].sort((a, b) => (b.count ?? 0) - (a.count ?? 0)).slice(0, 8);
    const n = typedName.toLowerCase();
    const score = (t: Tag) => {
      const name = t.name.toLowerCase();
      if (name === n) return 0;
      if (name.startsWith(n)) return 1;
      if (name.includes(n)) return 2;
      if ((t.category || "").toLowerCase().includes(q)) return 3;
      return 9;
    };
    return pool
      .map((t) => [t, score(t)] as const)
      .filter(([, s]) => s < 9)
      .sort((a, b) => a[1] - b[1] || (b[0].count ?? 0) - (a[0].count ?? 0))
      .slice(0, 8)
      .map(([t]) => t);
  }, [tags, exclude, q, typedName]);

  const exact = tags.find(
    (t) =>
      t.name.toLowerCase() === typedName.toLowerCase() &&
      (typedCategory === null || (t.category || "").toLowerCase() === typedCategory.toLowerCase())
  );
  const canCreate = !!typedName && !exact;
  // Rows: suggestions, then an optional "Create" row.
  const rowCount = suggestions.length + (canCreate ? 1 : 0);

  const reset = () => {
    setText("");
    setActive(0);
  };

  const choose = async (idx: number) => {
    if (idx < suggestions.length) {
      onPick(suggestions[idx]);
      reset();
      return;
    }
    if (!canCreate || busy) return;
    setBusy(true);
    try {
      const created = await onCreate(typedName, typedCategory);
      if (created) onPick(created);
      reset();
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setActive((a) => (rowCount ? (a + 1) % rowCount : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => (rowCount ? (a - 1 + rowCount) % rowCount : 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (!q) return;
      // An exact name match wins over the highlighted row.
      if (exact && !exclude?.has(exact.id)) {
        onPick(exact);
        reset();
      } else if (rowCount) choose(Math.min(active, rowCount - 1));
    } else if (e.key === "Escape") {
      if (text) {
        e.stopPropagation();
        reset();
      } else {
        inputRef.current?.blur();
      }
    }
  };

  return (
    <div className="relative">
      <input
        ref={inputRef}
        type="text"
        value={text}
        autoFocus={autoFocus}
        onChange={(e) => {
          setText(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        aria-label={placeholder}
        role="combobox"
        aria-expanded={open && rowCount > 0}
        aria-autocomplete="list"
        className="w-full px-2.5 py-1.5 text-xs bg-neutral-950 border border-neutral-700 rounded-md text-neutral-100 placeholder:text-neutral-500 focus:outline-hidden focus:border-emerald-500"
      />
      {open && rowCount > 0 && (
        <ul
          role="listbox"
          className="mt-1 max-h-64 overflow-y-auto rounded-md border border-neutral-700 bg-neutral-900 py-1"
        >
          {suggestions.map((t, i) => (
            <li
              key={t.id}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(i);
              }}
              onMouseEnter={() => setActive(i)}
              className={`flex items-center gap-2 px-2.5 py-1.5 text-xs cursor-pointer ${
                i === active ? "bg-neutral-800 text-neutral-100" : "text-neutral-300"
              }`}
            >
              <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: t.color || "#10b981" }} />
              <span className="flex-1 min-w-0 truncate">
                {t.category && <span className="text-neutral-500">{t.category} / </span>}
                {t.name}
              </span>
              <span className="text-[12px] text-neutral-500 tabular-nums">{t.count ?? 0}</span>
            </li>
          ))}
          {canCreate && (
            <li
              role="option"
              aria-selected={active === suggestions.length}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(suggestions.length);
              }}
              onMouseEnter={() => setActive(suggestions.length)}
              className={`flex items-center gap-2 px-2.5 py-1.5 text-xs cursor-pointer border-t border-neutral-800 ${
                active === suggestions.length ? "bg-neutral-800 text-neutral-100" : "text-neutral-300"
              }`}
            >
              <Plus className="w-3 h-3 text-emerald-400 shrink-0" />
              <span className="truncate">
                Create {typedCategory && <span className="text-neutral-500">{typedCategory} / </span>}
                <span className="font-medium">"{typedName}"</span>
              </span>
            </li>
          )}
        </ul>
      )}
    </div>
  );
};
