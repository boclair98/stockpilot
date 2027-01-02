import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const source = name => readFile(new URL(name, import.meta.url), "utf8").then(s => s.replaceAll("\r\n", "\n"));
const [template, css, market, app] = await Promise.all(["page.html", "trial.css", "market.mjs", "app.mjs"].map(source));
const script = market + "\n" + app + "\nmount(market);";
const hash = text => "'sha256-" + createHash("sha256").update(text).digest("base64") + "'";
const policy = [
  "default-src 'none'", "connect-src 'none'", "worker-src 'none'", "form-action 'none'",
  "base-uri 'none'", "img-src data:", "script-src " + hash(script), "style-src " + hash(css),
].join("; ");
const page = template.replace("__POLICY__", policy).replace("__CSS__", () => css).replace("__MODULE__", () => script);
if (/https?:|wss?:|\bfetch\(|\/api\/|localStorage|import\s*\(/i.test(page)) throw Error("Unexpected trial dependency");
const output = new URL("../out/trial/", import.meta.url);
await mkdir(output, { recursive: true });
if ((await readdir(output, { withFileTypes: true })).some(e => !e.isFile() || e.name !== "index.html")) {
  throw Error("Trial output must contain only index.html");
}
await writeFile(new URL("index.html", output), page);
console.log("Trial only ·", fileURLToPath(output), Buffer.byteLength(page), "bytes");
