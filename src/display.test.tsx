/** Arkiv has to look right on any PC: old web viewers, no emoji font, any OS. */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import postcss from "postcss";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS build script
import themeFallback, { hexToRgb } from "../scripts/postcss-theme-fallback.mjs";
import { GroupPicture, groupPicture, nextPicture } from "./components/GroupPicture";
import { canDrawArkiv, viewerUpdateHint } from "./platform";

const root = process.cwd();
const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.tsx?$/.test(f) && !/\.test\./.test(f) ? [p] : [];
  });

describe("pictures", () => {
  it("no emoji is ever put on screen (only GroupPicture knows them, as saved names)", () => {
    const bad = sources(join(root, "src")).filter(
      (p) => !p.endsWith("GroupPicture.tsx") && /\p{Emoji_Presentation}|\uFE0F/u.test(readFileSync(p, "utf8"))
    );
    expect(bad).toEqual([]);
  });

  it("every saved picture is drawn as an icon, unknown ones as a star", () => {
    const seen = new Set<string>();
    for (let id = "⭐"; !seen.has(id); id = nextPicture(id)) {
      seen.add(id);
      const { container } = render(<GroupPicture icon={id} />);
      expect(container.querySelector("svg")).toBeTruthy();
      expect(container.textContent).toBe("");
    }
    expect(seen.size).toBe(14);
    expect(groupPicture("🦠").id).toBe("⭐");
    expect(groupPicture(null).id).toBe("⭐");
  });

  it("the page icon exists", () => {
    const href = /rel="icon"[^>]*href="\/([^"]+)"/.exec(readFileSync(join(root, "index.html"), "utf8"))![1];
    expect(readFileSync(join(root, "public", href), "utf8")).toContain("<svg");
  });

  it("the app icon has every size Windows and macOS ask for", () => {
    const ico = readFileSync(join(root, "src-tauri/icons/icon.ico"));
    const sizes = Array.from({ length: ico.readUInt16LE(4) }, (_, i) => ico[6 + 16 * i] || 256);
    expect(sizes.sort((a, b) => a - b)).toEqual([16, 24, 32, 48, 64, 256]);
    const icns = readFileSync(join(root, "src-tauri/icons/icon.icns"));
    const types: string[] = [];
    for (let at = 8; at < icns.length; at += icns.readUInt32BE(at + 4)) types.push(icns.toString("latin1", at, at + 4));
    // 128, 256, 512 and 1024 px
    expect(types).toEqual(expect.arrayContaining(["ic07", "ic08", "ic09", "ic10"]));
  });
});

describe("colors", () => {
  it("every neutral shade used in a class is defined for both themes", () => {
    const css = readFileSync(join(root, "src/index.css"), "utf8");
    const used = new Set(sources(join(root, "src")).flatMap((p) => readFileSync(p, "utf8").match(/(?<=-)neutral-\d+/g) || []));
    for (const shade of used) expect(css.split(`--color-${shade}:`).length - 1, shade).toBe(2);
  });

  it("the system's own parts follow the theme", () => {
    const css = readFileSync(join(root, "src/index.css"), "utf8");
    expect(css).toMatch(/:root \{ color-scheme: dark; \}/);
    expect(css).toMatch(/data-theme="light"\][^{]*\{ color-scheme: light; \}/);
  });

  const run = (css: string) => postcss([themeFallback()]).process(css, { from: undefined }).css;
  const light = `[data-theme="light"] { --color-neutral-900: #fff; }`;
  const mix = (name: string) => `color-mix(in oklab, var(--color-${name}) 60%, transparent)`;

  it("see-through colors follow the theme without color-mix(), nested or flat", () => {
    const want = "background-color: rgb(var(--rgb-neutral-900, 15 17 19) / 60%)";
    const nested = run(`${light} .a { background-color: #0f111399; @supports (color: color-mix(in lab, red, red)) { background-color: ${mix("neutral-900")}; } }`);
    const flat = run(`${light} .a { background-color: #0f111399 } @supports (color: color-mix(in lab, red, red)) { .a { background-color: ${mix("neutral-900")} } }`);
    for (const out of [nested, flat]) {
      expect(out).toContain(want);
      expect(out).toContain("--rgb-neutral-900: 255 255 255");
      expect(out).toContain(mix("neutral-900"));
    }
  });

  it("leaves colors that are the same in both themes alone", () => {
    const css = `${light} .a { color: #00000099 } @supports (color: color-mix(in lab, red, red)) { .a { color: ${mix("black")} } }`;
    expect(run(css)).toContain("color: #00000099");
    expect(hexToRgb("#fff")).toBe("255 255 255");
    expect(hexToRgb("red")).toBeNull();
  });
});

describe("a web viewer that is too old", () => {
  it("is spotted and gets advice for its system", () => {
    expect(canDrawArkiv({})).toBe(false);
    expect(canDrawArkiv({ CSSLayerBlockRule: class {} })).toBe(true);
    expect(viewerUpdateHint("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toMatch(/WebView2/);
    expect(viewerUpdateHint("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toMatch(/Safari/);
    expect(viewerUpdateHint("Mozilla/5.0 (X11; Linux x86_64)")).toMatch(/WebKitGTK/);
  });
});
