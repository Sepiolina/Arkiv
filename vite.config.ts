/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

// Tauri expects a fixed port and must not clear its own terminal output.
const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 3000,
    strictPort: true,
    host: host || "0.0.0.0",
    watch: {
      // Rust sources are rebuilt by `tauri dev`; don't let Vite watch them.
      ignored: ["**/src-tauri/**", "**/crates/**", "**/target/**"],
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    css: false,
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  build: {
    outDir: "dist",
    // Tauri uses Chromium (Windows) / WebKit (macOS, Linux). Always build for both:
    // aiming at Safari alone leaves out the plain colors older Chromium needs.
    target: ["chrome105", "safari13"],
    chunkSizeWarningLimit: 1500,
  },
});
