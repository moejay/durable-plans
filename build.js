import { build } from "esbuild";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
const read = (path) => readFile(path, "utf8");
const files = {};
const resources = [];
for (const path of ["SKILL.md", "references/html.md", "references/turns.md"]) {
  const uri = "skill://durable-plans/" + path;
  const text = (files[uri] = await read("skill/" + path));
  resources.push({
    uri,
    size: Buffer.byteLength(text),
    digest: "sha256:" + createHash("sha256").update(text).digest("hex"),
  });
}
const uri = resources[0].uri;
const frontmatter = Object.fromEntries(
  files[uri]
    .split("---")[1]
    .trim()
    .split("\n")
    .map((line) => line.split(/: (.*)/s).slice(0, 2)),
);
const skill = { uri, frontmatter, resources };
const bridge=(await build({entryPoints:['review-bridge.js'],minify:true,write:false})).outputFiles[0].text;
const home = (await read('home.html'))
  .replace('/*OFFSET*/', await read('offset/tokens.css'))
  .replace('<!--MARK-->', await read('offset/dp-ink.svg'))
  .replace('</head>', () => `<script>${bridge}</script></head>`);
const client = await build({ entryPoints: ["ui.js"], bundle: true, minify: true, write: false,define:{__DP_BRIDGE__:JSON.stringify(bridge)} });
const page = (await read("index.html")).replace('/*REVIEW_STYLES*/',await read('review.css')).replace("/*CLIENT*/", () =>
  client.outputFiles[0].text.replace(/<\/script/gi, "<\\/script"),
);
await mkdir("dist", { recursive: true });
await writeFile(
  "dist/generated.js",
  `export const data=${JSON.stringify({ files, skill, page,home,bridge })};`,
);
await build({
  entryPoints: ["worker.js", "hosted.js"],
  bundle: true,
  loader: { ".woff2": "binary" },
  external: ["cloudflare:workers"],
  format: "esm",
  outdir: "dist",
});
