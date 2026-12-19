// Hyldest – bruger-dashboard: oversigt, søgning, reolen, ønsker at læse, ønskes købt, læst og rapporter.
import { Store } from './store.js';
import * as ISBN from './isbn.js';
import { metaFraEbogFil, mistænkeligIsbn, mistænkeligTitel, titelLigner, normTitel as normTitelMeta } from './ebog-meta.js';
import { $, $$, esc, toast, visDato, udgivelse, kommende, dageTil, omDage, iDag, cover, rapportHTML, hentCSV, udskriv, forberedPDF, hold_opdateret } from './faelles.js';

const STATUS = { ulaest: 'Ikke læst', skal_laeses: 'Ønsker at læse', laeser: 'Læser nu', laest: 'Læst' };
const HYLDE = { reol: 'På reolen', oensket: 'Ønskes købt', andet: 'Ikke på reolen' };
const FANER = ['oversigt', 'reol', 'vil', 'koeb', 'laest', 'rapporter'];

const tilstand = {
  fane: 'oversigt',
  filter: { reol: 'alle', laest: 'alle', soeg: 'alle' },
  sort: { reol: 'nyeste', vil: 'nyeste', koeb: 'udgivet', laest: 'laest', soeg: 'titel' },
  gruppe: { reol: 'ingen' }, // ingen | forfatter | serie
  rapport: 'reol',
  rapportFra: '', rapportTil: '',
};
try {
  const gemt = JSON.parse(localStorage.getItem('hyldest-visning')) || {};
  Object.assign(tilstand, gemt);
  tilstand.filter = { reol: 'alle', laest: 'alle', soeg: 'alle', ...(gemt.filter || {}) };
  tilstand.sort = { reol: 'nyeste', vil: 'nyeste', koeb: 'udgivet', laest: 'laest', soeg: 'titel', ...(gemt.sort || {}) };
  tilstand.gruppe = { reol: 'ingen', ...(gemt.gruppe || {}) };
} catch { /* standard */ }
const gemVisning = () => { try { localStorage.setItem('hyldest-visning', JSON.stringify(tilstand)); } catch { /* ok */ } };

const forf = b => (b.forfattere || []).join(', ');
const findBog = id => Store.boeger.find(b => b.id === id);
const erVil = b => b.laesestatus === 'skal_laeses' || b.laesestatus === 'laeser';
const erLaest = b => b.laesestatus === 'laest';
const fornavn = () => (Store.profil?.navn || '').split(' ')[0];
const reolNavn = () => Store.som?.navn || Store.profil?.navn || '';
const ikkeFundet = () => ISBN.status.google === 'kvote'
  ? 'Google Books har nået sin grænse for i dag, og bogen findes ikke i Open Library. Prøv "Hent data" igen senere, eller udfyld selv.'
  : ISBN.status.google === 'net'
    ? 'Kunne ikke nå bogregistrene (ingen forbindelse). Prøv "Hent data" igen, eller udfyld selv.'
    : 'Bogen blev ikke fundet i registrene. Udfyld selv – eller tag et billede af forsiden.';

// ==================== start ====================
async function start() {
  const delt = new URLSearchParams(location.search).get('oenskeliste');
  if (delt) return visDelt(delt);

  let profil = null;
  try { profil = await Store.start(); } catch (e) { toast(e.message); }
  if (Store.fraMail === 'invite') return visNyKode();
  if (!profil) return visLogin();
  visApp();
}

function visLogin() {
  $('#login').hidden = false;
  $('#app').hidden = true;
}
$('#login-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target, msg = $('#login-msg');
  msg.className = 'besked'; msg.textContent = 'Logger ind …';
  try {
    await Store.login(f.email.value, f.password.value);
    msg.textContent = '';
    $('#login').hidden = true;
    visApp();
  } catch (err) { msg.textContent = err.message; }
});
$('#btn-glemt').addEventListener('click', async () => {
  const email = $('#login-form').email.value.trim(), msg = $('#login-msg');
  if (!email) { msg.className = 'besked'; msg.textContent = 'Skriv din e-mail først.'; return; }
  try { await Store.glemt(email); msg.className = 'besked ok'; msg.textContent = 'Tjek din mail – der er et link til at vælge en ny adgangskode.'; }
  catch (err) { msg.className = 'besked'; msg.textContent = err.message; }
});

function visNyKode({ kraevNuvaerende = false } = {}) {
  $('#login').hidden = true;
  $('#app').hidden = true;
  $('#ny-kode').hidden = false;
  const felt = $('#ny-kode-nuværende-felt');
  const input = $('#ny-kode-form').nuværende;
  if (felt && input) {
    felt.hidden = !kraevNuvaerende;
    input.required = kraevNuvaerende;
    if (!kraevNuvaerende) input.value = '';
  }
}
$('#ny-kode-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target, msg = $('#ny-kode-msg');
  if (f.kode.value !== f.kode2.value) { msg.textContent = 'De to adgangskoder er ikke ens.'; return; }
  const invite = /#invite=([A-Za-z0-9_-]+)/.exec(location.hash)?.[1];
  try {
    if (invite) await Store.accepterInvitation(invite, f.kode.value);
    else {
      if (!f.nuværende?.value) { msg.textContent = 'Skriv din nuværende adgangskode.'; return; }
      await Store.nyAdgangskode(f.kode.value, f.nuværende.value);
    }
    $('#ny-kode').hidden = true;
    visApp();
    toast('Adgangskoden er gemt. Velkommen!');
  } catch (err) { msg.textContent = err.message; }
});

async function visApp() {
  $('#app').hidden = false;
  $('#demo-chip').hidden = !Store.demo;
  $('#m-admin').hidden = Store.profil?.rolle !== 'admin';
  if (!Store.demo) {
    ISBN.brugProxy((q, max) => Store.googleBooks(q, max));
    ISBN.brugDansk(isbn => Store.danskOpslag(isbn));
  }
  // Admin-support: index.html?som=<bruger-id> åbner brugerens reol
  const somId = new URLSearchParams(location.search).get('som');
  if (somId) {
    try {
      const b = await Store.supportFor(somId);
      if (b) {
        $('#support').hidden = false;
        $('#support-navn').textContent = b.navn || 'brugeren';
        document.body.classList.add('support-tilstand');
        document.title = `${b.navn}s reol – Hyldest (support)`;
      }
    } catch (e) { toast(e.message); }
  }
  $('#m-del').hidden = !!Store.som;
  const mEbog = $('#m-ebog-masse');
  if (mEbog) mEbog.hidden = Store.profil?.rolle !== 'admin' || !!Store.som;
  const hash = location.hash.slice(1);
  if (FANER.includes(hash)) tilstand.fane = hash;
  skiftFane(tilstand.fane, false);
  try { await Store.hent(); } catch (e) { toast(e.message); }
}
Store.lyt(() => render());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && Store.profil && !Store.demo) Store.hent().catch(() => {});
});

// ==================== faner ====================
function skiftFane(fane, rul = true) {
  tilstand.fane = FANER.includes(fane) ? fane : 'oversigt';
  gemVisning();
  $$('#faner button').forEach(b => b.toggleAttribute('aria-current', b.dataset.fane === tilstand.fane));
  if (location.hash.slice(1) !== tilstand.fane) history.replaceState(null, '', '#' + tilstand.fane);
  render();
  if (rul) window.scrollTo({ top: 0 });
}
$('#faner').addEventListener('click', e => {
  const b = e.target.closest('button[data-fane]');
  if (b) { $('#soeg').value = ''; visRydKnap('soeg'); skiftFane(b.dataset.fane); }
});
$('#soeg').addEventListener('input', () => render());

// ✕ i søgefelterne: vises når der står noget; ét tryk (eller Esc) tømmer feltet og resultaterne
function visRydKnap(id) {
  const k = document.querySelector(`[data-ryd="${id}"]`);
  if (k) k.hidden = !document.getElementById(id).value;
}
function rydFelt(id) {
  const f = document.getElementById(id);
  if (!f.value) return false;
  f.value = '';
  f.dispatchEvent(new Event('input', { bubbles: true }));
  f.focus();
  return true;
}
for (const k of $$('[data-ryd]')) {
  const id = k.dataset.ryd, f = document.getElementById(id);
  f.addEventListener('input', () => visRydKnap(id));
  k.addEventListener('click', () => rydFelt(id));
  // Esc tømmer feltet (er feltet allerede tomt, lukker Esc dialogen som normalt)
  f.addEventListener('keydown', e => { if (e.key === 'Escape' && rydFelt(id)) e.preventDefault(); });
}

// ==================== visning ====================
function bogKort(b, ekstra = '') {
  const maerker = [];
  if (b.hylde === 'oensket' && kommende(b.udgivet)) maerker.push(`<span class="mærke ude">${esc(omDage(dageTil(b.udgivet)))}</span>`);
  else if (b.hylde === 'oensket') maerker.push('<span class="mærke">Kan købes</span>');
  if (b.laesestatus === 'laeser') maerker.push('<span class="mærke laeser">Læser nu</span>');
  if (b.laesestatus === 'skal_laeses') maerker.push('<span class="mærke skal">Vil læse</span>');
  if (b.laesestatus === 'laest') maerker.push(`<span class="mærke laest">Læst${b.bedoemmelse ? ' ' + '★'.repeat(b.bedoemmelse) : ''}</span>`);
  if (b.hylde === 'andet') maerker.push('<span class="mærke">Lånt</span>');
  return `<button class="bog" data-id="${esc(b.id)}">${cover(b)}
    <span class="bog-titel">${esc(b.titel)}</span>
    <span class="bog-forf">${esc(forf(b)) || '&nbsp;'}</span>
    ${ekstra}<span class="bog-meta">${maerker.join('')}</span></button>`;
}
const gitter = (liste, ekstra) => `<div class="gitter">${liste.map(b => bogKort(b, ekstra ? ekstra(b) : '')).join('')}</div>`;
const mini = (b, hoejre = '') => `<button class="mini" data-id="${esc(b.id)}">${cover(b)}
  <span class="mini-tekst"><b>${esc(b.titel)}</b><small>${esc(forf(b))}</small></span><span class="mini-hoejre">${hoejre}</span></button>`;
const tom = (titel, tekst, knap = true) => `<div class="tom"><h2>${esc(titel)}</h2><p>${esc(tekst)}</p>${knap ? '<button class="knap primaer" data-tilfoej>Tilføj en bog</button>' : ''}</div>`;

function sorter(liste, maade) {
  const s = [...liste];
  const titel = (a, b) => a.titel.localeCompare(b.titel, 'da');
  switch (maade) {
    case 'titel': return s.sort(titel);
    case 'forfatter': return s.sort((a, b) => (efternavn(a)).localeCompare(efternavn(b), 'da') || titel(a, b));
    case 'udgivet': return s.sort((a, b) => (udgivelse(a.udgivet) || '9999').localeCompare(udgivelse(b.udgivet) || '9999') || titel(a, b));
    case 'udgivet-ny': return s.sort((a, b) => (udgivelse(b.udgivet) || '').localeCompare(udgivelse(a.udgivet) || ''));
    case 'laest': return s.sort((a, b) => (b.laest_dato || '').localeCompare(a.laest_dato || '') || titel(a, b));
    case 'bedoemmelse': return s.sort((a, b) => (b.bedoemmelse || 0) - (a.bedoemmelse || 0) || titel(a, b));
    default: return s.sort((a, b) => (b.oprettet || '').localeCompare(a.oprettet || ''));
  }
}
const efternavn = b => ((b.forfattere || [])[0] || '').split(' ').pop();

function sortVaelger(fane, valg) {
  return `<select data-sort="${fane}" aria-label="Sortér">${valg.map(([v, t]) => `<option value="${v}"${tilstand.sort[fane] === v ? ' selected' : ''}>${t}</option>`).join('')}</select>`;
}
function gruppeVaelger(fane, valg) {
  return `<select data-gruppe="${fane}" aria-label="Arrangér">${valg.map(([v, t]) => `<option value="${v}"${tilstand.gruppe[fane] === v ? ' selected' : ''}>${t}</option>`).join('')}</select>`;
}
function filterKnapper(fane, valg) {
  return `<div class="filtre">${valg.map(([v, t, n]) => `<button data-filter="${fane}" data-v="${v}" aria-pressed="${tilstand.filter[fane] === v}">${t}${n != null ? ` (${n})` : ''}</button>`).join('')}</div>`;
}

