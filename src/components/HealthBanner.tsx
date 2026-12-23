import React, { useState } from "react";
import { AlertTriangle, RotateCw, X } from "lucide-react";
import { checkHealthNow, useHealth } from "../health";

interface HealthBannerProps {
  onOpenSettings: () => void;
}

export const HealthBanner: React.FC<HealthBannerProps> = ({ onOpenSettings }) => {
  const { catalogError, saveError } = useHealth();
  const [dismissedMsg, setDismissedMsg] = useState<string | null>(null);

  const activeMsg = catalogError || saveError;
  if (!activeMsg || activeMsg === dismissedMsg) return null;

  const isOpenError = !!catalogError;
  return (
    <div
      role="alert"
      className="shrink-0 flex items-center gap-3 px-4 py-2 bg-red-950/90 border-b border-red-800 text-xs text-red-100"
    >
      <AlertTriangle className="w-4 h-4 shrink-0 text-red-400" />
      <span className="flex-1 min-w-0 break-words">
        {isOpenError
          ? `Arkiv couldn't open your catalog (${catalogError}), so it's running without saving. Changes made now will be lost when you quit.`
          : `Arkiv couldn't save your latest change (${saveError}). Make sure the drive is connected and has free space.`}
      </span>
      <div className="flex items-center gap-2 shrink-0">
        {isOpenError && (
          <button
            type="button"
            onClick={onOpenSettings}
            className="px-2.5 py-1 rounded bg-red-900/70 hover:bg-red-800 border border-red-700 font-medium text-red-100 transition-colors cursor-pointer"
          >
            Open Settings
          </button>
        )}
        <button
          type="button"
          onClick={() => void checkHealthNow()}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-red-900/70 hover:bg-red-800 border border-red-700 font-medium text-red-100 transition-colors cursor-pointer"
        >
          <RotateCw className="w-3 h-3" />
          Check again
        </button>
        <button
          type="button"
          onClick={() => setDismissedMsg(activeMsg)}
          aria-label="Dismiss warning"
          className="p-1 rounded text-red-300 hover:text-white hover:bg-red-900/60 transition-colors cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
