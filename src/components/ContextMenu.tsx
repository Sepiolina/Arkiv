import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Edit2,
  ExternalLink,
  Folder,
  FolderInput,
  Gamepad2,
  Info,
  Tag as TagIcon,
  Trash2,
  ZoomIn,
} from "lucide-react";
import { addGames, errorMessage } from "../api";
import { isProgram, keepGames } from "../gamesStore";
import { openLook } from "../quickLook";
import { useToast } from "../toast";
import { FileRow } from "../types";

export interface ContextMenuProps {
  open: boolean;
  position: { x: number; y: number };
  onClose: () => void;
  targetFile: FileRow | null;
  selectedCount: number;
  onViewDetails: (file: FileRow) => void;
  onRename: (file: FileRow) => void;
  onMove: (file: FileRow) => void;
  onDelete: (file: FileRow) => void;
  onTag: (file: FileRow) => void;
  onOpen?: (file: FileRow) => void;
  onReveal?: (file: FileRow) => void;
  /** Instead of the usual big look. */
  onLook?: (file: FileRow) => void;
}

export const ContextMenu: React.FC<ContextMenuProps> = ({
  open,
  position,
  onClose,
  targetFile,
  selectedCount,
  onViewDetails,
  onRename,
  onMove,
  onDelete,
  onTag,
  onOpen,
  onReveal,
  onLook,
}) => {
  const toast = useToast();
  const addToGames = async (file: FileRow) => {
    try {
      const [g] = await addGames([{ path: file.absPath || file.relPath }]);
      keepGames([g]);
      toast.success(`${g.name} is on the Games page.`);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const menuRef = useRef<HTMLDivElement>(null);
  const [adjustedPos, setAdjustedPos] = useState({ x: position.x, y: position.y });

  // Viewport boundary clamping
  useLayoutEffect(() => {
    if (!open || !menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    const margin = 8;
    let nextX = position.x;
    let nextY = position.y;

    if (nextX + rect.width > window.innerWidth - margin) {
      nextX = Math.max(margin, window.innerWidth - rect.width - margin);
    }
    if (nextY + rect.height > window.innerHeight - margin) {
      nextY = Math.max(margin, window.innerHeight - rect.height - margin);
    }

    setAdjustedPos({ x: nextX, y: nextY });
  }, [open, position]);

  // Click outside and keydown listeners
  useEffect(() => {
    if (!open) return;

    const handleMouseDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const buttons = menuRef.current?.querySelectorAll<HTMLButtonElement>("button[role='menuitem']");
        if (!buttons || buttons.length === 0) return;
        const activeIdx = Array.from(buttons).indexOf(document.activeElement as HTMLButtonElement);
        let nextIdx = 0;
        if (e.key === "ArrowDown") {
          nextIdx = activeIdx >= 0 && activeIdx < buttons.length - 1 ? activeIdx + 1 : 0;
        } else {
          nextIdx = activeIdx > 0 ? activeIdx - 1 : buttons.length - 1;
        }
        buttons[nextIdx].focus();
      }
    };

    const handleScroll = () => {
      onClose();
    };

    document.addEventListener("mousedown", handleMouseDown, true);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", handleScroll, true);
    window.addEventListener("resize", handleScroll);

    return () => {
      document.removeEventListener("mousedown", handleMouseDown, true);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("resize", handleScroll);
    };
  }, [open, onClose]);

  if (!open || !targetFile) return null;

  const isBulk = selectedCount > 1;

  return (
    <div
      ref={menuRef}
      id="file-context-menu"
      role="menu"
      aria-label="File context menu"
      style={{
        position: "fixed",
        left: `${adjustedPos.x}px`,
        top: `${adjustedPos.y}px`,
      }}
      className="z-50 min-w-[195px] menu-in bg-neutral-900 border border-neutral-750/90 rounded-xl shadow-2xl p-1 text-xs text-neutral-200 select-none divide-y divide-neutral-800/80"
      onClick={(e) => e.stopPropagation()}
    >
      {/* File Identifier Header */}
      <div className="tabular-nums px-2.5 py-1.5 pb-2 text-[12px] text-neutral-400 truncate max-w-[220px]">
        <div className="text-neutral-200 font-sans font-medium truncate">{targetFile.name}</div>
        {isBulk && (
          <div className="tabular-nums text-[11px] text-emerald-400">
            + {selectedCount - 1} other item{selectedCount > 2 ? "s" : ""} selected
          </div>
        )}
      </div>

      {/* Primary Inspection Actions */}
      <div className="py-1">
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            if (onLook) onLook(targetFile);
            else openLook([targetFile]);
            onClose();
          }}
          className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md hover:bg-neutral-800 hover:text-white transition-colors text-left cursor-pointer group"
        >
          <ZoomIn className="w-3.5 h-3.5 text-neutral-400 group-hover:text-emerald-400 transition-colors" />
          <span className="flex-1">Look closer</span>
          <kbd className="text-[11px] text-neutral-500 font-sans">Space</kbd>
        </button>

        <button
          type="button"
          role="menuitem"
          id="context-action-view-details"
          onClick={() => {
            onViewDetails(targetFile);
            onClose();
          }}
          className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md hover:bg-neutral-800 hover:text-white transition-colors text-left cursor-pointer group"
        >
          <Info className="w-3.5 h-3.5 text-neutral-400 group-hover:text-emerald-400 transition-colors" />
          <span>View Details</span>
        </button>

        {onOpen && (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onOpen(targetFile);
              onClose();
            }}
            className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md hover:bg-neutral-800 hover:text-white transition-colors text-left cursor-pointer group"
          >
            <ExternalLink className="w-3.5 h-3.5 text-neutral-400 group-hover:text-emerald-400 transition-colors" />
            <span>Open File</span>
          </button>
        )}

        {isProgram(targetFile.name) && !targetFile.offline && !isBulk && (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              void addToGames(targetFile);
              onClose();
            }}
            className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md hover:bg-neutral-800 hover:text-white transition-colors text-left cursor-pointer group"
          >
            <Gamepad2 className="w-3.5 h-3.5 text-neutral-400 group-hover:text-emerald-400 transition-colors" />
            <span>Add to Games</span>
          </button>
        )}

        {onReveal && (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onReveal(targetFile);
              onClose();
            }}
            className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md hover:bg-neutral-800 hover:text-white transition-colors text-left cursor-pointer group"
          >
            <Folder className="w-3.5 h-3.5 text-neutral-400 group-hover:text-emerald-400 transition-colors" />
            <span>Reveal in Folder</span>
          </button>
        )}
      </div>

      {/* Manipulation & Organization Actions */}
      <div className="py-1">
        <button
          type="button"
          role="menuitem"
          id="context-action-rename"
          onClick={() => {
            onRename(targetFile);
            onClose();
          }}
          className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md hover:bg-neutral-800 hover:text-white transition-colors text-left cursor-pointer group"
        >
          <Edit2 className="w-3.5 h-3.5 text-neutral-400 group-hover:text-emerald-400 transition-colors" />
          <span>
            {isBulk ? `Batch Rename ${selectedCount} items...` : "Rename..."}
          </span>
        </button>

        <button
          type="button"
          role="menuitem"
          id="context-action-move"
          onClick={() => {
            onMove(targetFile);
            onClose();
          }}
          className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md hover:bg-neutral-800 hover:text-white transition-colors text-left cursor-pointer group"
        >
          <FolderInput className="w-3.5 h-3.5 text-neutral-400 group-hover:text-emerald-400 transition-colors" />
          <span>
            {isBulk ? `Move ${selectedCount} items...` : "Move..."}
          </span>
        </button>

        <button
          type="button"
          role="menuitem"
          id="context-action-tag"
          onClick={() => {
            onTag(targetFile);
            onClose();
          }}
          className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md hover:bg-neutral-800 hover:text-white transition-colors text-left cursor-pointer group"
        >
          <TagIcon className="w-3.5 h-3.5 text-neutral-400 group-hover:text-emerald-400 transition-colors" />
          <span>
            {isBulk ? `Tag ${selectedCount} items...` : "Tag..."}
          </span>
        </button>
      </div>

      {/* Destructive Actions */}
      <div className="pt-1">
        <button
          type="button"
          role="menuitem"
          id="context-action-delete"
          onClick={() => {
            onDelete(targetFile);
            onClose();
          }}
          className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-red-400 hover:bg-red-950/50 hover:text-red-300 transition-colors text-left cursor-pointer group"
        >
          <Trash2 className="w-3.5 h-3.5 text-red-400/80 group-hover:text-red-300 transition-colors" />
          <span>
            {isBulk ? `Delete ${selectedCount} items` : "Delete"}
          </span>
        </button>
      </div>
    </div>
  );
};