const normSoeg = s => String(s || '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
function soeg(tekst) {
  const ord = normSoeg(tekst).split(/\s+/).filter(Boolean);
  const rent = ISBN.rens(tekst);
  return Store.boeger.filter(b => {
    if (rent.length >= 6 && b.isbn && b.isbn.includes(rent)) return true;
    const hay = normSoeg([b.titel, b.undertitel, b.originaltitel, forf(b), b.serie, b.serie_nr, b.forlag, b.beskrivelse, (b.tags || []).join(' '), b.noter, b.isbn].join(' '));
    return ord.every(o => hay.includes(o));
  });
}

/** Arrangér flad liste i sektioner (forfatter / serie). */
function grupperetHtml(liste, maade, ekstra) {
  if (maade === 'ingen' || !liste.length) return gitter(liste, ekstra);
  const map = new Map();
  for (const b of liste) {
    let noegle;
    if (maade === 'forfatter') noegle = (b.forfattere || []).filter(Boolean)[0] || 'Ukendt forfatter';
    else if (maade === 'serie') noegle = (b.serie || '').trim() || 'Uden serie';
    else noegle = 'Alle';
    if (!map.has(noegle)) map.set(noegle, []);
    map.get(noegle).push(b);
  }
  const nøgler = [...map.keys()].sort((a, b) => {
    if (a === 'Uden serie' || a === 'Ukendt forfatter') return 1;
    if (b === 'Uden serie' || b === 'Ukendt forfatter') return -1;
    return a.localeCompare(b, 'da');
  });
  return nøgler.map(k => {
    let bøger = map.get(k);
    if (maade === 'serie') {
      bøger = [...bøger].sort((a, b) => String(a.serie_nr || '').localeCompare(String(b.serie_nr || ''), 'da', { numeric: true })
        || a.titel.localeCompare(b.titel, 'da'));
    }
    return `<section class="gruppe">
      <div class="sektion-titel"><h2>${esc(k)}</h2><span>${bøger.length}</span></div>
      ${gitter(bøger, ekstra)}
    </section>`;
  }).join('');
}

function opdaterAntal() {
  const B = Store.boeger;
  const n = { reol: B.filter(b => b.hylde === 'reol').length, vil: B.filter(erVil).length, koeb: B.filter(b => b.hylde === 'oensket').length, laest: B.filter(erLaest).length };
  for (const [k, v] of Object.entries(n)) { const el = $(`[data-antal="${k}"]`); if (el) el.textContent = v || ''; }
}

function renderSoeg(q) {
  const alle = soeg(q);
  const hylder = {
    alle: () => true,
    reol: b => b.hylde === 'reol' || b.hylde === 'andet',
    vil: erVil,
    koeb: b => b.hylde === 'oensket',
    laest: erLaest,
  };
  if (!hylder[tilstand.filter.soeg]) tilstand.filter.soeg = 'alle';
  const n = k => alle.filter(hylder[k]).length;
  const fundet = sorter(alle.filter(hylder[tilstand.filter.soeg]), tilstand.sort.soeg || 'titel');
  $('#vaerktoej').innerHTML = `
    <div class="soeg-arkiv">
      <p class="hint"><b>Søgning i dit arkiv</b> · ${fundet.length} af ${alle.length} ${alle.length === 1 ? 'bog' : 'bøger'} for “${esc(q)}”</p>
    </div>
    ${filterKnapper('soeg', [
      ['alle', 'Alle', n('alle')], ['reol', 'Reolen', n('reol')], ['vil', 'Vil læse', n('vil')],
      ['koeb', 'Ønskes købt', n('koeb')], ['laest', 'Læst', n('laest')],
    ])}
    ${sortVaelger('soeg', [['titel', 'Titel A–Å'], ['forfatter', 'Forfatter'], ['nyeste', 'Senest tilføjet'], ['udgivet-ny', 'Udgivet (nyeste)']])}`;
  $('#liste').innerHTML = fundet.length
    ? gitter(fundet, b => `<span class="hint" style="margin:0">${esc(HYLDE[b.hylde] || '')}${b.laesestatus === 'laest' ? ' · Læst' : b.laesestatus === 'laeser' ? ' · Læser' : b.laesestatus === 'skal_laeses' ? ' · Vil læse' : ''}</span>`)
    : `<div class="tom"><h2>Ingen af dine bøger matcher</h2><p>Vil du finde bogen udefra og tilføje den?</p><button class="knap primaer" data-soeg-nyt="${esc(q)}">Søg efter “${esc(q)}”</button></div>`;
}

function render() {
  if ($('#app').hidden) return;
  opdaterAntal();
  const q = $('#soeg').value.trim();
  document.body.classList.toggle('soeger', !!q);
  if (q) return renderSoeg(q);
  ({ oversigt: renderOversigt, reol: renderReol, vil: renderVil, koeb: renderKoeb, laest: renderLaest, rapporter: renderRapporter })[tilstand.fane]();
}

// ---------- oversigt ----------
function renderOversigt() {
  const B = Store.boeger, aar = String(new Date().getFullYear());
  const laestAar = B.filter(b => erLaest(b) && (b.laest_dato || '').startsWith(aar));
  const laeserNu = B.filter(b => b.laesestatus === 'laeser');
  const naeste = sorter(B.filter(b => b.laesestatus === 'skal_laeses'), 'nyeste').slice(0, 5);
  const kommer = sorter(B.filter(b => b.hylde === 'oensket' && kommende(b.udgivet)), 'udgivet').slice(0, 5);
  const kanKoebes = B.filter(b => b.hylde === 'oensket' && !kommende(b.udgivet));
  const seneste = sorter(B, 'nyeste').slice(0, 5);
  const t = new Date().getHours();
  const hej = t < 10 ? 'Godmorgen' : t < 18 ? 'Hej' : 'Godaften';

  $('#vaerktoej').innerHTML = '';
  $('#liste').innerHTML = `
    <h1 class="hilsen">${Store.som ? esc(Store.som.navn || 'Brugeren') + 's reol' : hej + (fornavn() ? ', ' + esc(fornavn()) : '')}</h1>
    <p class="hint">${B.length ? `Du har ${B.filter(b => b.hylde === 'reol').length} bøger på reolen og har læst ${laestAar.length} i ${aar}.` : 'Din reol er tom endnu. Scan den første bog!'}</p>
    <div class="kort-tal">
      <button data-gaa="reol" style="--f: var(--blaek)"><b>${B.filter(b => b.hylde === 'reol').length}</b><span>På reolen</span><small>${B.filter(b => b.hylde === 'reol' && b.laesestatus === 'ulaest').length} ulæste</small></button>
      <button data-gaa="laest" style="--f: var(--groen)"><b>${B.filter(erLaest).length}</b><span>Læst</span><small>${laestAar.length} i ${aar}</small></button>
      <button data-gaa="vil" style="--f: var(--guld)"><b>${B.filter(erVil).length}</b><span>Ønsker at læse</span><small>${laeserNu.length} i gang</small></button>
      <button data-gaa="koeb" style="--f: var(--accent)"><b>${B.filter(b => b.hylde === 'oensket').length}</b><span>Ønskes købt</span><small>${kanKoebes.length} kan købes nu</small></button>
    </div>
    <div class="paneler">
      <section class="panel">
        <div class="sektion-titel"><h2>Læser nu</h2><button class="link" data-gaa="vil">Se alle</button></div>
        <div class="mini-liste">${laeserNu.length ? laeserNu.map(b => mini(b, '<span class="mærke laeser">I gang</span>')).join('') : '<p class="tom-lille">Ingen bog i gang. Vælg en fra “Ønsker at læse”.</p>'}</div>
        ${naeste.length ? `<div class="sektion-titel" style="margin-top:12px"><h2>Næste i køen</h2></div><div class="mini-liste">${naeste.map(b => mini(b)).join('')}</div>` : ''}
      </section>
      <section class="panel">
        <div class="sektion-titel"><h2>Kommende udgivelser</h2><button class="link" data-gaa="koeb">Ønskelisten</button></div>
        <div class="mini-liste">${kommer.length ? kommer.map(b => mini(b, `${esc(visDato(b.udgivet))}<br><span class="udkommer">${esc(omDage(dageTil(b.udgivet)))}</span>`)).join('')
          : '<p class="tom-lille">Ingen kommende bøger på ønskelisten. Søg efter en titel, der ikke er udkommet endnu, og læg den på “Ønskes købt”.</p>'}</div>
      </section>
      <section class="panel">
        <div class="sektion-titel"><h2>Senest tilføjet</h2><button class="link" data-gaa="reol">Reolen</button></div>
        <div class="mini-liste">${seneste.length ? seneste.map(b => mini(b, esc(HYLDE[b.hylde]))).join('') : '<p class="tom-lille">Ingen bøger endnu.</p>'}</div>
      </section>
      <section class="panel">
        <div class="sektion-titel"><h2>Rapporter</h2><button class="link" data-gaa="rapporter">Åbn</button></div>
        <div class="mini-liste">
          ${RAPPORTER.map(r => `<button class="mini" data-rapport-gaa="${r.id}"><span class="mini-tekst"><b>${esc(r.navn)}</b><small>${esc(r.tekst)}</small></span><span class="mini-hoejre">›</span></button>`).join('')}
        </div>
      </section>
    </div>`;
}

// ---------- reolen ----------
function renderReol() {
  const alle = Store.boeger.filter(b => b.hylde === 'reol' || b.hylde === 'andet');
  const n = f => alle.filter(f).length;
  const filtre = {
    alle: b => b.hylde === 'reol', ulaest: b => b.hylde === 'reol' && b.laesestatus === 'ulaest',
    vil: b => b.hylde === 'reol' && erVil(b), laest: b => b.hylde === 'reol' && erLaest(b), andet: b => b.hylde === 'andet',
  };
  const filterOk = filtre[tilstand.filter.reol] || String(tilstand.filter.reol || '').startsWith('tag:');
  if (!filterOk) tilstand.filter.reol = 'alle';
  if (!['ingen', 'forfatter', 'serie'].includes(tilstand.gruppe.reol)) tilstand.gruppe.reol = 'ingen';
  const tags = [...new Set(alle.flatMap(b => b.tags || []).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'da'));
  const tagKnapper = tags.slice(0, 12).map(t => ['tag:' + t, '#' + t, alle.filter(b => (b.tags || []).includes(t)).length]);
  const aktivTag = String(tilstand.filter.reol || '').startsWith('tag:') ? tilstand.filter.reol.slice(4) : null;
  $('#vaerktoej').innerHTML = filterKnapper('reol', [
    ['alle', 'Alle', n(filtre.alle)], ['ulaest', 'Ulæste', n(filtre.ulaest)], ['vil', 'Vil læse', n(filtre.vil)],
    ['laest', 'Læste', n(filtre.laest)], ...(n(filtre.andet) ? [['andet', 'Lånt / ikke på reolen', n(filtre.andet)]] : []),
    ...tagKnapper.filter(([, , c]) => c > 0),
  ])
    + sortVaelger('reol', [['nyeste', 'Senest tilføjet'], ['titel', 'Titel A–Å'], ['forfatter', 'Forfatter'], ['udgivet-ny', 'Udgivet (nyeste)']])
    + gruppeVaelger('reol', [['ingen', 'Arrangér: liste'], ['forfatter', 'Arrangér: forfatter'], ['serie', 'Arrangér: serie']]);
  let liste = aktivTag
    ? alle.filter(b => (b.tags || []).includes(aktivTag))
    : alle.filter(filtre[tilstand.filter.reol] || filtre.alle);
  liste = sorter(liste, tilstand.gruppe.reol === 'serie' ? 'titel' : tilstand.sort.reol);
  $('#liste').innerHTML = liste.length
    ? grupperetHtml(liste, tilstand.gruppe.reol)
    : tom('Reolen er tom', 'Scan stregkoden bag på en bog, skriv ISBN-nummeret, eller søg på titlen i feltet øverst.');
}

// ---------- ønsker at læse ----------
function renderVil() {
  const nu = Store.boeger.filter(b => b.laesestatus === 'laeser');
  const koe = sorter(Store.boeger.filter(b => b.laesestatus === 'skal_laeses'), tilstand.sort.vil);
  const ulaeste = Store.boeger.filter(b => b.hylde === 'reol' && b.laesestatus === 'ulaest');
  $('#vaerktoej').innerHTML = `<div class="filtre"></div>` + sortVaelger('vil', [['nyeste', 'Senest tilføjet'], ['titel', 'Titel A–Å'], ['forfatter', 'Forfatter']]);
  let html = '';
  if (nu.length) {
    html += `<div class="sektion-titel"><h2>Læser nu</h2><span>${nu.length}</span></div><div class="nu-liste">${nu.map(b => `
      <div class="nu" data-id="${esc(b.id)}" role="button" tabindex="0">${cover(b)}
        <div class="nu-tekst"><b class="bog-titel">${esc(b.titel)}</b><span class="bog-forf">${esc(forf(b))}</span>
        <button class="knap lille" data-faerdig="${esc(b.id)}">✓ Færdig med den</button></div></div>`).join('')}</div>`;
  }
  html += `<div class="sektion-titel"><h2>Ønsker at læse</h2><span>${koe.length}</span></div>`;
  html += koe.length ? gitter(koe, b => b.hylde === 'oensket' ? '<span class="hint" style="margin:0">Ikke købt endnu</span>' : '')
    : '<p class="hint">Ingen bøger i køen. Åbn en bog og vælg “Ønsker at læse”.</p>';
  if (ulaeste.length) {
    html += `<div class="vaelg-for-mig"><p>${ulaeste.length} ulæste bøger står på reolen. Kan du ikke vælge?</p><button class="knap" id="btn-vaelg">🎲 Vælg for mig</button></div>`;
  }
  $('#liste').innerHTML = html;
}

// ---------- ønskes købt ----------
function renderKoeb() {
  const alle = Store.boeger.filter(b => b.hylde === 'oensket');
  const kan = sorter(alle.filter(b => !kommende(b.udgivet)), tilstand.sort.koeb);
  const kommer = sorter(alle.filter(b => kommende(b.udgivet)), 'udgivet');
  $('#vaerktoej').innerHTML = `<div class="filtre"><button id="btn-del-genvej">💌 Del ønskelisten</button></div>`
    + sortVaelger('koeb', [['udgivet', 'Udgivet'], ['nyeste', 'Senest tilføjet'], ['titel', 'Titel A–Å'], ['forfatter', 'Forfatter']]);
  if (!alle.length) { $('#liste').innerHTML = tom('Ønskelisten er tom', 'Søg efter en bog – også en der ikke er udkommet endnu – og læg den på “Ønskes købt”.'); return; }
  let html = '';
  if (kommer.length) {
    html += `<div class="sektion-titel"><h2>Kommer snart</h2><span>${kommer.length}</span></div>`
      + gitter(kommer, b => `<span class="hint" style="margin:0">Udkommer ${esc(visDato(b.udgivet))}</span>`);
  }
  html += `<div class="sektion-titel"><h2>Kan købes nu</h2><span>${kan.length}</span></div>`;
  html += kan.length ? gitter(kan) : '<p class="hint">Ingen endnu.</p>';
  $('#liste').innerHTML = html;
}

// ---------- læst ----------
function renderLaest() {
  const alle = Store.boeger.filter(erLaest);
  const aarListe = [...new Set(alle.map(b => (b.laest_dato || '').slice(0, 4) || 'ukendt'))].sort().reverse();
  if (tilstand.filter.laest !== 'alle' && !aarListe.includes(tilstand.filter.laest)) tilstand.filter.laest = 'alle';
  $('#vaerktoej').innerHTML = filterKnapper('laest', [['alle', 'Alle', alle.length], ...aarListe.map(a => [a, a === 'ukendt' ? 'Uden dato' : a, alle.filter(b => ((b.laest_dato || '').slice(0, 4) || 'ukendt') === a).length])])
    + sortVaelger('laest', [['laest', 'Senest læst'], ['bedoemmelse', 'Bedst bedømt'], ['titel', 'Titel A–Å'], ['forfatter', 'Forfatter']]);
  if (!alle.length) { $('#liste').innerHTML = tom('Ingen læste bøger endnu', 'Når du markerer en bog som “Læst”, kommer den her – med dato og stjerner.', false); return; }
  const grupper = tilstand.filter.laest === 'alle' ? aarListe : [tilstand.filter.laest];
  $('#liste').innerHTML = grupper.map(a => {
    const l = sorter(alle.filter(b => ((b.laest_dato || '').slice(0, 4) || 'ukendt') === a), tilstand.sort.laest);
    const sider = l.reduce((s, b) => s + (Number(b.sider) || 0), 0);
    const med = l.filter(b => b.bedoemmelse);
    const snit = med.length ? (med.reduce((s, b) => s + b.bedoemmelse, 0) / med.length).toFixed(1).replace('.', ',') : '–';
    return `<div class="sektion-titel"><h2>${a === 'ukendt' ? 'Uden dato' : a}</h2></div>
      <div class="aar-stat"><div class="tal"><b>${l.length}</b><span>bøger</span></div><div class="tal"><b>${sider.toLocaleString('da-DK')}</b><span>sider</span></div><div class="tal"><b>${snit}</b><span>gns. stjerner</span></div></div>
      <div style="height:14px"></div>${gitter(l, b => b.laest_dato ? `<span class="hint" style="margin:0">${esc(visDato(b.laest_dato))}</span>` : '')}`;
  }).join('');
}

// ==================== rapporter ====================
const RAPPORTER = [
  { id: 'reol', navn: 'Hele reolen', tekst: 'Alle bøger du ejer – fx til forsikring eller oprydning' },
  { id: 'laest', navn: 'Læste bøger', tekst: 'Med dato og stjerner – vælg periode' },
  { id: 'vil', navn: 'Ønsker at læse', tekst: 'Læsekøen og bøger i gang' },
  { id: 'koeb', navn: 'Ønskes købt', tekst: 'Ønskelisten med udgivelsesdato og ISBN – god at give videre' },
  { id: 'aar', navn: 'Læsestatistik pr. år', tekst: 'Antal bøger, sider og gennemsnit' },
  { id: 'forfattere', navn: 'Forfattere', tekst: 'Hvor mange bøger du har og har læst af hver' },
  { id: 'alle', navn: 'Alle bøger (fuld udtræk)', tekst: 'Alt med alle felter – til sikkerhedskopi' },
];

function lavRapport(id) {
  const B = Store.boeger;
  const navn = reolNavn() ? ` – ${reolNavn()}` : '';
  const dato = `Udtrukket ${visDato(iDag())}`;
  const linje = b => ({
    titel: b.titel + (b.undertitel ? ` – ${b.undertitel}` : ''), forfatter: forf(b), isbn: b.isbn || '', forlag: b.forlag || '',
    udgivet: visDato(b.udgivet), udgave: b.udgave || '', format: b.format || '', sider: b.sider || '', serie: [b.serie, b.serie_nr].filter(Boolean).join(' #'),
    hylde: HYLDE[b.hylde], status: STATUS[b.laesestatus], laest: visDato(b.laest_dato), stjerner: b.bedoemmelse ? '★'.repeat(b.bedoemmelse) : '',
    tags: (b.tags || []).join(', '), noter: b.noter || '', originaltitel: b.originaltitel || '', tilfoejet: visDato((b.oprettet || '').slice(0, 10)),
  });
  const K = {
    titel: { navn: 'Titel', felt: 'titel' }, forfatter: { navn: 'Forfatter', felt: 'forfatter' }, isbn: { navn: 'ISBN', felt: 'isbn' },
    forlag: { navn: 'Forlag', felt: 'forlag' }, udgivet: { navn: 'Udgivet', felt: 'udgivet' }, udgave: { navn: 'Udgave', felt: 'udgave' },
    format: { navn: 'Format', felt: 'format' }, sider: { navn: 'Sider', felt: 'sider', tal: true }, serie: { navn: 'Serie', felt: 'serie' },
    hylde: { navn: 'Hvor', felt: 'hylde' }, status: { navn: 'Læsning', felt: 'status' }, laest: { navn: 'Læst', felt: 'laest' },
    stjerner: { navn: 'Stjerner', felt: 'stjerner' }, originaltitel: { navn: 'Originaltitel', felt: 'originaltitel' }, tags: { navn: 'Tags', felt: 'tags' }, noter: { navn: 'Noter', felt: 'noter' }, tilfoejet: { navn: 'Tilføjet', felt: 'tilfoejet' },
  };
  const sum = (l, f) => l.reduce((s, b) => s + (Number(b[f]) || 0), 0);

  if (id === 'reol') {
    const l = sorter(B.filter(b => b.hylde === 'reol'), 'forfatter');
    return { titel: `Hele reolen${navn}`, undertitel: `${l.length} bøger · ${dato}`, kolonner: [K.titel, K.forfatter, K.forlag, K.udgivet, K.udgave, K.format, K.isbn, K.status],
      raekker: l.map(linje), filnavn: `reolen-${iDag()}` };
  }
  if (id === 'laest') {
    const fra = tilstand.rapportFra, til = tilstand.rapportTil;
    const l = sorter(B.filter(b => erLaest(b) && (!fra || (b.laest_dato && b.laest_dato >= fra)) && (!til || (b.laest_dato && b.laest_dato <= til))), 'laest').reverse();
    const periode = fra || til ? `${fra ? visDato(fra) : 'start'} – ${til ? visDato(til) : 'i dag'}` : 'Hele perioden';
    return { titel: `Læste bøger${navn}`, undertitel: `${periode} · ${l.length} bøger · ${sum(l, 'sider').toLocaleString('da-DK')} sider · ${dato}`,
      kolonner: [K.laest, K.titel, K.forfatter, K.sider, K.stjerner, K.noter], raekker: l.map(linje),
      fod: l.length ? { laest: 'I alt', titel: `${l.length} bøger`, sider: sum(l, 'sider') } : null, filnavn: `laeste-boeger-${iDag()}` };
  }
  if (id === 'vil') {
    const l = [...B.filter(b => b.laesestatus === 'laeser'), ...sorter(B.filter(b => b.laesestatus === 'skal_laeses'), 'nyeste')];
    return { titel: `Ønsker at læse${navn}`, undertitel: `${l.length} bøger · ${dato}`, kolonner: [K.titel, K.forfatter, K.status, K.hylde, K.sider, K.tilfoejet],
      raekker: l.map(linje), filnavn: `oensker-at-laese-${iDag()}` };
  }
  if (id === 'koeb') {
    const l = sorter(B.filter(b => b.hylde === 'oensket'), 'udgivet');
    return { titel: `Ønskes købt${navn}`, undertitel: `${l.length} bøger · ${dato}`,
      kolonner: [K.titel, K.forfatter, K.forlag, K.udgivet, { navn: 'Status', felt: 'kommer' }, K.isbn],
      raekker: l.map(b => ({ ...linje(b), kommer: kommende(b.udgivet) ? `Udkommer ${omDage(dageTil(b.udgivet))}` : 'Kan købes' })), filnavn: `oenskeliste-${iDag()}` };
  }
  if (id === 'aar') {
    const l = B.filter(erLaest);
    const aar = [...new Set(l.map(b => (b.laest_dato || '').slice(0, 4) || 'Uden dato'))].sort().reverse();
    const raekker = aar.map(a => {
      const x = l.filter(b => ((b.laest_dato || '').slice(0, 4) || 'Uden dato') === a);
      const med = x.filter(b => b.bedoemmelse);
      const sider = sum(x, 'sider');
      return { aar: a, antal: x.length, sider, snit: x.length ? Math.round(sider / x.length) : '', stjerner: med.length ? (med.reduce((s, b) => s + b.bedoemmelse, 0) / med.length).toFixed(1).replace('.', ',') : '',
        bedst: [...med].sort((p, q) => q.bedoemmelse - p.bedoemmelse)[0]?.titel || '' };
    });
    return { titel: `Læsestatistik pr. år${navn}`, undertitel: dato,
      kolonner: [{ navn: 'År', felt: 'aar' }, { navn: 'Bøger', felt: 'antal', tal: true }, { navn: 'Sider', felt: 'sider', tal: true }, { navn: 'Sider pr. bog', felt: 'snit', tal: true }, { navn: 'Gns. stjerner', felt: 'stjerner', tal: true }, { navn: 'Bedst bedømt', felt: 'bedst' }],
      raekker, fod: raekker.length ? { aar: 'I alt', antal: l.length, sider: sum(l, 'sider') } : null, filnavn: `laesestatistik-${iDag()}` };
  }
  if (id === 'forfattere') {
    const m = new Map();
    for (const b of B) for (const a of (b.forfattere?.length ? b.forfattere : ['(ukendt)'])) {
      const r = m.get(a) || { forfatter: a, ejer: 0, laest: 0, vil: 0, koeb: 0 };
      if (b.hylde === 'reol') r.ejer++;
      if (erLaest(b)) r.laest++;
      if (erVil(b)) r.vil++;
      if (b.hylde === 'oensket') r.koeb++;
      m.set(a, r);
    }
    const raekker = [...m.values()].sort((a, b) => (b.ejer + b.laest) - (a.ejer + a.laest) || a.forfatter.localeCompare(b.forfatter, 'da'));
    return { titel: `Forfattere${navn}`, undertitel: `${raekker.length} forfattere · ${dato}`,
      kolonner: [{ navn: 'Forfatter', felt: 'forfatter' }, { navn: 'På reolen', felt: 'ejer', tal: true }, { navn: 'Læst', felt: 'laest', tal: true }, { navn: 'Vil læse', felt: 'vil', tal: true }, { navn: 'Ønskes købt', felt: 'koeb', tal: true }],
      raekker, filnavn: `forfattere-${iDag()}` };
  }
  const l = sorter(B, 'titel');
  return { titel: `Alle bøger${navn}`, undertitel: `${l.length} bøger · ${dato}`,
    kolonner: [K.titel, K.originaltitel, K.forfatter, K.isbn, K.forlag, K.udgivet, K.udgave, K.format, K.sider, K.serie, K.hylde, K.status, K.laest, K.stjerner, K.tags, K.noter, K.tilfoejet],
    raekker: l.map(linje), filnavn: `hyldest-alle-${iDag()}` };
}

function renderRapporter() {
  if (!RAPPORTER.some(r => r.id === tilstand.rapport)) tilstand.rapport = 'reol';
  const r = lavRapport(tilstand.rapport);
  $('#vaerktoej').innerHTML = '';
  $('#liste').innerHTML = `
    <div class="rapport-valg">${RAPPORTER.map(x => `<button data-rapport="${x.id}" aria-pressed="${x.id === tilstand.rapport}"><b>${esc(x.navn)}</b><small>${esc(x.tekst)}</small></button>`).join('')}</div>
    <div class="rapport-filtre">
      ${tilstand.rapport === 'laest' ? `
        <label>Fra <input type="date" id="r-fra" value="${esc(tilstand.rapportFra)}"></label>
        <label>Til <input type="date" id="r-til" value="${esc(tilstand.rapportTil)}"></label>
        <button class="knap lille" id="r-iaar">I år</button><button class="knap lille" id="r-alt">Hele perioden</button>` : ''}
      <div class="knapper"><button class="knap" id="r-csv">⬇️ Regneark (CSV)</button><button class="knap primaer" id="r-print">📄 PDF (gem / udskriv)</button></div>
    </div>
    ${rapportHTML(r)}`;
  forberedPDF().catch(() => {}); // klar til PDF, så telefonens del-ark kan åbnes direkte ved tryk
}

// ==================== klik i listerne ====================
$('#indhold').addEventListener('click', async e => {
  const t = e.target;
  const faerdig = t.closest('[data-faerdig]');
  if (faerdig) {
    e.stopPropagation();
    const b = findBog(faerdig.dataset.faerdig);
    await gemStatus(b, { laesestatus: 'laest', laest_dato: b.laest_dato || iDag() });
    aabnBog(b.id);
    return;
  }
  const bog = t.closest('[data-id]');
  if (bog) return aabnBog(bog.dataset.id);
  if (t.closest('[data-tilfoej]')) return aabnTilfoej();
  const gaa = t.closest('[data-gaa]');
  if (gaa) return skiftFane(gaa.dataset.gaa);
  const rg = t.closest('[data-rapport-gaa]');
  if (rg) { tilstand.rapport = rg.dataset.rapportGaa; return skiftFane('rapporter'); }
  const f = t.closest('[data-filter]');
  if (f) { tilstand.filter[f.dataset.filter] = f.dataset.v; gemVisning(); return render(); }
  const r = t.closest('[data-rapport]');
  if (r) { tilstand.rapport = r.dataset.rapport; gemVisning(); return render(); }
  const sn = t.closest('[data-soeg-nyt]');
  if (sn) { aabnTilfoej(); $('#soeg-input').value = sn.dataset.soegNyt; visRydKnap('soeg-input'); $('#form-soeg').requestSubmit(); return; }
  if (t.id === 'btn-vaelg') {
    const u = Store.boeger.filter(b => b.hylde === 'reol' && b.laesestatus === 'ulaest');
    const b = u[Math.floor(Math.random() * u.length)];
    if (b) { aabnBog(b.id); toast(`Hvad med “${b.titel}”?`); }
    return;
  }
  if (t.id === 'btn-del-genvej') return aabnDel();
  if (t.id === 'btn-ryd-soeg') { $('#soeg').value = ''; visRydKnap('soeg'); return render(); }
  if (t.id === 'r-csv') { const x = lavRapport(tilstand.rapport); return hentCSV(x, x.filnavn); }
  if (t.id === 'r-print') return udskriv(lavRapport(tilstand.rapport));
  if (t.id === 'r-iaar') { const a = new Date().getFullYear(); tilstand.rapportFra = `${a}-01-01`; tilstand.rapportTil = `${a}-12-31`; gemVisning(); return render(); }
  if (t.id === 'r-alt') { tilstand.rapportFra = tilstand.rapportTil = ''; gemVisning(); return render(); }
});
$('#indhold').addEventListener('change', e => {
  const s = e.target.closest('[data-sort]');
  if (s) { tilstand.sort[s.dataset.sort] = s.value; gemVisning(); render(); }
  const g = e.target.closest('[data-gruppe]');
  if (g) {
    if (!tilstand.gruppe) tilstand.gruppe = { reol: 'ingen' };
    tilstand.gruppe[g.dataset.gruppe] = g.value;
    gemVisning();
    render();
  }
  if (e.target.id === 'r-fra') { tilstand.rapportFra = e.target.value; gemVisning(); render(); }
  if (e.target.id === 'r-til') { tilstand.rapportTil = e.target.value; gemVisning(); render(); }
});
$('#indhold').addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.matches('.nu[data-id]')) aabnBog(e.target.dataset.id);
});

