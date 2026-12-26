import React from "react";

const NAME_WIDTHS = [72, 55, 84, 40, 63, 77, 48, 90, 58, 69];

export const Skeleton: React.FC<{ className?: string; style?: React.CSSProperties }> = ({
  className = "",
  style,
}) => <div aria-hidden="true" style={style} className={`skeleton rounded ${className}`} />;

export const SkeletonTableRow: React.FC<{ index: number; showCheckbox?: boolean }> = ({
  index,
  showCheckbox = true,
}) => {
  const widthPct = NAME_WIDTHS[index % NAME_WIDTHS.length];
  return (
    <div
      aria-hidden="true"
      className="h-9 flex items-center px-3 border-b border-neutral-900/60"
    >
      {showCheckbox && (
        <div className="w-8 flex items-center justify-center shrink-0">
          <Skeleton className="w-3.5 h-3.5 rounded-sm" />
        </div>
      )}
      <div className="flex-1 flex items-center gap-2 px-2 min-w-0">
        <Skeleton className="w-4 h-4 shrink-0 rounded-sm" />
        <Skeleton className="h-3" style={{ width: `${widthPct}%`, maxWidth: "24rem" }} />
      </div>
      <div className="w-24 shrink-0 flex items-center justify-end px-2">
        <Skeleton className="h-3 w-14" />
      </div>
      <div className="w-40 shrink-0 hidden @xl:flex items-center justify-end px-2">
        <Skeleton className="h-3 w-24" />
      </div>
      <div className="w-20 shrink-0" />
    </div>
  );
};

export const TableSkeleton: React.FC<{ rows?: number; showCheckbox?: boolean }> = ({
  rows = 14,
  showCheckbox = true,
}) => (
  <div
    role="status"
    aria-busy="true"
    aria-label="Loading files"
    className="late @container flex-1 flex flex-col min-h-0 bg-neutral-950 border border-neutral-800/80 rounded-lg overflow-hidden select-none"
  >
    <span className="sr-only">Loading files…</span>
    <div className="h-9 px-3 bg-neutral-900/90 border-b border-neutral-800 flex items-center shrink-0">
      {showCheckbox && (
        <div className="w-8 flex items-center justify-center shrink-0">
          <Skeleton className="w-3.5 h-3.5 rounded-sm" />
        </div>
      )}
      <div className="flex-1 px-2">
        <Skeleton className="h-3 w-16" />
      </div>
      <div className="w-24 flex justify-end px-2">
        <Skeleton className="h-3 w-10" />
      </div>
      <div className="w-40 hidden @xl:flex justify-end px-2">
        <Skeleton className="h-3 w-16" />
      </div>
      <div className="w-20 shrink-0" />
    </div>
    <div className="flex-1 overflow-hidden">
      {Array.from({ length: rows }, (_, i) => (
        <SkeletonTableRow key={i} index={i} showCheckbox={showCheckbox} />
      ))}
    </div>
  </div>
);

export const SkeletonCard: React.FC = () => (
  <div
    aria-hidden="true"
    className="flex flex-col rounded-lg border border-neutral-800/70 p-2 bg-neutral-900/60"
  >
    <Skeleton className="w-full h-24 rounded mb-2" />
    <Skeleton className="h-3 w-3/4 mb-1.5" />
    <div className="flex items-center justify-between gap-2">
      <Skeleton className="h-2.5 w-10" />
      <Skeleton className="h-2.5 w-12" />
    </div>
  </div>
);

export const GridSkeleton: React.FC<{ count?: number }> = ({ count = 12 }) => (
  <div
    role="status"
    aria-busy="true"
    aria-label="Loading files"
    className="late flex-1 min-h-0 overflow-hidden p-3 bg-neutral-950 border border-neutral-800/80 rounded-lg select-none"
  >
    <span className="sr-only">Loading files…</span>
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-3">
      {Array.from({ length: count }, (_, i) => (
        <SkeletonCard key={i} />
      ))}
    </div>
  </div>
);

export const ListSkeleton: React.FC<{ rows?: number; label?: string }> = ({
  rows = 5,
  label = "Loading",
}) => (
  <div
    role="status"
    aria-busy="true"
    aria-label={label}
    className="late flex flex-col gap-2 w-full select-none"
  >
    <span className="sr-only">{label}…</span>
    {Array.from({ length: rows }, (_, i) => (
      <div
        key={i}
        aria-hidden="true"
        className="flex items-center gap-3 p-3 rounded-lg border border-neutral-800/70 bg-neutral-900/60"
      >
        <Skeleton className="w-9 h-9 rounded-full shrink-0" />
        <div className="flex-1 min-w-0 space-y-2">
          <Skeleton className="h-3" style={{ width: `${NAME_WIDTHS[i % NAME_WIDTHS.length]}%`, maxWidth: "18rem" }} />
          <Skeleton className="h-2.5 w-1/3 max-w-[10rem]" />
        </div>
      </div>
    ))}
  </div>
);

export const PageSkeleton: React.FC = () => (
  <div className="late flex-1 flex flex-col min-h-0 p-3 gap-3 bg-neutral-950">
    <div
      aria-hidden="true"
      className="h-10 rounded-lg border border-neutral-800/80 bg-neutral-900/60 px-3 flex items-center gap-3 shrink-0"
    >
      <Skeleton className="h-4 w-32" />
      <Skeleton className="h-6 flex-1 max-w-xs" />
      <div className="ml-auto flex items-center gap-2">
        <Skeleton className="h-6 w-16" />
        <Skeleton className="h-6 w-20" />
      </div>
    </div>
    <TableSkeleton rows={12} />
  </div>
);

export const TopProgress: React.FC<{ label?: string }> = ({ label = "Refreshing" }) => (
  <div
    role="progressbar"
    aria-label={label}
    className="h-0.5 w-full overflow-hidden bg-neutral-800/60 shrink-0"
  >
    <div className="progress-indeterminate h-full w-1/3 bg-emerald-500" />
  </div>
);
