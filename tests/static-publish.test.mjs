import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildStaticSite } from "../scripts/build-static.mjs";

const require = createRequire(import.meta.url);
const { createApp } = require("../src/server");
const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

let outDir;

beforeEach(() => {
  outDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "weather-static-")), "dist");
});

afterEach(() => {
  fs.rmSync(path.dirname(outDir), { recursive: true, force: true });
});

describe("static publish directory", () => {
  it("contains only the files of the site itself", () => {
    buildStaticSite({ rootDir, outDir });

    const published = fs
      .readdirSync(outDir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) =>
        path.relative(outDir, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"),
      )
      .sort();

    expect(published).toEqual([
      "assets/icons/icon-192.svg",
      "assets/icons/icon-512.svg",
      "assets/og-weather.png",
      "index.html",
      "llms.txt",
      "manifest.webmanifest",
      "robots.txt",
      "scripts/app.mjs",
      "scripts/skycons.js",
      "scripts/switcher.js",
      "sitemap.xml",
      "style/darkmode.css",
      "style/lightmode.css",
      "style/style.css",
      "sw.js",
    ]);
  });

  it("contains every file that the page and the service worker load", () => {
    buildStaticSite({ rootDir, outDir });

    const html = fs.readFileSync(path.join(rootDir, "index.html"), "utf8");
    const serviceWorker = fs.readFileSync(path.join(rootDir, "sw.js"), "utf8");
    const pageRefs = [...html.matchAll(/(?:src|href)="\.\/([^"]+)"/g)].map((m) => m[1]);
    const shellBlock = serviceWorker.match(/SHELL_ASSETS = \[([^\]]+)\]/)[1];
    const shellRefs = [...shellBlock.matchAll(/"\/([^"]+)"/g)].map((m) => m[1]);

    expect(pageRefs.length).toBeGreaterThan(0);
    expect(shellRefs.length).toBeGreaterThan(0);
    for (const ref of [...pageRefs, ...shellRefs]) {
      expect(fs.existsSync(path.join(outDir, ref)), ref).toBe(true);
    }
  });

  it("is what netlify.toml publishes", () => {
    const toml = fs.readFileSync(path.join(rootDir, "netlify.toml"), "utf8");
    expect(toml).toMatch(/^\s*publish = "dist"$/m);
    expect(toml).toMatch(/^\s*command = "node scripts\/build-static\.mjs"$/m);
  });
});

describe("Hono static files", () => {
  it("serves site files but not server sources or repository files", async () => {
    const app = createApp({ apiKey: "test-key" });

    for (const url of [
      "/style/style.css",
      "/scripts/app.mjs",
      "/sw.js",
      "/assets/icons/icon-192.svg",
    ]) {
      expect((await app.request(url)).status, url).toBe(200);
    }
    for (const url of [
      "/src/server.js",
      "/package.json",
      "/.env.example",
      "/docker-compose.yml",
      "/scripts/backup.sh",
      "/style/../package.json",
      "/style/%2e%2e%2fpackage.json",
    ]) {
      expect((await app.request(url)).status, url).toBe(404);
    }
  });
});
