import { build } from "esbuild";
import { mkdir, rm, copyFile, readFile, writeFile } from "node:fs/promises";
import { gzipSync, brotliCompressSync, constants } from "node:zlib";
await rm("web/dist", { recursive: true, force: true });
await mkdir("web/dist/assets", { recursive: true });
const result = await build({
  entryPoints: ["web/app.tsx"],
  bundle: true,
  minify: true,
  sourcemap: false,
  metafile: true,
  splitting: true,
  format: "esm",
  outdir: "web/dist/assets",
  entryNames: "app-[hash]",
  chunkNames: "chunk-[hash]",
  assetNames: "[name]-[hash]",
  publicPath: "/rooms/assets",
  loader: { ".woff2": "file", ".woff": "file", ".ttf": "file", ".svg": "file" },
  target: "es2022",
  plugins: [
    {
      name: "system-chinese-fonts",
      setup(build) {
        build.onLoad({ filter: /\.css$/ }, async (args) => {
          if (!args.path.includes("animal-island-ui")) return;
          const source = await readFile(args.path, "utf8");
          // Keep the component theme and Nunito. Full CJK faces cost >3 MB
          // on first paint; platform Chinese fonts provide the same glyphs.
          const contents = source.replace(/@font-face\s*\{[^}]*\}/g, (face) =>
            /font-family:\s*["']?Noto Sans SC/.test(face) ? "" : face,
          );
          return {
            contents,
            loader: "css",
            resolveDir: args.path.slice(0, args.path.lastIndexOf("/")),
          };
        });
      },
    },
  ],
});
const [entry, metadata] = Object.entries(result.metafile.outputs).find(
  ([, value]) => value.entryPoint === "web/app.tsx",
);
const url = (path) => path.replace("web/dist", "/rooms");
const preloads = metadata.imports
  .filter((item) => item.kind === "import-statement" && !item.external)
  .map((item) => `<link rel="modulepreload" href="${url(item.path)}" />`)
  .join("\n");
const html = (await readFile("web/index.html", "utf8"))
  .replace("/rooms/assets/app.js", url(entry))
  .replace("/rooms/assets/app.css", url(metadata.cssBundle))
  .replace("</head>", preloads + "\n</head>");
await writeFile("web/dist/index.html", html);
for (const path of Object.keys(result.metafile.outputs)) {
  if (!/\.(js|css)$/.test(path)) continue;
  const data = await readFile(path);
  await writeFile(path + ".gz", gzipSync(data, { level: 9 }));
  await writeFile(
    path + ".br",
    brotliCompressSync(data, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
    }),
  );
}
// Build diagnostics used by the size/lazy-loading regression tests; never served.
await writeFile("web/dist/meta.json", JSON.stringify(result.metafile));

await import("../deploy/licenses.mjs");
