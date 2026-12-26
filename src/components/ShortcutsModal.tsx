import React from "react";
import { Overlay } from "./Overlay";
import { Command, Keyboard, X } from "lucide-react";
import { MOD_KEY } from "../platform";

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

interface ShortcutItem {
  keys: string[];
  description: string;
  category: "Navigation" | "Actions" | "General";
}

const SHORTCUTS: ShortcutItem[] = [
  { keys: ["1"], description: "Library", category: "Navigation" },
  { keys: ["2"], description: "Search", category: "Navigation" },
  { keys: ["3"], description: "Tags", category: "Navigation" },
  { keys: ["v"], description: "Gallery (photos, GIFs and videos)", category: "Navigation" },
  { keys: ["g"], description: "Games (start games and programs)", category: "Navigation" },
  { keys: ["o"], description: "Organize a drive (sort into folders)", category: "Navigation" },
  { keys: ["4"], description: "Clean up (duplicates, big files)", category: "Navigation" },
  { keys: ["5"], description: "Compare two folders", category: "Navigation" },
  { keys: ["6"], description: "Drives", category: "Navigation" },
  { keys: ["7"], description: "Transfer (copy files between drives)", category: "Navigation" },
  { keys: ["8"], description: "Secure folders", category: "Navigation" },
  { keys: ["9"], description: "History (undo)", category: "Navigation" },
  { keys: ["0"], description: "Settings", category: "Navigation" },
  { keys: ["["], description: "Show or hide the sidebar", category: "Navigation" },
  { keys: ["Space"], description: "Look at the chosen file up close (arrows: next, previous)", category: "Actions" },
  { keys: ["F"], description: "Full screen, while looking at a picture in the Gallery", category: "Actions" },
  { keys: ["Shift", "Click"], description: "Range select multiple files", category: "Actions" },
  { keys: [MOD_KEY, "A"], description: "Select all files in current view", category: "Actions" },
  { keys: ["Right", "Click"], description: "Context menu (Delete, Rename, Move, Details)", category: "Actions" },
  { keys: ["Del"], description: "Move selected items to trash (with confirmation)", category: "Actions" },
  { keys: ["Shift", "Del"], description: "Delete selected items safely (shred, can't be undone)", category: "Actions" },
  { keys: ["F2"], description: "Rename / Batch Rename selected items", category: "Actions" },
  { keys: ["Drag"], description: "Drop files on a tag to tag them, or on a folder to move them", category: "Actions" },
  { keys: [MOD_KEY, "Click"], description: "Combine tags in the Tags rail", category: "Actions" },
  { keys: ["/"], description: "Focus the filter box", category: "Actions" },
  { keys: ["i"], description: "Show or hide the details panel", category: "Actions" },
  { keys: ["Double", "Click"], description: "Open a file with its app", category: "Actions" },
  { keys: ["Alt", "↑"], description: "Go up one folder", category: "Navigation" },
  { keys: [MOD_KEY, "K"], description: "Find files, games and pages from anywhere", category: "General" },
  { keys: [MOD_KEY, "Shift", "L"], description: "Lock catalog & all secure folders immediately", category: "General" },
  { keys: ["t"], description: "Toggle Dark / Light Theme", category: "General" },
  { keys: ["?"], description: "Show Keyboard Shortcuts", category: "General" },
  { keys: ["Esc"], description: "Close modal or clear selection", category: "General" },
];

export const ShortcutsModal: React.FC<ShortcutsModalProps> = ({ open, onClose }) => {
  if (!open) return null;

  const categories: Array<ShortcutItem["category"]> = ["Navigation", "Actions", "General"];

  return (
    <Overlay
      onClick={onClose}
    >
      <div
        className="w-full max-w-md bg-neutral-900 border border-neutral-800 rounded-xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-neutral-800 flex items-center justify-between bg-neutral-900/90">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-neutral-800 border border-neutral-700 flex items-center justify-center text-emerald-400">
              <Keyboard className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-neutral-100">Keyboard Shortcuts</h3>
              <p className="text-[12px] text-neutral-400">Quick keys for catalog management</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[70vh] overflow-y-auto text-xs">
          {categories.map((cat) => {
            const items = SHORTCUTS.filter((s) => s.category === cat);
            return (
              <div key={cat} className="space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
                  {cat}
                </div>
                <div className="space-y-1.5">
                  {items.map((item, idx) => (
                    <div
                      key={idx}
                      className="flex items-center justify-between p-2 rounded-lg bg-neutral-950/60 border border-neutral-800/80"
                    >
                      <span className="text-neutral-300 font-medium">{item.description}</span>
                      <div className="flex items-center gap-1">
                        {item.keys.map((k) => (
                          <kbd
                            key={k}
                            className="tabular-nums px-2 py-0.5 rounded bg-neutral-800 border border-neutral-700 text-neutral-200 text-[12px] min-w-[20px] text-center shadow-xs"
                          >
                            {k}
                          </kbd>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </Overlay>
  );
};
