import React, { useEffect, useState } from "react";
import {
  ArrowUp,
  Check,
  ChevronRight,
  Copy,
  Edit2,
  Folder,
  FolderOpen,
  HardDrive,
  Home,
  X,
} from "lucide-react";
import { formatBytes } from "../format";

export interface BreadcrumbBarProps {
  currentPath: string;
  volumeLabel?: string;
  volumeMountPath?: string;
  onNavigate: (newPath: string) => void;
  filesCount?: number;
  totalBytes?: number;
  subfolders?: string[];
  selectedCount?: number;
}

export const BreadcrumbBar: React.FC<BreadcrumbBarProps> = ({
  currentPath,
  volumeLabel = "Storage Volume",
  volumeMountPath = "/",
  onNavigate,
  filesCount = 0,
  totalBytes = 0,
  subfolders = [],
  selectedCount = 0,
}) => {
  const [copied, setCopied] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [inputPath, setInputPath] = useState(currentPath);

  // Sync input value whenever currentPath changes externally
  useEffect(() => {
    setInputPath(currentPath);
    setIsEditing(false);
  }, [currentPath]);

  // Keyboard shortcut: Alt+Up navigates up one level
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }

      if (e.altKey && e.key === "ArrowUp") {
        e.preventDefault();
        handleNavigateUp();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [currentPath]);

  const pathParts = currentPath.split("/").filter(Boolean);
  const isAtRoot = pathParts.length === 0;

  const handleNavigateUp = () => {
    if (isAtRoot) return;
    const parent = pathParts.slice(0, -1).join("/");
    onNavigate(parent);
  };

  const handleCopyPath = async () => {
    const displayPath = volumeMountPath
      ? currentPath
        ? `${volumeMountPath.replace(/\/+$/, "")}/${currentPath}`
        : volumeMountPath
      : `/${currentPath}`;

    try {
      await navigator.clipboard.writeText(displayPath);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback
    }
  };

  const handleDirectSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = inputPath
      .trim()
      .replace(/^\/+|\/+$/g, "")
      .replace(/\/+/g, "/");
    onNavigate(clean);
    setIsEditing(false);
  };

  return (
    <div
      id="browse-breadcrumb-bar"
      className="px-4 py-2 bg-neutral-900/80 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-3 text-xs shrink-0 select-none backdrop-blur-xs"
    >
      {/* Left: Up Button + Trail Navigation or Direct Path Input */}
      <div className="flex items-center gap-2 min-w-0 flex-1">
        {/* Up One Level Button */}
        <button
          type="button"
          id="btn-breadcrumb-up"
          onClick={handleNavigateUp}
          disabled={isAtRoot}
          title={
            isAtRoot
              ? "Already at root folder"
              : `Go up to parent folder: "${pathParts[pathParts.length - 2] || "root"}" (Alt+Up)`
          }
          className={`p-1.5 rounded-lg border transition-all flex items-center justify-center shrink-0 ${
            isAtRoot
              ? "border-neutral-800 text-neutral-600 bg-neutral-950/40 cursor-not-allowed"
              : "border-neutral-700 bg-neutral-850 hover:bg-neutral-800 text-emerald-400 hover:text-emerald-300 hover:border-emerald-500/50 cursor-pointer shadow-xs"
          }`}
        >
          <ArrowUp className="w-3.5 h-3.5" />
        </button>

        {isEditing ? (
          /* Direct Path Input Form */
          <form
            onSubmit={handleDirectSubmit}
            className="flex items-center gap-1.5 flex-1 max-w-lg min-w-48"
          >
            <div className="relative flex-1 flex items-center">
              <span className="absolute left-2.5 text-neutral-500 font-mono text-[11px] pointer-events-none">
                /
              </span>
              <input
                type="text"
                id="input-direct-path"
                value={inputPath}
                onChange={(e) => setInputPath(e.target.value)}
                placeholder="path/to/folder (e.g. photos/2026)"
                autoFocus
                className="w-full pl-6 pr-7 py-1 text-xs font-mono rounded bg-neutral-950 border border-emerald-500 text-neutral-100 placeholder-neutral-500 focus:outline-hidden focus:ring-1 focus:ring-emerald-500/30"
              />
              {inputPath && (
                <button
                  type="button"
                  onClick={() => setInputPath("")}
                  className="absolute right-2 text-neutral-500 hover:text-neutral-300"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
            <button
              type="submit"
              className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-medium text-xs cursor-pointer shadow-xs transition-colors"
            >
              Go
            </button>
            <button
              type="button"
              onClick={() => {
                setInputPath(currentPath);
                setIsEditing(false);
              }}
              className="px-2 py-1 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-400 hover:text-neutral-200 text-xs cursor-pointer transition-colors"
            >
              Cancel
            </button>
          </form>
        ) : (
          /* Breadcrumbs Trail */
          <nav
            aria-label="Folder Path Breadcrumb"
            className="flex items-center gap-1 min-w-0 flex-wrap overflow-x-auto py-0.5"
          >
            {/* Volume / Root Anchor */}
            <button
              type="button"
              id="breadcrumb-item-root"
              onClick={() => onNavigate("")}
              className={`flex items-center gap-1.5 px-2 py-1 rounded-md transition-colors cursor-pointer group shrink-0 ${
                isAtRoot
                  ? "bg-neutral-800 text-emerald-300 font-medium border border-neutral-700/80 shadow-xs"
                  : "text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800/60"
              }`}
              title={`Volume root: ${volumeLabel} (${volumeMountPath})`}
            >
              <HardDrive
                className={`w-3.5 h-3.5 ${
                  isAtRoot ? "text-emerald-400" : "text-neutral-500 group-hover:text-emerald-400"
                }`}
              />
              <span className="font-medium truncate max-w-36">{volumeLabel || "Volume"}</span>
            </button>

            {/* Separator after Volume */}
            <ChevronRight className="w-3.5 h-3.5 text-neutral-600 shrink-0" />

            {/* Root "/" Level */}
            <button
              type="button"
              id="breadcrumb-item-slash-root"
              onClick={() => onNavigate("")}
              className={`flex items-center gap-1 px-1.5 py-0.5 rounded transition-colors cursor-pointer shrink-0 font-mono ${
                isAtRoot
                  ? "text-emerald-300 font-semibold"
                  : "text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800/50"
              }`}
              title="Root directory (/)"
            >
              <Home className="w-3 h-3 text-neutral-500" />
              <span>root</span>
            </button>

            {/* Intermediate and Current Nested Folders */}
            {pathParts.map((part, index) => {
              const isCurrent = index === pathParts.length - 1;
              const subPath = pathParts.slice(0, index + 1).join("/");

              return (
                <React.Fragment key={subPath}>
                  <ChevronRight className="w-3.5 h-3.5 text-neutral-600 shrink-0" />

                  {isCurrent ? (
                    /* Active Folder Segment */
                    <div
                      id={`breadcrumb-item-active-${index}`}
                      className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-neutral-800 text-neutral-100 border border-neutral-700/90 font-medium shadow-xs shrink-0"
                    >
                      <FolderOpen className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      <span className="font-semibold">{part}</span>
                    </div>
                  ) : (
                    /* Clickable Ancestor Segment */
                    <button
                      type="button"
                      id={`breadcrumb-item-parent-${index}`}
                      onClick={() => onNavigate(subPath)}
                      className="flex items-center gap-1 px-2 py-0.5 rounded text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800/60 transition-colors cursor-pointer shrink-0 group"
                      title={`Navigate back to "${part}"`}
                    >
                      <Folder className="w-3.5 h-3.5 text-neutral-500 group-hover:text-emerald-400 shrink-0" />
                      <span className="group-hover:underline">{part}</span>
                    </button>
                  )}
                </React.Fragment>
              );
            })}

            {/* Subfolders Quick Jump Dropdown */}
            {subfolders.length > 0 && (
              <div className="relative inline-flex items-center ml-1 shrink-0">
                <select
                  value=""
                  onChange={(e) => {
                    const target = e.target.value;
                    if (target) {
                      onNavigate(currentPath ? `${currentPath}/${target}` : target);
                    }
                  }}
                  title="Jump to a subfolder inside this directory"
                  className="px-2 py-0.5 rounded bg-neutral-900 hover:bg-neutral-800 border border-neutral-700/80 text-[11px] text-neutral-400 hover:text-neutral-200 cursor-pointer focus:outline-hidden font-sans"
                >
                  <option value="" disabled>
                    +{subfolders.length} subfolders...
                  </option>
                  {subfolders.map((folder) => (
                    <option key={folder} value={folder} className="bg-neutral-900 text-neutral-200">
                      📁 {folder}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </nav>
        )}
      </div>

      {/* Right: Path Utility Actions & Directory Metrics */}
      <div className="flex items-center gap-2.5 text-xs text-neutral-400 shrink-0 font-sans">
        {/* Toggle Direct Path Edit Mode */}
        {!isEditing && (
          <button
            type="button"
            id="btn-breadcrumb-edit-path"
            onClick={() => setIsEditing(true)}
            className="p-1 rounded text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800 transition-colors cursor-pointer"
            title="Edit folder path directly"
          >
            <Edit2 className="w-3.5 h-3.5" />
          </button>
        )}

        {/* Copy Path Button */}
        <button
          type="button"
          id="btn-breadcrumb-copy-path"
          onClick={handleCopyPath}
          className={`flex items-center gap-1 px-2 py-1 rounded border transition-colors cursor-pointer ${
            copied
              ? "bg-emerald-950/80 border-emerald-700 text-emerald-300"
              : "bg-neutral-850 hover:bg-neutral-800 border-neutral-700 text-neutral-400 hover:text-neutral-200"
          }`}
          title="Copy current folder path to clipboard"
        >
          {copied ? (
            <>
              <Check className="w-3 h-3 text-emerald-400" />
              <span className="text-[11px] font-medium">Copied!</span>
            </>
          ) : (
            <>
              <Copy className="w-3 h-3" />
              <span className="text-[11px]">Copy Path</span>
            </>
          )}
        </button>

        {/* Quiet Unboxed Folder Metrics */}
        <div className="hidden sm:flex items-center gap-1.5 text-[11px] text-neutral-400 border-l border-neutral-800 pl-2.5">
          <span>
            {filesCount.toLocaleString()} {filesCount === 1 ? "file" : "files"}
          </span>
          {totalBytes > 0 && (
            <>
              <span aria-hidden="true" className="text-neutral-600">
                ·
              </span>
              <span className="font-mono text-neutral-300">{formatBytes(totalBytes)}</span>
            </>
          )}
          {selectedCount > 0 && (
            <>
              <span aria-hidden="true" className="text-neutral-600">
                ·
              </span>
              <span className="text-emerald-400 font-medium">
                {selectedCount} selected
              </span>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
