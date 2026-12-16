import React, { useEffect, useMemo, useRef } from "react";
import { encodeQr } from "../qr";

interface QrCanvasProps {
  value: string;
  size?: number;
  label?: string;
}

/**
 * Renders an ISO/IEC 18004 QR code 100% offline onto a crisp high-DPI canvas
 * with a white quiet zone so phone cameras scan reliably in both dark and light themes.
 */
export const QrCanvas: React.FC<QrCanvasProps> = ({ value, size = 184, label = "Authenticator QR code" }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const qr = useMemo(() => {
    try {
      return encodeQr(value);
    } catch {
      return null;
    }
  }, [value]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !qr) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const quiet = 4;
    const totalModules = qr.size + quiet * 2;
    const dpr = typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 3) : 1;
    const pixelSize = Math.max(size, totalModules * 4);
    canvas.width = Math.round(pixelSize * dpr);
    canvas.height = Math.round(pixelSize * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Pure white quiet zone for high contrast on dark UIs.
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, pixelSize, pixelSize);

    const cell = pixelSize / totalModules;
    ctx.fillStyle = "#09090b";
    for (let r = 0; r < qr.size; r++) {
      for (let c = 0; c < qr.size; c++) {
        if (qr.modules[r * qr.size + c]) {
          const x = Math.floor((c + quiet) * cell);
          const y = Math.floor((r + quiet) * cell);
          const w = Math.ceil((c + quiet + 1) * cell) - x;
          const h = Math.ceil((r + quiet + 1) * cell) - y;
          ctx.fillRect(x, y, w, h);
        }
      }
    }
  }, [qr, size]);

  if (!qr) {
    return (
      <div className="p-3 rounded-lg border border-neutral-800 bg-neutral-950 text-xs text-neutral-400">
        QR preview unavailable — use the manual key below.
      </div>
    );
  }

  return (
    <div className="inline-flex p-2.5 rounded-xl bg-white border border-neutral-700/50 shadow-sm">
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={label}
        style={{ width: size, height: size, imageRendering: "pixelated" }}
      />
    </div>
  );
};
