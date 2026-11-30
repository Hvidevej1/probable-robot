// Hyldest – admin-dashboard: opret (inviter), ret roller, fjern brugere, og rapporter på tværs af brugere.
// Admin ser tal pr. bruger, men aldrig de andres bogtitler – hver brugers reol er privat.
import { Store } from './store.js';
import { $, $$, esc, toast, visDato, iDag, rapportHTML, hentCSV, udskriv, forberedPDF, hold_opdateret } from './faelles.js';

const tilstand = { fane: 'oversigt', rapport: 'brugere' };
let brugere = [];       // fra admin_oversigt()
let invitationer = [];  // alle invitationer
let adminLog = [];      // admin-rettelser i brugernes bøger
let aiForbrug = [];     // ét element pr. AI-forslag (tokens, pris)
let aiBudget = { forbrugt: 0, graense: 3 }; // månedlig grænse
let adminBeskeder = []; // ulæste/læste admin-beskeder

const usd = n => '$' + Number(n || 0).toFixed(Number(n) > 0 && Number(n) < 0.01 ? 4 : 2).replace('.', ',');
const dato = s => (s ? visDato(String(s).slice(0, 10)) : '');
const dageSiden = s => (s ? Math.floor((Date.now() - new Date(s)) / 864e5) : Infinity);
const sidst = s => {
  if (!s) return 'Aldrig';
  const d = dageSiden(s);
  return d < 1 ? 'I dag' : d < 2 ? 'I går' : d < 31 ? `${d} dage siden` : dato(s);
};

// Ventende = konto oprettet ved invitationen, men aldrig logget ind – plus invitationer uden konto (fx hvis mailen fejlede)
const ventendeBrugere = () => brugere.filter(b => !b.sidst_logget_ind);
const loseInvitationer = () => invitationer.filter(i => !brugere.some(b => (b.email || '').toLowerCase() === i.email));

async function start() {
  let profil = null;
  try { profil = await Store.start(); } catch (e) { toast(e.message); }
  if (!profil) return ingen('Log ind på Hyldest først – så kommer du tilbage hertil fra menuen.');
  if (profil.rolle !== 'admin') return ingen('Denne side er kun for admin. Du har en almindelig brugerkonto.');
  $('#admin').hidden = false;
  $('#demo-chip').hidden = !Store.demo;
  const h = location.hash.slice(1);
  if (['oversigt', 'brugere', 'rapporter'].includes(h)) tilstand.fane = h;
  await hent();
  skift(tilstand.fane);
}
function ingen(tekst) {
  $('#ingen-adgang').hidden = false;
  $('#ingen-tekst').textContent = tekst;
}

async function hent() {
  try {
    if (Store.demo) await Store.hent();
    const [o, b, l, f, bud, bes] = await Promise.all([
      Store.adminOversigt(), Store.brugere(), Store.adminLog().catch(() => []), Store.aiForbrug().catch(() => []),
      Store.aiBudget().catch(() => ({ forbrugt: 0, graense: 3 })), Store.adminBeskeder().catch(() => []),
    ]);
    aiForbrug = f || [];
    aiBudget = bud || { forbrugt: 0, graense: 3 };
    adminBeskeder = bes || [];
    brugere = o || [];
    invitationer = b.invitationer || [];
    adminLog = l || [];
  } catch (e) { toast(e.message); }
  $('[data-antal="brugere"]').textContent = brugere.length || '';
}

function skift(fane) {
  tilstand.fane = fane;
  $$('#faner button').forEach(b => b.toggleAttribute('aria-current', b.dataset.fane === fane));
  history.replaceState(null, '', '#' + fane);
  render();
}
$('#faner').addEventListener('click', e => { const b = e.target.closest('[data-fane]'); if (b) skift(b.dataset.fane); });

function render() {
  ({ oversigt: renderOversigt, brugere: renderBrugere, rapporter: renderRapporter })[tilstand.fane]();
}

