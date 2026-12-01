import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let checked = 0;
for (const directory of ["server", "scripts", "public"]) {
  for (const name of readdirSync(path.join(root, directory))) {
    if (!/\.(mjs|js)$/.test(name)) continue;
    const result = spawnSync(process.execPath, ["--check", path.join(root, directory, name)], { stdio: "inherit" });
    if (result.status !== 0) process.exit(result.status || 1);
    checked++;
  }
}
console.log(`${checked} JavaScript files checked.`);
