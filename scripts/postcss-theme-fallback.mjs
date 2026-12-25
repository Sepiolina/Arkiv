/**
 * See-through theme colors (`bg-neutral-900/60`) for web viewers that don't know
 * CSS `color-mix()`: WebView2/Chromium before 111 and WebKit before 16.2.
 *
 * Tailwind writes a fixed dark color as the fallback for those, so the light
 * theme came out as dark slabs with unreadable text. This makes the fallback
 * follow the theme:
 *   - next to every `--color-x: #rrggbb` override in a theme block it adds
 *     `--rgb-x: r g b`
 *   - and turns the fixed fallback into `rgb(var(--rgb-x, <dark r g b>) / 60%)`.
 *
 * Newer viewers keep using `color-mix()`, so nothing changes for them.
 */
const THEME_BLOCK = /\[data-theme=["']?light["']?\]/;
const MIX = /color-mix\(\s*in \w+\s*,\s*var\(--color-([\w-]+)(?:,[^)]*)?\)\s*([\d.]+)%\s*,\s*transparent\s*\)/;
const HEX = /^#([0-9a-f]{3,8})$/i;

/** "#fff", "#ffffff" or either with alpha -> "255 255 255". */
export function hexToRgb(hex) {
  const m = HEX.exec(hex.trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 5 || h.length === 7) return null;
  if (h.length < 6) h = [...h].map((c) => c + c).join("");
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).join(" ");
}

/** The fixed fallback that belongs to a `color-mix()` declaration. */
function findFallback(decl) {
  const same = (node) => node?.type === "decl" && node.prop === decl.prop && HEX.test(node.value);
  let at = decl.parent;
  while (at && !(at.type === "atrule" && at.name === "supports")) at = at.parent;
  if (!at) return null;
  // `.a { color: #hex; @supports (…) { color: color-mix(…) } }`
  const nested = at.parent?.type === "rule" ? at.parent.nodes.find(same) : null;
  if (nested) return nested;
  // `.a { color: #hex } @supports (…) { .a { color: color-mix(…) } }`
  const before = at.prev();
  return before?.type === "rule" && before.selector === decl.parent.selector ? (before.nodes.find(same) ?? null) : null;
}

export default function themeFallback() {
  return {
    postcssPlugin: "arkiv-theme-fallback",
    OnceExit(root) {
      const themed = new Set();
      root.walkRules(THEME_BLOCK, (rule) => {
        rule.each((d) => {
          if (d.type !== "decl" || !d.prop.startsWith("--color-")) return;
          const rgb = hexToRgb(d.value);
          if (!rgb) return;
          const name = d.prop.slice("--color-".length);
          themed.add(name);
          d.cloneAfter({ prop: `--rgb-${name}`, value: rgb });
        });
      });
      root.walkDecls((decl) => {
        const m = MIX.exec(decl.value);
        if (!m || !themed.has(m[1])) return;
        const fallback = findFallback(decl);
        if (!fallback) return;
        fallback.value = `rgb(var(--rgb-${m[1]}, ${hexToRgb(fallback.value)}) / ${m[2]}%)`;
      });
    },
  };
}
themeFallback.postcss = true;
