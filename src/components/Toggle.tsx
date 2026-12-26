import React from "react";

/** An on/off switch with its words next to it; clicking the words works too. */
export const Toggle: React.FC<{ on: boolean; onChange: (v: boolean) => void; label: string; hint?: string }> = ({ on, onChange, label, hint }) => (
  <label className="flex items-start gap-3 cursor-pointer select-none">
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={`mt-0.5 w-9 h-5 shrink-0 rounded-full transition-colors relative ${on ? "bg-emerald-600" : "bg-neutral-700"}`}
    >
      <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all ${on ? "left-[18px]" : "left-0.5"}`} />
    </button>
    <span className="min-w-0">
      <span className="block text-xs text-neutral-200">{label}</span>
      {hint && <span className="block text-[11px] text-neutral-500">{hint}</span>}
    </span>
  </label>
);
