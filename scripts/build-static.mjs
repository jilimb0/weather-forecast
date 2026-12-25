import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { PUBLIC_DIRECTORIES, PUBLIC_FILES } = require("../src/static-assets.js");

/** Copies the browser-facing files into a clean publish directory (no bundling). */
export function buildStaticSite({ rootDir, outDir }) {
  fs.rmSync(outDir, { recursive: true, force: true });
  for (const entry of [...PUBLIC_FILES, ...PUBLIC_DIRECTORIES]) {
    fs.cpSync(path.join(rootDir, entry), path.join(outDir, entry), {
      recursive: true,
      filter: (source) => path.basename(source) !== ".DS_Store",
    });
  }
}

const scriptPath = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  const rootDir = path.join(path.dirname(scriptPath), "..");
  buildStaticSite({ rootDir, outDir: path.join(rootDir, "dist") });
}
