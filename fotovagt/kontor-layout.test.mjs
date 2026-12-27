// Layouttest af Kontoret i demo-tilstand. Ekstern trafik blokeres, og ingen rigtige data bruges.
// Kør: npm i --no-save playwright && node fotovagt/kontor-layout.test.mjs
// SKAERM=/tmp/mappe gemmer skærmbilleder.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const ROD = dirname(fileURLToPath(import.meta.url));
const TYPE = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml" };
const server = http.createServer(async (req, res) => {
  const sti = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^\/+/, "");
  try {
    const data = await readFile(join(ROD, sti));
    res.writeHead(200, { "content-type": TYPE[extname(sti)] || "application/octet-stream" }).end(data);
  } catch { res.writeHead(404).end(); }
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const base = `http://127.0.0.1:${server.address().port}`;

let fejl = 0;
const tjek = (navn, ok, info = "") => { if (ok) console.log("ok", navn); else { fejl++; console.error("FEJL:", navn, info); } };
const browser = await chromium.launch();
for (const bredde of [1600, 1280, 1279, 1100, 900, 390]) {
  const side = await browser.newPage({ viewport: { width: bredde, height: 900 } });
  const jsFejl = [];
  side.on("pageerror", (e) => jsFejl.push(e.message));
  await side.route("**/*", (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()));
  await side.goto(`${base}/kontor.html?demo`, { waitUntil: "load" });
  await side.locator("#login-demo button").first().click();
  await side.waitForSelector(".kontor-grid", { state: "visible", timeout: 10000 });
  await side.waitForSelector("#haendelser .h-kort", { timeout: 10000 });
  const m = await side.evaluate(() => {
    const boks = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.x, y: r.y, b: r.width, h: r.right }; };
    const panel = document.querySelector(".panel.haendelser").getBoundingClientRect();
    return {
      dom: [...document.querySelectorAll(".kontor-grid > .panel")].map((p) => p.classList[1]).join(),
      haend: boks(".panel.haendelser"), kort: boks(".panel.kort-panel"), foto: boks(".panel.fotografer"),
      side: document.documentElement.scrollWidth,
      klippet: [...document.querySelectorAll(".panel.haendelser .panel-top button")].filter((b) => {
        const r = b.getBoundingClientRect();
        return r.width && (r.right > panel.right || b.scrollWidth > b.clientWidth + 1);
      }).map((b) => b.textContent.trim()),
    };
  });
  tjek(`${bredde}: rækkefølge i koden`, m.dom === "haendelser,kort-panel,fotografer", m.dom);
  tjek(`${bredde}: ingen vandret rulning`, m.side <= bredde, m.side);
  tjek(`${bredde}: ingen knapper klippes`, !m.klippet.length, m.klippet);
  if (bredde >= 1280) tjek(`${bredde}: Hændelser, kort, Fotografer fra venstre`, m.haend.x < m.kort.x && m.kort.x < m.foto.x);
  else if (bredde >= 900) tjek(`${bredde}: Hændelser over Fotografer, kort til højre`, m.haend.y < m.foto.y && m.haend.x < m.kort.x);
  else tjek(`${bredde}: én kolonne`, m.haend.x === m.foto.x && m.haend.y < m.foto.y);
  if (process.env.SKAERM) await side.screenshot({ path: join(process.env.SKAERM, `kontor-${bredde}.png`) });
  if (bredde >= 1280) {
    await side.evaluate(() => document.querySelector(".kontor-grid").classList.add("har-valgt"));
    await side.waitForTimeout(400);
    const b = await side.evaluate(() => document.querySelector(".panel.fotografer").getBoundingClientRect().width);
    tjek(`${bredde}: Fotografer er mindst 280 px med valgt hændelse`, b >= 280, b);
  }
  tjek(`${bredde}: ingen JavaScript-fejl`, !jsFejl.length, jsFejl);
  await side.close();
}
await browser.close();
server.close();
console.log(fejl ? `\n${fejl} fejl` : "\nLayout OK");
process.exit(fejl ? 1 : 0);