// ==================== en bog ====================
async function gemStatus(b, aendring) {
  try {
    const ny = await Store.gem({ ...b, ...aendring });
    return ny;
  } catch (err) { toast(err.message); return b; }
}

function segment(navn, vaerdi, valg) {
  return `<div class="segment" data-felt="${navn}" role="radiogroup">${valg.map(([v, t]) => `<button type="button" role="radio" data-v="${v}" aria-checked="${v === vaerdi}">${t}</button>`).join('')}</div>`;
}
function stjerner(v) {
  return [1, 2, 3, 4, 5].map(i => `<button type="button" data-stjerne="${i}" class="${i <= (v || 0) ? 'til' : ''}" aria-label="${i} stjerner">★</button>`).join('');
}

function aabnBog(id, besked = '') {
  const b = findBog(id);
  if (!b) return;
  const fakta = [
    ['Originaltitel', b.originaltitel], ['Forlag', b.forlag], ['Udgivet', visDato(b.udgivet) + (kommende(b.udgivet) ? ` (${omDage(dageTil(b.udgivet))})` : '')], ['Udgave', b.udgave], ['Format', b.format],
    ['Sider', b.sider], ['Sprog', b.sprog], ['Serie', [b.serie, b.serie_nr && `#${b.serie_nr}`].filter(Boolean).join(' ')],
    ['ISBN', b.isbn ? ISBN.vis(b.isbn) : ''], ['Tags', (b.tags || []).join(', ')], ['Tilføjet', visDato((b.oprettet || '').slice(0, 10))],
  ].filter(([, v]) => v);
  $('#bog-indhold').innerHTML = `
    ${besked ? `<p class="besked ok" style="margin:0">${esc(besked)}</p>` : ''}
    <div class="bogvis">
      ${cover(b, 'stor')}
      <div>
        <h2>${esc(b.titel)}</h2>
        ${b.undertitel ? `<p class="ut">${esc(b.undertitel)}</p>` : ''}
        <p class="forf">${esc(forf(b))}</p>
        <dl class="fakta">${fakta.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
      </div>
    </div>
    <div class="status-blok"><span>Hvor er bogen?</span>${segment('hylde', b.hylde, [['reol', 'På reolen'], ['oensket', 'Ønskes købt'], ['andet', 'Lånt / andet']])}</div>
    <div class="status-blok"><span>Læsning</span>${segment('laesestatus', b.laesestatus, [['ulaest', 'Ikke læst'], ['skal_laeses', 'Ønsker at læse'], ['laeser', 'Læser nu'], ['laest', 'Læst']])}</div>
    ${erLaest(b) ? `<div class="status-blok"><span>Læst den</span><input type="date" data-felt-dato value="${esc(b.laest_dato || '')}" style="max-width:220px"></div>
      <div class="status-blok"><span>Min bedømmelse</span><div class="stjerner">${stjerner(b.bedoemmelse)}</div></div>` : ''}
    ${b.noter ? `<div class="status-blok"><span>Mine noter</span><p class="beskrivelse" style="margin:0">${esc(b.noter)}</p></div>` : ''}
    ${b.beskrivelse ? `<div class="status-blok"><span>Om bogen</span><p class="beskrivelse kort" id="beskr" style="margin:0">${esc(b.beskrivelse)}</p><button class="link" id="beskr-mere" style="align-self:flex-start;padding:0">Læs mere</button></div>` : ''}
    ${b.cover ? '' : '<div class="katalog-tilbud"><span>📕 Bogen mangler en forside.</span><button class="knap lille primaer" id="bog-find-cover">🔎 Find cover</button></div>'}
    <div id="katalog-tilbud"></div>
    <div id="ebog-blok"></div>
    <div class="knapper">
      <button class="knap fare" id="bog-slet">Slet</button>
      <button class="knap" id="bog-ret">Ret oplysninger</button>
      <button class="knap primaer" id="bog-luk">Færdig</button>
    </div>`;
  const dlg = $('#dlg-bog');
  if (!dlg.open) dlg.showModal();

  const ind = $('#bog-indhold');
  ind.onclick = async e => {
    const seg = e.target.closest('.segment button');
    if (seg) {
      const felt = seg.parentElement.dataset.felt, v = seg.dataset.v;
      const aendr = { [felt]: v };
      if (felt === 'laesestatus' && v === 'laest' && !b.laest_dato) aendr.laest_dato = iDag();
      let tekst = '';
      if (felt === 'hylde' && b.hylde === 'oensket' && v === 'reol') tekst = 'Tillykke med bogen! Den står nu på reolen.';
      const ny = await gemStatus(b, aendr);
      return aabnBog(ny.id, tekst);
    }
    const st = e.target.closest('[data-stjerne]');
    if (st) { const n = Number(st.dataset.stjerne); const ny = await gemStatus(b, { bedoemmelse: b.bedoemmelse === n ? null : n }); return aabnBog(ny.id); }
    if (e.target.id === 'beskr-mere') { $('#beskr').classList.remove('kort'); e.target.remove(); }
    if (e.target.id === 'bog-find-cover') {
      const url = await vaelgCover(b.titel, (b.forfattere || [])[0] || '');
      if (url) { const ny = await gemStatus(b, { cover: url }); toast('Forsiden er gemt'); aabnBog(ny.id); }
      return;
    }
    if (e.target.id === 'ebog-laes') { const eb = await Store.ebog(b.id); if (eb) laesEbog(b, eb); return; }
    if (e.target.id === 'ebog-fra-min') { aabnEbogFraMin(b); return; }
    if (e.target.id === 'ebog-fra-min-annuller') { const x = $('#ebog-fra-min-boks'); if (x) x.hidden = true; return; }
    if (e.target.id === 'ebog-fra-min-ok') {
      const valg = $('#ebog-fra-min-valg')?.value;
      if (!valg) return;
      e.target.disabled = true;
      try {
        await Store.aktiverEbogFra(valg, b.id);
        toast('E-bogen er aktiveret – filen er delt (ingen ekstra plads)');
        visEbog(b);
      } catch (err) { toast(err.message); e.target.disabled = false; }
      return;
    }
    if (e.target.id === 'ebog-del-brugere' || e.target.closest?.('#ebog-del-brugere')) { aabnEbogDelBrugere(b); return; }
    if (e.target.id === 'ebog-fjern') {
      const eb = await Store.ebog(b.id).catch(() => null);
      const delt = Store.som && eb && !String(eb.sti || '').startsWith(`${Store.som.id}/`);
      const msg = delt
        ? 'Fjern e-bogen fra brugerens bog? Din fil på din egen reol beholdes (andre kan stadig bruge den).'
        : 'Fjern e-bogen fra denne bog? Filen slettes fra Hyldest, hvis ingen andre deler den.';
      if (!confirm(msg)) return;
      try { await Store.fjernEbog(b.id); toast('E-bogen er fjernet'); visEbog(b); } catch (err) { toast(err.message); }
      return;
    }
    if (e.target.id === 'bog-luk') dlg.close();
    if (e.target.id === 'bog-ret') { dlg.close(); aabnRet(b); }
    if (e.target.id === 'bog-slet') {
      // Admin i "Åbn reol": fjern e-bogen først (ellers spærrer databasen sletningen)
      if (Store.som && await Store.harEbog(b.id).catch(() => false)) {
        if (!confirm('Bogen har en e-bog. Fjern e-bogen og slet bogen?')) return;
        try { await Store.fjernEbog(b.id); } catch (err) { toast(err.message); return; }
      }
      const harEbog = Store.kanEboeger && await Store.ebog(b.id).catch(() => null);
      if (harEbog && !confirm('Bogen har en e-bog. Den slettes også og kan ikke fortrydes. Slet alligevel?')) return;
      if (harEbog) await Store.fjernEbog(b.id).catch(() => {});
      dlg.close();
      try {
        await Store.slet(b.id);
        toast(`“${b.titel}” er slettet`, { tekst: 'Fortryd', fn: () => Store.gem({ ...b, id: undefined }).catch(err => toast(err.message)) });
      } catch (err) { toast(err.message); }
    }
  };
  ind.onchange = async e => {
    if (e.target.matches('[data-felt-dato]')) { await gemStatus(b, { laest_dato: e.target.value || null }); }
    if (e.target.id === 'ebog-fil' && e.target.files?.[0]) {
      const fil = e.target.files[0];
      const blok = $('#ebog-blok');
      blok.innerHTML = '<div class="status-blok"><span>E-bog</span><p class="hint" style="margin:0">Lægger e-bogen op …</p></div>';
      try { await Store.uploadEbog(b.id, fil); toast('E-bogen er lagt op – god læselyst'); }
      catch (err) { toast(err.message); }
      visEbog(b);
    }
  };
  visKatalogTilbud(b);
  visEbog(b);
}

