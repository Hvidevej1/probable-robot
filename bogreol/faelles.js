// Fælles for bruger- og admin-dashboard: små hjælpere, datoer, covers og rapport-eksport.

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let toastTimer;
export function toast(tekst, handling) {
  const t = $('#toast');
  t.innerHTML = esc(tekst) + (handling ? ` <button type="button">${esc(handling.tekst)}</button>` : '');
  if (handling) t.querySelector('button').onclick = () => { t.classList.remove('vis'); handling.fn(); };
  t.classList.add('vis');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('vis'), handling ? 6000 : 3200);
}

// ---------- datoer ----------
const MD = ['jan.', 'feb.', 'mar.', 'apr.', 'maj', 'jun.', 'jul.', 'aug.', 'sep.', 'okt.', 'nov.', 'dec.'];
export const iDag = () => new Date().toISOString().slice(0, 10);
export function visDato(s) {
  if (!s) return '';
  const m = String(s).match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/);
  if (!m) return String(s);
  if (m[3]) return `${Number(m[3])}. ${MD[Number(m[2]) - 1]} ${m[1]}`;
  if (m[2]) return `${MD[Number(m[2]) - 1]} ${m[1]}`;
  return m[1];
}
// Udgivelsesdato som sammenlignelig tekst: "2027-03" → "2027-03-01". "2027" → "2027-01-01".
export function udgivelse(s) {
  const m = String(s || '').match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/);
  return m ? `${m[1]}-${m[2] || '01'}-${m[3] || '01'}` : '';
}
// Kommer bogen først senere? (kun hvis vi kender mindst måned, eller året er fremtidigt)
export function kommende(s) {
  const m = String(s || '').match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/);
  if (!m) return false;
  const y = new Date().getFullYear();
  if (!m[2]) return Number(m[1]) > y;
  return udgivelse(s) > iDag();
}
export function dageTil(s) {
  const d = new Date(udgivelse(s) + 'T00:00:00');
  return Math.ceil((d - new Date(iDag() + 'T00:00:00')) / 864e5);
}
export function omDage(n) {
  if (n <= 0) return 'udkommet';
  if (n === 1) return 'i morgen';
  if (n < 14) return `om ${n} dage`;
  if (n < 60) return `om ${Math.round(n / 7)} uger`;
  return `om ${Math.round(n / 30)} måneder`;
}

// ---------- covers ----------
const FARVER = ['#7a2e2e', '#2f5d50', '#34557a', '#6b4f2a', '#5b3a6b', '#8a5a1f', '#3d4a5c', '#7b3f55', '#2d5a6b', '#4f5d2f'];
function hash(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); }
export function tegnetCover(b, ekstra = '') {
  const f = FARVER[hash(b.titel + (b.forfattere || []).join()) % FARVER.length];
  return `<div class="cover tegnet ${ekstra}" style="background:linear-gradient(160deg, ${f}, color-mix(in srgb, ${f} 70%, #000))">
    <span class="ct">${esc(b.titel)}</span><span><span class="cl"></span><span class="cf">${esc((b.forfattere || [])[0] || '')}</span></span></div>`;
}
function sikkerCoverUrl(u) {
  const s = String(u || '');
  if (/^https:\/\//i.test(s)) return s;
  if (/^data:image\/(jpeg|png|webp);base64,/i.test(s) && s.length <= 400000) return s;
  return '';
}
export function cover(b, ekstra = '') {
  const src = sikkerCoverUrl(b.cover);
  if (!src) return tegnetCover(b, ekstra);
  // Fejler billedet, skiftes det til en tegnet forside (se lytteren herunder)
  return `<div class="cover ${ekstra}" data-titel="${esc(b.titel)}" data-forf="${esc((b.forfattere || [])[0] || '')}"><img src="${esc(src)}" alt="" loading="lazy" referrerpolicy="no-referrer"></div>`;
}
document.addEventListener('error', e => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.parentElement?.classList.contains('cover')) return;
  const el = img.parentElement;
  const tmp = document.createElement('div');
  tmp.innerHTML = tegnetCover({ titel: el.dataset.titel || '', forfattere: [el.dataset.forf || ''] }, [...el.classList].filter(c => c !== 'cover').join(' '));
  el.replaceWith(tmp.firstElementChild);
}, true);

// ---------- rapporter ----------
// En rapport er { titel, undertitel, kolonner: [{ navn, felt, tal }], raekker: [{…}], fod?: {…} }
export function rapportHTML(r) {
  const th = r.kolonner.map(k => `<th class="${k.tal ? 'tal-kol' : ''}">${esc(k.navn)}</th>`).join('');
  const td = row => r.kolonner.map(k => `<td class="${k.tal ? 'tal-kol' : ''}">${esc(row[k.felt] ?? '')}</td>`).join('');
  return `<div class="rapport">
    <h2>${esc(r.titel)}</h2>
    <p class="hint">${esc(r.undertitel || '')}</p>
    ${r.raekker.length ? `<table><thead><tr>${th}</tr></thead><tbody>${r.raekker.map(x => `<tr>${td(x)}</tr>`).join('')}</tbody>
      ${r.fod ? `<tfoot><tr>${td(r.fod)}</tr></tfoot>` : ''}</table>` : '<p class="tom-lille">Ingen bøger i denne rapport.</p>'}
  </div>`;
}

// Regneark: semikolon og BOM, så dansk Excel åbner filen rigtigt (æøå og kolonner)
export function hentCSV(r, filnavn) {
  const felt = v => {
    const s = String(v ?? '');
    return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const linjer = [r.kolonner.map(k => felt(k.navn)).join(';'), ...r.raekker.map(x => r.kolonner.map(k => felt(x[k.felt])).join(';'))];
  if (r.fod) linjer.push(r.kolonner.map(k => felt(r.fod[k.felt])).join(';'));
  const blob = new Blob(['﻿' + linjer.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filnavn.replace(/[^\wæøåÆØÅ.-]+/g, '-') + '.csv';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export function udskriv(titel) {
  const gammel = document.title;
  document.title = titel; // bliver filnavnet, når man vælger "Gem som PDF"
  window.print();
  setTimeout(() => { document.title = gammel; }, 500);
}

// ---------- ny udgave af appen ----------
// iPhone genbruger ofte en åben fane uden at hente siden igen. Når appen kommer frem igen (eller hvert 10. minut),
// spørger vi serveren, om app.js er ændret (ETag). Er den det, genindlæses siden – med det samme, hvis intet er åbent,
// ellers med en knap, så man ikke mister det, man er i gang med.
export function hold_opdateret(hoved = 'app.js') {
  const filer = [hoved, 'isbn.js', 'store.js', 'faelles.js', 'style.css'];
  let kendt = null, vist = false;
  const tjek = async () => {
    try {
      const svar = await Promise.all(filer.map(f => fetch(f, { method: 'HEAD', cache: 'no-store' })));
      const tag = svar.map(r => r.headers.get('etag') || r.headers.get('last-modified') || '').join('|');
      if (!tag.replace(/\|/g, '')) return;
      if (kendt === null) { kendt = tag; return; }
      if (tag === kendt || vist) return;
      if (!document.querySelector('dialog[open]')) { location.reload(); return; }
      vist = true;
      toast('Der er kommet en ny udgave af Hyldest.', { tekst: 'Opdatér', fn: () => location.reload() });
    } catch { /* offline – prøv næste gang */ }
  };
  tjek();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') tjek(); });
  window.addEventListener('pageshow', e => { if (e.persisted) tjek(); });
  setInterval(tjek, 10 * 60 * 1000);
}
