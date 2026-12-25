/**
 * The only repository files that may be served to browsers: Netlify publishes them from `dist/`
 * (scripts/build-static.mjs) and the Hono server serves them directly (src/server.js).
 */
const PUBLIC_FILES = [
  "index.html",
  "llms.txt",
  "manifest.webmanifest",
  "robots.txt",
  "sitemap.xml",
  "sw.js",
  "scripts/app.mjs",
  "scripts/skycons.js",
  "scripts/switcher.js",
];
const PUBLIC_DIRECTORIES = ["assets", "style"];

function isPublicAssetPath(urlPath) {
  const relativePath = urlPath.replace(/^\/+/, "");
  return (
    PUBLIC_FILES.includes(relativePath) ||
    PUBLIC_DIRECTORIES.some((directory) => relativePath.startsWith(`${directory}/`))
  );
}

module.exports = { PUBLIC_FILES, PUBLIC_DIRECTORIES, isPublicAssetPath };