// ==================== e-bøger ====================
// Egne EPUB/PDF-filer i et privat fillager. EPUB læses i appen (epub.js, lagt lokalt i vendor/) og læsepositionen
// gemmes, så man fortsætter samme sted på telefon og computer. PDF åbnes i telefonens/computerens egen PDF-visning.
async function visEbog(b) {
  const blok = $('#ebog-blok');
  if (!blok) return;
  if (!Store.kanEboeger) { blok.innerHTML = ''; return; }
  const support = !!Store.som;
  const eb = await Store.ebog(b.id).catch(() => null);
  if ($('#ebog-blok') !== blok) return;
  const vaelg = (tekst) => `<label class="knap lille">${tekst}<input type="file" id="ebog-fil" accept=".epub,.pdf,application/epub+zip,application/pdf"></label>`;
  if (support) {
    const delt = eb && !String(eb.sti || '').startsWith(`${Store.som.id}/`);
    const mb = eb ? (eb.stoerrelse / 1048576).toFixed(1).replace('.', ',') : '';
    blok.innerHTML = `<div class="status-blok"><span>E-bog</span><div class="ebog-knapper">
        ${eb ? `${vaelg('Udskift fil')}<button class="knap lille fare" id="ebog-fjern">Fjern</button>` : vaelg('📤 Upload kopi til brugeren')}
        <button class="knap lille" id="ebog-fra-min" type="button">🔗 Aktivér fra min reol</button>
        <small class="hint">${eb
          ? `${esc(eb.format.toUpperCase())} · ${mb} MB${delt ? ' · delt fil (ingen ekstra plads)' : ' · egen kopi'} · brugeren kan åbne den selv`
          : '“Aktivér fra min reol” deler din fil uden at kopiere den (sparer af de 1 GB). Upload laver en ekstra kopi.'}</small>
      </div><div id="ebog-fra-min-boks" hidden></div></div>`;
    return;
  }
  const erAdmin = Store.profil?.rolle === 'admin';
  let delHint = '';
  if (eb && erAdmin) {
    try {
      const adg = await Store.ebogAdgang(b.id);
      const n = (adg.brugere || []).filter(u => u.harAdgang).length;
      delHint = n ? ` · delt med ${n} bruger${n === 1 ? '' : 'e'}` : ' · ikke delt med andre';
    } catch { /* ignorer */ }
    if ($('#ebog-blok') !== blok) return;
  }
  blok.innerHTML = eb ? `<div class="status-blok"><span>E-bog</span><div class="ebog-knapper">
      <button class="knap primaer" id="ebog-laes">📖 ${/^side:\d+$/.test(eb.position || '') ? (eb.position !== 'side:1' ? `Læs videre (side ${eb.position.slice(5)})` : 'Læs') : eb.position ? (eb.procent >= 1 ? `Læs videre (${Math.round(eb.procent)} %)` : 'Læs videre') : 'Læs'}</button>
      ${vaelg('Udskift fil')}<button class="knap lille fare" id="ebog-fjern">Fjern</button>
      ${erAdmin ? '<button class="knap lille" id="ebog-del-brugere" type="button">👥 Del med brugere</button>' : ''}
      <small class="hint">${esc(eb.format.toUpperCase())} · ${(eb.stoerrelse / 1048576).toFixed(1).replace('.', ',')} MB${delHint}</small></div>
      <div id="ebog-del-boks" hidden></div></div>`
    : `<div class="status-blok"><span>E-bog</span><div class="ebog-knapper">${vaelg('📖 Tilføj e-bog (EPUB eller PDF)')}</div>
      <small class="hint">Kun dine egne, lovligt købte eller lånte filer. Kun du kan se dem.</small></div>`;
}

async function aabnEbogDelBrugere(bog) {
  const boks = $('#ebog-del-boks');
  if (!boks) return;
  boks.hidden = false;
  boks.innerHTML = '<p class="hint">Henter brugere …</p>';
  let adg;
  try { adg = await Store.ebogAdgang(bog.id); }
  catch (err) { boks.innerHTML = `<p class="hint">${esc(err.message)}</p>`; return; }
  const liste = adg.brugere || [];
  if (!liste.length) {
    boks.innerHTML = '<p class="hint">Der er ingen andre brugere at dele med endnu.</p>';
    return;
  }
  boks.innerHTML = `
    <p class="hint" style="margin:0 0 8px">Sæt flueben ved dem der skal kunne læse e-bogen. Filen kopieres ikke. Mangler brugeren bogen, oprettes den på deres reol.</p>
    <div class="ebog-del-liste">${liste.map(u => `
      <label class="ebog-del-raekke">
        <input type="checkbox" name="ebog-del" value="${esc(u.id)}"${u.harAdgang ? ' checked' : ''}>
        <span><b>${esc(u.navn)}</b>${u.email ? `<small>${esc(u.email)}</small>` : ''}${u.harAdgang ? '<small>har adgang</small>' : ''}</span>
      </label>`).join('')}</div>
    <p class="hint" id="ebog-del-status" style="margin:8px 0 0"></p>
    <div class="ebog-knapper" style="margin-top:10px">
      <button type="button" class="knap primaer" id="ebog-del-ok">Gem adgang</button>
      <button type="button" class="knap lille" id="ebog-del-annuller">Annuller</button>
    </div>`;
  const opdaterStatus = () => {
    const n = boks.querySelectorAll('input[name="ebog-del"]:checked').length;
    const st = boks.querySelector('#ebog-del-status');
    if (st) st.textContent = n ? `${n} bruger${n === 1 ? '' : 'e'} valgt – tryk Gem adgang` : 'Ingen valgt = alle mister adgang ved Gem';
  };
  boks.addEventListener('change', opdaterStatus);
  opdaterStatus();
  boks.querySelector('#ebog-del-annuller')?.addEventListener('click', () => { boks.hidden = true; });
  boks.querySelector('#ebog-del-ok')?.addEventListener('click', async ev => {
    const btn = ev.currentTarget;
    const valgte = [...boks.querySelectorAll('input[name="ebog-del"]:checked')];
    const ids = valgte.map(el => el.value).filter(Boolean);
    const navne = valgte.map(el => el.closest('label')?.querySelector('b')?.textContent || '').filter(Boolean);
    btn.disabled = true;
    const st = boks.querySelector('#ebog-del-status');
    if (st) st.textContent = 'Gemmer …';
    try {
      const r = await Store.saetEbogAdgang(bog.id, ids);
      if (r.tilfoejet) toast(`Delt med ${navne.join(', ') || 'brugere'} – ${r.tilfoejet} ny${r.tilfoejet === 1 ? '' : 'e'}`);
      else if (r.fjernet) toast(`Adgang opdateret – ${r.fjernet} fjernet`);
      else toast(ids.length ? `Ingen ændring – ${navne.join(', ') || 'de valgte'} havde adgang` : 'Adgang fjernet for alle andre');
      visEbog(bog);
    } catch (err) {
      toast(err.message || 'Kunne ikke gemme adgang');
      if (st) st.textContent = err.message || 'Fejl ved gem';
      btn.disabled = false;
    }
  });
}

async function aabnEbogFraMin(bog) {
  const boks = $('#ebog-fra-min-boks');
  if (!boks) return;
  boks.hidden = false;
  boks.innerHTML = '<p class="hint">Henter dine e-bøger …</p>';
  let liste;
  try { liste = await Store.mineEboeger(); }
  catch (err) { boks.innerHTML = `<p class="hint">${esc(err.message)}</p>`; return; }
  if (!liste.length) {
    boks.innerHTML = '<p class="hint">Du har ingen e-bøger på din egen reol endnu. Læg filen op hos dig først, og aktivér den her bagefter.</p>';
    return;
  }
  const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
  const score = e => {
    const t = e.boeger || {};
    let s = 0;
    if (bog.isbn && t.isbn && bog.isbn === t.isbn) s += 100;
    if (norm(bog.titel) && norm(t.titel) === norm(bog.titel)) s += 50;
    else if (norm(bog.titel) && norm(t.titel).includes(norm(bog.titel).slice(0, 12))) s += 20;
    return s;
  };
  const sorteret = [...liste].sort((a, b) => score(b) - score(a) || String(a.boeger?.titel || '').localeCompare(String(b.boeger?.titel || ''), 'da'));
  const bedst = score(sorteret[0]) >= 20 ? sorteret[0].bog_id : '';
  boks.innerHTML = `<label class="felt-navn">Vælg e-bog fra din reol (deles – kopieres ikke)
      <select id="ebog-fra-min-valg">${sorteret.map(e => {
        const t = e.boeger || {};
        const forf = (t.forfattere || []).join(', ');
        const mb = e.stoerrelse ? `${(e.stoerrelse / 1048576).toFixed(1).replace('.', ',')} MB` : '';
        return `<option value="${esc(e.bog_id)}"${e.bog_id === bedst ? ' selected' : ''}>${esc(t.titel || 'Uden titel')}${forf ? ' – ' + esc(forf) : ''} (${esc(e.format || '').toUpperCase()}${mb ? ', ' + mb : ''})</option>`;
      }).join('')}</select></label>
    <div class="ebog-knapper" style="margin-top:8px">
      <button type="button" class="knap primaer" id="ebog-fra-min-ok">Aktivér (del fil)</button>
      <button type="button" class="knap lille" id="ebog-fra-min-annuller">Annuller</button>
    </div>`;
}

const hentScriptEn = src => new Promise((ok, fejl) => {
  if ([...document.scripts].some(s => s.src.endsWith(src))) return ok();
  const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = fejl; document.head.appendChild(s);
});
const LAESER = 'hyldest-laeser';
function laeserIndstillinger() { try { return { str: 100, moerk: false, ...JSON.parse(localStorage.getItem(LAESER) || '{}') }; } catch { return { str: 100, moerk: false }; } }
function gemLaeserIndstillinger(x) { try { localStorage.setItem(LAESER, JSON.stringify(x)); } catch { /* privat vindue */ } }

