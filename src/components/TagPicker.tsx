import React, { useMemo, useState, useRef, useEffect } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  Hash,
  LayoutGrid,
  List,
  Plus,
  Search,
  Settings2,
  Tag as TagIcon,
  X,
} from "lucide-react";
import { Tag } from "../types";

export interface TagPickerProps {
  tags: Tag[];
  selectedTagIds?: number[];
  onSelectTag?: (tag: Tag) => void;
  onApplyMultiTags?: (tags: Tag[]) => void;
  onCreateTag?: (name: string, category: string | null, color: string | null) => Promise<Tag | void>;
  onOpenManager?: () => void;
  multiSelect?: boolean;
  allowEmptyApply?: boolean;
  onClose?: () => void;
  title?: string;
}

const COLOR_PRESETS = [
  "#3b82f6", // blue
  "#10b981", // emerald
  "#8b5cf6", // purple
  "#f59e0b", // amber
  "#ec4899", // pink
  "#06b6d4", // cyan
  "#f97316", // orange
  "#64748b", // slate
  "#ef4444", // red
  "#14b8a6", // teal
];

export const TagPicker: React.FC<TagPickerProps> = ({
  tags,
  selectedTagIds = [],
  onSelectTag,
  onApplyMultiTags,
  onCreateTag,
  onOpenManager,
  multiSelect = false,
  allowEmptyApply = false,
  onClose,
  title = "Select Tag",
}) => {
  const [searchQuery, setSearchQuery] = useState("");
  const [activeCategory, setActiveCategory] = useState<string>("ALL"); // "ALL" | "" (General) | specific category
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set(selectedTagIds));
  const [collapsedCategories, setCollapsedCategories] = useState<Set<string>>(new Set());
  const [displayMode, setDisplayMode] = useState<"cloud" | "list">("cloud");

  // Inline creation state
  const [isCreating, setIsCreating] = useState(false);
  const [newTagName, setNewTagName] = useState("");
  const [newTagCategory, setNewTagCategory] = useState("");
  const [newTagColor, setNewTagColor] = useState(COLOR_PRESETS[0]);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    searchInputRef.current?.focus();
  }, []);

  // Compute categories and counts
  const { categories, categoryCounts, groupedTags } = useMemo(() => {
    const cats = new Set<string>();
    const counts: Record<string, number> = { ALL: tags.length, "": 0 };
    const grouped: Record<string, Tag[]> = {};

    tags.forEach((tag) => {
      const cat = (tag.category || "").trim();
      cats.add(cat);
      counts[cat] = (counts[cat] || 0) + 1;
      if (!grouped[cat]) grouped[cat] = [];
      grouped[cat].push(tag);
    });

    // Sort tags alphabetically within each category
    Object.keys(grouped).forEach((k) => {
      grouped[k].sort((a, b) => a.name.localeCompare(b.name));
    });

    // List of distinct non-empty categories sorted alphabetically
    const namedCats = Array.from(cats)
      .filter((c) => c.length > 0)
      .sort((a, b) => a.localeCompare(b));

    // Order: ALL, General (""), then named categories
    const orderedCategories = ["ALL", "", ...namedCats];

    return {
      categories: orderedCategories,
      categoryCounts: counts,
      groupedTags: grouped,
    };
  }, [tags]);

  // Filtered tags based on search query and activeCategory
  const filteredGroupedTags = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    const result: Record<string, Tag[]> = {};

    const targetCategories =
      activeCategory === "ALL"
        ? Object.keys(groupedTags)
        : [activeCategory];

    targetCategories.forEach((cat) => {
      const list = groupedTags[cat] || [];
      const matched = list.filter((tag) => {
        if (!q) return true;
        const nameMatch = tag.name.toLowerCase().includes(q);
        const catMatch = (tag.category || "General").toLowerCase().includes(q);
        return nameMatch || catMatch;
      });

      if (matched.length > 0) {
        result[cat] = matched;
      }
    });

    return result;
  }, [groupedTags, activeCategory, searchQuery]);

  const totalFilteredCount = useMemo(() => {
    return Object.values(filteredGroupedTags).reduce((acc, list) => acc + list.length, 0);
  }, [filteredGroupedTags]);

  const toggleSelect = (tag: Tag) => {
    if (!multiSelect) {
      onSelectTag?.(tag);
      onClose?.();
      return;
    }

    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(tag.id)) {
        next.delete(tag.id);
      } else {
        next.add(tag.id);
      }
      return next;
    });
  };

  const toggleCategoryCollapse = (cat: string) => {
    setCollapsedCategories((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat);
      else next.add(cat);
      return next;
    });
  };

  const handleApply = () => {
    const selected = tags.filter((t) => selectedIds.has(t.id));
    onApplyMultiTags?.(selected);
    onClose?.();
  };

  const handleStartCreate = (suggestedName?: string) => {
    const name = (suggestedName || searchQuery).trim();
    setNewTagName(name);
    setNewTagCategory(activeCategory === "ALL" ? "" : activeCategory);
    setNewTagColor(COLOR_PRESETS[Math.floor(Math.random() * COLOR_PRESETS.length)]);
    setIsCreating(true);
  };

  const handleConfirmCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTagName.trim() || isSubmitting) return;

    try {
      setIsSubmitting(true);
      const cat = newTagCategory.trim() || null;
      const created = await onCreateTag?.(newTagName.trim(), cat, newTagColor);
      setIsCreating(false);
      setNewTagName("");
      setSearchQuery("");

      if (created && typeof created === "object" && "id" in created) {
        if (!multiSelect) {
          onSelectTag?.(created);
          onClose?.();
        } else {
          setSelectedIds((prev) => new Set(prev).add(created.id));
        }
      }
    } catch (err) {
      console.error("Failed to create tag:", err);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      id="tag-picker-container"
      className="w-80 md:w-96 bg-neutral-900 border border-neutral-700/90 rounded-xl shadow-2xl flex flex-col overflow-hidden text-neutral-200 z-50 animate-in fade-in zoom-in-95 duration-100 select-none"
    >
      {/* Header */}
      <div className="px-3.5 py-2.5 border-b border-neutral-800 flex items-center justify-between bg-neutral-900/90">
        <div className="flex items-center gap-2 min-w-0">
          <TagIcon className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span
            className="text-xs font-semibold text-neutral-100 truncate max-w-[120px] sm:max-w-[160px]"
            title={title}
          >
            {title}
          </span>
          <span className="text-[10px] text-neutral-400 font-mono bg-neutral-800 px-1.5 py-0.5 rounded shrink-0">
            {tags.length}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {/* Cloud / List layout toggle */}
          <div className="flex items-center bg-neutral-800 rounded p-0.5 border border-neutral-700/80">
            <button
              type="button"
              id="tag-picker-toggle-cloud"
              onClick={() => setDisplayMode("cloud")}
              className={`p-1 rounded text-xs transition-colors cursor-pointer ${
                displayMode === "cloud"
                  ? "bg-neutral-700 text-emerald-300 shadow-xs"
                  : "text-neutral-400 hover:text-neutral-200"
              }`}
              title="Tag Cloud view"
            >
              <LayoutGrid className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              id="tag-picker-toggle-list"
              onClick={() => setDisplayMode("list")}
              className={`p-1 rounded text-xs transition-colors cursor-pointer ${
                displayMode === "list"
                  ? "bg-neutral-700 text-emerald-300 shadow-xs"
                  : "text-neutral-400 hover:text-neutral-200"
              }`}
              title="List view"
            >
              <List className="w-3.5 h-3.5" />
            </button>
          </div>

          {onOpenManager && (
            <button
              type="button"
              id="tag-picker-btn-manage"
              onClick={() => {
                onClose?.();
                onOpenManager();
              }}
              title="Manage Categories and Tags"
              className="p-1 rounded text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800 transition-colors"
            >
              <Settings2 className="w-3.5 h-3.5" />
            </button>
          )}
          {onClose && (
            <button
              type="button"
              id="tag-picker-btn-close"
              onClick={onClose}
              className="p-1 rounded text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800 transition-colors"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Search Input Bar */}
      <div className="p-2.5 border-b border-neutral-800/80 bg-neutral-950/40">
        <div className="relative flex items-center">
          <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-2.5 pointer-events-none" />
          <input
            ref={searchInputRef}
            type="text"
            id="tag-picker-search-input"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search tags or categories (e.g. Monet, Work)..."
            className="w-full pl-8 pr-7 py-1.5 rounded-lg bg-neutral-800/90 border border-neutral-700/80 text-xs text-neutral-100 placeholder-neutral-500 focus:outline-hidden focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500/20"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              className="absolute right-2 text-neutral-400 hover:text-neutral-200"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* Category Pills (Horizontal scrolling for large count of categories) */}
      <div className="px-2.5 py-1.5 border-b border-neutral-800 flex items-center gap-1.5 overflow-x-auto scrollbar-none [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden bg-neutral-900/50 text-[11px]">
        {categories.map((cat) => {
          const isActive = activeCategory === cat;
          const label = cat === "ALL" ? "All Tags" : cat === "" ? "General" : cat;
          const count = categoryCounts[cat] || 0;

          return (
            <button
              key={cat}
              type="button"
              id={`tag-cat-pill-${cat || "general"}`}
              onClick={() => setActiveCategory(cat)}
              className={`flex items-center gap-1 px-2 py-0.5 rounded-md font-medium whitespace-nowrap transition-colors shrink-0 cursor-pointer ${
                isActive
                  ? "bg-emerald-950/90 text-emerald-300 border border-emerald-700/80"
                  : "bg-neutral-800/60 text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800 border border-transparent"
              }`}
            >
              <span>{label}</span>
              <span
                className={`text-[9px] px-1 py-0.2 rounded font-mono ${
                  isActive ? "bg-emerald-900/60 text-emerald-200" : "bg-neutral-800 text-neutral-400"
                }`}
              >
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Tag List / Cloud View (Grouped by category, virtual-friendly/height-constrained) */}
      <div className="max-h-72 min-h-36 overflow-y-auto divide-y divide-neutral-800/40 p-2 space-y-2 [scrollbar-width:thin] [scrollbar-color:#52525b_#18181b] [&::-webkit-scrollbar]:w-2 [&::-webkit-scrollbar-track]:bg-neutral-950/60 [&::-webkit-scrollbar-track]:rounded-full [&::-webkit-scrollbar-thumb]:bg-neutral-600/80 [&::-webkit-scrollbar-thumb]:rounded-full hover:[&::-webkit-scrollbar-thumb]:bg-neutral-500">
        {/* Active Multi-Tag Cloud (Shown when tags are selected) */}
        {multiSelect && selectedIds.size > 0 && (
          <div className="pb-2 border-b border-neutral-800/80">
            <div className="flex items-center justify-between text-[10px] uppercase font-semibold tracking-wider text-emerald-400 mb-1.5 px-0.5">
              <span>Active Tag Cloud ({selectedIds.size})</span>
              <button
                type="button"
                id="btn-clear-cloud-tags"
                onClick={() => setSelectedIds(new Set())}
                className="text-neutral-400 hover:text-neutral-200 capitalize font-normal text-[11px] cursor-pointer"
              >
                Clear all
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {tags
                .filter((t) => selectedIds.has(t.id))
                .map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => toggleSelect(t)}
                    className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] bg-emerald-950/90 border border-emerald-700 text-emerald-200 hover:bg-emerald-900 transition-colors group cursor-pointer"
                    title="Click to remove from selected"
                  >
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ backgroundColor: t.color || "#10b981" }}
                    />
                    <span className="font-medium">{t.name}</span>
                    <X className="w-2.5 h-2.5 text-emerald-400 group-hover:text-emerald-100" />
                  </button>
                ))}
            </div>
          </div>
        )}

        {totalFilteredCount === 0 ? (
          <div className="py-6 text-center text-neutral-400 space-y-2">
            <TagIcon className="w-6 h-6 mx-auto text-neutral-600" />
            <div className="text-xs">No tags matching &ldquo;{searchQuery}&rdquo;</div>
            {onCreateTag && (
              <button
                type="button"
                id="btn-quick-create-tag-fallback"
                onClick={() => handleStartCreate(searchQuery)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-950 text-emerald-300 border border-emerald-800 hover:bg-emerald-900 text-xs font-medium cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                <span>Create tag &ldquo;{searchQuery}&rdquo;</span>
              </button>
            )}
          </div>
        ) : (
          Object.entries(filteredGroupedTags).map(([cat, tagList]) => {
            const isCollapsed = collapsedCategories.has(cat);
            const categoryTitle = cat === "" ? "General" : cat;

            return (
              <div key={cat} className="pt-1.5 first:pt-0">
                {/* Category Header (when in ALL view or multiple categories) */}
                {activeCategory === "ALL" && (
                  <button
                    type="button"
                    onClick={() => toggleCategoryCollapse(cat)}
                    className="w-full flex items-center justify-between px-2 py-1 text-[11px] font-semibold tracking-wider uppercase text-neutral-400 hover:text-neutral-300 rounded hover:bg-neutral-800/50 cursor-pointer"
                  >
                    <div className="flex items-center gap-1.5">
                      {isCollapsed ? (
                        <ChevronRight className="w-3 h-3 text-neutral-400" />
                      ) : (
                        <ChevronDown className="w-3 h-3 text-neutral-400" />
                      )}
                      <span className="text-neutral-300">{categoryTitle}</span>
                    </div>
                    <span className="text-[10px] font-mono text-neutral-400 bg-neutral-800 px-1.5 py-0.2 rounded">
                      {tagList.length}
                    </span>
                  </button>
                )}

                {/* Tags in Category: Multi-Tag Cloud vs List Layout */}
                {!isCollapsed && (
                  displayMode === "cloud" ? (
                    /* Multi-Tag Cloud Layout */
                    <div className="flex flex-wrap gap-1.5 pt-1.5 pb-1 px-1">
                      {tagList.map((tag) => {
                        const isSelected = selectedIds.has(tag.id);
                        return (
                          <button
                            key={tag.id}
                            type="button"
                            id={`tag-cloud-item-${tag.id}`}
                            onClick={() => toggleSelect(tag)}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium transition-all cursor-pointer border ${
                              isSelected
                                ? "bg-emerald-950/90 border-emerald-500 text-emerald-200 ring-1 ring-emerald-500/40 shadow-xs"
                                : "bg-neutral-800/80 hover:bg-neutral-750 border-neutral-700/80 text-neutral-300 hover:text-neutral-100 hover:border-neutral-600"
                            }`}
                          >
                            <span
                              className="w-2 h-2 rounded-full shrink-0 shadow-xs"
                              style={{ backgroundColor: tag.color || "#10b981" }}
                            />
                            <span>{tag.name}</span>
                            {tag.count !== undefined && (
                              <span
                                className={`text-[10px] font-mono px-1 py-0.2 rounded-full ${
                                  isSelected
                                    ? "bg-emerald-900/80 text-emerald-300"
                                    : "bg-neutral-900/80 text-neutral-400"
                                }`}
                              >
                                {tag.count}
                              </span>
                            )}
                            {isSelected && <Check className="w-3 h-3 text-emerald-400 shrink-0" />}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    /* List Layout */
                    <div className="grid grid-cols-1 gap-0.5 mt-0.5">
                      {tagList.map((tag) => {
                        const isSelected = selectedIds.has(tag.id);
                        return (
                          <button
                            key={tag.id}
                            type="button"
                            id={`tag-item-${tag.id}`}
                            onClick={() => toggleSelect(tag)}
                            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs transition-colors cursor-pointer group ${
                              isSelected
                                ? "bg-emerald-950/60 text-emerald-200 border border-emerald-800/80"
                                : "hover:bg-neutral-800/80 text-neutral-200"
                            }`}
                          >
                            <div className="flex items-center gap-2 min-w-0 truncate">
                              <span
                                className="w-2.5 h-2.5 rounded-full shrink-0 shadow-xs"
                                style={{ backgroundColor: tag.color || "#10b981" }}
                              />
                              <span className="font-medium truncate">{tag.name}</span>
                              {activeCategory === "ALL" && tag.category && (
                                <span className="text-[10px] text-neutral-400 font-normal truncate">
                                  • {tag.category}
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              {tag.count !== undefined && (
                                <span className="text-[10px] font-mono text-neutral-400 group-hover:text-neutral-400">
                                  {tag.count} {tag.count === 1 ? "file" : "files"}
                                </span>
                              )}
                              {isSelected && <Check className="w-3.5 h-3.5 text-emerald-400" />}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Inline Tag Creator Form */}
      {isCreating ? (
        <form
          onSubmit={handleConfirmCreate}
          className="p-3 border-t border-neutral-800 bg-neutral-950/90 space-y-2.5"
        >
          <div className="flex items-center justify-between text-xs font-semibold text-neutral-200">
            <span>New Tag</span>
            <button
              type="button"
              onClick={() => setIsCreating(false)}
              className="text-neutral-400 hover:text-neutral-200"
            >
              <X className="w-3 h-3" />
            </button>
          </div>

          <div className="space-y-2">
            <div>
              <label className="text-[10px] text-neutral-400 uppercase tracking-wider block mb-1">
                Name
              </label>
              <input
                type="text"
                autoFocus
                value={newTagName}
                onChange={(e) => setNewTagName(e.target.value)}
                placeholder="e.g. Claude Monet"
                className="w-full px-2.5 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-100 focus:outline-hidden focus:border-emerald-500"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[10px] text-neutral-400 uppercase tracking-wider block mb-1">
                  Category
                </label>
                <input
                  type="text"
                  list="category-suggestions"
                  value={newTagCategory}
                  onChange={(e) => setNewTagCategory(e.target.value)}
                  placeholder="e.g. Artists"
                  className="w-full px-2.5 py-1.5 rounded bg-neutral-800 border border-neutral-700 text-xs text-neutral-100 focus:outline-hidden focus:border-emerald-500"
                />
                <datalist id="category-suggestions">
                  <option value="">General</option>
                  {categories
                    .filter((c) => c !== "ALL" && c !== "")
                    .map((c) => (
                      <option key={c} value={c} />
                    ))}
                </datalist>
              </div>

              <div>
                <label className="text-[10px] text-neutral-400 uppercase tracking-wider block mb-1">
                  Color
                </label>
                <div className="flex items-center gap-1 pt-1">
                  {COLOR_PRESETS.slice(0, 5).map((color) => (
                    <button
                      key={color}
                      type="button"
                      onClick={() => setNewTagColor(color)}
                      style={{ backgroundColor: color }}
                      className={`w-5 h-5 rounded-full cursor-pointer transition-transform ${
                        newTagColor === color ? "scale-120 ring-2 ring-white" : "opacity-70 hover:opacity-100"
                      }`}
                    />
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setIsCreating(false)}
              className="px-2.5 py-1 rounded text-xs text-neutral-400 hover:text-neutral-200"
            >
              Cancel
            </button>
            <button
              type="submit"
              id="btn-submit-create-tag"
              disabled={!newTagName.trim() || isSubmitting}
              className="px-3 py-1 rounded text-xs bg-emerald-600 hover:bg-emerald-500 text-white font-medium disabled:opacity-50 cursor-pointer"
            >
              {isSubmitting ? "Creating..." : "Save Tag"}
            </button>
          </div>
        </form>
      ) : (
        /* Footer Toolbar */
        <div className="p-2 border-t border-neutral-800 bg-neutral-900/90 flex items-center justify-between text-xs">
          {onCreateTag && (
            <button
              type="button"
              id="btn-open-inline-create"
              onClick={() => handleStartCreate()}
              className="flex items-center gap-1.5 px-2 py-1 rounded text-neutral-400 hover:text-emerald-400 hover:bg-neutral-800 transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Tag</span>
            </button>
          )}

          {multiSelect && (
            <div className="flex items-center gap-2 ml-auto">
              {allowEmptyApply && selectedIds.size > 0 && (
                <button
                  type="button"
                  id="btn-clear-tags-picker"
                  onClick={() => {
                    setSelectedIds(new Set());
                    onApplyMultiTags?.([]);
                    onClose?.();
                  }}
                  className="px-2 py-1 rounded text-neutral-400 hover:text-neutral-200 text-xs cursor-pointer"
                >
                  Clear All
                </button>
              )}
              <span className="text-[11px] text-neutral-400">
                {selectedIds.size} selected
              </span>
              <button
                type="button"
                id="btn-apply-tags"
                onClick={handleApply}
                disabled={!allowEmptyApply && selectedIds.size === 0}
                className="px-3 py-1 rounded bg-emerald-600 hover:bg-emerald-500 disabled:bg-neutral-800 text-white disabled:text-neutral-500 font-medium cursor-pointer"
              >
                {allowEmptyApply && selectedIds.size === 0 ? "Clear Filter" : "Apply"}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
