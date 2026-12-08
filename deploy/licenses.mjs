import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
const notices = [];
async function walk(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const p = path.join(dir, e.name);
    if (e.name.startsWith("@")) {
      await walk(p);
      continue;
    }
    let pkg;
    try {
      pkg = JSON.parse(await readFile(path.join(p, "package.json"), "utf8"));
    } catch {
      continue;
    }
    for (const f of await readdir(p)) {
      if (/^(license|copying|ofl)(\.|$)/i.test(f)) {
        try {
          notices.push(
            `\n--- ${pkg.name}@${pkg.version} / ${f} ---\n` +
              (await readFile(path.join(p, f), "utf8")),
          );
        } catch {}
      }
    }
  }
}
await walk("node_modules");
await writeFile("web/dist/assets/DEPENDENCY-LICENSES.txt", notices.join("\n"));
