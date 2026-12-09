// Writes paper_kite/web/BUILD_INFO.json: sha256 of every shipped web file plus the package
// versions, so --self-check on the target can tell a broken copy from a broken engine.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
const [out, work] = process.argv.slice(2);
const files = {};
function walk(dir) {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { walk(p); continue; }
    const rel = relative(out, p).split("\\").join("/");
    if (rel === "BUILD_INFO.json") continue;
    files[rel] = createHash("sha256").update(readFileSync(p)).digest("hex");
  }
}
walk(out);
const pkg = JSON.parse(readFileSync(join(work, "package.json"), "utf8"));
const info = { built: new Date().toISOString(), target: "chrome83", node: process.version,
  packages: pkg.dependencies, files };
writeFileSync(join(out, "BUILD_INFO.json"), JSON.stringify(info, null, 2) + "\n");
