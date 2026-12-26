import { build } from "esbuild";
import { cp, mkdir } from "node:fs/promises";

await mkdir("dist/web", { recursive: true });

await Promise.all([
  build({
    entryPoints: ["src/server/main.ts"],
    outfile: "dist/server.js",
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    packages: "external",
    banner: { js: "#!/usr/bin/env node" },
  }),
  build({
    entryPoints: ["src/web/app.ts"],
    outfile: "dist/web/app.js",
    bundle: true,
    format: "iife",
    target: "es2022",
    sourcemap: true,
  }),
  build({
    entryPoints: ["src/inject/couch.ts"],
    outfile: "dist/couch.js",
    bundle: true,
    format: "iife",
    target: "es2022",
  }),
  cp("src/web/index.html", "dist/web/index.html"),
  cp("src/web/style.css", "dist/web/style.css"),
]);