// Åbn/gem PDF i telefonens egen visning (bruges fra læserens ⤴-knap)
async function delPdf(b, blob) {
  const navn = (b.titel || 'e-bog').replace(/[^\wæøåÆØÅ.-]+/g, '-') + '.pdf';
  const fil = new File([blob], navn, { type: 'application/pdf' });
  if (/iPhone|iPad|iPod|Android/i.test(navigator.userAgent) && navigator.canShare?.({ files: [fil] })) {
    try { await navigator.share({ files: [fil], title: b.titel }); return; } catch (e) { if (e?.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(blob);
  if (!window.open(url, '_blank')) { const a = document.createElement('a'); a.href = url; a.download = navn; document.body.appendChild(a); a.click(); a.remove(); }
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// PDF i læseren (pdf.js, lagt lokalt i vendor/). To visninger:
//  • Tekst (standard): sidens tekst trækkes ud og vises som almindelig tekst, der tilpasser sig skærmen (skriftstørrelse A−/A+).
//  • Side: den originale side, tilpasset skærmens bredde (zoom A−/A+). Sider uden tekst (scannede/billeder) vises altid sådan.
// Begge: én PDF-side ad gangen, stryg/tryk for at bladre, mørk tilstand, og siden huskes.
const romertal = /^(?=[ivxlcdm]+$)m{0,3}(cm|cd|d?c{0,3})(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})$/i;
async function pdfSideTekst(p) {
  const tc = await p.getTextContent();
  const H = p.getViewport({ scale: 1 }).height;
  const linjer = [];
  for (const it of tc.items) {
    if (typeof it.str !== 'string' || !it.str.trim()) continue;
    const x = it.transform[4], y = it.transform[5], h = Math.abs(it.transform[3]) || it.height || 10;
    let l = linjer.find(l => Math.abs(l.y - y) < Math.max(l.h, h) * 0.5);
    if (!l) { l = { y, h, dele: [] }; linjer.push(l); }
    l.h = Math.max(l.h, h);
    l.dele.push({ x, s: it.str, w: it.width || 0 });
  }
  linjer.sort((a, b) => b.y - a.y);
  for (const l of linjer) {
    l.dele.sort((a, b) => a.x - b.x);
    let t = '', slut = null;
    for (const d of l.dele) {
      if (slut != null && d.x - slut > l.h * 0.12 && !/\s$/.test(t) && !/^\s/.test(d.s)) t += ' ';
      t += d.s; slut = d.x + d.w;
    }
    l.tekst = t.replace(/\s+/g, ' ').trim();
    l.x0 = l.dele[0].x;
  }
  // Sidetal og løbende sidehoveder/-fødder (korte linjer helt øverst/nederst) springes over
  const brug = linjer.filter((l, i) => {
    if (/^[\d\s–—-]+$/.test(l.tekst) || romertal.test(l.tekst)) return false;
    const kant = l.y > H * 0.93 || l.y < H * 0.06;
    return !(kant && l.tekst.length < 60 && (i === 0 || i === linjer.length - 1));
  });
  if (!brug.length) return [];
  const afstande = brug.slice(1).map((l, i) => brug[i].y - l.y).filter(a => a > 0).sort((a, b) => a - b);
  const normal = afstande[Math.floor(afstande.length / 2)] || brug[0].h * 1.2;
  const venstre = Math.min(...brug.map(l => l.x0));
  const afsnit = [];
  let cur = '';
  brug.forEach((l, i) => {
    const forrige = brug[i - 1];
    const nyt = i === 0 || (forrige.y - l.y) > normal * 1.5 || (l.x0 - venstre > l.h * 0.8 && /[.!?:"”»]$/.test(forrige.tekst));
    if (nyt && cur) { afsnit.push(cur); cur = ''; }
    if (!cur) cur = l.tekst;
    else if (/[a-zæøåäöü][-\u2010\u2011\u00AD]$/i.test(cur) && /^[a-zæøåäöü]/.test(l.tekst)) cur = cur.slice(0, -1) + l.tekst; // orddeling samles (også typografisk bindestreg)
    else cur += ' ' + l.tekst;
  });
  if (cur) afsnit.push(cur);
  return afsnit;
}

async function laesPdf(b, eb) {
  const dlg = $('#dlg-laeser');
  const ind = laeserIndstillinger();
  const status = t => { $('#laeser-status').textContent = t; };
  const side = $('#laeser-side');
  $('#laeser-titel').textContent = b.titel;
  side.innerHTML = '';
  side.classList.add('pdf');
  $('#laeser-procent').textContent = '';
  $('#laeser-del').hidden = false;
  const knapVis = $('#laeser-visning');
  knapVis.hidden = false;
  dlg.classList.toggle('moerk', ind.moerk);
  status('Åbner bogen …');
  dlg.showModal();
  let doc = null, nr = 1, zoom = 1, tegner = null, gemTimer = null, blob = null, vent = null, tur = 0;
  let visning = ind.pdfVisning === 'side' ? 'side' : 'tekst';
  const tekstCache = new Map();
  const hentTekst = n => { if (!tekstCache.has(n)) tekstCache.set(n, doc.getPage(n).then(pdfSideTekst).catch(() => [])); return tekstCache.get(n); };
  const nyStr = () => { if (!dlg.open || !doc) return; clearTimeout(vent); vent = setTimeout(tegn, 200); };
  const luk = () => {
    clearTimeout(gemTimer);
    try { tegner?.cancel(); doc?.destroy(); } catch { /* ok */ }
    document.removeEventListener('keydown', taster);
    window.removeEventListener('resize', nyStr);
    side.ontouchstart = side.ontouchend = side.ontouchmove = side.ontouchcancel = null;
    $('#laeser-procent').onclick = null;
    side.classList.remove('pdf', 'pdf-tekst-tilstand'); side.innerHTML = '';
    $('#laeser-del').hidden = true; knapVis.hidden = true;
    if (dlg.open) dlg.close();
    aabnBog(b.id);
  };
  const taster = e => { if (e.key === 'ArrowRight') gaa(nr + 1); if (e.key === 'ArrowLeft') gaa(nr - 1); };
  $('#laeser-luk').onclick = luk;
  dlg.oncancel = e => { e.preventDefault(); luk(); };
  const gem = () => {
    clearTimeout(gemTimer);
    gemTimer = setTimeout(() => Store.gemLaeseposition(b.id, `side:${nr}`, Math.round(nr / doc.numPages * 1000) / 10).catch(() => {}), 1000);
  };
  const visKnap = () => { knapVis.textContent = visning === 'tekst' ? '📄 Side' : 'Aa Tekst'; knapVis.setAttribute('aria-label', visning === 'tekst' ? 'Vis den originale side' : 'Vis som tekst, der tilpasser sig skærmen'); };
  const tegnSide = async (min, note = '') => {
    try { tegner?.cancel(); } catch { /* ok */ }
    const p = await doc.getPage(nr);
    const grund = p.getViewport({ scale: 1 });
    const vp = p.getViewport({ scale: (side.clientWidth - 8) / grund.width * zoom }); // tilpasset skærmens bredde
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const c = document.createElement('canvas');
    c.width = Math.floor(vp.width * dpr); c.height = Math.floor(vp.height * dpr);
    c.style.width = `${Math.floor(vp.width)}px`; c.style.height = `${Math.floor(vp.height)}px`;
    tegner = p.render({ canvasContext: c.getContext('2d'), viewport: vp, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null });
    try { await tegner.promise; } catch (e) { if (e?.name === 'RenderingCancelledException') return; throw e; }
    if (min !== tur) return;
    side.classList.remove('pdf-tekst-tilstand');
    if (note) { const n = document.createElement('p'); n.className = 'pdf-note'; n.textContent = note; side.replaceChildren(n, c); }
    else side.replaceChildren(c);
  };
  const tegn = async () => {
    if (!doc) return;
    const min = ++tur;
    if (visning === 'tekst') {
      const afsnit = await hentTekst(nr);
      if (min !== tur) return;
      if (afsnit.join('').length < 15) await tegnSide(min, afsnit.length ? '' : 'Siden har ingen tekst (billede eller scanning) – vises som original side.');
      else {
        const art = document.createElement('article');
        art.className = 'pdf-tekst';
        art.style.fontSize = `${(ind.str / 100) * 1.12}rem`;
        art.innerHTML = afsnit.map(a => `<p>${esc(a)}</p>`).join('');
        side.classList.add('pdf-tekst-tilstand');
        side.replaceChildren(art);
      }
      if (nr < doc.numPages) hentTekst(nr + 1); // klar til næste side
    } else await tegnSide(min);
    if (min !== tur) return;
    side.scrollTop = 0;
    $('#laeser-procent').textContent = `Side ${nr} af ${doc.numPages}`;
  };
  const gaa = n => { if (!doc || n < 1 || n > doc.numPages || n === nr) return; nr = n; tegn(); gem(); };
  try {
    const vis = await import('./vendor/pdfjs-4.10.38/pdf.min.mjs');
    vis.GlobalWorkerOptions.workerSrc = 'vendor/pdfjs-4.10.38/pdf.worker.min.mjs';
    ({ blob } = await Store.hentEbog(b.id));
    doc = await vis.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), isEvalSupported: false, standardFontDataUrl: 'vendor/pdfjs-4.10.38/standard_fonts/' }).promise;
    const gemt = /^side:(\d+)$/.exec(eb.position || '');
    nr = Math.min(Math.max(1, gemt ? Number(gemt[1]) : 1), doc.numPages);
    visKnap();
    await tegn();
    status('');
    document.addEventListener('keydown', taster);
    $('#laeser-forrige').onclick = $('#laeser-tilbage').onclick = () => gaa(nr - 1);
    $('#laeser-naeste').onclick = $('#laeser-frem').onclick = () => gaa(nr + 1);
    $('#laeser-procent').onclick = () => {
      const v = prompt(`Gå til side (1–${doc.numPages}):`, String(nr));
      const n = parseInt(v || '', 10);
      if (n >= 1 && n <= doc.numPages) gaa(n);
    };
    const stoerrelse = d => {
      if (visning === 'tekst') { ind.str = Math.min(220, Math.max(70, ind.str + d * 10)); gemLaeserIndstillinger(ind); const a = side.querySelector('.pdf-tekst'); if (a) a.style.fontSize = `${(ind.str / 100) * 1.12}rem`; else tegn(); }
      else { zoom = Math.min(3, Math.max(1, Math.round((zoom + d * 0.25) * 100) / 100)); tegn(); }
    };
    $('#laeser-mindre').onclick = () => stoerrelse(-1);
    $('#laeser-stoerre').onclick = () => stoerrelse(1);
    $('#laeser-tema').onclick = () => { ind.moerk = !ind.moerk; gemLaeserIndstillinger(ind); dlg.classList.toggle('moerk', ind.moerk); };
    knapVis.onclick = () => { visning = visning === 'tekst' ? 'side' : 'tekst'; ind.pdfVisning = visning; gemLaeserIndstillinger(ind); visKnap(); tegn(); };
    $('#laeser-del').onclick = () => delPdf(b, blob);
    // Stryg vandret for at bladre (lodret rulning af siden påvirkes ikke; ikke når siden er zoomet ind)
    let x0 = null, y0 = null, x1 = 0, y1 = 0;
    side.ontouchstart = e => { const t = e.changedTouches[0]; x0 = visning === 'side' && zoom > 1 ? null : t.screenX; y0 = t.screenY; x1 = t.screenX; y1 = t.screenY; };
    side.ontouchmove = e => { const t = e.changedTouches[0]; x1 = t.screenX; y1 = t.screenY; };
    // iPhone afbryder ofte berøringen (touchcancel), når den begynder at rulle – derfor bruges sidste kendte position
    side.ontouchend = side.ontouchcancel = e => {
      if (x0 == null) return;
      const t = e.changedTouches?.[0];
      const dx = (t ? t.screenX : x1) - x0, dy = (t ? t.screenY : y1) - y0;
      if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.2) gaa(dx > 0 ? nr - 1 : nr + 1);
      x0 = null;
    };
    window.addEventListener('resize', nyStr);
  } catch (err) {
    console.error('pdf', err);
    status(/password/i.test(err?.name || err?.message || '') ? 'PDF\'en er beskyttet med adgangskode og kan ikke åbnes her.' : 'PDF\'en kunne ikke åbnes her. Tryk ⤴ for at åbne den i en anden app.');
    if (blob) $('#laeser-del').onclick = () => delPdf(b, blob);
  }
}

async function laesEbog(b, eb) {
  const status = t => { $('#laeser-status').textContent = t; };
  if (eb.format === 'pdf') return laesPdf(b, eb);
  $('#laeser-del').hidden = true;
  $('#laeser-visning').hidden = true;
  const dlg = $('#dlg-laeser');
  const ind = laeserIndstillinger();
  $('#laeser-titel').textContent = b.titel;
  $('#laeser-side').innerHTML = '';
  $('#laeser-procent').textContent = '';
  dlg.classList.toggle('moerk', ind.moerk);
  status('Åbner bogen …');
  dlg.showModal();
  let bog = null, visning = null, gemTimer = null;
  const luk = () => {
    clearTimeout(gemTimer);
    try { visning?.destroy(); bog?.destroy(); } catch { /* ok */ }
    document.removeEventListener('keydown', taster);
    if (dlg.open) dlg.close();
    aabnBog(b.id);
  };
  const taster = e => { if (e.key === 'ArrowRight') visning?.next(); if (e.key === 'ArrowLeft') visning?.prev(); };
  $('#laeser-luk').onclick = luk;
  dlg.oncancel = e => { e.preventDefault(); luk(); };
  try {
    await hentScriptEn('vendor/jszip-3.10.1.min.js');
    await hentScriptEn('vendor/epub-0.3.93.min.js');
    const { blob } = await Store.hentEbog(b.id);
    bog = window.ePub(await blob.arrayBuffer());
    visning = bog.renderTo('laeser-side', { width: '100%', height: '100%', flow: 'paginated', spread: 'none', allowScriptedContent: false });
    visning.themes.register('lys', { body: { background: '#fbf8f2 !important', color: '#2a211a !important' } });
    visning.themes.register('moerk', { body: { background: '#1b1612 !important', color: '#e9e1d6 !important' }, a: { color: '#e0b46a !important' } });
    const tema = () => { visning.themes.select(ind.moerk ? 'moerk' : 'lys'); visning.themes.fontSize(`${ind.str}%`); dlg.classList.toggle('moerk', ind.moerk); };
    tema();
    await visning.display(eb.position || undefined);
    status('');
    document.addEventListener('keydown', taster);
    $('#laeser-forrige').onclick = $('#laeser-tilbage').onclick = () => visning.prev();
    $('#laeser-naeste').onclick = $('#laeser-frem').onclick = () => visning.next();
    $('#laeser-procent').onclick = null;
    visning.on('keyup', taster);
    $('#laeser-mindre').onclick = () => { ind.str = Math.max(70, ind.str - 10); gemLaeserIndstillinger(ind); tema(); };
    $('#laeser-stoerre').onclick = () => { ind.str = Math.min(200, ind.str + 10); gemLaeserIndstillinger(ind); tema(); };
    $('#laeser-tema').onclick = () => { ind.moerk = !ind.moerk; gemLaeserIndstillinger(ind); tema(); };
    // Stryg til siden på telefon
    let x0 = null;
    visning.on('touchstart', ev => { x0 = ev.changedTouches?.[0]?.screenX ?? null; });
    visning.on('touchend', ev => { const x1 = ev.changedTouches?.[0]?.screenX; if (x0 == null || x1 == null) return; if (x1 - x0 > 50) visning.prev(); else if (x0 - x1 > 50) visning.next(); x0 = null; });
    // Hvor langt er man nået (beregnes i baggrunden) – og gem læsepositionen løbende
    let procent = eb.procent || null;
    const visProcent = () => { $('#laeser-procent').textContent = procent != null ? `${Math.round(procent)} % læst` : ''; };
    visProcent();
    bog.ready.then(() => bog.locations.generate(1600)).then(() => {
      const cfi = visning.currentLocation()?.start?.cfi;
      if (cfi) { procent = bog.locations.percentageFromCfi(cfi) * 100; visProcent(); }
    }).catch(() => {});
    visning.on('relocated', loc => {
      const cfi = loc?.start?.cfi;
      if (!cfi) return;
      if (bog.locations.length()) { procent = bog.locations.percentageFromCfi(cfi) * 100; visProcent(); }
      clearTimeout(gemTimer);
      gemTimer = setTimeout(() => Store.gemLaeseposition(b.id, cfi, procent).catch(() => {}), 1200);
    });
  } catch (err) {
    console.error('e-bog', err);
    status('Bogen kunne ikke åbnes. Er det en EPUB uden kopibeskyttelse (DRM)?');
  }
}

// Har kataloget oplysninger, som bogen mangler? Så tilbydes de – bogens egne oplysninger røres ikke.
const KATALOG_FELTER = { cover: 'forside', udgave: 'udgave', format: 'format', forlag: 'forlag', udgivet: 'udgivelsesdato', sider: 'sider', originaltitel: 'originaltitel', serie: 'serie', serie_nr: 'nr. i serien', sprog: 'sprog', beskrivelse: 'beskrivelse' };
async function visKatalogTilbud(b) {
  const el = $('#katalog-tilbud');
  if (!el || !b.isbn || Store.demo) return;
  const k = await Store.katalogUdgave(ISBN.til13(b.isbn)).catch(() => null);
  if (!k || $('#katalog-tilbud') !== el) return;
  const mangler = Object.keys(KATALOG_FELTER).filter(f => k[f] && !b[f] && !(f === 'cover' && String(b.cover || '').startsWith('data:')));
  if (!mangler.length) return;
  el.innerHTML = `<div class="katalog-tilbud"><span>📚 Kataloget kender ${mangler.map(f => KATALOG_FELTER[f]).join(', ')} for denne udgave${k.kilde ? ` (fra ${esc(k.kilde)})` : ''}.</span>
    <button class="knap lille primaer" id="katalog-udfyld">Udfyld det manglende</button></div>`;
  $('#katalog-udfyld').onclick = async () => {
    const aendr = Object.fromEntries(mangler.map(f => [f, k[f]]));
    const ny = await gemStatus(b, aendr);
    toast('Bogen er opdateret med katalogets oplysninger');
    aabnBog(ny.id);
  };
}

// ==================== tilføj ====================
let tilfoejValg = 'reol';
function hyldeFraValg(v) {
  return v === 'koeb' ? { hylde: 'oensket', laesestatus: 'ulaest' } : v === 'vil' ? { hylde: 'reol', laesestatus: 'skal_laeses' } : { hylde: 'reol', laesestatus: 'ulaest' };
}
function aabnTilfoej() {
  tilfoejValg = tilstand.fane === 'koeb' ? 'koeb' : tilstand.fane === 'vil' ? 'vil' : 'reol';
  visTilfoejValg();
  // Start altid med et tomt søgefelt – ikke den forrige søgning
  $('#soeg-input').value = '';
  soegForslag.skjul();
  visRydKnap('soeg-input');
  $('#soeg-resultat').innerHTML = '';
  $('#isbn-input').value = '';
  $('#mange-status').textContent = '';
  $('#dlg-tilfoej').showModal();
}
function visTilfoejValg() {
  $$('#tilfoej-hylde button').forEach(b => b.setAttribute('aria-checked', String(b.dataset.v === tilfoejValg)));
}
$('#btn-tilfoej').addEventListener('click', aabnTilfoej);
$('#tilfoej-hylde').addEventListener('click', e => {
  const b = e.target.closest('button'); if (b) { tilfoejValg = b.dataset.v; visTilfoejValg(); }
});

// Fundet et ISBN (skrevet, scannet eller fra søgning)
async function haandterIsbn(raa, { fraScan = false, ekstra = null } = {}) {
  const ren = ISBN.rens(raa);
  if (!ISBN.gyldig(ren)) { toast('Det ligner ikke et gyldigt ISBN. Tjek tallene.'); return; }
  const isbn = ISBN.til13(ren);
  const findes = Store.boeger.find(b => b.isbn && ISBN.til13(b.isbn) === isbn);
  if (findes) {
    $('#dlg-tilfoej').close();
    aabnBog(findes.id, `Du har allerede denne bog (${HYLDE[findes.hylde].toLowerCase()}${erLaest(findes) ? ', læst' : ''}).`);
    return;
  }
  toast('Slår bogen op …');
  const data = await ISBN.opslag(isbn);
  $('#dlg-tilfoej').close();
  const bog = { ...(ekstra || {}), ...(data || {}), isbn, ...hyldeFraValg(tilfoejValg) };
  if (ekstra) for (const k of Object.keys(ekstra)) if (!bog[k] && ekstra[k]) bog[k] = ekstra[k];
  aabnRet(bog, { fraScan, kilde: data && data.titel ? `Data fra ${data.kilde}. Tjek gerne oplysningerne.` : ikkeFundet() });
}

$('#form-isbn').addEventListener('submit', e => {
  e.preventDefault();
  const v = $('#isbn-input').value.trim();
  if (v) haandterIsbn(v);
});

// ==================== forslag: katalog, Google og AI ====================
// Hurtige forslag kommer fra jeres fælles katalog og Google. Efter en pause tolker AI'en løse beskrivelser og
// stavefejl; AI-forslag vises kun, når serveren har genfundet bogen i kataloget eller hos Google.
const kildeMaerke = k => (k || '').startsWith('AI') ? '✨ AI' : k === 'Katalog' ? '📚 Katalog' : 'Google';
function forslagLinje(b, i) {
  const aar = b.udgivet ? String(b.udgivet).slice(0, 4) : '';
  return `<button type="button" class="resultat" data-fi="${i}">${cover(b)}
    <span class="resultat-tekst"><b>${esc(b.titel)}</b><small>${esc((b.forfattere || []).join(', '))}${aar ? ' · ' + esc(aar) : ''}${b.forlag ? ' · ' + esc(b.forlag) : ''}${kommende(b.udgivet) ? ' · <span class="udkommer">kommer ' + esc(omDage(dageTil(b.udgivet))) + '</span>' : ''}</small>
    ${b.begrundelse ? `<small class="ai-grund">${esc(b.begrundelse)}</small>` : ''}</span>
    <span class="kilde-maerke${(b.kilde || '').startsWith('AI') ? ' ai' : ''}">${esc(kildeMaerke(b.kilde))}</span></button>`;
}
const ordAntal = q => q.trim().split(/\s+/).filter(Boolean).length;

async function hurtigeForslag(q) {
  if (!Store.demo) {
    const r = await Store.forslag(q).catch(() => null);
    if (r && Array.isArray(r.forslag)) return { liste: r.forslag, ai: !!r.ai, budget: !!r.budget, kvote: r.google === 429 };
  }
  const g = await ISBN.soeg(q);
  return { liste: g, ai: false, budget: false, kvote: ISBN.status.google === 'kvote' };
}

// Forbinder et eller flere inputfelter med en forslagsliste
function forslagsLister({ felter, boks, q, vaelg, aktiv = () => true, tomTekst = '' }) {
  let seq = 0, liste = [], aiListe = [], aiTolkning = '', aiTilgaengelig = false, aiBudgetStop = false, aiStatus = '', sidsteQ = '', tidsur, aiTidsur;
  const aiCache = new Map();
  const vis = (hurtigStatus = '') => {
    const alle = [...aiListe, ...liste.filter(x => !aiListe.some(a => (a.isbn && a.isbn === x.isbn) || a.titel === x.titel))];
    boks._alle = alle;
    if (!sidsteQ) { boks.hidden = true; boks.innerHTML = ''; return; }
    boks.hidden = false;
    boks.innerHTML = `
      ${aiTolkning ? `<p class="ai-tolkning">✨ ${esc(aiTolkning)}</p>` : ''}
      ${alle.length ? alle.map(forslagLinje).join('') : (hurtigStatus ? '' : `<p class="hint">${esc(tomTekst || 'Ingen forslag endnu.')}</p>`)}
      ${hurtigStatus ? `<p class="hint">${esc(hurtigStatus)}</p>` : ''}
      ${aiStatus === 'tænker' ? '<p class="hint ai-taenker">✨ AI tænker over, hvad du mener …</p>' : ''}
      ${aiTilgaengelig && !aiStatus && ordAntal(sidsteQ) >= 1 ? '<button type="button" class="link spoerg-ai">✨ Spørg AI om flere forslag</button>' : ''}
      ${aiBudgetStop ? '<p class="hint">AI-forslag er midlertidigt stoppet. Kontakt en admin. Katalog- og Google-søgning virker stadig.</p>' : ''}
      ${aiStatus === 'fejl' && !aiBudgetStop && !hurtigStatus ? '<p class="hint">AI-forslag virker ikke lige nu.</p>' : ''}`;
  };
  const spoergAi = async (minSeq) => {
    const qq = sidsteQ;
    if (!aiTilgaengelig || qq.length < 3) return;
    if (aiCache.has(qq)) { ({ forslag: aiListe, tolkning: aiTolkning } = aiCache.get(qq)); aiStatus = 'færdig'; return vis(); }
    aiStatus = 'tænker'; vis();
    const r = await Store.aiForslag(qq, liste.slice(0, 12)).catch(() => null);
    if (minSeq !== seq) return;
    if (r?.status === 402 || r?.budget) {
      aiBudgetStop = true; aiTilgaengelig = false; aiStatus = 'fejl'; aiListe = []; aiTolkning = '';
      return vis(r.fejl || '');
    }
    if (!r || r.status !== 200) {
      aiStatus = 'fejl'; aiListe = []; aiTolkning = '';
      return vis(r?.fejl || (r?.status === 503 ? 'AI-nøglen mangler eller virker ikke i Supabase.' : 'AI-forslag virker ikke lige nu.'));
    }
    aiCache.set(qq, r);
    aiListe = r.forslag || []; aiTolkning = aiListe.length ? r.tolkning : (r.tolkning ? r.tolkning + ' – men jeg kunne ikke finde et sikkert match.' : '');
    aiStatus = 'færdig'; vis();
  };
  const kør = async ({ straks = false, medAi = false } = {}) => {
    if (!aktiv()) { boks.hidden = true; return; }
    const qq = q().trim();
    clearTimeout(tidsur); clearTimeout(aiTidsur);
    if (qq.length < 3) { sidsteQ = ''; liste = []; aiListe = []; aiTolkning = ''; aiStatus = ''; return vis(); }
    const køre = async () => {
      const mit = ++seq;
      sidsteQ = qq; aiListe = []; aiTolkning = ''; aiStatus = ''; aiBudgetStop = false;
      vis('Søger …');
      const r = await hurtigeForslag(qq);
      if (mit !== seq) return;
      liste = r.liste; aiTilgaengelig = r.ai; aiBudgetStop = !!r.budget;
      vis(r.kvote && !liste.length ? 'Google Books har nået sin grænse for i dag.' : '');
      // AI af sig selv ved løse beskrivelser (mange ord) eller ingen hits – ellers via knappen
      if (aiTilgaengelig && (medAi || ordAntal(qq) >= 3 || !liste.length)) aiTidsur = setTimeout(() => spoergAi(mit), medAi ? 0 : 900);
    };
    if (straks) køre(); else tidsur = setTimeout(køre, 450);
  };
  for (const f of felter) f.addEventListener('input', () => kør());
  boks.addEventListener('click', e => {
    if (e.target.closest('.spoerg-ai')) return spoergAi(seq);
    const k = e.target.closest('[data-fi]');
    if (k) vaelg(boks._alle[Number(k.dataset.fi)]);
  });
  return { kør, skjul: () => { sidsteQ = ''; ++seq; clearTimeout(tidsur); clearTimeout(aiTidsur); boks.hidden = true; boks.innerHTML = ''; } };
}

// Tilføj bog → søg på titel / forfatter / beskrivelse
const soegForslag = forslagsLister({
  felter: [$('#soeg-input')], boks: $('#soeg-resultat'), q: () => $('#soeg-input').value,
  tomTekst: 'Ingen bøger fundet. Prøv andre ord, beskriv bogen – eller opret den manuelt.',
  vaelg: b => {
    if (b.isbn) return haandterIsbn(b.isbn, { ekstra: b });
    $('#dlg-tilfoej').close();
    aabnRet({ ...b, ...hyldeFraValg(tilfoejValg) }, { kilde: `Data fra ${b.kilde}.` });
  },
});
$('#form-soeg').addEventListener('submit', e => { e.preventDefault(); soegForslag.kør({ straks: true, medAi: ordAntal($('#soeg-input').value) >= 2 }); });

$('#btn-manuel').addEventListener('click', () => {
  $('#dlg-tilfoej').close();
  aabnRet({ ...hyldeFraValg(tilfoejValg), titel: $('#soeg-input').value.trim() });
});

// Mange ISBN på én gang
$('#btn-mange').addEventListener('click', async () => {
  const linjer = $('#isbn-mange').value.split(/[\s,;]+/).map(ISBN.rens).filter(Boolean);
  const st = $('#mange-status');
  const gyldige = [...new Set(linjer.filter(ISBN.gyldig).map(ISBN.til13))];
  const kendte = new Set(Store.boeger.map(b => b.isbn && ISBN.til13(b.isbn)));
  const nye = gyldige.filter(i => !kendte.has(i));
  if (!nye.length) { st.textContent = gyldige.length ? 'Du har allerede alle bøgerne.' : 'Ingen gyldige ISBN fundet.'; return; }
  const liste = [];
  for (let i = 0; i < nye.length; i++) {
    st.textContent = `Slår op ${i + 1} af ${nye.length} …`;
    const d = await ISBN.opslag(nye[i]);
    liste.push({ titel: `ISBN ${nye[i]}`, ...(d || {}), isbn: nye[i], ...hyldeFraValg(tilfoejValg) });
  }
  try {
    await Store.importer(liste);
    st.textContent = `${liste.length} bøger tilføjet${linjer.length - gyldige.length ? ` (${linjer.length - gyldige.length} ugyldige sprunget over)` : ''}.`;
    $('#isbn-mange').value = '';
  } catch (err) { st.textContent = err.message; }
});

// Masse-upload af e-bogsfiler (EPUB/PDF) – metadata + ISBN-opslag + cover + upload
const normTitel = normTitelMeta;
function findEksisterendeBog(meta) {
  if (meta.isbn) {
    const i13 = ISBN.til13(meta.isbn);
    const viaIsbn = Store.boeger.find(b => b.isbn && ISBN.til13(b.isbn) === i13);
    if (viaIsbn) return viaIsbn;
  }
  const t = normTitel(meta.titel);
  if (!t || t === 'uden titel') return null;
  const forf0 = normTitel((meta.forfattere || [])[0] || '');
  return Store.boeger.find(b => {
    if (normTitel(b.titel) !== t) return false;
    if (!forf0) return true;
    return (b.forfattere || []).some(f => normTitel(f).includes(forf0) || forf0.includes(normTitel(f)));
  }) || null;
}

/** Hent cover: ISBN-cover, EPUB-billede, ellers første forsidesøgning på titel+forfatter. */
async function hentCoverTilMeta(meta) {
  if (meta.cover) return meta.cover;
  const titel = meta.titel || '';
  const forf = (meta.forfattere || [])[0] || '';
  if (titel.length < 2) return '';
  const covers = await Store.findCovers(titel, forf).catch(() => []);
  if (covers?.[0]?.cover) return covers[0].cover;
  const soegt = await ISBN.soeg([titel, forf].filter(Boolean).join(' ')).catch(() => []);
  const hit = soegt.find(b => b.cover && titelLigner(b.titel, titel));
  return hit?.cover || soegt.find(b => b.cover)?.cover || '';
}

$('#ebog-mange').addEventListener('change', async e => {
  const filer = [...(e.target.files || [])].filter(f => /\.(epub|pdf)$/i.test(f.name) || /epub|pdf/.test(f.type));
  e.target.value = '';
  const st = $('#ebog-mange-status');
  if (!filer.length) { st.textContent = 'Vælg EPUB- eller PDF-filer.'; return; }
  if (!Store.kanEboeger) { st.textContent = 'E-bøger kan ikke lægges op her.'; return; }
  let ok = 0, matched = 0, oprettet = 0, fejl = 0;
  const hylde = hyldeFraValg(tilfoejValg);
  for (let i = 0; i < filer.length; i++) {
    const fil = filer[i];
    st.textContent = `Behandler ${i + 1} af ${filer.length}: ${fil.name} …`;
    try {
      if (fil.size > 50 * 1024 * 1024) throw new Error('Filen er for stor (højst 50 MB).');
      let meta = await metaFraEbogFil(fil);
      if (meta.isbn && !mistænkeligIsbn(meta.isbn)) {
        const fuld = await ISBN.opslag(meta.isbn).catch(() => null);
        const fuldOk = fuld && !mistænkeligTitel(fuld.titel)
          && (!meta.titel || mistænkeligTitel(meta.titel) || titelLigner(fuld.titel, meta.titel)
            || !(meta.forfattere || []).length
            || (fuld.forfattere || []).some(f => titelLigner(f, (meta.forfattere || [])[0])));
        if (fuldOk) {
          meta = {
            ...meta,
            titel: (fuld.titel || meta.titel || 'Uden titel').slice(0, 500),
            undertitel: (fuld.undertitel || meta.undertitel || '').slice(0, 500),
            forfattere: (fuld.forfattere?.length ? fuld.forfattere : meta.forfattere),
            forlag: fuld.forlag || meta.forlag,
            udgivet: fuld.udgivet || meta.udgivet,
            cover: fuld.cover || meta.cover || '',
            beskrivelse: (fuld.beskrivelse || meta.beskrivelse || '').slice(0, 20000),
            sider: fuld.sider || null,
            sprog: fuld.sprog || meta.sprog,
            originaltitel: (fuld.originaltitel || '').slice(0, 500),
            serie: (fuld.serie || '').slice(0, 300),
            serie_nr: (fuld.serie_nr || '').slice(0, 20),
            format: 'E-bog',
            kilde: [meta.kilde, fuld.kilde].filter(Boolean).join(' + ').slice(0, 100),
          };
        } else if (fuld && !titelLigner(fuld.titel, meta.titel)) {
          // Forkert ISBN i filen – behold filens titel/forfatter, drop ISBN
          meta = { ...meta, isbn: '', cover: meta.cover || fuld.cover || '' };
        }
      }
      if (!meta.cover) meta.cover = await hentCoverTilMeta(meta);
      let bog = findEksisterendeBog(meta);
      if (bog) {
        matched++;
        const patch = {};
        if (!bog.format) patch.format = 'E-bog';
        if (!bog.isbn && meta.isbn) patch.isbn = meta.isbn;
        if (!bog.cover && meta.cover) patch.cover = meta.cover;
        if (Object.keys(patch).length) bog = await Store.gem({ ...bog, ...patch });
      } else {
        bog = await Store.gem({
          titel: meta.titel,
          undertitel: meta.undertitel || '',
          originaltitel: meta.originaltitel || '',
          forfattere: meta.forfattere,
          isbn: meta.isbn || null,
          forlag: meta.forlag || '',
          udgivet: meta.udgivet || '',
          cover: meta.cover || '',
          beskrivelse: meta.beskrivelse || '',
          sider: meta.sider || null,
          sprog: meta.sprog || '',
          serie: meta.serie || '',
          serie_nr: meta.serie_nr || '',
          format: 'E-bog',
          kilde: meta.kilde,
          ...hylde,
        });
        oprettet++;
      }
      await Store.uploadEbog(bog.id, fil);
      ok++;
    } catch (err) {
      fejl++;
      console.error('ebog-mange', fil.name, err);
      st.textContent = `Fejl ved “${fil.name}”: ${err.message} (fortsætter …)`;
      await new Promise(r => setTimeout(r, 600));
    }
  }
  st.textContent = `Færdig: ${ok} e-bøger lagt op (${oprettet} nye bøger, ${matched} matchede eksisterende)${fejl ? `, ${fejl} fejlede` : ''}.`;
  toast(`${ok} e-bøger klar`);
  render();
});

// ==================== scanner ====================
let strøm = null, scanner = false;
async function sikrDetektor() {
  if ('BarcodeDetector' in window) {
    try { const f = await BarcodeDetector.getSupportedFormats(); if (f.includes('ean_13')) return true; } catch { /* brug reserve */ }
    window.BarcodeDetector = undefined; // den indbyggede kan ikke læse bøgernes stregkode – brug reserven
  }
  if (window.BarcodeDetectionAPI) return 'BarcodeDetector' in window && !!window.BarcodeDetector;
  // iPhone og Firefox: hent en stregkodelæser (WASM ligger lokalt i vendor/)
  await new Promise((ok, fejl) => {
    const s = document.createElement('script');
    s.src = 'vendor/barcode-detector-3.2.2.js'; s.onload = ok; s.onerror = fejl;
    document.head.appendChild(s);
  });
  const api = window.BarcodeDetectionAPI;
  api?.setZXingModuleOverrides?.({ locateFile: (sti, prefix) => sti.endsWith('.wasm') ? new URL('vendor/zxing_reader-3.1.3.wasm', location.href).href : prefix + sti });
  return !!window.BarcodeDetector;
}

async function startScan() {
  let ok = false;
  try { ok = await sikrDetektor(); } catch { ok = false; }
  if (!ok) { toast('Scanneren virker ikke i denne browser. Skriv ISBN-tallene under stregkoden i stedet.'); $('#isbn-input').focus(); return; }
  try {
    strøm = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } });
  } catch {
    toast('Fik ikke lov til at bruge kameraet. Tillad kamera i browserens indstillinger – eller skriv ISBN.');
    return;
  }
  const video = $('#scan-video');
  video.srcObject = strøm;
  await video.play().catch(() => {});
  $('#scan-tekst').textContent = 'Hold stregkoden inden for rammen';
  $('#dlg-scan').showModal();
  scanner = true;
  const det = new BarcodeDetector({ formats: ['ean_13'] });
  let sidste = '';
  const tik = async () => {
    if (!scanner) return;
    try {
      const koder = await det.detect(video);
      for (const k of koder) {
        const v = ISBN.rens(k.rawValue);
        if (ISBN.erBogStregkode(v)) {
          if (navigator.vibrate) navigator.vibrate(80);
          stopScan();
          return haandterIsbn(v, { fraScan: true });
        }
        if (v && v !== sidste) { sidste = v; $('#scan-tekst').textContent = 'Det er ikke en bogstregkode (ISBN starter med 978/979). Prøv den anden.'; }
      }
    } catch { /* prøv igen */ }
    setTimeout(tik, 120);
  };
  tik();
}
function stopScan() {
  scanner = false;
  strøm?.getTracks().forEach(t => t.stop()); strøm = null;
  if ($('#dlg-scan').open) $('#dlg-scan').close();
}
$('#btn-scan').addEventListener('click', startScan);
$('#btn-scan-luk').addEventListener('click', stopScan);
$('#dlg-scan').addEventListener('cancel', stopScan);

