import React from "react";
import { AlertTriangle, Check, ExternalLink, Info } from "lucide-react";

/**
 * The building blocks of the Settings page, so every setting looks and reads
 * the same: a name you can read, one plain sentence, and the control on the right.
 */

export const Section: React.FC<{
  id?: string;
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  description?: React.ReactNode;
  children: React.ReactNode;
}> = ({ id, icon: Icon, title, description, children }) => (
  <section id={id} aria-labelledby={id ? `${id}-title` : undefined} className="bg-neutral-900 border border-neutral-800 rounded-xl">
    <header className="flex items-start gap-3 px-5 pt-4 pb-3">
      <span className="mt-0.5 w-8 h-8 shrink-0 rounded-lg bg-emerald-950/60 border border-emerald-900/60 flex items-center justify-center">
        <Icon className="w-4 h-4 text-emerald-400" />
      </span>
      <div className="min-w-0">
        <h2 id={id ? `${id}-title` : undefined} className="text-[15px] font-semibold text-neutral-100">
          {title}
        </h2>
        {description && <p className="mt-0.5 text-[13px] leading-relaxed text-neutral-400">{description}</p>}
      </div>
    </header>
    <div className="divide-y divide-neutral-800 border-t border-neutral-800">{children}</div>
  </section>
);

/** One setting: what it is on the left, what to do about it on the right. Anything below goes in `children`. */
export const Row: React.FC<{
  title: React.ReactNode;
  description?: React.ReactNode;
  control?: React.ReactNode;
  children?: React.ReactNode;
}> = ({ title, description, control, children }) => (
  <div className="px-5 py-4 space-y-3">
    {(title || control) && (
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-64">
          <div className="text-sm font-medium text-neutral-100">{title}</div>
          {description && <div className="mt-0.5 text-[13px] leading-relaxed text-neutral-400">{description}</div>}
        </div>
        {control && <div className="flex flex-wrap items-center gap-2 shrink-0">{control}</div>}
      </div>
    )}
    {children}
  </div>
);

/** An on/off switch that says which it is, also in light mode and for people who don't see colors. */
export const Switch: React.FC<{ on: boolean; onChange: (on: boolean) => void; label: string; id?: string; disabled?: boolean }> = ({
  on,
  onChange,
  label,
  id,
  disabled,
}) => (
  <button
    id={id}
    type="button"
    role="switch"
    aria-checked={on}
    aria-label={label}
    disabled={disabled}
    onClick={() => onChange(!on)}
    className="group inline-flex items-center gap-2.5 rounded-full cursor-pointer disabled:cursor-default disabled:opacity-50"
  >
    <span className={`w-7 text-right text-[13px] font-medium ${on ? "text-emerald-400" : "text-neutral-400"}`}>{on ? "On" : "Off"}</span>
    <span className={`relative w-11 h-6 shrink-0 rounded-full transition-colors ${on ? "bg-emerald-600" : "bg-neutral-500"}`}>
      <span
        className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow-sm transition-transform ${on ? "translate-x-5" : ""}`}
      />
    </span>
  </button>
);

type Tone = "primary" | "secondary" | "danger" | "quiet";
const TONES: Record<Tone, string> = {
  primary: "bg-emerald-600 hover:bg-emerald-500 border-emerald-600 font-semibold",
  secondary: "bg-neutral-850 hover:bg-neutral-800 border-neutral-700 text-neutral-100",
  danger: "bg-neutral-850 hover:bg-red-950/60 border-red-800/70 text-red-400",
  quiet: "bg-transparent hover:bg-neutral-850 border-transparent text-neutral-300",
};

export const Button: React.FC<
  React.ButtonHTMLAttributes<HTMLButtonElement> & { tone?: Tone; icon?: React.ComponentType<{ className?: string }> }
> = ({ tone = "secondary", icon: Icon, className = "", children, type = "button", style, ...props }) => (
  <button
    type={type}
    {...props}
    // White stays white on green, in both themes.
    style={tone === "primary" ? { color: "#fff", ...style } : style}
    className={`inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border text-[13px] font-medium transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-default whitespace-nowrap ${TONES[tone]} ${className}`}
  >
    {Icon && <Icon className="w-4 h-4 shrink-0" />}
    {children}
  </button>
);

/** A folder or file, written out in full so it can be read, with a button to open it. */
export const PathBox: React.FC<{ path: string; onOpen?: () => void; label?: string }> = ({ path, onOpen, label }) => (
  <div className="flex items-center gap-2 rounded-lg bg-neutral-950 border border-neutral-800 pl-3 pr-1.5 py-1.5">
    <code className="flex-1 min-w-0 py-1 text-[13px] font-mono text-neutral-100 break-all" title={path}>
      {path || "…"}
    </code>
    {onOpen && (
      <Button tone="quiet" icon={ExternalLink} onClick={onOpen} aria-label={label ?? `Open ${path}`} className="px-2.5 py-1.5">
        Open
      </Button>
    )}
  </div>
);

/** A short fact with a mark that isn't only a color. */
export const Fact: React.FC<{ tone: "ok" | "warn" | "plain"; children: React.ReactNode }> = ({ tone, children }) => (
  <span
    className={`inline-flex items-center gap-1.5 text-[13px] ${
      tone === "ok" ? "text-emerald-400" : tone === "warn" ? "text-amber-400" : "text-neutral-400"
    }`}
  >
    {tone === "ok" ? (
      <Check aria-hidden="true" className="w-4 h-4 shrink-0" />
    ) : tone === "warn" ? (
      <AlertTriangle aria-hidden="true" className="w-4 h-4 shrink-0" />
    ) : (
      <Info aria-hidden="true" className="w-4 h-4 shrink-0" />
    )}
    {children}
  </span>
);

export const field =
  "w-full min-w-0 px-3 py-2 rounded-lg bg-neutral-950 border border-neutral-700 text-[13px] text-neutral-100 placeholder-neutral-500 focus:outline-hidden focus:border-emerald-500 transition-colors";

export const Label: React.FC<{ htmlFor: string; children: React.ReactNode; hint?: string }> = ({ htmlFor, children, hint }) => (
  <label htmlFor={htmlFor} className="block mb-1.5">
    <span className="text-[13px] font-medium text-neutral-200">{children}</span>
    {hint && <span className="ml-2 text-[12px] text-neutral-500">{hint}</span>}
  </label>
);
