import { fileURLToPath } from "node:url";
import { isAbsolute, resolve, relative } from "node:path";
import { defineConfig, externalizeDepsPlugin, loadEnv } from "electron-vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const project = resolve(root, "standalone");

function standaloneBoundary() {
  return {
    name: "roundhouse-standalone-boundary",
    enforce: "pre",
    load(id) {
      const clean = id.split("?")[0];
      if (!isAbsolute(clean)) return null;
      const path = relative(root, clean).replaceAll("\\", "/");
      if (path === ".." || path.startsWith("../") || isAbsolute(path)) return null;
      if (!/^(?:standalone|node_modules|native|resources)\//i.test(path))
        this.error(`Roundhouse cannot bundle files from outside the application and its resources: ${path}`);
      return null;
    },
  };
}

export default defineConfig(({ mode }) => {
  const registrations = loadEnv(mode, root, "ROUNDHOUSE_");
  const define = {};
  for (const key of ["ROUNDHOUSE_TWITCH_CLIENT_ID", "ROUNDHOUSE_YOUTUBE_CLIENT_ID", "ROUNDHOUSE_YOUTUBE_CLIENT_SECRET"]) {
    const value = process.env[key] || registrations[key];
    if (value) define[`process.env.${key}`] = JSON.stringify(value);
  }
  return {
    main: {
      define,
      build: {
        outDir: resolve(project, "out/main"),
        rollupOptions: { input: resolve(project, "main/index.mjs"), output: { entryFileNames: "index.js" } },
      },
      plugins: [standaloneBoundary(), externalizeDepsPlugin({ exclude: ["electron-store"] })],
    },
    preload: {
      build: {
        outDir: resolve(project, "out/preload"),
        rollupOptions: { input: resolve(project, "preload/index.mjs"), output: { entryFileNames: "index.js" } },
      },
      plugins: [standaloneBoundary(), externalizeDepsPlugin()],
    },
    renderer: {
      root: resolve(project, "renderer"),
      base: "./",
      publicDir: false,
      build: { outDir: resolve(project, "out/renderer"), rollupOptions: { input: resolve(project, "renderer/index.html") } },
      plugins: [standaloneBoundary(), react(), tailwindcss(), {
        name: "roundhouse-development-csp",
        transformIndexHtml(html, context) {
          return context.server ? html.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'").replace("connect-src 'self'", "connect-src 'self' ws://localhost:* ws://127.0.0.1:*") : html;
        },
      }],
    },
  };
});