// ==================== ret / opret ====================
const formRet = $('#form-ret');
let retBog = null, retFraScan = false;

// ---------- Find cover: forsider fra andre udgaver (titel + forfatter), brugeren vælger ----------
async function vaelgCover(titel, forfatter) {
  const dlg = $('#dlg-cover'), V = $('#cover-valg');
  $('#cover-tekst').textContent = `Søger efter forsider til “${titel}”${forfatter ? ` af ${forfatter}` : ''} …`;
  V.innerHTML = '';
  if (!dlg.open) dlg.showModal();
  if (Store.demo) { $('#cover-tekst').textContent = 'Find cover virker, når du er logget ind.'; return null; }
  const liste = await Store.findCovers(titel, forfatter).catch(() => []);
  if (!dlg.open) return null;
  if (!liste.length) {
    $('#cover-tekst').textContent = 'Der blev ikke fundet nogen forsider. Tag i stedet et billede af bogens forside (📷 Tag billede under “Ret oplysninger”).';
    return null;
  }
  $('#cover-tekst').textContent = 'Forsider fra andre udgaver af bogen. Tryk på den, der passer. Kun billedet bruges – bogens egne oplysninger ændres ikke.';
  V.innerHTML = liste.map((c, i) => `<button type="button" class="cover-mulighed" data-ci="${i}">
      <span class="cover"><img src="${esc(c.cover)}" alt="" loading="lazy" referrerpolicy="no-referrer"></span>
      <small>${esc(c.titel)}</small><small class="hint">${esc(c.kilde)}</small></button>`).join('');
  return new Promise(ok => {
    V.onclick = e => { const k = e.target.closest('[data-ci]'); if (k) { dlg.close(); ok(liste[Number(k.dataset.ci)].cover); } };
    dlg.addEventListener('close', () => ok(null), { once: true });
  });
}

