import tailwindcss from "@tailwindcss/postcss";
import autoprefixer from "autoprefixer";
import themeFallback from "./scripts/postcss-theme-fallback.mjs";

/** @type {import('postcss-load-config').Config} */
const config = {
  // themeFallback works on what Tailwind wrote, so it comes after it.
  plugins: [tailwindcss(), themeFallback(), autoprefixer()],
};

export default config;
