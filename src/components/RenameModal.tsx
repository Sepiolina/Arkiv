import React, { useEffect, useRef, useState } from "react";
import { Overlay } from "./Overlay";
import { Edit2, Loader2, X } from "lucide-react";
import { getKindIcon } from "../format";
import { FileRow } from "../types";

interface RenameModalProps {
  open: boolean;
  file: FileRow | null;
  onClose: () => void;
  onConfirmRename: (fileId: number, newName: string) => Promise<void>;
}

export const RenameModal: React.FC<RenameModalProps> = ({
  open,
  file,
  onClose,
  onConfirmRename,
}) => {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (file) {
      setName(file.name);
      setError(null);
      // Highlight base name without extension
      setTimeout(() => {
        if (inputRef.current) {
          inputRef.current.focus();
          const dotIndex = file.name.lastIndexOf(".");
          if (dotIndex > 0) {
            inputRef.current.setSelectionRange(0, dotIndex);
          } else {
            inputRef.current.select();
          }
        }
      }, 50);
    }
  }, [file, open]);

  if (!open || !file) return null;

  const Icon = getKindIcon(file.kind);
  const trimmed = name.trim();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!trimmed) {
      setError("File name cannot be empty");
      return;
    }
    if (trimmed === file.name) {
      onClose();
      return;
    }
    if (trimmed.includes("/") || trimmed.includes("\\")) {
      setError("File name cannot contain slashes");
      return;
    }

    setIsSubmitting(true);
    setError(null);
    try {
      await onConfirmRename(file.id, trimmed);
      onClose();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to rename file";
      setError(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Overlay
      onClick={onClose}
    >
      <div
        className="w-full max-w-md bg-neutral-900 border border-neutral-800 rounded-xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-neutral-800 flex items-center justify-between bg-neutral-900/90">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-neutral-800 border border-neutral-700 flex items-center justify-center text-emerald-400">
              <Edit2 className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-neutral-100">Rename File</h3>
              <p className="text-[12px] text-neutral-400">Enter a new name for this item</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-5 space-y-4 text-xs">
          <div className="flex items-center gap-2.5 p-2.5 rounded-lg bg-neutral-950/60 border border-neutral-800">
            <Icon className="w-4 h-4 text-neutral-400 shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="tabular-nums text-[12px] text-neutral-500">Current Location:</div>
              <div className="tabular-nums text-neutral-300 truncate text-[12px]">
                {file.parentPath || "/"}/{file.name}
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-neutral-300">New Name:</label>
            <input
              ref={inputRef}
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (error) setError(null);
              }}
              className="w-full px-3 py-2 bg-neutral-950 border border-neutral-700 rounded-lg text-xs font-mono text-neutral-100 placeholder:text-neutral-600 focus:outline-hidden focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500/30 transition-colors"
              placeholder="Enter new filename..."
            />
            {error && (
              <div className="text-[12px] text-red-400 font-medium pt-0.5">{error}</div>
            )}
          </div>

          {/* Footer Actions */}
          <div className="flex items-center justify-end gap-2 pt-2 border-t border-neutral-800">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg text-xs bg-neutral-800 text-neutral-300 hover:bg-neutral-700 border border-neutral-700 transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting || !trimmed}
              className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs bg-emerald-600 text-white hover:bg-emerald-500 disabled:opacity-50 font-medium transition-colors cursor-pointer"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Renaming...</span>
                </>
              ) : (
                <span>Rename</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </Overlay>
  );
};
