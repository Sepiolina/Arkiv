import React, { useEffect, useRef, useState } from "react";
import { cancelScan, isTauri } from "../api";
import { Progress } from "../types";
import { JobBar } from "./JobBar";

/**
 * Owns the scan-progress state so frequent progress events only re-render
 * this bar, not the whole application.
 */
export const LiveJobBar: React.FC = () => {
  const [progress, setProgress] = useState<Progress | null>(null);
  const jobIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let hideTimer: ReturnType<typeof setTimeout> | undefined;

    import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<Progress>("progress", (event) => {
          const p = event.payload;
          if (hideTimer) clearTimeout(hideTimer);
          setProgress(p);
          if (p.jobId) jobIdRef.current = p.jobId;
          if (p.phase === "completed" || p.phase === "cancelled" || p.phase === "error") {
            jobIdRef.current = null;
            // Keep errors visible a little longer so they can be read.
            hideTimer = setTimeout(() => setProgress(null), p.phase === "error" ? 8000 : 2500);
          }
        })
      )
      .then((fn) => {
        // The component may have unmounted while the listener was registering.
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch((err) => console.warn("Progress listener unavailable:", err));

    return () => {
      disposed = true;
      if (hideTimer) clearTimeout(hideTimer);
      unlisten?.();
    };
  }, []);

  const handleCancel = async () => {
    const id = jobIdRef.current;
    jobIdRef.current = null;
    setProgress(null);
    if (id) {
      try {
        await cancelScan(id);
      } catch (err) {
        console.error("Cancel failed:", err);
      }
    }
  };

  return <JobBar progress={progress} onCancel={handleCancel} />;
};
