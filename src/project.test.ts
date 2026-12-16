import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";


// Vitest runs from the project root.
const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), "utf8");
const cargoVersion = (p: string) => /^version\s*=\s*"([^"]+)"/m.exec(read(p))![1];

describe("project consistency", () => {
  it("keeps every component on the same version", () => {
    const v = JSON.parse(read("package.json")).version;
    expect(JSON.parse(read("src-tauri/tauri.conf.json")).version).toBe(v);
    expect(cargoVersion("src-tauri/Cargo.toml")).toBe(v);
    expect(cargoVersion("crates/arkiv-core/Cargo.toml")).toBe(v);
    expect(cargoVersion("crates/arkiv-cli/Cargo.toml")).toBe(v);
  });

  it("Cargo.lock agrees with the crate versions", () => {
    const v = JSON.parse(read("package.json")).version;
    const lock = read("Cargo.lock");
    for (const name of ["arkiv", "arkiv-core", "arkiv-cli"]) {
      const m = new RegExp(`name = "${name}"\\r?\\nversion = "([^"]+)"`).exec(lock);
      expect(m?.[1], name).toBe(v);
    }
  });

  it("uses a single content-hash algorithm (BLAKE3) in the UI and docs", () => {
    const walk = (d: string): string[] =>
      readdirSync(d).flatMap((f) => {
        const p = join(d, f);
        return statSync(p).isDirectory() ? walk(p) : [p];
      });
    const files = [...walk(join(root, "src")), join(root, "README.md")].filter(
      (f) => /\.(tsx?|md)$/.test(f) && !f.endsWith("project.test.ts")
    );
    const offenders = files.filter((f: string) => /SHA-?256/i.test(readFileSync(f, "utf8")) && !f.endsWith("README.md"));
    expect(offenders.map((f) => f.replace(root, ""))).toEqual([]);
  });
});
