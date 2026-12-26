import React from "react";
import { FolderOpen } from "lucide-react";

interface EmptyProps {
  title?: string;
  description?: string;
  action?: {
    label: string;
    onClick: () => void;
    /** Show as the page's main call to action. */
    primary?: boolean;
    disabled?: boolean;
  };
  /** Small print under the action. */
  note?: string;
  icon?: React.ComponentType<{ className?: string }>;
}

export const Empty: React.FC<EmptyProps> = ({
  title = "No files found",
  description = "No items match your query or this directory is empty.",
  action,
  note,
  icon: Icon = FolderOpen,
}) => {
  return (
    <div className="flex flex-col items-center justify-center py-16 px-4 text-center select-none w-full">
      <div className="w-12 h-12 rounded-xl bg-neutral-900 border border-neutral-800 flex items-center justify-center text-neutral-500 mb-3 shadow-inner">
        <Icon className="w-6 h-6" />
      </div>
      <h3 className="text-sm font-semibold text-neutral-200">{title}</h3>
      <p className="text-xs text-neutral-400 max-w-sm mt-1 mb-4 leading-relaxed">
        {description}
      </p>
      {action && (
        <button
          type="button"
          onClick={action.onClick}
          disabled={action.disabled}
          className={
            action.primary
              ? "inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white shadow-sm transition-colors disabled:opacity-50"
              : "inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-xs font-medium text-neutral-200 transition-colors disabled:opacity-50"
          }
        >
          {action.label}
        </button>
      )}
      {note && <p className="text-[12px] text-neutral-500 max-w-sm mt-3 leading-relaxed">{note}</p>}
    </div>
  );
};
