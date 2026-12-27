// Holder fanerne Aktive / Seneste døgn i trit med skærmlæsere.
// kontor.js sætter kun aria-selected. Her følger tabindex og panelets navn med.
const liste = document.querySelector(".panel.haendelser .filter[role=tablist]");
const panel = document.getElementById("haendelser");

function sync() {
  if (!liste || !panel) return;
  const faner = [...liste.querySelectorAll("[role=tab]")];
  const valgt = faner.find((f) => f.getAttribute("aria-selected") === "true") || faner[0];
  for (const fane of faner) fane.tabIndex = fane === valgt ? 0 : -1;
  if (valgt?.id) panel.setAttribute("aria-labelledby", valgt.id);
}

// reading-flow ændrer ikke Tab i den Chromium, testen kører. Derfor flyttes kortet først i koden under 900 px, hvor det står øverst.
const grid = document.querySelector(".kontor-grid");
const smal = matchMedia("(max-width: 899px)");
function raekkefoelge() {
  if (!grid) return;
  const haend = grid.querySelector(".panel.haendelser");
  const kortPanel = grid.querySelector(".panel.kort-panel");
  const foto = grid.querySelector(".panel.fotografer");
  if (!haend || !kortPanel || !foto) return;
  const ønsket = smal.matches ? [kortPanel, haend, foto] : [haend, kortPanel, foto];
  if (ønsket.every((el, i) => grid.children[i] === el)) return;
  const aktiv = document.activeElement;
  grid.append(...ønsket);
  if (aktiv && aktiv !== document.body && document.contains(aktiv)) aktiv.focus({ preventScroll: true });
  window.dispatchEvent(new Event("resize"));
}
raekkefoelge();
smal.addEventListener("change", raekkefoelge);

if (liste && panel) {
  sync();
  new MutationObserver(sync).observe(liste, { subtree: true, attributes: true, attributeFilter: ["aria-selected"] });
  liste.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "Home" && e.key !== "End") return;
    const faner = [...liste.querySelectorAll("[role=tab]")];
    const i = faner.indexOf(document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    const næste = e.key === "Home" ? 0 : e.key === "End" ? faner.length - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + faner.length) % faner.length;
    faner[næste].focus();
    faner[næste].click();
  });
}
