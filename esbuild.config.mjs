import esbuild from "esbuild";
import process from "process";
import { builtinModules } from "node:module";
import { readFileSync } from "node:fs";

const production = process.argv[2] === "production";
const yamlLicense = readFileSync(new URL("node_modules/yaml/LICENSE", import.meta.url), "utf8").trim();
const banner = `/*
Zotero Atomic. Derived from Zotero Highlights Sync, Copyright (c) 2026 Timur (MIT).
https://github.com/jesterspot1-svg/zotero-highlights-sync

Bundled YAML library license:
${yamlLicense}
*/`;

const context = await esbuild.context({
  banner: {
    js: banner
  },
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: [
    "obsidian",
    "electron",
    "@codemirror/autocomplete",
    "@codemirror/collab",
    "@codemirror/commands",
    "@codemirror/language",
    "@codemirror/lint",
    "@codemirror/search",
    "@codemirror/state",
    "@codemirror/view",
    "@lezer/common",
    "@lezer/highlight",
    "@lezer/lr",
    ...builtinModules
  ],
  platform: "node",
  format: "cjs",
  target: "es2021",
  logLevel: "info",
  sourcemap: production ? false : "inline",
  treeShaking: true,
  outfile: "main.js",
  minify: production
});

if (production) {
  await context.rebuild();
  await context.dispose();
} else {
  await context.watch();
}
