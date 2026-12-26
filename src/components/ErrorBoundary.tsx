import React from "react";
import { AlertTriangle, Check, Copy, RefreshCw, RotateCw } from "lucide-react";

interface ErrorBoundaryProps {
  children: React.ReactNode;
  label?: string;
  fullScreen?: boolean;
  /** When this changes, an error is forgotten and the content tried again. */
  resetKey?: unknown;
}

interface ErrorBoundaryState {
  error: Error | null;
  copied: boolean;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { error: null, copied: false };
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error(`[ErrorBoundary${this.props.label ? `:${this.props.label}` : ""}]`, error, info);
  }

  componentDidUpdate(prev: ErrorBoundaryProps): void {
    if (this.state.error && prev.resetKey !== this.props.resetKey) {
      this.setState({ error: null, copied: false });
    }
  }

  private handleCopy = async () => {
    const { error } = this.state;
    if (!error) return;
    const text = error.stack ? `${error.message}\n\n${error.stack}` : error.message;
    try {
      await navigator.clipboard.writeText(text);
      this.setState({ copied: true });
      setTimeout(() => this.setState({ copied: false }), 1800);
    } catch {
      /* clipboard may be unavailable */
    }
  };

  render(): React.ReactNode {
    const { error, copied } = this.state;
    if (!error) return this.props.children;

    const { label, fullScreen } = this.props;
    return (
      <div
        role="alert"
        className={`${
          fullScreen ? "h-screen w-screen" : "flex-1 min-h-0 w-full"
        } flex items-center justify-center bg-neutral-950 text-neutral-100 p-6`}
      >
        <div className="max-w-lg w-full rounded-2xl bg-neutral-900 border border-neutral-800 p-6 shadow-2xl space-y-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-red-950/70 border border-red-800 flex items-center justify-center text-red-400 shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-semibold text-neutral-100">
                Something went wrong{label ? ` on ${label}` : ""}
              </h2>
              <p className="text-xs text-neutral-400 mt-1 leading-relaxed">
                The rest of Arkiv still works. You can try again or reload the window.
              </p>
            </div>
          </div>

          <p className="text-xs font-mono text-red-300 bg-red-950/40 border border-red-900/70 rounded-lg px-3 py-2 break-words">
            {error.message || "Unexpected error"}
          </p>

          {error.stack && (
            <details className="text-xs text-neutral-400">
              <summary className="cursor-pointer hover:text-neutral-200 select-none">
                Technical details
              </summary>
              <pre className="mt-2 p-3 rounded-lg bg-neutral-950 border border-neutral-800 font-mono text-[12px] text-neutral-400 max-h-48 overflow-auto whitespace-pre-wrap break-all">
                {error.stack}
              </pre>
            </details>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => this.setState({ error: null, copied: false })}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white transition-colors cursor-pointer"
            >
              <RotateCw className="w-3.5 h-3.5" />
              Try again
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-xs font-medium text-neutral-200 transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Reload window
            </button>
            <button
              type="button"
              onClick={() => void this.handleCopy()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs text-neutral-400 hover:text-neutral-200 hover:bg-neutral-800/70 transition-colors cursor-pointer ml-auto"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? "Copied" : "Copy details"}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