function visCover(url) {
  formRet.cover.value = url || '';
  const t = formRet.titel.value || 'Ny bog';
  $('#ret-cover-vis').outerHTML = cover({ titel: t, forfattere: [formRet.forfattere.value.split(',')[0] || ''], cover: url }, 'stor').replace('class="cover', 'id="ret-cover-vis" class="cover');
}
function visStjerner(v) {
  formRet.bedoemmelse.value = v || '';
  $('#ret-stjerner').innerHTML = stjerner(v);
}

function aabnRet(bog, { fraScan = false, kilde = '' } = {}) {
  retBog = bog; retFraScan = fraScan;
  $('#ret-titel').textContent = bog.id ? 'Ret bog' : 'Ny bog';
  const f = formRet;
  f.reset();
  for (const k of ['isbn', 'titel', 'undertitel', 'originaltitel', 'forlag', 'udgivet', 'udgave', 'sider', 'sprog', 'serie', 'serie_nr', 'noter', 'beskrivelse', 'laest_dato']) f[k].value = bog[k] ?? '';
  if (bog.isbn) f.isbn.value = ISBN.vis(bog.isbn);
  f.forfattere.value = (bog.forfattere || []).join(', ');
  f.tags.value = (bog.tags || []).join(', ');
  if (bog.format && ![...f.format.options].some(o => o.value === bog.format)) f.format.add(new Option(bog.format, bog.format));
  f.format.value = bog.format || '';
  f.hylde.value = bog.hylde || 'reol';
  f.laesestatus.value = bog.laesestatus || 'ulaest';
  visStjerner(bog.bedoemmelse);
  visCover(bog.cover);
  $('#ret-kilde').textContent = kilde;
  $('#forlag-hint').hidden = true;
  $('.foto-tekst').hidden = !Store.demo && !Store.profil?.ai_tilladt;
  visRetEbog(bog);
  retForslag?.skjul();
  $('#btn-gem-scan').hidden = !fraScan;
  $('#dlg-ret').showModal();
  if (!bog.titel) f.titel.focus();
}
$('#ret-stjerner').addEventListener('click', e => {
  const s = e.target.closest('[data-stjerne]');
  if (s) { const n = Number(s.dataset.stjerne); visStjerner(Number(formRet.bedoemmelse.value) === n ? 0 : n); }
});
formRet.titel.addEventListener('change', () => { if (!formRet.cover.value) visCover(''); });

// ---------- forslag i felterne (forfatter / forlag / serie): egne bøger + det fælles katalog ----------
const smaa = s => (s || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim()
  .replace(/ph/g, 'f').replace(/th/g, 't').replace(/ch/g, 'k').replace(/c/g, 'k').replace(/w/g, 'v').replace(/z/g, 's').replace(/(.)\1+/g, '$1');
function egneVaerdier(felt) {
  const ud = new Set();
  for (const b of Store.boeger) {
    if (felt === 'forfatter') (b.forfattere || []).forEach(n => n && ud.add(n));
    else if (b[felt]) ud.add(b[felt]);
  }
  return [...ud];
}
function feltForslag(input, felt, liste) {
  let timer = null, sidst = '';
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const hel = input.value;
      // Flere forfattere: der foreslås kun for det sidste navn efter kommaet
      const i = felt === 'forfatter' ? hel.lastIndexOf(',') : -1;
      const foran = i >= 0 ? hel.slice(0, i + 1) + ' ' : '';
      const q = (i >= 0 ? hel.slice(i + 1) : hel).trim();
      if (q.length < 2 || q === sidst) return;
      sidst = q;
      const n = smaa(q);
      const egne = egneVaerdier(felt).filter(v => smaa(v).includes(n));
      const kat = await Store.feltForslag(felt, q).catch(() => []);
      if (input.value !== hel) return;
      const alle = [...new Set([...egne, ...kat])].filter(v => v !== q).slice(0, 10);
      $(liste).innerHTML = alle.map(v => `<option value="${esc(foran + v)}"></option>`).join('');
    }, 250);
  });
}
feltForslag(formRet.forfattere, 'forfatter', '#dl-forfatter');
feltForslag(formRet.forlag, 'forlag', '#dl-forlag');
feltForslag(formRet.serie, 'serie', '#dl-serie');

// Kender vi forfatteren, foreslås det forlag, forfatteren plejer at udkomme på (egne bøger + kataloget)
async function visForlagHint() {
  const hint = $('#forlag-hint');
  const forf = formRet.forfattere.value.split(',')[0].trim();
  if (!forf || formRet.forlag.value.trim()) { hint.hidden = true; return; }
  const optalt = new Map();
  for (const b of Store.boeger) if (b.forlag && (b.forfattere || []).some(n => smaa(n) === smaa(forf))) optalt.set(b.forlag, (optalt.get(b.forlag) || 0) + 1);
  for (const r of await Store.forlagFor(forf).catch(() => [])) optalt.set(r.forlag, (optalt.get(r.forlag) || 0) + Number(r.antal || 1));
  const top = [...optalt.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([f]) => f);
  if (formRet.forlag.value.trim() || !top.length) { hint.hidden = true; return; }
  const html = `Forslag: ${top.map(f => `<button type="button" data-forlag="${esc(f)}">${esc(f)}</button>`).join('')}`;
  if (hint.innerHTML !== html) hint.innerHTML = html; // tegnes kun om, hvis forslaget er ændret (ellers rammer et tryk en knap, der lige er udskiftet)
  hint.hidden = false;
}
formRet.forfattere.addEventListener('change', visForlagHint);
formRet.forlag.addEventListener('input', () => { if (formRet.forlag.value.trim()) $('#forlag-hint').hidden = true; });
const vaelgForlag = e => {
  const k = e.target.closest('[data-forlag]');
  if (!k) return;
  e.preventDefault();
  formRet.forlag.value = k.dataset.forlag;
  $('#forlag-hint').hidden = true;
};
$('#forlag-hint').addEventListener('pointerdown', vaelgForlag);
$('#forlag-hint').addEventListener('click', vaelgForlag);

// ---------- e-bog i "Ret bog" (samme som i bogvisningen) ----------
let ventendeEbog = null; // e-bog valgt i "Ny bog" – lægges op, når bogen er gemt
async function visRetEbog(bog) {
  const blok = $('#ret-ebog');
  if (!bog?.id) ventendeEbog = null;
  if (!Store.kanEboeger) { blok.hidden = true; blok.innerHTML = ''; return; }
  const support = !!Store.som;
  const hintEgen = 'Kun dine egne, lovligt købte eller lånte filer uden kopibeskyttelse. Kun du kan se dem.';
  const hintSupport = 'Filen gemmes i brugerens private mappe – brugeren kan læse den selv.';
  if (!bog?.id) {
    blok.innerHTML = `<span class="felt-navn">E-bog</span><div class="ebog-knapper">
        <label class="knap lille">📖 ${ventendeEbog ? 'Vælg en anden fil' : (support ? 'Læg e-bog op for brugeren' : 'Tilføj e-bog (EPUB eller PDF)')}<input type="file" id="ret-ebog-fil" accept=".epub,.pdf,application/epub+zip,application/pdf"></label>
        <small class="hint">${ventendeEbog ? `Valgt: ${esc(ventendeEbog.name)} – lægges op, når du trykker Gem.` : (support ? hintSupport : hintEgen)}</small></div>`;
    blok.hidden = false;
    return;
  }
  const eb = await Store.ebog(bog.id).catch(() => null);
  if (retBog?.id !== bog.id) return;
  blok.innerHTML = `<span class="felt-navn">E-bog</span><div class="ebog-knapper">
      <label class="knap lille">📖 ${eb ? 'Udskift e-bog' : (support ? 'Læg e-bog op for brugeren' : 'Tilføj e-bog (EPUB eller PDF)')}<input type="file" id="ret-ebog-fil" accept=".epub,.pdf,application/epub+zip,application/pdf"></label>
      <small class="hint">${eb ? `${esc(eb.format.toUpperCase())} · ${(eb.stoerrelse / 1048576).toFixed(1).replace('.', ',')} MB${support ? ' · brugeren kan åbne den selv' : ' – læses fra bogvisningen'}` : (support ? hintSupport : hintEgen)}</small></div>`;
  blok.hidden = false;
}
$('#ret-ebog').addEventListener('change', async e => {
  if (e.target.id !== 'ret-ebog-fil' || !e.target.files?.[0]) return;
  const fil = e.target.files[0], bog = retBog;
  if (!bog?.id) {
    if (!/\.(epub|pdf)$/i.test(fil.name) && !/epub|pdf/.test(fil.type)) { toast('Vælg en EPUB- eller PDF-fil.'); return; }
    if (fil.size > 50 * 1024 * 1024) { toast('Filen er for stor (højst 50 MB).'); return; }
    ventendeEbog = fil; visRetEbog(bog); return;
  }
  e.target.closest('label').classList.add('travl');
  toast('Lægger e-bogen op …');
  try { await Store.uploadEbog(bog.id, fil); toast('E-bogen er lagt op – tryk på bogen og vælg 📖 Læs'); }
  catch (err) { toast(err.message); }
  visRetEbog(bog);
});

// ---------- læs tekst fra foto (AI aflæser for-/bagside; kun tomme felter udfyldes) ----------
$('#foto-tekst').addEventListener('change', async e => {
  const fil = e.target.files?.[0];
  e.target.value = '';
  if (!fil) return;
  const f = formRet;
  const knap = e.target.closest('label');
  knap.classList.add('travl');
  toast('Læser teksten på billedet …');
  try {
    const x = await Store.laesFoto(fil);
    const udfyldt = [];
    const saet = (felt, v, navn) => { if (v != null && v !== '' && !String(f[felt].value).trim()) { f[felt].value = v; udfyldt.push(navn); } };
    saet('titel', x.titel, 'titel'); saet('undertitel', x.undertitel, 'undertitel'); saet('originaltitel', x.originaltitel, 'originaltitel');
    saet('forfattere', (x.forfattere || []).join(', '), 'forfatter'); saet('forlag', x.forlag, 'forlag'); saet('udgivet', x.udgivet, 'udgivet');
    saet('serie', x.serie, 'serie'); saet('serie_nr', x.serie_nr, 'nr. i serien'); saet('sprog', x.sprog, 'sprog'); saet('sider', x.sider, 'sider');
    saet('beskrivelse', x.beskrivelse, 'beskrivelse');
    if (x.isbn && !f.isbn.value.trim() && ISBN.gyldig(ISBN.rens(x.isbn))) { f.isbn.value = ISBN.vis(ISBN.til13(ISBN.rens(x.isbn))); udfyldt.push('ISBN'); }
    if (udfyldt.length) { toast(`Udfyldt: ${udfyldt.join(', ')} – tjek og ret, før du gemmer`); visForlagHint(); }
    else toast(Object.keys(x).length ? 'Felterne var allerede udfyldt – intet ændret' : 'Der blev ikke fundet nogen tekst. Prøv et skarpere foto.');
  } catch (err) { toast(err.message); }
  finally { knap.classList.remove('travl'); }
});

// Forslag under titlen, når man opretter en bog manuelt
const retForslag = forslagsLister({
  felter: [formRet.titel, formRet.forfattere], boks: $('#ret-forslag'),
  q: () => `${formRet.titel.value} ${formRet.forfattere.value}`.trim(),
  aktiv: () => !retBog?.id && !ISBN.rens(formRet.isbn.value),
  tomTekst: 'Ingen forslag – skriv videre, eller udfyld selv.',
  vaelg: async b => {
    retForslag.skjul();
    let d = b;
    if (b.isbn) {
      const findes = Store.boeger.find(x => x.isbn && ISBN.til13(x.isbn) === ISBN.til13(b.isbn));
      if (findes) toast(`Du har allerede “${findes.titel}” – den bliver ikke oprettet to gange, hvis du gemmer.`);
      $('#ret-kilde').textContent = 'Henter oplysninger …';
      const fuld = await ISBN.opslag(b.isbn).catch(() => null);
      if (fuld && fuld.titel) d = { ...b, ...fuld };
    }
    const f = formRet;
    for (const k of ['titel', 'undertitel', 'originaltitel', 'forlag', 'udgivet', 'udgave', 'sider', 'sprog', 'serie', 'serie_nr', 'beskrivelse']) if (d[k]) f[k].value = d[k];
    if (d.isbn) f.isbn.value = ISBN.vis(d.isbn);
    if (d.forfattere?.length) f.forfattere.value = d.forfattere.join(', ');
    if (d.format) { if (![...f.format.options].some(o => o.value === d.format)) f.format.add(new Option(d.format, d.format)); f.format.value = d.format; }
    if (d.cover) visCover(d.cover); else visCover(f.cover.value);
    $('#ret-kilde').textContent = `Data fra ${d.kilde || b.kilde}. Tjek gerne oplysningerne.`;
  },
});
formRet.laesestatus.addEventListener('change', () => { if (formRet.laesestatus.value === 'laest' && !formRet.laest_dato.value) formRet.laest_dato.value = iDag(); });
$('#btn-ret-annuller').addEventListener('click', () => $('#dlg-ret').close());

