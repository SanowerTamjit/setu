import { defineConfig } from "vite";

// Tauri expects a fixed port in dev and serves the built files from `dist` in release.
//
// `vite build --mode web` makes the web build in `dist-web`: the same UI for a
// gateway that serves it under a strict Content-Security-Policy (scripts, styles
// and connections from its own origin only). So no inline script, no module
// preload helper, and every font or image is a file, not a `data:` URL.
// `scripts/check-web-bundle.mjs` checks the result.
export default defineConfig(({ mode }) => {
  const web = mode === "web";
  return {
    clearScreen: false,
    server: {
      port: 1420,
      strictPort: true,
    },
    envPrefix: ["VITE_", "TAURI_ENV_"],
    define: web ? { "import.meta.env.VITE_SETU_PLATFORM": JSON.stringify("web") } : {},
    build: {
      target: "es2022",
      outDir: web ? "dist-web" : "dist",
      emptyOutDir: true,
      sourcemap: false,
      ...(web ? { assetsInlineLimit: 0, modulePreload: { polyfill: false } } : {}),
    },
  };
});
