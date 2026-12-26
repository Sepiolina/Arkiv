import React, { useEffect } from "react";
import { Overlay } from "./Overlay";
import { AlertTriangle, ArrowRight, Folder, FolderInput, Trash2, X } from "lucide-react";
import { formatBytes } from "../format";
import { openLook } from "../quickLook";
import type { FileRow } from "../types";
import { FileThumb } from "./FileThumb";

export interface ConfirmProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  isDestructive?: boolean;
  iconType?: "destructive" | "move" | "warning";
  itemsCount?: number;
  itemsPreview?: { name: string; size?: number; path?: string; file?: FileRow }[];
  destination?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export const Confirm: React.FC<ConfirmProps> = ({
  open,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  isDestructive = false,
  iconType = isDestructive ? "destructive" : "warning",
  itemsCount,
  itemsPreview,
  destination,
  onConfirm,
  onCancel,
}) => {
  // Keyboard listener for Escape and Enter
  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      } else if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        onConfirm();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onCancel, onConfirm]);

  if (!open) return null;

  const getIcon = () => {
    if (iconType === "destructive" || isDestructive) {
      return <Trash2 className="w-5 h-5" />;
    }
    if (iconType === "move") {
      return <FolderInput className="w-5 h-5" />;
    }
    return <AlertTriangle className="w-5 h-5" />;
  };

  const getIconContainerStyle = () => {
    if (iconType === "destructive" || isDestructive) {
      return "bg-red-950/80 border-red-800/80 text-red-400";
    }
    if (iconType === "move") {
      return "bg-emerald-950/80 border-emerald-800/80 text-emerald-400";
    }
    return "bg-neutral-800 border-neutral-700 text-neutral-300";
  };

  return (
    <Overlay
      aria-labelledby="confirm-dialog-title"
      aria-describedby="confirm-dialog-desc"
      id="confirm-dialog"
      onClick={onCancel}
    >
      <div
        className="w-full max-w-md bg-neutral-900 border border-neutral-800 rounded-xl shadow-2xl p-5 text-neutral-100 flex flex-col gap-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div
              className={`w-10 h-10 rounded-lg flex items-center justify-center border shrink-0 mt-0.5 ${getIconContainerStyle()}`}
            >
              {getIcon()}
            </div>
            <div className="min-w-0">
              <h3 id="confirm-dialog-title" className="text-sm font-semibold text-neutral-100">
                {title}
              </h3>
              <p id="confirm-dialog-desc" className="text-xs text-neutral-400 mt-1 leading-relaxed">
                {description}
              </p>
            </div>
          </div>
          <button
            type="button"
            id="confirm-dialog-close"
            onClick={onCancel}
            className="text-neutral-500 hover:text-neutral-300 transition-colors p-1 rounded-md shrink-0 cursor-pointer"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Destination Path Preview for Move Operations */}
        {destination !== undefined && (
          <div className="tabular-nums flex items-center gap-2 px-3 py-2 rounded-lg bg-neutral-950/80 border border-neutral-800 text-xs text-neutral-300">
            <Folder className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
            <span className="text-neutral-500">Destination:</span>
            <ArrowRight className="w-3 h-3 text-neutral-600 shrink-0" />
            <span className="text-emerald-400 font-semibold truncate">
              {destination ? `/${destination}` : "/ (Root Directory)"}
            </span>
          </div>
        )}

        {/* File items list preview */}
        {itemsPreview && itemsPreview.length > 0 && (
          <div className="space-y-1.5">
            <div className="tabular-nums flex items-center justify-between text-[11px] uppercase tracking-wider text-neutral-500">
              <span>Selected Files ({itemsCount || itemsPreview.length}):</span>
              {itemsPreview.some((i) => i.size !== undefined) && (
                <span>
                  Total:{" "}
                  {formatBytes(
                    itemsPreview.reduce((sum, item) => sum + (item.size || 0), 0)
                  )}
                </span>
              )}
            </div>
            <div className="tabular-nums max-h-56 overflow-y-auto divide-y divide-neutral-800/60 rounded-lg bg-neutral-950/80 border border-neutral-800 p-1 text-[12px] text-neutral-300">
              {itemsPreview.slice(0, 6).map((item, idx) => (
                <div key={idx} className="px-2 py-1 flex items-center justify-between gap-2">
                  {item.file && (
                    <FileThumb
                      file={item.file}
                      className="w-9 h-9 rounded-md"
                      onLook={() => openLook(itemsPreview.flatMap((i) => i.file ?? []), item.file)}
                    />
                  )}
                  <span className="truncate flex-1">{item.name}</span>
                  {item.size !== undefined && (
                    <span className="text-[11px] text-neutral-500 tabular-nums shrink-0">
                      {formatBytes(item.size)}
                    </span>
                  )}
                </div>
              ))}
              {itemsPreview.length > 6 && (
                <div className="px-2 py-1 text-[11px] text-neutral-500 italic">
                  + {itemsPreview.length - 6} additional selected items
                </div>
              )}
            </div>
          </div>
        )}

        {/* Actions */}
        <div className="flex items-center justify-end gap-2 pt-2 border-t border-neutral-800/80">
          <button
            type="button"
            id="confirm-dialog-cancel"
            onClick={onCancel}
            className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-neutral-300 bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 transition-colors cursor-pointer"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            id="confirm-dialog-confirm"
            onClick={onConfirm}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors shadow-sm cursor-pointer ${
              isDestructive || iconType === "destructive"
                ? "bg-red-600 hover:bg-red-500 text-white"
                : "bg-emerald-600 hover:bg-emerald-500 text-white"
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </Overlay>
  );
};
