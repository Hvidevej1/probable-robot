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

const ignore = await readFile(join(ROD, ".vercelignore"), "utf8");
tjek("testfilen ligger ikke offentligt på Vercel", ignore.split(/\n/).some((l) => l.trim() === "kontor-layout.test.mjs" || l.trim() === "*.test.mjs"));

const browser = await chromium.launch();
for (const bredde of [1600, 1280, 1279, 1100, 900, 390, 360, 320]) {
  const side = await browser.newPage({ viewport: { width: bredde, height: 900 } });
  const jsFejl = [];
  side.on("pageerror", (e) => jsFejl.push(e.message));
  await side.route("**/*", (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()));
  await side.goto(`${base}/kontor.html?demo`, { waitUntil: "load" });
  await side.locator("#login-demo button").first().click();
  await side.waitForSelector(".kontor-grid", { state: "visible", timeout: 10000 });
  await side.waitForSelector("#haendelser .h-kort", { timeout: 10000 });
  await side.waitForTimeout(200);
  const m = await side.evaluate(() => {
    const boks = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.x, y: r.y, b: r.width, h: r.right }; };
    const panel = document.querySelector(".panel.haendelser");
    const top = panel.querySelector(".panel-top");
    const børn = [...top.children].map((el) => el.getBoundingClientRect());
    const midt = børn.map((r) => r.top + r.height / 2);
    const overløb = [...document.querySelectorAll(".kontor-grid .panel, .kontor-grid .panel *")].filter((el) => {
      if (el.closest("#kort")) return false;
      const s = getComputedStyle(el);
      const ruller = /(auto|scroll|hidden)/.test(s.overflowX) || /(auto|scroll)/.test(s.overflowY);
      return el.clientWidth > 2 && el.scrollWidth > el.clientWidth + 2 && (ruller || el.classList.contains("panel"));
    }).map((el) => (el.id || el.className || el.tagName).toString().slice(0, 40));
    const fane = document.querySelector(".panel.haendelser .filter");
    return {
      dom: [...document.querySelectorAll(".kontor-grid > .panel")].map((p) => p.classList[1]).join(),
      haend: boks(".panel.haendelser"), kort: boks(".panel.kort-panel"), foto: boks(".panel.fotografer"),
      side: document.documentElement.scrollWidth,
      klippet: [...top.querySelectorAll("button")].filter((b) => {
        const r = b.getBoundingClientRect();
        const p = panel.getBoundingClientRect();
        return r.width && (r.right > p.right + 1 || b.scrollWidth > b.clientWidth + 1);
      }).map((b) => b.textContent.trim()),
      linjer: Math.max(...midt) - Math.min(...midt),
      topH: top.getBoundingClientRect().height,
      listeTop: document.querySelector("#haendelser").offsetTop,
      overløb,
      aria: {
        tablist: fane?.getAttribute("role"),
        label: fane?.getAttribute("aria-label"),
        tabs: [...(fane?.querySelectorAll("[data-filter]") || [])].map((b) => ({
          role: b.getAttribute("role"),
          controls: b.getAttribute("aria-controls"),
          selected: b.getAttribute("aria-selected"),
          id: b.id,
        })),
        panelRole: document.querySelector("#haendelser")?.getAttribute("role"),
        labelled: document.querySelector("#haendelser")?.getAttribute("aria-labelledby"),
      },
    };
  });
  const smal = bredde < 900;
  tjek(`${bredde}: rækkefølge i koden`, m.dom === (smal ? "kort-panel,haendelser,fotografer" : "haendelser,kort-panel,fotografer"), m.dom);
  tjek(`${bredde}: ingen vandret rulning`, m.side <= bredde, m.side);
  tjek(`${bredde}: ingen knapper klippes`, !m.klippet.length, m.klippet);
  tjek(`${bredde}: intet overløb inde i panelerne`, !m.overløb.length, m.overløb);
  if (bredde >= 390) tjek(`${bredde}: hovedlinjen er én linje`, m.linjer < 16 && m.topH < 52, { linjer: m.linjer, topH: m.topH });
  const nyhederNavn = await side.locator("#btn-nyheder").evaluate((b) => ({ aria: b.getAttribute("aria-label"), tekst: b.textContent.replace(/\s+/g, " ").trim(), antal: document.querySelector("#nyheder-antal").hidden ? "" : document.querySelector("#nyheder-antal").textContent }));
  tjek(`${bredde}: nyhedstallet bliver i knappens navn`, !nyhederNavn.aria && nyhederNavn.tekst.includes("Nyheder") && (!nyhederNavn.antal || nyhederNavn.tekst.includes(nyhederNavn.antal)), nyhederNavn);
  tjek(`${bredde}: filteret har faner`, m.aria.tablist === "tablist" && m.aria.label && m.aria.panelRole === "tabpanel" && m.aria.labelled === "filter-aktive" && m.aria.tabs.every((t) => t.role === "tab" && t.controls === "haendelser" && t.id), m.aria);
  if (bredde >= 1280) tjek(`${bredde}: Hændelser, kort, Fotografer fra venstre`, m.haend.x < m.kort.x && m.kort.x < m.foto.x);
  else if (bredde >= 900) tjek(`${bredde}: Hændelser over Fotografer, kort til højre`, m.haend.y < m.foto.y && m.haend.x < m.kort.x);
  else tjek(`${bredde}: kortet står øverst`, m.kort.y < m.haend.y && m.haend.y < m.foto.y);
  if (bredde < 380) tjek(`${bredde}: panelet løber ikke ud over kanten`, await side.evaluate(() => {
    const panel = document.querySelector(".panel.haendelser");
    return panel.scrollWidth <= panel.clientWidth + 1;
  }));

  await side.locator('[data-filter="alle"]').click();
  const efterFilter = await side.evaluate(() => ({
    alle: document.querySelector('[data-filter="alle"]').getAttribute("aria-selected"),
    aktive: document.querySelector('[data-filter="aktive"]').getAttribute("aria-selected"),
    labelled: document.querySelector("#haendelser").getAttribute("aria-labelledby"),
    tab: document.querySelector('[data-filter="alle"]').tabIndex,
  }));
  tjek(`${bredde}: klik på Seneste døgn vælger fanen`, efterFilter.alle === "true" && efterFilter.aktive === "false" && efterFilter.labelled === "filter-alle" && efterFilter.tab === 0, efterFilter);
  await side.locator('[data-filter="aktive"]').click();

  const førValg = m.listeTop;
  await side.locator("#haendelser .h-kort").first().click({ position: { x: 24, y: 18 } });
  await side.waitForTimeout(450);
  const efterValg = await side.evaluate(() => ({
    listeTop: document.querySelector("#haendelser").offsetTop,
    topH: document.querySelector(".panel.haendelser .panel-top").getBoundingClientRect().height,
    valgt: document.querySelector(".kontor-grid").classList.contains("har-valgt"),
  }));
  tjek(`${bredde}: listen rykker ikke, når en hændelse vælges`, efterValg.valgt && Math.abs(efterValg.listeTop - førValg) <= 1 && Math.abs(efterValg.topH - m.topH) <= 1, { førValg, efterValg });

  await side.evaluate(() => document.body.focus());
  const set = [];
  for (let i = 0; i < 250; i++) {
    await side.keyboard.press("Tab");
    const panel = await side.evaluate(() => document.activeElement?.closest?.(".kontor-grid > .panel")?.classList?.[1] || "");
    if (panel && !set.includes(panel)) set.push(panel);
    if (set.length === 3) break;
  }
  const forventet = smal ? ["kort-panel", "haendelser", "fotografer"] : ["haendelser", "kort-panel", "fotografer"];
  tjek(`${bredde}: Tab følger det, man ser`, set.join() === forventet.join(), set.join(" > "));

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
{
  const side = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  await side.route("**/*", (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()));
  await side.goto(`${base}/kontor.html?demo`, { waitUntil: "load" });
  await side.locator("#login-demo button").first().click();
  await side.waitForSelector("#haendelser .h-kort", { timeout: 10000 });
  await side.waitForTimeout(200);
  await side.locator("#haendelser .h-kort button").first().focus();
  const før = await side.evaluate(() => document.activeElement?.textContent?.trim());
  await side.setViewportSize({ width: 390, height: 900 });
  await side.waitForTimeout(300);
  const efter = await side.evaluate(() => document.activeElement?.textContent?.trim());
  tjek("fokus bliver, når skærmen går under 900 px", før && efter === før, { før, efter });
  await side.close();
}
{
  const kilde = await readFile(join(ROD, "kontor-filter.js"), "utf8");
  tjek("koden sender resize, når panelerne flyttes", /dispatchEvent\(\s*new Event\(\s*["']resize["']\s*\)\s*\)/.test(kilde));
}
async function åbn(bredde) {
  const side = await browser.newPage({ viewport: { width: bredde, height: 700 } });
  await side.route("**/*", (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()));
  await side.goto(`${base}/kontor.html?demo`, { waitUntil: "load" });
  await side.locator("#login-demo button").first().click();
  await side.waitForSelector("#haendelser .h-kort", { timeout: 10000 });
  await side.waitForTimeout(200);
  return side;
}
function hovedetStikkerUd() {
  const panel = document.querySelector(".panel.haendelser");
  const knap = document.querySelector('[data-filter="alle"]');
  const p = panel.getBoundingClientRect();
  const r = knap.getBoundingClientRect();
  return r.right > p.right + 1 || knap.scrollWidth > knap.clientWidth + 1 || panel.scrollWidth > panel.clientWidth + 1;
}
for (const bredde of [1280, 390]) {
  for (const skrift of ["100%", "115%", "130%"]) {
    const side = await åbn(bredde);
    await side.evaluate((s) => { document.documentElement.style.fontSize = s; }, skrift);
    await side.waitForTimeout(150);
    const ud = await side.evaluate(hovedetStikkerUd);
    const linjer = await side.evaluate(() => {
      const børn = [...document.querySelector(".panel.haendelser .panel-top").children].map((el) => el.getBoundingClientRect());
      const midt = børn.map((r) => r.top + r.height / 2);
      return Math.max(...midt) - Math.min(...midt);
    });
    tjek(`${bredde} skrift ${skrift}: Seneste døgn stikker ikke ud`, !ud);
    if (skrift === "100%") tjek(`${bredde} skrift 100%: hovedlinjen er én linje`, linjer < 16, linjer);
    await side.close();
  }
  const side = await åbn(bredde);
  await side.evaluate(() => {
    const antal = document.querySelector("#nyheder-antal");
    antal.hidden = false;
    antal.textContent = "99";
  });
  await side.waitForTimeout(100);
  tjek(`${bredde}: nyhedstal 99 klipper ikke Seneste døgn`, !(await side.evaluate(hovedetStikkerUd)));
  await side.close();
}
{
  const side = await åbn(1100);
  await side.locator("#filter-aktive").focus();
  await side.keyboard.press("ArrowRight");
  const pil = await side.evaluate(() => ({
    fokus: document.activeElement?.id,
    valgt: document.querySelector("#filter-alle")?.getAttribute("aria-selected"),
    navn: document.querySelector("#haendelser")?.getAttribute("aria-labelledby"),
  }));
  tjek("højre pil flytter fokus og vælger Seneste døgn", pil.fokus === "filter-alle" && pil.valgt === "true" && pil.navn === "filter-alle", pil);
  await side.keyboard.press("ArrowLeft");
  const tilbage = await side.evaluate(() => document.activeElement?.id);
  tjek("venstre pil går tilbage til Aktive", tilbage === "filter-aktive", tilbage);

  await side.evaluate(() => {
    for (const sel of [".panel.haendelser", ".panel.fotografer"]) {
      const p = document.querySelector(sel);
      const fyld = document.createElement("div");
      fyld.style.height = "1600px";
      p.append(fyld);
      p.scrollTop = 240;
    }
  });
  await side.waitForTimeout(50);
  const førRul = await side.evaluate(() => ({
    haend: document.querySelector(".panel.haendelser").scrollTop,
    foto: document.querySelector(".panel.fotografer").scrollTop,
  }));
  let resizeKald = 0;
  await side.exposeFunction("tælResize", () => { resizeKald++; });
  await side.evaluate(() => window.addEventListener("resize", () => window.tælResize()));
  await side.setViewportSize({ width: 800, height: 700 });
  await side.waitForTimeout(300);
  const smal = await side.evaluate(() => ({
    dom: [...document.querySelectorAll(".kontor-grid > .panel")].map((p) => p.classList[1]).join(),
    haend: document.querySelector(".panel.haendelser").scrollTop,
    foto: document.querySelector(".panel.fotografer").scrollTop,
  }));
  tjek("ved 800 px flyttes kortet først", smal.dom === "kort-panel,haendelser,fotografer", smal.dom);
  tjek("flytningen sender resize", resizeKald > 0, resizeKald);
  await side.setViewportSize({ width: 1100, height: 700 });
  await side.evaluate(() => {
    const haend = document.querySelector(".panel.haendelser");
    const foto = document.querySelector(".panel.fotografer");
    window.dispatchEvent(new Event("resize"));
    haend.scrollTop = 0;
    foto.scrollTop = 0;
    haend.dispatchEvent(new Event("scroll"));
    foto.dispatchEvent(new Event("scroll"));
    window.dispatchEvent(new Event("resize"));
  });
  await side.waitForTimeout(300);
  const bred = await side.evaluate(() => ({
    dom: [...document.querySelectorAll(".kontor-grid > .panel")].map((p) => p.classList[1]).join(),
    haend: document.querySelector(".panel.haendelser").scrollTop,
    foto: document.querySelector(".panel.fotografer").scrollTop,
  }));
  tjek("ved 1100 px står Hændelser først igen", bred.dom === "haendelser,kort-panel,fotografer", bred.dom);
  tjek("rullepositionen er tilbage efter 1100 til 800 til 1100", førRul.haend >= 200 && bred.haend === førRul.haend && bred.foto === førRul.foto, { førRul, smal, bred });
  await side.close();
}
await browser.close();
server.close();
console.log(fejl ? `\n${fejl} fejl` : "\nLayout OK");
process.exit(fejl ? 1 : 0);
