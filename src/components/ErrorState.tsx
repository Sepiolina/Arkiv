import React, { useState } from "react";
import { AlertTriangle, Check, Copy, RotateCw } from "lucide-react";

interface ErrorStateProps {
  title: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
  compact?: boolean;
}

export const ErrorState: React.FC<ErrorStateProps> = ({
  title,
  message,
  onRetry,
  retryLabel = "Try again",
  compact = false,
}) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(message);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* clipboard may be unavailable */
    }
  };

  if (compact) {
    return (
      <div
        role="alert"
        className="flex items-center gap-2.5 bg-red-950/60 border border-red-800 text-red-200 text-xs rounded-md px-3 py-1.5 w-full"
      >
        <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-red-400" />
        <span className="flex-1 min-w-0 truncate" title={message}>
          {message}
        </span>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-900/70 hover:bg-red-800/80 border border-red-700 text-red-100 font-medium shrink-0 transition-colors cursor-pointer"
          >
            <RotateCw className="w-3 h-3" />
            {retryLabel}
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      role="alert"
      className="flex-1 flex flex-col items-center justify-center py-14 px-4 text-center w-full"
    >
      <div className="w-12 h-12 rounded-xl bg-red-950/70 border border-red-800/80 flex items-center justify-center text-red-400 mb-3">
        <AlertTriangle className="w-6 h-6" />
      </div>
      <h3 className="text-sm font-semibold text-neutral-100">{title}</h3>
      <p className="text-xs text-neutral-400 max-w-md mt-1.5 mb-4 leading-relaxed break-words">
        {message}
      </p>
      <div className="flex items-center gap-2">
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-xs font-medium text-neutral-100 transition-colors cursor-pointer"
          >
            <RotateCw className="w-3.5 h-3.5" />
            {retryLabel}
          </button>
        )}
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800/70 transition-colors cursor-pointer"
        >
          {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
          {copied ? "Copied" : "Copy details"}
        </button>
      </div>
    </div>
  );
};
