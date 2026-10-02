import React, { useMemo, useState } from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Edit2,
  FolderOpen,
  FolderPlus,
  Layers,
  Lock,
  Palette,
  Plus,
  Search,
  Tag as TagIcon,
  Trash2,
  X,
} from "lucide-react";
import { Tag } from "../types";

export interface TagManagerModalProps {
  tags: Tag[];
  isOpen: boolean;
  onClose: () => void;
  onCreateTag: (name: string, category: string | null, color: string | null) => Promise<Tag | void>;
  onUpdateTag: (id: number, name: string, category: string | null, color: string | null) => Promise<Tag | void>;
  onDeleteTag: (id: number) => Promise<void>;
  onRefresh: () => void;
}

const COLOR_PALETTE = [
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
  "#84cc16", // lime
  "#a855f7", // violet
];

export const TagManagerModal: React.FC<TagManagerModalProps> = ({
  tags,
  isOpen,
  onClose,
  onCreateTag,
  onUpdateTag,
  onDeleteTag,
  onRefresh,
}) => {
  const [selectedCategory, setSelectedCategory] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [sortBy, setSortBy] = useState<"name" | "count" | "category">("name");

  // User-created categories persisted in localStorage
  const [customCategories, setCustomCategories] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem("arkiv_tag_categories");
      return saved ? JSON.parse(saved) : ["Artists", "Projects", "Clients", "Locations"];
    } catch {
      return ["Artists", "Projects", "Clients", "Locations"];
    }
  });

  const [categoryNotice, setCategoryNotice] = useState<{ text: string; type: "error" | "info" } | null>(null);

  // Creation form state
  const [newTagName, setNewTagName] = useState("");
  const [newTagCategory, setNewTagCategory] = useState("");
  const [newTagColor, setNewTagColor] = useState(COLOR_PALETTE[0]);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // New Category creator state
  const [isAddingCategory, setIsAddingCategory] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState("");

  // Editing state
  const [editingTagId, setEditingTagId] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const [editCategory, setEditCategory] = useState("");
  const [editColor, setEditColor] = useState("");

  // Multi-select for bulk category move
  const [bulkSelectedIds, setBulkSelectedIds] = useState<Set<number>>(new Set());
  const [bulkTargetCategory, setBulkTargetCategory] = useState("");

  // Extract categories and tag statistics
  const { categories, categoryCounts } = useMemo(() => {
    const cats = new Set<string>();
    const counts: Record<string, number> = { ALL: tags.length, "": 0 };

    tags.forEach((t) => {
      const c = (t.category || "").trim();
      cats.add(c);
      counts[c] = (counts[c] || 0) + 1;
    });

    customCategories.forEach((c) => {
      const trimmed = c.trim();
      if (trimmed) {
        cats.add(trimmed);
        if (counts[trimmed] === undefined) {
          counts[trimmed] = 0;
        }
      }
    });

    const named = Array.from(cats)
      .filter((c) => c.length > 0)
      .sort((a, b) => a.localeCompare(b));

    return {
      categories: ["ALL", "", ...named],
      categoryCounts: counts,
    };
  }, [tags, customCategories]);

  // Filtered and sorted tags
  const filteredTags = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();

    return tags
      .filter((t) => {
        // Category filter
        if (selectedCategory !== "ALL") {
          const cat = (t.category || "").trim();
          if (cat !== selectedCategory) return false;
        }

        // Search query
        if (q) {
          const nameMatch = t.name.toLowerCase().includes(q);
          const catMatch = (t.category || "General").toLowerCase().includes(q);
          if (!nameMatch && !catMatch) return false;
        }

        return true;
      })
      .sort((a, b) => {
        if (sortBy === "count") {
          return (b.count || 0) - (a.count || 0);
        }
        if (sortBy === "category") {
          const catA = a.category || "";
          const catB = b.category || "";
          const cmp = catA.localeCompare(catB);
          if (cmp !== 0) return cmp;
          return a.name.localeCompare(b.name);
        }
        return a.name.localeCompare(b.name);
      });
  }, [tags, selectedCategory, searchQuery, sortBy]);

  if (!isOpen) return null;

  const handleCreateNewTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTagName.trim() || isSubmitting) return;

    try {
      setIsSubmitting(true);
      const cat = newTagCategory.trim() || null;
      await onCreateTag(newTagName.trim(), cat, newTagColor);
      setNewTagName("");
      onRefresh();
    } catch (err) {
      console.error("Failed to create tag:", err);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCreateCategory = (e: React.FormEvent) => {
    e.preventDefault();
    const cat = newCategoryName.trim();
    if (!cat) return;

    if (!customCategories.includes(cat)) {
      const next = [...customCategories, cat];
      setCustomCategories(next);
      try {
        localStorage.setItem("arkiv_tag_categories", JSON.stringify(next));
      } catch (err) {
        console.warn("Failed to persist category:", err);
      }
    }

    setSelectedCategory(cat);
    setNewTagCategory(cat);
    setIsAddingCategory(false);
    setNewCategoryName("");
    setCategoryNotice(null);
  };

  const handleDeleteCategory = (catToDelete: string) => {
    if (!catToDelete || catToDelete === "ALL") return;

    const count = categoryCounts[catToDelete] || 0;
    // Strict requirement: "แต่ต้องลบ tag ข้างในให้หมดก่อน"
    if (count > 0) {
      setCategoryNotice({
        text: `ไม่สามารถลบหมวดหมู่ "${catToDelete}" ได้ เนื่องจากยังมีแท็กอยู่ ${count} รายการ — กรุณาลบหรือย้ายแท็กข้างในออกให้หมดก่อน`,
        type: "error",
      });
      return;
    }

    // Category has 0 tags inside, safe to delete
    const next = customCategories.filter((c) => c !== catToDelete);
    setCustomCategories(next);
    try {
      localStorage.setItem("arkiv_tag_categories", JSON.stringify(next));
    } catch (err) {
      console.warn("Failed to persist categories:", err);
    }

    if (selectedCategory === catToDelete) {
      setSelectedCategory("ALL");
    }
    setCategoryNotice({
      text: `ลบหมวดหมู่ "${catToDelete}" เรียบร้อยแล้ว`,
      type: "info",
    });
    setTimeout(() => {
      setCategoryNotice((curr) => (curr?.text.includes(catToDelete) ? null : curr));
    }, 4000);
  };

  const startEditTag = (tag: Tag) => {
    setEditingTagId(tag.id);
    setEditName(tag.name);
    setEditCategory(tag.category || "");
    setEditColor(tag.color || COLOR_PALETTE[0]);
  };

  const cancelEditTag = () => {
    setEditingTagId(null);
  };

  const saveEditTag = async (id: number) => {
    if (!editName.trim()) return;
    try {
      await onUpdateTag(id, editName.trim(), editCategory.trim() || null, editColor);
      setEditingTagId(null);
      onRefresh();
    } catch (err) {
      console.error("Failed to update tag:", err);
    }
  };

  const handleDelete = async (id: number) => {
    try {
      await onDeleteTag(id);
      if (editingTagId === id) setEditingTagId(null);
      onRefresh();
    } catch (err) {
      console.error("Failed to delete tag:", err);
    }
  };

  const handleBulkMove = async () => {
    if (bulkSelectedIds.size === 0) return;
    try {
      const targetCat = bulkTargetCategory.trim() || null;
      for (const id of Array.from(bulkSelectedIds)) {
        const t = tags.find((item) => item.id === id);
        if (t) {
          await onUpdateTag(t.id, t.name, targetCat, t.color);
        }
      }
      setBulkSelectedIds(new Set());
      onRefresh();
    } catch (err) {
      console.error("Failed to bulk move tags:", err);
    }
  };

  const toggleBulkSelect = (id: number) => {
    setBulkSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs select-none">
      <div
        id="tag-manager-modal"
        className="w-full max-w-4xl max-h-[90vh] bg-neutral-900 border border-neutral-800 rounded-2xl shadow-2xl flex flex-col overflow-hidden text-neutral-200 animate-in fade-in zoom-in-95 duration-150"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-neutral-800 flex items-center justify-between bg-neutral-900/90 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-emerald-950 border border-emerald-800/80 flex items-center justify-center text-emerald-400 shadow-inner">
              <TagIcon className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold text-neutral-100">
                  Tag &amp; Category Manager
                </h2>
                <span className="text-xs font-mono text-neutral-400 bg-neutral-800 px-2 py-0.5 rounded-full">
                  {tags.length} tags across {categories.length - 1} categories
                </span>
              </div>
              <p className="text-xs text-neutral-400">
                Organize thousands of tags into high-level categories (e.g. Artists, Work, Projects)
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              id="btn-close-tag-manager"
              onClick={onClose}
              className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Content Body: Two Columns */}
        <div className="flex-1 flex min-h-0 divide-x divide-neutral-800">
          {/* Left Column: Category Sidebar */}
          <div className="w-64 bg-neutral-950/40 p-4 flex flex-col gap-3 shrink-0">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
                Categories
              </span>
              <button
                type="button"
                id="btn-add-category"
                onClick={() => setIsAddingCategory(true)}
                className="text-xs text-emerald-400 hover:text-emerald-300 flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                <span>New</span>
              </button>
            </div>

            {/* Add Category Form */}
            {isAddingCategory && (
              <form onSubmit={handleCreateCategory} className="space-y-2 p-2.5 rounded-lg bg-neutral-900 border border-neutral-800">
                <input
                  type="text"
                  autoFocus
                  value={newCategoryName}
                  onChange={(e) => setNewCategoryName(e.target.value)}
                  placeholder="Category name (e.g. Artists)..."
                  className="w-full px-2.5 py-1 text-xs rounded bg-neutral-800 border border-neutral-700 text-neutral-100 focus:outline-hidden focus:border-emerald-500"
                />
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setIsAddingCategory(false)}
                    className="px-2 py-0.5 text-[11px] text-neutral-400 hover:text-neutral-200"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-2.5 py-0.5 text-[11px] bg-emerald-600 hover:bg-emerald-500 text-white rounded font-medium cursor-pointer"
                  >
                    Add
                  </button>
                </div>
              </form>
            )}

            {/* Categories List */}
            <div className="flex-1 overflow-y-auto space-y-1 pr-1 font-sans">
              {categories.map((cat) => {
                const isSelected = selectedCategory === cat;
                const label = cat === "ALL" ? "All Tags" : cat === "" ? "General (Uncategorized)" : cat;
                const count = categoryCounts[cat] || 0;
                const canDeleteCategory = cat !== "ALL" && cat !== "";
                const isDeletable = canDeleteCategory && count === 0;

                return (
                  <div
                    key={cat}
                    className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                      isSelected
                        ? "bg-emerald-950/80 text-emerald-300 border border-emerald-800"
                        : "hover:bg-neutral-850 text-neutral-300"
                    }`}
                  >
                    <button
                      type="button"
                      id={`btn-select-cat-${cat || "general"}`}
                      onClick={() => {
                        setSelectedCategory(cat);
                        if (cat !== "ALL") setNewTagCategory(cat);
                      }}
                      className="flex-1 flex items-center gap-2 truncate text-left cursor-pointer mr-1"
                    >
                      <FolderOpen
                        className={`w-3.5 h-3.5 shrink-0 ${
                          isSelected ? "text-emerald-400" : "text-neutral-400"
                        }`}
                      />
                      <span className="truncate">{label}</span>
                    </button>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className={`text-[10px] font-mono px-1.5 py-0.5 rounded-full ${
                          isSelected
                            ? "bg-emerald-900/80 text-emerald-200"
                            : "bg-neutral-800 text-neutral-400"
                        }`}
                      >
                        {count}
                      </span>

                      {canDeleteCategory && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteCategory(cat);
                          }}
                          title={
                            isDeletable
                              ? `ลบหมวดหมู่ "${cat}"`
                              : `ไม่สามารถลบได้: มี ${count} แท็ก (ต้องลบแท็กข้างในออกให้หมดก่อน)`
                          }
                          className={`p-1 rounded transition-colors ${
                            isDeletable
                              ? "text-neutral-400 hover:text-red-400 hover:bg-neutral-800 cursor-pointer"
                              : "text-neutral-600 hover:text-amber-400 hover:bg-neutral-800 cursor-help"
                          }`}
                        >
                          {isDeletable ? (
                            <Trash2 className="w-3 h-3" />
                          ) : (
                            <Lock className="w-3 h-3" />
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right Column: Tags Directory & Management */}
          <div className="flex-1 flex flex-col min-h-0 p-5 space-y-4 bg-neutral-900/30">
            {/* Notification Notice */}
            {categoryNotice && (
              <div
                className={`p-2.5 rounded-lg text-xs flex items-center justify-between gap-2 shrink-0 ${
                  categoryNotice.type === "error"
                    ? "bg-red-950/60 border border-red-800 text-red-300"
                    : "bg-emerald-950/60 border border-emerald-800 text-emerald-300"
                }`}
              >
                <div className="flex items-center gap-2">
                  {categoryNotice.type === "error" ? (
                    <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  )}
                  <span>{categoryNotice.text}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setCategoryNotice(null)}
                  className="text-neutral-400 hover:text-neutral-200 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Selected Category Header Banner */}
            {selectedCategory !== "ALL" && selectedCategory !== "" && (
              <div className="p-3 bg-neutral-850/70 border border-neutral-800 rounded-xl flex flex-wrap items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-2">
                  <FolderOpen className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span className="text-xs font-semibold text-neutral-200">
                    หมวดหมู่: <span className="text-emerald-300">{selectedCategory}</span>
                  </span>
                  <span className="text-[11px] text-neutral-400 bg-neutral-800 px-2 py-0.5 rounded-full">
                    {categoryCounts[selectedCategory] || 0} แท็ก
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  {(categoryCounts[selectedCategory] || 0) > 0 ? (
                    <div
                      title="ไม่สามารถลบหมวดหมู่ได้ ต้องลบหรือย้ายแท็กข้างในออกให้หมดก่อน"
                      className="flex items-center gap-1.5 text-[11px] text-amber-300 bg-amber-950/40 border border-amber-800/60 px-2.5 py-1 rounded-md"
                    >
                      <Lock className="w-3 h-3 text-amber-400" />
                      <span>ต้องลบแท็กข้างในให้หมดก่อน ({categoryCounts[selectedCategory]} แท็ก)</span>
                    </div>
                  ) : (
                    <button
                      type="button"
                      id="btn-delete-empty-category"
                      onClick={() => handleDeleteCategory(selectedCategory)}
                      className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-red-950/60 hover:bg-red-900/60 border border-red-800 text-red-300 hover:text-red-200 text-xs font-medium transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>ลบหมวดหมู่นี้ (Delete Category)</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Top Toolbar: Search & Sort */}
            <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
              <div className="relative flex-1 max-w-sm">
                <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-3 pointer-events-none" />
                <input
                  type="text"
                  id="input-tag-manager-search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={`Search ${filteredTags.length} tags in ${
                    selectedCategory === "ALL"
                      ? "all categories"
                      : selectedCategory === ""
                      ? "General"
                      : selectedCategory
                  }...`}
                  className="w-full pl-9 pr-7 py-1.5 text-xs rounded-lg bg-neutral-800/90 border border-neutral-700 text-neutral-100 placeholder-neutral-500 focus:outline-hidden focus:border-emerald-500"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    className="absolute right-2 text-neutral-400 hover:text-neutral-200"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {/* Sort controls */}
              <div className="flex items-center gap-2 text-xs text-neutral-400">
                <span>Sort:</span>
                <div className="flex items-center bg-neutral-800 rounded border border-neutral-700 p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setSortBy("name")}
                    className={`px-2 py-0.5 rounded ${
                      sortBy === "name" ? "bg-neutral-700 text-emerald-400 font-medium" : "hover:text-neutral-200"
                    }`}
                  >
                    Name
                  </button>
                  <button
                    type="button"
                    onClick={() => setSortBy("count")}
                    className={`px-2 py-0.5 rounded ${
                      sortBy === "count" ? "bg-neutral-700 text-emerald-400 font-medium" : "hover:text-neutral-200"
                    }`}
                  >
                    Files
                  </button>
                  <button
                    type="button"
                    onClick={() => setSortBy("category")}
                    className={`px-2 py-0.5 rounded ${
                      sortBy === "category" ? "bg-neutral-700 text-emerald-400 font-medium" : "hover:text-neutral-200"
                    }`}
                  >
                    Category
                  </button>
                </div>
              </div>
            </div>

            {/* Quick Add Tag Form */}
            <form
              onSubmit={handleCreateNewTag}
              className="p-3 bg-neutral-850/80 border border-neutral-800 rounded-xl flex flex-wrap items-center gap-2.5 shrink-0"
            >
              <div className="flex items-center gap-1.5 shrink-0 text-xs font-semibold text-neutral-300">
                <Plus className="w-3.5 h-3.5 text-emerald-400" />
                <span>Add Tag:</span>
              </div>

              <input
                type="text"
                id="input-new-tag-name"
                value={newTagName}
                onChange={(e) => setNewTagName(e.target.value)}
                placeholder="Tag name (e.g. Vincent van Gogh)..."
                className="flex-1 min-w-44 px-3 py-1.5 text-xs rounded-lg bg-neutral-800 border border-neutral-700 text-neutral-100 placeholder-neutral-500 focus:outline-hidden focus:border-emerald-500"
              />

              {/* Category selector */}
              <div className="w-40 shrink-0">
                <input
                  type="text"
                  list="category-picker-options"
                  id="input-new-tag-category"
                  value={newTagCategory}
                  onChange={(e) => setNewTagCategory(e.target.value)}
                  placeholder="Category..."
                  className="w-full px-2.5 py-1.5 text-xs rounded-lg bg-neutral-800 border border-neutral-700 text-neutral-100 placeholder-neutral-500 focus:outline-hidden focus:border-emerald-500"
                />
                <datalist id="category-picker-options">
                  <option value="">General</option>
                  {categories
                    .filter((c) => c !== "ALL" && c !== "")
                    .map((c) => (
                      <option key={c} value={c} />
                    ))}
                </datalist>
              </div>

              {/* Color swatches */}
              <div className="flex items-center gap-1 shrink-0 px-1">
                {COLOR_PALETTE.slice(0, 6).map((color) => (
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

              <button
                type="submit"
                id="btn-create-tag-submit"
                disabled={!newTagName.trim() || isSubmitting}
                className="px-3.5 py-1.5 text-xs bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-medium rounded-lg transition-colors cursor-pointer shrink-0"
              >
                {isSubmitting ? "Adding..." : "Add Tag"}
              </button>
            </form>

            {/* Bulk Action Bar (when tags are selected for recategorization) */}
            {bulkSelectedIds.size > 0 && (
              <div className="px-3.5 py-2 bg-emerald-950/60 border border-emerald-800/80 rounded-xl flex items-center justify-between text-xs text-emerald-200 shrink-0 animate-in fade-in duration-100">
                <div className="flex items-center gap-2">
                  <span className="font-semibold">{bulkSelectedIds.size}</span> tags selected
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-neutral-400">Move to category:</span>
                  <input
                    type="text"
                    list="category-picker-options"
                    value={bulkTargetCategory}
                    onChange={(e) => setBulkTargetCategory(e.target.value)}
                    placeholder="Category name..."
                    className="px-2 py-1 text-xs rounded bg-neutral-900 border border-neutral-700 text-neutral-100"
                  />
                  <button
                    type="button"
                    onClick={handleBulkMove}
                    className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-medium cursor-pointer"
                  >
                    Move
                  </button>
                  <button
                    type="button"
                    onClick={() => setBulkSelectedIds(new Set())}
                    className="px-2 py-1 text-neutral-400 hover:text-neutral-200"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {/* Tags Grid / List */}
            <div className="flex-1 overflow-y-auto pr-1">
              {filteredTags.length === 0 ? (
                <div className="h-48 flex flex-col items-center justify-center text-center text-neutral-400 space-y-2">
                  <TagIcon className="w-8 h-8 text-neutral-600" />
                  <div className="text-sm font-medium text-neutral-300">No tags found</div>
                  <div className="text-xs text-neutral-400">
                    Try another search query or select a different category
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {filteredTags.map((tag) => {
                    const isEditing = editingTagId === tag.id;
                    const isBulkSelected = bulkSelectedIds.has(tag.id);

                    if (isEditing) {
                      return (
                        <div
                          key={tag.id}
                          className="p-3 rounded-xl bg-neutral-800/90 border border-emerald-500/80 shadow-md space-y-2.5 col-span-1 md:col-span-2 animate-in fade-in duration-100"
                        >
                          <div className="text-xs font-semibold text-neutral-200">
                            Edit Tag: <span className="text-emerald-400">{tag.name}</span>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                            <div>
                              <label className="text-[10px] text-neutral-400 uppercase tracking-wider block mb-1">
                                Name
                              </label>
                              <input
                                type="text"
                                value={editName}
                                onChange={(e) => setEditName(e.target.value)}
                                className="w-full px-2.5 py-1 text-xs rounded bg-neutral-900 border border-neutral-700 text-neutral-100"
                              />
                            </div>

                            <div>
                              <label className="text-[10px] text-neutral-400 uppercase tracking-wider block mb-1">
                                Category
                              </label>
                              <input
                                type="text"
                                list="category-picker-options"
                                value={editCategory}
                                onChange={(e) => setEditCategory(e.target.value)}
                                placeholder="General"
                                className="w-full px-2.5 py-1 text-xs rounded bg-neutral-900 border border-neutral-700 text-neutral-100"
                              />
                            </div>

                            <div>
                              <label className="text-[10px] text-neutral-400 uppercase tracking-wider block mb-1">
                                Color
                              </label>
                              <div className="flex items-center gap-1 pt-0.5">
                                {COLOR_PALETTE.slice(0, 6).map((color) => (
                                  <button
                                    key={color}
                                    type="button"
                                    onClick={() => setEditColor(color)}
                                    style={{ backgroundColor: color }}
                                    className={`w-5 h-5 rounded-full cursor-pointer transition-transform ${
                                      editColor === color ? "scale-120 ring-2 ring-white" : "opacity-70 hover:opacity-100"
                                    }`}
                                  />
                                ))}
                              </div>
                            </div>
                          </div>

                          <div className="flex justify-end gap-2 pt-1">
                            <button
                              type="button"
                              onClick={cancelEditTag}
                              className="px-2.5 py-1 text-xs text-neutral-400 hover:text-neutral-200"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => saveEditTag(tag.id)}
                              className="px-3 py-1 text-xs bg-emerald-600 hover:bg-emerald-500 text-white rounded font-medium cursor-pointer"
                            >
                              Save Changes
                            </button>
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div
                        key={tag.id}
                        className={`flex items-center justify-between p-2.5 rounded-xl border transition-colors group ${
                          isBulkSelected
                            ? "bg-emerald-950/40 border-emerald-800"
                            : "bg-neutral-850/60 hover:bg-neutral-800/80 border-neutral-800"
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <input
                            type="checkbox"
                            checked={isBulkSelected}
                            onChange={() => toggleBulkSelect(tag.id)}
                            className="w-3.5 h-3.5 rounded border-neutral-700 bg-neutral-800 text-emerald-500 cursor-pointer"
                          />
                          <span
                            className="w-3 h-3 rounded-full shrink-0 shadow-xs"
                            style={{ backgroundColor: tag.color || "#10b981" }}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 truncate">
                              <span className="font-medium text-xs text-neutral-100 truncate">
                                {tag.name}
                              </span>
                            </div>
                            <div className="flex items-center gap-2 text-[11px] text-neutral-400">
                              <span className="truncate">
                                {tag.category ? tag.category : "General"}
                              </span>
                              {tag.count !== undefined && (
                                <span className="font-mono text-[10px] text-neutral-400">
                                  • {tag.count} {tag.count === 1 ? "file" : "files"}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0 opacity-80 group-hover:opacity-100">
                          <button
                            type="button"
                            onClick={() => startEditTag(tag)}
                            title="Edit tag name, category or color"
                            className="p-1 rounded text-neutral-400 hover:text-neutral-200 hover:bg-neutral-700 transition-colors cursor-pointer"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(tag.id)}
                            title="Delete tag"
                            className="p-1 rounded text-neutral-400 hover:text-red-400 hover:bg-neutral-700 transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-3 border-t border-neutral-800 bg-neutral-900/90 flex items-center justify-between text-xs text-neutral-400 shrink-0">
          <div>
            Showing <span className="font-medium text-neutral-200">{filteredTags.length}</span> of{" "}
            <span className="font-medium text-neutral-200">{tags.length}</span> tags
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg bg-neutral-800 hover:bg-neutral-700 text-neutral-200 font-medium cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