// ---------- oversigt ----------
function aiMaander() {
  const map = new Map();
  for (const x of aiForbrug) {
    const m = x.tid.slice(0, 7);
    const g = map.get(m) || { m, n: 0, pris: 0 };
    g.n++; g.pris += Number(x.pris_usd || 0);
    map.set(m, g);
  }
  return [...map.values()].sort((a, b) => a.m.localeCompare(b.m)).slice(-6);
}
function aiGraf() {
  const data = aiMaander();
  if (!data.length) return '<p class="tom-lille">Ingen AI-opslag endnu – grafen fyldes, når nogen bruger Spørg AI.</p>';
  const max = Math.max(...data.map(d => d.pris), 0.01);
  const w = 320, h = 120, pad = 28;
  const barW = (w - pad * 2) / data.length - 8;
  const MDN = ['jan', 'feb', 'mar', 'apr', 'maj', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
  const bars = data.map((d, i) => {
    const bh = Math.max(2, (d.pris / max) * (h - pad - 8));
    const x = pad + i * ((w - pad * 2) / data.length) + 4;
    const y = h - pad - bh;
    const label = MDN[Number(d.m.slice(5, 7)) - 1];
    return `<rect class="ai-bar" x="${x}" y="${y}" width="${barW}" height="${bh}" rx="3"/>
      <text x="${x + barW / 2}" y="${h - 10}" text-anchor="middle" class="ai-bar-label">${label}</text>
      <title>${d.m}: ${d.n} opslag · ${usd(d.pris)}</title>`;
  }).join('');
  return `<svg class="ai-graf" viewBox="0 0 ${w} ${h}" role="img" aria-label="AI-omkostninger pr. måned">${bars}</svg>`;
}
function aiKort() {
  const m = new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Copenhagen' }).slice(0, 7);
  const dm = aiForbrug.filter(x => x.tid.slice(0, 7) === m);
  const pris = Number(aiBudget.forbrugt || dm.reduce((a, x) => a + Number(x.pris_usd || 0), 0));
  const graense = Number(aiBudget.graense || 3);
  const pct = graense > 0 ? Math.min(100, Math.round((pris / graense) * 100)) : 0;
  const ialt = aiForbrug.reduce((a, x) => a + Number(x.pris_usd || 0), 0);
  return `<section class="ai-panel">
    <div class="sektion-titel"><h2>AI-forbrug</h2>
      <a class="link" href="./ai-opsaetning.html">Opsætningsvejledning</a></div>
    <button class="ai-forbrug-kort" data-rapport-gaa="aiforbrug" type="button">
      <span>✨ <b>Denne måned:</b> ${dm.length} opslag · ${usd(pris)} / ${usd(graense)}</span>
      <small>I alt ${aiForbrug.length} opslag · ${usd(ialt)} · se rapport ›</small>
      <span class="ai-bar-track" aria-hidden="true"><span class="ai-bar-fill" style="width:${pct}%"></span></span>
    </button>
    <div class="ai-styring">
      <label>Månedsgrænse (USD)
        <input id="ai-graense" type="number" min="0" max="1000" step="0.5" value="${graense}">
      </label>
      <button class="knap lille" type="button" id="ai-graense-gem">Gem grænse</button>
      <p class="hint" style="margin:0">Appen stopper AI-forslag, når grænsen er nået. Sæt også $3 i Anthropic Console.</p>
    </div>
    <div class="ai-graf-wrap">${aiGraf()}</div>
  </section>`;
}
function adminBeskedListe() {
  const ulæste = adminBeskeder.filter(b => !b.set_tid);
  if (!adminBeskeder.length) return '';
  return `<section class="panel admin-beskeder">
    <div class="sektion-titel"><h2>Beskeder</h2><span>${ulæste.length ? ulæste.length + ' nye' : ''}</span></div>
    <div class="mini-liste">${adminBeskeder.slice(0, 8).map(b => `
      <div class="mini${b.set_tid ? '' : ' ulæst'}" style="cursor:default" data-besked="${b.id}">
        <span class="mini-tekst"><b>${esc(b.type === 'ai_graense' ? 'AI-grænse' : b.type)}</b>
          <small>${esc(b.tekst)}</small></span>
        <span class="mini-hoejre">${esc(dato(b.tid))}${b.set_tid ? '' : '<br><button type="button" class="link" data-marker-besked>Marker set</button>'}</span>
      </div>`).join('')}</div>
  </section>`;
}
function renderOversigt() {
  const sum = f => brugere.reduce((s, b) => s + Number(b[f] || 0), 0);
  const aktive = brugere.filter(b => dageSiden(b.sidst_logget_ind) <= 30).length;
  const ventende = [...ventendeBrugere().map(b => ({ navn: b.navn, email: b.email, oprettet: b.oprettet })), ...loseInvitationer()];
  const aar = new Date().getFullYear();
  $('#indhold').innerHTML = `
    <h1 class="hilsen">Admin-dashboard</h1>
    <p class="hint">Brugere, adgang og tal for hele Hyldest.</p>
    <div class="kort-tal">
      <button data-gaa="brugere" style="--f: var(--blaek)"><b>${brugere.length}</b><span>Brugere</span><small>${brugere.filter(b => b.rolle === 'admin').length} admin</small></button>
      <button data-gaa="brugere" style="--f: var(--groen)"><b>${aktive}</b><span>Aktive</span><small>logget ind seneste 30 dage</small></button>
      <button data-gaa="brugere" style="--f: var(--guld)"><b>${ventende.length}</b><span>Ventende invitationer</span><small>ikke sendt eller ikke logget ind endnu</small></button>
      <button data-gaa="rapporter" style="--f: var(--accent)"><b>${sum('boeger')}</b><span>Bøger i alt</span><small>${sum('laest_i_aar')} læst i ${aar}</small></button>
    </div>
    ${aiKort()}
    ${adminBeskedListe()}
    <div class="paneler">
      <section class="panel">
        <div class="sektion-titel"><h2>Brugere</h2><button class="link" data-gaa="brugere">Styr brugere</button></div>
        <div class="mini-liste">${brugere.map(b => `<div class="mini" style="cursor:default"><span class="mini-tekst"><b>${esc(b.navn || b.email)}</b><small>${esc(b.email || '')} · ${b.rolle === 'admin' ? 'Admin' : 'Bruger'}</small></span>
          <span class="mini-hoejre">${b.boeger} bøger<br>${esc(sidst(b.sidst_logget_ind))}</span></div>`).join('') || '<p class="tom-lille">Ingen brugere.</p>'}</div>
      </section>
      <section class="panel">
        <div class="sektion-titel"><h2>Ventende invitationer</h2></div>
        <div class="mini-liste">${ventende.map(i => `<div class="mini" style="cursor:default"><span class="mini-tekst"><b>${esc(i.navn || i.email)}</b><small>${esc(i.email)}</small></span>
          <span class="mini-hoejre">Inviteret ${esc(dato(i.oprettet))}</span></div>`).join('') || '<p class="tom-lille">Ingen ventende invitationer.</p>'}</div>
        <div class="sektion-titel" style="margin-top:14px"><h2>Rapporter</h2><button class="link" data-gaa="rapporter">Åbn</button></div>
        <div class="mini-liste">${RAPPORTER.map(r => `<button class="mini" data-rapport-gaa="${r.id}"><span class="mini-tekst"><b>${esc(r.navn)}</b><small>${esc(r.tekst)}</small></span><span class="mini-hoejre">›</span></button>`).join('')}</div>
      </section>
    </div>`;
}

// ---------- brugere ----------
function renderBrugere() {
  const mig = Store.profil.id;
  const ventende = loseInvitationer();
  $('#indhold').innerHTML = `
    <form id="form-inviter" class="inviter">
      <h3>Opret ny bruger</h3>
      <p class="hint" style="margin:0">Den nye får en mail med et link, logger ind og vælger selv sin adgangskode. AI er slået fra for nye brugere – slå det til med <b>AI</b>-fluebenet i listen.</p>
      <div class="felter">
        <label>Navn <input name="navn" maxlength="100" autocomplete="off"></label>
        <label>E-mail <input name="email" type="email" required autocomplete="off"></label>
        <label>Rolle <select name="rolle"><option value="bruger">Bruger – egen reol</option><option value="admin">Admin – kan også styre brugere</option></select></label>
      </div>
      <div class="knapper venstre"><button class="knap primaer">Opret og send invitation</button></div>
      <div id="inviter-msg" role="status"></div>
    </form>

    <div class="sektion-titel"><h2>Brugere</h2><span>${brugere.length}</span></div>
    <p class="hint">Hver bruger ser kun sine egne bøger. Som admin kan du åbne en brugers reol og gemme eller rette for dem (<b>Åbn reol</b>) – alle rettelser logges under Rapporter. Fjernes en bruger, slettes vedkommendes bøger også.</p>
    <div class="bruger-liste">${brugere.map(b => `
      <div class="bruger" data-id="${esc(b.id)}">
        <div class="bruger-navn"><b>${esc(b.navn || '(uden navn)')}${b.id === mig ? ' <span class="chip">dig</span>' : ''}</b>
          <small>${esc(b.email || '')}<br>Oprettet ${esc(dato(b.oprettet))} · Sidst logget ind: ${esc(sidst(b.sidst_logget_ind))} · ${b.boeger} bøger</small></div>
        <label class="ai-kontakt" title="Må bruge AI-forslag og læs tekst fra foto"><input type="checkbox" data-ai${b.ai_tilladt ? ' checked' : ''}> AI</label>
        <select data-rolle aria-label="Rolle for ${esc(b.navn)}"><option value="bruger"${b.rolle === 'bruger' ? ' selected' : ''}>Bruger</option><option value="admin"${b.rolle === 'admin' ? ' selected' : ''}>Admin</option></select>
        ${b.sidst_logget_ind ? '' : '<span class="chip">Ikke logget ind endnu</span><button class="knap lille" data-igen-bruger>Send igen</button>'}
        ${b.id === mig ? '' : `<a class="knap lille primaer" href="./?som=${encodeURIComponent(b.id)}#reol">📚 Åbn reol</a>`}
        <button class="knap lille" data-omdoeb>Omdøb</button>
        ${b.id === mig ? '' : '<button class="knap lille fare" data-fjern>Fjern</button>'}
      </div>`).join('')}</div>

    ${ventende.length ? `<div class="sektion-titel"><h2>Klar til at blive inviteret</h2><span>${ventende.length}</span></div>
    <p class="hint">De her e-mails er godkendt, men har ikke fået en invitation endnu (eller mailen gik ikke igennem). Tryk <b>Send invitation</b>.</p>` : ''}
    ${ventende.length ? `<div class="bruger-liste">${ventende.map(i => `
      <div class="bruger" data-email="${esc(i.email)}">
        <div class="bruger-navn"><b>${esc(i.navn || i.email)}</b><small>${esc(i.email)} · ${i.rolle === 'admin' ? 'Admin' : 'Bruger'} · inviteret ${esc(dato(i.oprettet))}</small></div>
        <button class="knap lille primaer" data-igen>Send invitation</button>
        <button class="knap lille fare" data-slet-inv>Slet</button>
      </div>`).join('')}</div>` : ''}`;
}

$('#indhold').addEventListener('submit', async e => {
  if (e.target.id !== 'form-inviter') return;
  e.preventDefault();
  const f = e.target, msg = $('#inviter-msg'), knap = f.querySelector('button');
  knap.disabled = true;
  msg.innerHTML = '<p class="hint">Opretter …</p>';
  try {
    const r = await Store.inviter({ navn: f.navn.value, email: f.email.value, rolle: f.rolle.value });
    visInviteSvar(msg, r, f.email.value);
    f.reset();
    await hent();
    const gem = msg.innerHTML;
    renderBrugere();
    $('#inviter-msg').innerHTML = gem;
    bindKopi();
  } catch (err) { msg.innerHTML = `<p class="besked">${esc(err.message)}</p>`; }
  knap.disabled = false;
});
function visInviteSvar(el, r, email) {
  if (r.mail) { el.innerHTML = `<p class="besked ok">Invitationen er sendt til ${esc(email)}.</p>`; return; }
  el.innerHTML = `<p class="besked">Brugeren er oprettet, men mailen kunne ikke sendes: ${esc(r.fejl || '')}</p>
    ${r.link ? `<p class="hint">Send dette link selv (sms/mail). Det virker én gang:</p><div class="del-link"><input readonly value="${esc(r.link)}"><button type="button" class="knap lille" data-kopi>Kopiér</button></div>` : ''}`;
  bindKopi();
}
function bindKopi() {
  $$('[data-kopi]').forEach(k => { k.onclick = async () => { const i = k.previousElementSibling; try { await navigator.clipboard.writeText(i.value); toast('Kopieret'); } catch { i.select(); } }; });
}

$('#indhold').addEventListener('change', async e => {
  if (!e.target.matches('[data-ai]')) return;
  const id = e.target.closest('[data-id]').dataset.id, b = brugere.find(x => x.id === id), til = e.target.checked;
  try {
    await Store.saetAi(id, til);
    toast(`AI er slået ${til ? 'til' : 'fra'} for ${b.navn || b.email}`);
    b.ai_tilladt = til;
  } catch (err) { toast(err.message); e.target.checked = !til; }
});
$('#indhold').addEventListener('change', async e => {
  if (!e.target.matches('[data-rolle]')) return;
  const id = e.target.closest('[data-id]').dataset.id, b = brugere.find(x => x.id === id);
  try {
    await Store.saetRolle(id, e.target.value);
    toast(`${b.navn || b.email} er nu ${e.target.value === 'admin' ? 'admin' : 'bruger'}`);
    await hent();
  } catch (err) { toast(err.message); e.target.value = b.rolle; }
});

$('#indhold').addEventListener('click', async e => {
  const t = e.target;
  const gaa = t.closest('[data-gaa]');
  if (gaa) return skift(gaa.dataset.gaa);
  const rg = t.closest('[data-rapport-gaa]');
  if (rg) { tilstand.rapport = rg.dataset.rapportGaa; return skift('rapporter'); }
  const r = t.closest('[data-rapport]');
  if (r) { tilstand.rapport = r.dataset.rapport; return render(); }
  if (t.id === 'r-csv') { const x = lavRapport(); return hentCSV(x, x.filnavn); }
  if (t.id === 'r-print') return udskriv(lavRapport());
  if (t.id === 'ai-graense-gem') {
    const input = $('#ai-graense');
    try {
      const v = await Store.saetAiGraense(input.value);
      aiBudget.graense = v;
      toast(`AI-grænse sat til ${usd(v)} pr. måned`);
      render();
    } catch (err) { toast(err.message); }
    return;
  }
  if (t.matches('[data-marker-besked]')) {
    const row = t.closest('[data-besked]');
    try {
      await Store.markerBesked(Number(row.dataset.besked));
      const b = adminBeskeder.find(x => x.id === Number(row.dataset.besked));
      if (b) { b.set_tid = new Date().toISOString(); b.set_af = Store.profil.id; }
      render();
    } catch (err) { toast(err.message); }
    return;
  }

  const rk = t.closest('[data-id]');
  if (rk && t.matches('[data-fjern]')) {
    const b = brugere.find(x => x.id === rk.dataset.id);
    if (!confirm(`Fjern ${b.navn || b.email}?\n\nBrugeren mister adgangen, og alle ${b.boeger} bøger på brugerens reol slettes. Det kan ikke fortrydes.`)) return;
    try { await Store.fjern({ id: b.id, email: b.email }); toast(`${b.navn || b.email} er fjernet`); await hent(); render(); } catch (err) { toast(err.message); }
    return;
  }
  if (rk && t.matches('[data-igen-bruger]')) {
    const b = brugere.find(x => x.id === rk.dataset.id);
    try {
      const r = await Store.inviter({ email: b.email, navn: b.navn, rolle: b.rolle }, true);
      if (r.mail) toast(`Sendt igen til ${b.email}`);
      else { const box = document.createElement('div'); rk.after(box); visInviteSvar(box, r, b.email); }
    } catch (err) { toast(err.message); }
    return;
  }
  if (rk && t.matches('[data-omdoeb]')) {
    const b = brugere.find(x => x.id === rk.dataset.id);
    const n = prompt('Navn', b.navn || '');
    if (n === null || !n.trim()) return;
    try {
      if (b.id === Store.profil.id) await Store.gemNavn(n); else await Store.saetNavn(b.id, n);
      await hent(); render();
    } catch (err) { toast(err.message); }
    return;
  }
  const inv = t.closest('[data-email]');
  if (inv && t.matches('[data-igen]')) {
    const i = invitationer.find(x => x.email === inv.dataset.email);
    t.disabled = true; t.textContent = 'Sender …';
    try {
      const r = await Store.inviter({ email: i.email, navn: i.navn, rolle: i.rolle }, true);
      await hent(); render();
      if (r.mail) toast(`Invitation sendt til ${i.email}`);
      else { const msg = $('#inviter-msg'); if (msg) visInviteSvar(msg, r, i.email); }
    } catch (err) { toast(err.message); t.disabled = false; t.textContent = 'Send invitation'; }
    return;
  }
  if (inv && t.matches('[data-slet-inv]')) {
    if (!confirm(`Slet invitationen til ${inv.dataset.email}?`)) return;
    try { await Store.fjern({ email: inv.dataset.email }); await hent(); render(); } catch (err) { toast(err.message); }
  }
});

// ---------- rapporter ----------
const RAPPORTER = [
  { id: 'brugere', navn: 'Brugeroversigt', tekst: 'Alle brugere med rolle, bøger, læst og ønsker' },
  { id: 'aktivitet', navn: 'Aktivitet', tekst: 'Hvornår hver bruger sidst loggede ind og rettede noget' },
  { id: 'invitationer', navn: 'Invitationer', tekst: 'Alle invitationer – brugt og ventende' },
  { id: 'adminlog', navn: 'Admin-rettelser', tekst: 'Hvad admin har gemt, rettet og slettet i brugernes reoler' },
  { id: 'aiforbrug', navn: 'AI-forbrug', tekst: 'AI-forslag pr. måned og bruger: antal, tokens og pris' },
];
const FELTNAVN = { titel: 'titel', undertitel: 'undertitel', originaltitel: 'originaltitel', forfattere: 'forfatter', forlag: 'forlag', udgivet: 'udgivet', udgave: 'udgave',
  format: 'format', sider: 'sider', sprog: 'sprog', serie: 'serie', serie_nr: 'nr. i serien', beskrivelse: 'beskrivelse', cover: 'cover', hylde: 'hvor', laesestatus: 'læsning',
  laest_dato: 'læst dato', bedoemmelse: 'stjerner', noter: 'noter', tags: 'tags', isbn: 'ISBN', kilde: 'kilde', ejer: 'ejer' };
function lavRapport() {
  const udtrukket = `Udtrukket ${visDato(iDag())}`;
  const sum = f => brugere.reduce((s, b) => s + Number(b[f] || 0), 0);
  if (tilstand.rapport === 'aiforbrug') {
    const navn = id => brugere.find(b => b.id === id)?.navn || '(fjernet)';
    const grupper = new Map();
    for (const x of aiForbrug) {
      const noegle = `${x.tid.slice(0, 7)}|${x.bruger || ''}`;
      const g = grupper.get(noegle) || { maaned: x.tid.slice(0, 7), bruger: x.bruger, opslag: 0, med: 0, ind: 0, ud: 0, pris: 0, ms: 0, fejl: 0 };
      g.opslag++;
      if (x.resultat === 'ok') g.med++;
      if (x.resultat === 'fejl' || x.resultat === 'afvist') g.fejl++;
      g.ind += x.input_tokens + x.cache_laes + x.cache_skriv; g.ud += x.output_tokens; g.pris += Number(x.pris_usd || 0); g.ms += x.ms || 0;
      grupper.set(noegle, g);
    }
    const MDN = ['januar', 'februar', 'marts', 'april', 'maj', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'december'];
    const raekker = [...grupper.values()].sort((a, b) => b.maaned.localeCompare(a.maaned) || b.pris - a.pris).map(g => ({
      maaned: `${MDN[Number(g.maaned.slice(5, 7)) - 1]} ${g.maaned.slice(0, 4)}`, bruger: navn(g.bruger), opslag: g.opslag, med: g.med, fejl: g.fejl,
      ind: g.ind.toLocaleString('da-DK'), ud: g.ud.toLocaleString('da-DK'), snit: g.opslag ? usd(g.pris / g.opslag) : '', pris: usd(g.pris),
      tid: g.opslag ? `${(g.ms / g.opslag / 1000).toFixed(1).replace('.', ',')} s` : '',
    }));
    const alt = aiForbrug.reduce((a, x) => ({ n: a.n + 1, ind: a.ind + x.input_tokens + x.cache_laes + x.cache_skriv, ud: a.ud + x.output_tokens, pris: a.pris + Number(x.pris_usd || 0) }), { n: 0, ind: 0, ud: 0, pris: 0 });
    return {
      titel: 'AI-forbrug', undertitel: `${alt.n} AI-opslag i alt · ${usd(alt.pris)} · beregnet ud fra Anthropics listepriser – den endelige regning står i Anthropic Console · ${udtrukket}`,
      filnavn: `hyldest-ai-forbrug-${iDag()}`,
      kolonner: [{ navn: 'Måned', felt: 'maaned' }, { navn: 'Bruger', felt: 'bruger' }, { navn: 'Opslag', felt: 'opslag', tal: true }, { navn: 'Med forslag', felt: 'med', tal: true },
        { navn: 'Fejl/afvist', felt: 'fejl', tal: true }, { navn: 'Tokens ind', felt: 'ind', tal: true }, { navn: 'Tokens ud', felt: 'ud', tal: true },
        { navn: 'Pris pr. opslag', felt: 'snit', tal: true }, { navn: 'Pris', felt: 'pris', tal: true }, { navn: 'Svartid', felt: 'tid', tal: true }],
      raekker, fod: raekker.length ? { maaned: 'I alt', opslag: alt.n, ind: alt.ind.toLocaleString('da-DK'), ud: alt.ud.toLocaleString('da-DK'), pris: usd(alt.pris) } : null,
    };
  }
  if (tilstand.rapport === 'adminlog') {
    const navn = id => brugere.find(b => b.id === id)?.navn || '(fjernet)';
    const tid = t => { const d = new Date(t); return `${visDato(t.slice(0, 10))} kl. ${String(d.getHours()).padStart(2, '0')}.${String(d.getMinutes()).padStart(2, '0')}`; };
    return {
      titel: 'Admin-rettelser', undertitel: `${adminLog.length} rettelser (nyeste først) · ${udtrukket}`, filnavn: `hyldest-admin-rettelser-${iDag()}`,
      kolonner: [{ navn: 'Tidspunkt', felt: 'tid' }, { navn: 'Admin', felt: 'admin' }, { navn: 'Brugerens reol', felt: 'bruger' }, { navn: 'Handling', felt: 'handling' }, { navn: 'Bog', felt: 'titel' }, { navn: 'Ændrede felter', felt: 'felter' }],
      raekker: adminLog.map(l => ({ tid: tid(l.tid), admin: navn(l.admin), bruger: navn(l.bruger), handling: l.handling, titel: l.titel || '', felter: (l.felter || []).map(f => FELTNAVN[f] || f).join(', ') })),
    };
  }
  if (tilstand.rapport === 'aktivitet') {
    const r = [...brugere].sort((a, b) => String(b.sidst_logget_ind || '').localeCompare(String(a.sidst_logget_ind || '')));
    return {
      titel: 'Aktivitet', undertitel: `${brugere.length} brugere · ${udtrukket}`, filnavn: `hyldest-aktivitet-${iDag()}`,
      kolonner: [{ navn: 'Navn', felt: 'navn' }, { navn: 'E-mail', felt: 'email' }, { navn: 'Oprettet', felt: 'opr' }, { navn: 'Sidst logget ind', felt: 'login' }, { navn: 'Sidst rettet en bog', felt: 'aktiv' }, { navn: 'Status', felt: 'status' }],
      raekker: r.map(b => ({ navn: b.navn, email: b.email, opr: dato(b.oprettet), login: sidst(b.sidst_logget_ind), aktiv: b.sidst_aktiv ? sidst(b.sidst_aktiv) : '–',
        status: dageSiden(b.sidst_logget_ind) <= 30 ? 'Aktiv' : b.sidst_logget_ind ? 'Inaktiv' : 'Aldrig logget ind' })),
    };
  }
  if (tilstand.rapport === 'invitationer') {
    return {
      titel: 'Invitationer', undertitel: `${invitationer.length} invitationer · ${ventendeBrugere().length} har ikke logget ind endnu · ${udtrukket}`, filnavn: `hyldest-invitationer-${iDag()}`,
      kolonner: [{ navn: 'E-mail', felt: 'email' }, { navn: 'Navn', felt: 'navn' }, { navn: 'Rolle', felt: 'rolle' }, { navn: 'Inviteret', felt: 'inv' }, { navn: 'Status', felt: 'brugt' }],
      raekker: invitationer.map(i => {
        const b = brugere.find(x => (x.email || '').toLowerCase() === i.email);
        return { email: i.email, navn: i.navn || '', rolle: i.rolle === 'admin' ? 'Admin' : 'Bruger', inv: dato(i.oprettet),
          brugt: !b ? 'Ikke sendt endnu' : b.sidst_logget_ind ? `Logget ind ${sidst(b.sidst_logget_ind).toLowerCase()}` : 'Ikke logget ind endnu' };
      }),
    };
  }
  return {
    titel: 'Brugeroversigt', undertitel: `${brugere.length} brugere · ${udtrukket}`, filnavn: `hyldest-brugere-${iDag()}`,
    kolonner: [{ navn: 'Navn', felt: 'navn' }, { navn: 'E-mail', felt: 'email' }, { navn: 'Rolle', felt: 'rolle' }, { navn: 'Bøger', felt: 'boeger', tal: true },
      { navn: 'På reolen', felt: 'paa_reolen', tal: true }, { navn: 'Læst', felt: 'laest', tal: true }, { navn: `Læst i ${new Date().getFullYear()}`, felt: 'laest_i_aar', tal: true },
      { navn: 'Ønsker at læse', felt: 'vil_laese', tal: true }, { navn: 'Ønskes købt', felt: 'oenskes_koebt', tal: true }, { navn: 'Sider læst', felt: 'sider_laest', tal: true }],
    raekker: brugere.map(b => ({ ...b, rolle: b.rolle === 'admin' ? 'Admin' : 'Bruger' })),
    fod: { navn: 'I alt', boeger: sum('boeger'), paa_reolen: sum('paa_reolen'), laest: sum('laest'), laest_i_aar: sum('laest_i_aar'), vil_laese: sum('vil_laese'), oenskes_koebt: sum('oenskes_koebt'), sider_laest: sum('sider_laest') },
  };
}
function renderRapporter() {
  $('#indhold').innerHTML = `
    <div class="rapport-valg">${RAPPORTER.map(x => `<button data-rapport="${x.id}" aria-pressed="${x.id === tilstand.rapport}"><b>${esc(x.navn)}</b><small>${esc(x.tekst)}</small></button>`).join('')}</div>
    <div class="rapport-filtre"><p class="hint" style="margin:0">Oversigterne viser tal. "Admin-rettelser" viser de bøger, admin selv har rettet.</p>
      <div class="knapper"><button class="knap" id="r-csv">⬇️ Regneark (CSV)</button><button class="knap primaer" id="r-print">📄 PDF (gem / udskriv)</button></div></div>
    ${rapportHTML(lavRapport())}`;
  forberedPDF().catch(() => {}); // klar til PDF, så telefonens del-ark kan åbnes direkte ved tryk
}

$('#btn-logud').addEventListener('click', async () => { await Store.logud(); location.href = './'; });

start();
hold_opdateret('admin.js');