$('#btn-ret-opslag').addEventListener('click', async () => {
  const v = ISBN.rens(formRet.isbn.value);
  if (!ISBN.gyldig(v)) { toast('Skriv et gyldigt ISBN først.'); return; }
  toast('Slår bogen op …');
  const d = await ISBN.opslag(v);
  if (!d || !d.titel) { toast(ikkeFundet()); $('#ret-kilde').textContent = ikkeFundet(); if (d?.cover && !formRet.cover.value) visCover(d.cover); return; }
  for (const k of ['titel', 'undertitel', 'originaltitel', 'forlag', 'udgivet', 'udgave', 'sider', 'sprog', 'serie', 'beskrivelse']) if (d[k] && !formRet[k].value) formRet[k].value = d[k];
  if (d.forfattere?.length && !formRet.forfattere.value) formRet.forfattere.value = d.forfattere.join(', ');
  if (d.format && !formRet.format.value) {
    if (![...formRet.format.options].some(o => o.value === d.format)) formRet.format.add(new Option(d.format, d.format));
    formRet.format.value = d.format;
  }
  if (d.cover && !formRet.cover.value) visCover(d.cover);
  $('#ret-kilde').textContent = `Data fra ${d.kilde}.`;
});

// Cover: foto fra telefonen gøres lille (ca. 25 kB) og gemmes sammen med bogen
async function lilleBillede(fil) {
  const url = URL.createObjectURL(fil);
  try {
    const img = await new Promise((ok, fejl) => { const i = new Image(); i.onload = () => ok(i); i.onerror = fejl; i.src = url; });
    const h = Math.min(600, img.naturalHeight), w = Math.round(img.naturalWidth * h / img.naturalHeight);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    c.getContext('2d').drawImage(img, 0, 0, w, h);
    return c.toDataURL('image/jpeg', 0.78);
  } finally { URL.revokeObjectURL(url); }
}
for (const id of ['#cover-foto', '#cover-fil']) {
  $(id).addEventListener('change', async e => {
    const fil = e.target.files[0];
    if (!fil) return;
    try { visCover(await lilleBillede(fil)); } catch { toast('Kunne ikke læse billedet.'); }
    e.target.value = '';
  });
}
$('#btn-cover-url').addEventListener('click', () => {
  const u = prompt('Indsæt adressen på et billede af forsiden (https://…)', formRet.cover.value.startsWith('http') ? formRet.cover.value : '');
  if (u === null) return;
  if (u && !/^https:\/\//i.test(u.trim())) { toast('Adressen skal starte med https://'); return; }
  visCover(u.trim());
});
$('#btn-cover-fjern').addEventListener('click', () => visCover(''));
$('#btn-find-cover').addEventListener('click', async () => {
  const titel = formRet.titel.value.trim();
  if (!titel) { toast('Skriv bogens titel først.'); formRet.titel.focus(); return; }
  const url = await vaelgCover(titel, formRet.forfattere.value.split(',')[0].trim());
  if (url) { visCover(url); toast('Forsiden er valgt – husk at trykke Gem.'); }
});

formRet.addEventListener('submit', async e => {
  e.preventDefault();
  const f = formRet;
  const isbnRen = ISBN.rens(f.isbn.value);
  if (isbnRen && !ISBN.gyldig(isbnRen)) { toast('ISBN-nummeret er ikke gyldigt. Ret det eller slet det.'); f.isbn.focus(); return; }
  const isbn = isbnRen ? ISBN.til13(isbnRen) : null;
  const dublet = isbn && Store.boeger.find(b => b.id !== retBog?.id && b.isbn && ISBN.til13(b.isbn) === isbn);
  if (dublet && !confirm(`Du har allerede “${dublet.titel}” med samme ISBN. Gem alligevel?`)) return;
  const liste = s => s.split(',').map(x => x.trim()).filter(Boolean);
  const bog = {
    ...(retBog || {}),
    isbn, titel: f.titel.value.trim(), undertitel: f.undertitel.value.trim(), originaltitel: f.originaltitel.value.trim(), forfattere: liste(f.forfattere.value),
    forlag: f.forlag.value.trim(), udgivet: f.udgivet.value.trim(), udgave: f.udgave.value.trim(), format: f.format.value,
    sider: f.sider.value, sprog: f.sprog.value.trim(), serie: f.serie.value.trim(), serie_nr: f.serie_nr.value.trim(),
    hylde: f.hylde.value, laesestatus: f.laesestatus.value, laest_dato: f.laesestatus.value === 'laest' ? (f.laest_dato.value || null) : (f.laest_dato.value || null),
    bedoemmelse: f.bedoemmelse.value || null, tags: liste(f.tags.value), noter: f.noter.value.trim(), beskrivelse: f.beskrivelse.value.trim(), cover: f.cover.value,
  };
  const scanNaeste = e.submitter?.value === 'scan';
  try {
    const gemt = await Store.gem(bog);
    if (ventendeEbog && gemt?.id) {
      const fil = ventendeEbog; ventendeEbog = null;
      toast('Lægger e-bogen op …');
      try { await Store.uploadEbog(gemt.id, fil); } catch (err) { toast(`Bogen er gemt, men e-bogen kunne ikke lægges op: ${err.message}`); }
    }
    $('#dlg-ret').close();
    toast(retBog?.id ? 'Gemt' : `“${gemt.titel}” er tilføjet – ${HYLDE[gemt.hylde].toLowerCase()}`);
    if (scanNaeste) startScan();
  } catch (err) { toast(err.message); }
});

// ==================== menu ====================
$('#btn-menu').addEventListener('click', () => {
  const p = Store.profil, B = Store.boeger;
  $('#menu-navn').textContent = p?.navn || 'Menu';
  $('#menu-email').textContent = Store.demo ? 'Demo: alt gemmes kun i denne browser.' : `${p?.email || ''} · ${p?.rolle === 'admin' ? 'Admin' : 'Bruger'}`;
  $('#statistik').innerHTML = [[B.filter(b => b.hylde === 'reol').length, 'på reolen'], [B.filter(erLaest).length, 'læst'], [B.filter(erVil).length, 'vil læse'], [B.filter(b => b.hylde === 'oensket').length, 'ønskes']]
    .map(([n, t]) => `<div class="tal"><b>${n}</b><span>${t}</span></div>`).join('');
  $('#dlg-menu').showModal();
});
$('#m-rapporter').addEventListener('click', () => { $('#dlg-menu').close(); $('#soeg').value = ''; visRydKnap('soeg'); skiftFane('rapporter'); });
$('#m-navn').addEventListener('click', async () => {
  const n = prompt('Dit navn', Store.profil?.navn || '');
  if (n === null || !n.trim()) return;
  try { await Store.gemNavn(n); $('#menu-navn').textContent = n.trim(); toast('Navnet er gemt'); render(); } catch (err) { toast(err.message); }
});
$('#m-kode').addEventListener('click', () => {
  if (Store.demo) { toast('Ikke i demoen.'); return; }
  $('#dlg-menu').close();
  visNyKode({ kraevNuvaerende: true });
  $('#ny-kode h1').textContent = 'Ny adgangskode';
  $('#ny-kode .undertekst').textContent = 'Skriv din nuværende adgangskode og den nye to gange.';
  $('#app').hidden = true;
});
$('#m-logud').addEventListener('click', async () => {
  await Store.logud();
  $('#dlg-menu').close();
  if (Store.demo) { location.reload(); return; }
  $('#app').hidden = true;
  visLogin();
});

// ==================== masse-del e-bøger (admin) ====================
$('#m-ebog-masse')?.addEventListener('click', () => { $('#dlg-menu').close(); aabnEbogMasseDel(); });

async function aabnEbogMasseDel() {
  const dlg = $('#dlg-ebog-masse'), D = $('#ebog-masse-indhold');
  if (!dlg || !D) return;
  dlg.showModal();
  D.innerHTML = '<p class="hint">Henter dine e-bøger og brugere …</p>';
  let eboeger, profiler;
  try {
    const [e, b] = await Promise.all([Store.mineEboeger(), Store.brugere()]);
    eboeger = e;
    profiler = (b.profiler || []).filter(p => p.id !== Store.profil?.id);
  } catch (err) {
    D.innerHTML = `<p class="hint">${esc(err.message)}</p>`;
    return;
  }
  if (!eboeger.length) {
    D.innerHTML = '<p class="hint">Du har ingen e-bøger på din reol endnu. Læg filerne op først, og del dem bagefter.</p>';
    return;
  }
  if (!profiler.length) {
    D.innerHTML = '<p class="hint">Der er ingen andre brugere at dele med.</p>';
    return;
  }
  const bogListe = [...eboeger].sort((a, b) => String(a.boeger?.titel || '').localeCompare(String(b.boeger?.titel || ''), 'da'));
  D.innerHTML = `
    <p class="hint">Vælg e-bøger og brugere. Filen kopieres ikke – den deles. Mangler brugeren bogen, oprettes den på deres reol. Eksisterende adgang fjernes ikke.</p>
    <div class="ebog-masse-gitter">
      <section>
        <div class="ebog-masse-hoved">
          <h3>E-bøger (${bogListe.length})</h3>
          <button type="button" class="link" id="ebog-masse-alle-boger">Vælg alle</button>
          <button type="button" class="link" id="ebog-masse-ingen-boger">Ingen</button>
        </div>
        <div class="ebog-del-liste" id="ebog-masse-boger">${bogListe.map(e => {
          const t = e.boeger || {};
          const forf = (t.forfattere || []).join(', ');
          const mb = e.stoerrelse ? `${(e.stoerrelse / 1048576).toFixed(1).replace('.', ',')} MB` : '';
          return `<label class="ebog-del-raekke">
            <input type="checkbox" name="ebog-masse-bog" value="${esc(e.bog_id)}">
            <span><b>${esc(t.titel || 'Uden titel')}</b><small>${esc([forf, (e.format || '').toUpperCase(), mb].filter(Boolean).join(' · '))}</small></span>
          </label>`;
        }).join('')}</div>
      </section>
      <section>
        <div class="ebog-masse-hoved">
          <h3>Brugere (${profiler.length})</h3>
          <button type="button" class="link" id="ebog-masse-alle-brugere">Vælg alle</button>
          <button type="button" class="link" id="ebog-masse-ingen-brugere">Ingen</button>
        </div>
        <div class="ebog-del-liste" id="ebog-masse-brugere">${profiler.map(u => `
          <label class="ebog-del-raekke">
            <input type="checkbox" name="ebog-masse-bruger" value="${esc(u.id)}">
            <span><b>${esc(u.navn || u.email || 'Bruger')}</b>${u.email ? `<small>${esc(u.email)}</small>` : ''}</span>
          </label>`).join('')}</div>
      </section>
    </div>
    <p class="hint" id="ebog-masse-status"></p>
    <div class="knapper">
      <button type="button" class="knap" id="ebog-masse-luk">Luk</button>
      <button type="button" class="knap primaer" id="ebog-masse-ok">Giv adgang</button>
    </div>`;

  const saetAlle = (name, til) => D.querySelectorAll(`input[name="${name}"]`).forEach(el => { el.checked = til; });
  D.querySelector('#ebog-masse-alle-boger')?.addEventListener('click', () => saetAlle('ebog-masse-bog', true));
  D.querySelector('#ebog-masse-ingen-boger')?.addEventListener('click', () => saetAlle('ebog-masse-bog', false));
  D.querySelector('#ebog-masse-alle-brugere')?.addEventListener('click', () => saetAlle('ebog-masse-bruger', true));
  D.querySelector('#ebog-masse-ingen-brugere')?.addEventListener('click', () => saetAlle('ebog-masse-bruger', false));
  D.querySelector('#ebog-masse-luk')?.addEventListener('click', () => dlg.close());
  D.querySelector('#ebog-masse-ok')?.addEventListener('click', async ev => {
    const btn = ev.currentTarget;
    const bogIds = [...D.querySelectorAll('input[name="ebog-masse-bog"]:checked')].map(el => el.value);
    const brugerIds = [...D.querySelectorAll('input[name="ebog-masse-bruger"]:checked')].map(el => el.value);
    const st = $('#ebog-masse-status');
    if (!bogIds.length || !brugerIds.length) {
      if (st) st.textContent = 'Vælg mindst én e-bog og én bruger.';
      return;
    }
    btn.disabled = true;
    if (st) st.textContent = `Deler ${bogIds.length} e-bog${bogIds.length === 1 ? '' : 'er'} med ${brugerIds.length} bruger${brugerIds.length === 1 ? '' : 'e'} …`;
    try {
      const r = await Store.saetEbogAdgangMasse(bogIds, brugerIds);
      const dele = [];
      if (r.tilfoejet) dele.push(`${r.tilfoejet} nye adgange`);
      if (r.allerede) dele.push(`${r.allerede} fandtes allerede`);
      if (r.bogFejl) dele.push(`${r.bogFejl} fejlede${r.fejl ? ` (${r.fejl})` : ''}`);
      if (st) st.textContent = `Færdig: ${dele.join(', ') || 'ingen ændring'}.`;
      if (r.bogFejl && r.fejl) toast(r.fejl);
      else toast(`Masse-deling færdig${r.tilfoejet ? ` – ${r.tilfoejet} nye adgange` : ''}`);
    } catch (err) {
      if (st) st.textContent = err.message;
      toast(err.message);
    } finally {
      btn.disabled = false;
    }
  });
}

// ==================== del ønskeliste ====================
$('#m-del').addEventListener('click', () => { $('#dlg-menu').close(); aabnDel(); });
async function aabnDel() {
  const D = $('#del-indhold');
  $('#dlg-del').showModal();
  if (Store.demo) { D.innerHTML = '<p>Deling virker, når appen er koblet til databasen. I demoen gemmes alt kun i denne browser.</p>'; return; }
  D.innerHTML = '<p class="hint">Henter …</p>';
  const visLink = token => {
    const url = `${location.origin}${location.pathname}?oenskeliste=${token}`;
    D.innerHTML = `
      <p>Send linket til familie og venner. De kan se din liste over <b>ønskes købt</b> – intet andet, og de skal ikke logge ind.</p>
      <div class="del-link"><input readonly value="${esc(url)}" id="del-url"><button class="knap" id="del-kopi">Kopiér</button></div>
      <div class="knapper venstre">${navigator.share ? '<button class="knap primaer" id="del-del">Del …</button>' : ''}<a class="knap" href="${esc(url)}" target="_blank" rel="noopener">Se siden</a></div>
      <p class="hint">Vil du lukke for linket, så det ikke virker mere? <button class="link" id="del-stop">Stop deling</button></p>`;
    $('#del-kopi').onclick = async () => { try { await navigator.clipboard.writeText(url); toast('Linket er kopieret'); } catch { $('#del-url').select(); } };
    if ($('#del-del')) $('#del-del').onclick = () => navigator.share({ title: 'Min ønskeliste', text: 'Her er de bøger, jeg ønsker mig:', url }).catch(() => {});
    $('#del-stop').onclick = async () => { try { await Store.stopDeling(); toast('Linket virker ikke mere'); aabnDel(); } catch (err) { toast(err.message); } };
  };
  try {
    const token = await Store.deling();
    if (token) return visLink(token);
    D.innerHTML = `<p>Lav et hemmeligt link til din ønskeliste, som du kan sende til familien – fx før fødselsdag og jul.</p>
      <button class="knap primaer" id="del-lav">Lav link</button>`;
    $('#del-lav').onclick = async () => { try { visLink(await Store.lavDeling()); } catch (err) { toast(err.message); } };
  } catch (err) { D.innerHTML = `<p class="besked">${esc(err.message)}</p>`; }
}

// Siden man ser via linket (uden login)
async function visDelt(token) {
  $('#delt').hidden = false;
  try {
    const d = await Store.delt(token);
    if (!d) { $('#delt-titel').textContent = 'Linket virker ikke'; $('#delt-tekst').textContent = 'Det er måske blevet lukket. Bed om et nyt.'; return; }
    document.title = `${d.navn}s ønskeliste – Hyldest`;
    $('#delt-titel').textContent = `${d.navn}s ønskeliste`;
    $('#delt-tekst').textContent = d.boeger.length ? `${d.boeger.length} bøger` : 'Listen er tom lige nu.';
    $('#delt-liste').innerHTML = d.boeger.map(b => `<div class="bog">${cover(b)}<span class="bog-titel">${esc(b.titel)}</span>
      <span class="bog-forf">${esc((b.forfattere || []).join(', '))}</span>
      <span class="hint" style="margin:0">${kommende(b.udgivet) ? `Udkommer ${esc(visDato(b.udgivet))}` : esc(b.forlag || '')}${b.isbn ? `<br>ISBN ${esc(ISBN.vis(b.isbn))}` : ''}</span></div>`).join('');
  } catch (err) { $('#delt-titel').textContent = 'Kunne ikke hente listen'; $('#delt-tekst').textContent = err.message; }
}

start();
hold_opdateret('app.js');
