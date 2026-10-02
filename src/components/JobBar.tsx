import React from "react";
import { XCircle } from "lucide-react";
import { formatBytes } from "../format";
import { Progress } from "../types";

interface JobBarProps {
  progress: Progress | null;
  onCancel?: () => void;
}

export const JobBar: React.FC<JobBarProps> = ({ progress, onCancel }) => {
  if (!progress) return null;

  const percent =
    progress.total && progress.total > 0
      ? Math.min(100, Math.round((progress.done / progress.total) * 100))
      : null;

  return (
    <div
      id="job-bar-container"
      className="bg-neutral-900 border-t border-neutral-800 px-4 py-2.5 flex items-center justify-between text-xs text-neutral-200 select-none z-30 shrink-0"
    >
      <div className="flex items-center gap-3 min-w-0 flex-1 mr-4">
        {/* Phase Badge */}
        <span className="px-2 py-0.5 rounded bg-emerald-950 border border-emerald-800/80 text-emerald-400 font-mono uppercase text-[10px] tracking-wider shrink-0">
          {progress.phase || "processing"}
        </span>

        {/* Counter and status text */}
        <span className="font-mono text-neutral-300 shrink-0">
          {progress.done.toLocaleString()}
          {progress.total ? ` / ${progress.total.toLocaleString()}` : ""}
        </span>

        {progress.bytesDone > 0 && (
          <span className="text-neutral-400 text-[11px] font-mono shrink-0">
            ({formatBytes(progress.bytesDone)})
          </span>
        )}

        {/* Progress Bar */}
        <div className="flex-1 max-w-xs h-1.5 bg-neutral-800 rounded-full overflow-hidden shrink-0">
          {percent !== null ? (
            <div
              className="h-full bg-emerald-500 transition-all duration-150"
              style={{ width: `${percent}%` }}
            />
          ) : (
            <div className="h-full bg-emerald-500 w-1/3 animate-pulse" />
          )}
        </div>

        {/* Current file / detail string */}
        <span className="text-neutral-400 truncate text-[11px] font-mono max-w-md">
          {progress.current}
        </span>
      </div>

      {/* Cancel Button */}
      {onCancel && (
        <button
          id="btn-cancel-job"
          onClick={onCancel}
          className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-neutral-800 hover:bg-red-950/60 hover:text-red-400 hover:border-red-900 border border-neutral-700 text-neutral-300 text-xs font-medium transition-colors"
        >
          <XCircle className="w-3.5 h-3.5" />
          <span>Cancel</span>
        </button>
      )}
    </div>
  );
};
