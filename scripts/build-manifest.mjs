// Rebuilds preload-images/manifest.js from the files in preload-images/.
//   node scripts/build-manifest.mjs
// New image files are added to the tray. Entries you have already given a
// grid position ({ "file": ..., "x": ..., "y": ... }) keep it. Entries whose
// file no longer exists are dropped.
import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "preload-images");
const manifestPath = join(dir, "manifest.js");

const files = readdirSync(dir)
  .filter((f) => /\.(png|svg|jpe?g|jfif|webp|gif|avif|bmp|ico)$/i.test(f))
  .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

const placed = new Map();
if (existsSync(manifestPath)) {
  const text = readFileSync(manifestPath, "utf8");
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  try {
    for (const entry of JSON.parse(text.slice(start, end + 1))) {
      if (entry && typeof entry === "object" && entry.file) placed.set(entry.file, entry);
    }
  } catch {
    console.warn("Could not read the existing manifest; grid positions were not carried over.");
  }
}

const lines = files.map((f) => "  " + JSON.stringify(placed.get(f) ?? f));
const out = `// Images that load with the page. Regenerate with: node scripts/build-manifest.mjs
//   "file.png"                            -> starts in the tray
//   { "file": "file.png", "x": 1, "y": 1 } -> starts on the grid (1-based, from the bottom-left)
// Keep the list valid JSON (double quotes, no trailing comma).
window.GRID_PRELOAD = [
${lines.join(",\n")}
];
`;
writeFileSync(manifestPath, out);
console.log(`Wrote ${files.length} entries to preload-images/manifest.js (${placed.size} with grid positions).`);
