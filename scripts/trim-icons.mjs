// `tauri icon` also writes phone icons; Arkiv is a desktop app.
import { rmSync } from "node:fs";
for (const extra of ["android", "ios", "64x64.png"]) {
  rmSync(new URL(`../src-tauri/icons/${extra}`, import.meta.url), { recursive: true, force: true });
}
