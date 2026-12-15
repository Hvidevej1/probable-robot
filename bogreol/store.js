// Lager for Hyldest.
// service: true i config.js = egen tjeneste på samme adresse (ingen Supabase i browseren).
// Uden tjeneste/Supabase (eller ?demo): alt gemmes kun i denne browser.

const cfg = window.HYLDEST_CONFIG || {};
const service = cfg.service === true;
const demo = /[?&]demo\b/.test(location.search) || (!service && !(cfg.supabaseUrl && cfg.supabaseAnonKey && window.supabase));
const fraMail = /type=(invite|recovery|signup|magiclink)/.exec(location.hash)?.[1]
  || (/#invite=/.test(location.hash) ? 'invite' : '');

const LOKAL = 'hyldest-demo-v1';
const lyttere = new Set();
let boeger = [];
let profil = null;
let som = null;

const nyId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const nu = () => new Date().toISOString();
const tomTilNull = v => (v === '' || v === undefined ? null : v);
const fejlTekst = e => {
  const m = e?.message || e?.fejl || String(e || 'Ukendt fejl');
  if (/Invalid login credentials|Forkert e-mail/i.test(m)) return 'Forkert e-mail eller adgangskode.';
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return 'Ingen forbindelse. Prøv igen om lidt.';
  if (/Password should be at least|mindst 8/i.test(m)) return 'Adgangskoden skal være mindst 8 tegn.';
  if (/rate limit|For mange forsøg/i.test(m)) return 'For mange forsøg. Vent lidt og prøv igen.';
  return m;
};

const FELTER = ['isbn', 'titel', 'undertitel', 'originaltitel', 'forfattere', 'forlag', 'udgivet', 'udgave', 'format', 'sider', 'sprog',
  'serie', 'serie_nr', 'beskrivelse', 'cover', 'hylde', 'laesestatus', 'laest_dato', 'bedoemmelse', 'noter', 'tags', 'kilde'];
function tilRaekke(b) {
  const r = {};
  for (const f of FELTER) if (f in b) r[f] = tomTilNull(b[f]);
  r.forfattere = (b.forfattere || []).filter(Boolean).map(String).slice(0, 30);
  r.tags = (b.tags || []).filter(Boolean).map(String).slice(0, 50);
  r.sider = b.sider ? Number(b.sider) || null : null;
  r.bedoemmelse = b.bedoemmelse ? Number(b.bedoemmelse) : null;
  r.titel = ((b.titel || '').trim() || 'Uden titel').slice(0, 500);
  if (r.undertitel != null) r.undertitel = String(r.undertitel).slice(0, 500) || null;
  if (r.beskrivelse != null) r.beskrivelse = String(r.beskrivelse).slice(0, 20000) || null;
  if (r.cover) {
    const c = String(r.cover);
    if (!/^https:\/\//i.test(c) && !/^data:image\/(jpeg|png|webp);base64,/i.test(c)) r.cover = null;
    else if (c.length > 400000) r.cover = null;
  }
  if (r.kilde) r.kilde = String(r.kilde).slice(0, 100);
  return r;
}

function meld() { for (const f of lyttere) f(); }

function demoLaes() {
  try { return JSON.parse(localStorage.getItem(LOKAL)) || null; } catch { return null; }
}
function demoGem() {
  try { localStorage.setItem(LOKAL, JSON.stringify({ boeger })); } catch { /* fuld eller privat fane */ }
}
function demoData() {
  const d = (t, a, o = {}) => ({ id: nyId(), titel: t, forfattere: [a], hylde: 'reol', laesestatus: 'ulaest', tags: [], oprettet: nu(), opdateret: nu(), ...o });
  return [
    d('Eksempel: En bog på reolen', 'Forfatter Forfattersen', { laesestatus: 'skal_laeses', udgivet: '2023', forlag: 'Forlaget', sider: 320 }),
    d('Eksempel: En bog jeg har læst', 'Anna Andersen', { laesestatus: 'laest', laest_dato: new Date().toISOString().slice(0, 10), bedoemmelse: 4 }),
    d('Eksempel: En bog jeg ønsker mig', 'Bo Bogsen', { hylde: 'oensket', udgivet: `${new Date().getFullYear() + 1}-03-15` }),
  ];
}

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let payload = {};
  try { payload = await res.json(); } catch { /* tomt */ }
  if (!res.ok) throw new Error(payload.fejl || payload.error || 'Afvist.');
  return payload;
}

export const Store = {
  demo,
  fraMail,
  get boeger() { return boeger; },
  get profil() { return profil; },
  get som() { return som; },
  get ejer() { return som?.id || profil?.id; },
  get kanEboeger() { return !demo && !!profil; },

  async supportFor(id) {
    if (demo || profil?.rolle !== 'admin' || !id || id === profil.id) { som = null; return null; }
    const { profiler } = await api('GET', '/api/brugere');
    const data = (profiler || []).find(p => p.id === id);
    if (!data) throw new Error('Brugeren findes ikke.');
    som = { id: data.id, navn: data.navn };
    return som;
  },

  async aiForbrug(graense = 5000) {
    if (demo) return [];
    const { forbrug } = await api('GET', '/api/admin/ai-forbrug');
    return (forbrug || []).slice(0, graense);
  },
  async aiBudget() {
    if (demo) return { forbrugt: 0, graense: 3, maaned_start: null };
    const r = await api('GET', '/api/admin/ai-budget');
    return { forbrugt: Number(r?.forbrugt || 0), graense: Number(r?.graense ?? 3), maaned_start: r?.maaned_start || null };
  },
  async saetAiGraense(usd) {
    const v = Math.min(1000, Math.max(0, Number(usd)));
    if (demo) return v;
    const r = await api('POST', '/api/admin/ai-graense', { usd: v });
    return r.graense;
  },
  async adminBeskeder() {
    if (demo) return [];
    const { beskeder } = await api('GET', '/api/admin/beskeder');
    return beskeder || [];
  },
  async markerBesked(id) {
    if (demo) return;
    await api('POST', '/api/admin/beskeder/marker', { id });
  },
  async adminLog(graense = 300) {
    if (demo) return [];
    const { log } = await api('GET', '/api/admin/log');
    return (log || []).slice(0, graense);
  },
  lyt(f) { lyttere.add(f); return () => lyttere.delete(f); },

  async start() {
    if (demo) {
      boeger = demoLaes()?.boeger || demoData();
      demoGem();
      profil = { id: 'demo', navn: 'Demo', rolle: 'admin', email: 'demo' };
      return profil;
    }
    try {
      profil = await api('GET', '/api/me');
      return profil;
    } catch {
      return null;
    }
  },

  async accepterInvitation(token, kode) {
    await api('POST', '/api/invite/accept', { token, password: kode });
    history.replaceState(null, '', location.pathname);
    profil = await api('GET', '/api/me');
    return profil;
  },

  async login(email, adgangskode) {
    await api('POST', '/api/login', { email: email.trim(), password: adgangskode });
    profil = await api('GET', '/api/me');
    return profil;
  },
  async logud() {
    if (!demo) await api('POST', '/api/logout', {});
    profil = null; boeger = []; som = null;
  },
  async glemt() {
    throw new Error('Nulstil via admin: bed om et nyt invitationslink.');
  },
  async nyAdgangskode(kode, nuværende) {
    await api('POST', '/api/password', { password: kode, nuværende });
  },
  async gemNavn(navn) {
    navn = navn.trim().slice(0, 100);
    if (!demo) await api('POST', '/api/profil/navn', { navn });
    profil.navn = navn;
  },

  async hent() {
    if (demo) { meld(); return boeger; }
    const { boeger: liste } = await api('GET', `/api/boeger?ejer=${encodeURIComponent(this.ejer)}`);
    boeger = liste || [];
    meld();
    return boeger;
  },

  async gem(bog) {
    const r = tilRaekke(bog);
    if (demo) {
      const i = boeger.findIndex(b => b.id === bog.id);
      const ny = { ...(i >= 0 ? boeger[i] : { id: nyId(), oprettet: nu() }), ...r, opdateret: nu() };
      if (i >= 0) boeger[i] = ny; else boeger.unshift(ny);
      demoGem(); meld();
      return ny;
    }
    const svar = bog.id
      ? await api('PATCH', `/api/boeger/${bog.id}`, r)
      : await api('POST', '/api/boeger', { ...r, ejer: this.ejer });
    const data = svar.bog;
    const i = boeger.findIndex(b => b.id === data.id);
    if (i >= 0) boeger[i] = data; else boeger.unshift(data);
    meld();
    return data;
  },

  async slet(id) {
    if (!demo) await api('DELETE', `/api/boeger/${id}`);
    boeger = boeger.filter(b => b.id !== id);
    if (demo) demoGem();
    meld();
  },

  async importer(liste) {
    if (demo) { for (const b of liste) await this.gem(b); return liste.length; }
    await api('POST', '/api/boeger/import', { liste, ejer: this.ejer });
    await this.hent();
    return liste.length;
  },

  async googleBooks(q, max) {
    if (demo) return { status: 200, data: { items: [] } };
    const r = await api('POST', '/api/bogopslag', { q, max });
    const items = (r.items || []).map(b => ({ id: b.id, volumeInfo: b.volumeInfo || {
      title: b.titel, authors: b.forfattere, publisher: b.forlag, publishedDate: b.udgivet,
      pageCount: b.sider, language: b.sprog, description: b.beskrivelse,
      imageLinks: b.cover ? { thumbnail: b.cover } : undefined,
      industryIdentifiers: b.isbn ? [{ type: 'ISBN_13', identifier: b.isbn }] : [],
    }}));
    return { status: 200, data: { items } };
  },
  async katalogUdgave(isbn) {
    if (demo) return null;
    const r = await api('POST', '/api/bogopslag', { isbn });
    return r.data || null;
  },
  async forslag(q) {
    if (demo) return { forslag: [] };
    return api('POST', '/api/bogopslag', { forslag: q });
  },
  async aiForslag(q, kandidater) {
    if (demo) return { forslag: [] };
    return api('POST', '/api/bogopslag', { ai: q, kandidater });
  },
  async findCovers(titel, forfatter) {
    if (demo) return [];
    const r = await api('POST', '/api/bogopslag', { covers: { titel, forfatter } });
    return r.covers || [];
  },
  async feltForslag(felt, q) {
    const qq = String(q || '').trim().toLowerCase();
    if (!qq) return [];
    const set = new Set();
    for (const b of boeger) {
      if (felt === 'forfatter') {
        for (const n of b.forfattere || []) if (String(n).toLowerCase().includes(qq)) set.add(n);
      } else if (felt === 'forlag' && b.forlag && String(b.forlag).toLowerCase().includes(qq)) {
        set.add(b.forlag);
      } else if (felt === 'serie' && b.serie && String(b.serie).toLowerCase().includes(qq)) {
        set.add(b.serie);
      }
    }
    return [...set].slice(0, 20);
  },
  async forlagFor(forfatter) {
    const f = String(forfatter || '').trim().toLowerCase();
    if (!f) return [];
    const map = new Map();
    for (const b of boeger) {
      if (!b.forlag || !(b.forfattere || []).some(n => String(n).toLowerCase() === f)) continue;
      map.set(b.forlag, (map.get(b.forlag) || 0) + 1);
    }
    return [...map.entries()].map(([forlag, antal]) => ({ forlag, antal })).sort((a, b) => b.antal - a.antal);
  },
  async laesFoto(fil) {
    if (demo) throw new Error('Virker ikke i demoen.');
    const buf = await fil.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    const data = btoa(bin);
    const svar = await api('POST', '/api/bogopslag', { foto: { data, type: 'image/jpeg' } });
    return svar;
  },
  async danskOpslag(isbn) {
    if (demo) return null;
    const r = await api('POST', '/api/bogopslag', { isbn, kunButik: true });
    return r.data || null;
  },

  async ebog(bogId) {
    if (demo) return null;
    const r = await api('GET', `/api/eboeger/${bogId}`);
    return r.ebog || null;
  },
  async uploadEbog(bogId, fil) {
    if (demo) throw new Error('E-bøger kan ikke lægges op i demoen.');
    const navn = String(fil.name || '').toLowerCase();
    const format = navn.endsWith('.pdf') ? 'pdf' : navn.endsWith('.epub') ? 'epub' : '';
    if (!format) throw new Error('Kun PDF eller EPUB.');
    if (fil.size > 45 * 1024 * 1024) throw new Error('Filen må højst være 45 MB.');
    const buf = await fil.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
    await api('POST', `/api/eboeger/${bogId}`, { format, filnavn: fil.name, data: btoa(bin) });
    return this.ebog(bogId);
  },
  async hentEbog(bogId) {
    if (demo) throw new Error('E-bøger virker ikke i demoen.');
    const res = await fetch(`/api/eboeger/${bogId}/fil`, { credentials: 'same-origin' });
    if (!res.ok) throw new Error('Filen kunne ikke hentes.');
    const blob = await res.blob();
    return { blob };
  },
  async gemLaeseposition(bogId, position, procent) {
    if (demo) return;
    await api('POST', `/api/eboeger/${bogId}/position`, { position, procent });
  },
  async harEbog(bogId) {
    return !!(await this.ebog(bogId));
  },
  async fjernEbog(bogId) {
    if (demo) return;
    await api('DELETE', `/api/eboeger/${bogId}`);
  },
  async mineEboeger() {
    if (demo) return [];
    const r = await api('GET', '/api/eboeger');
    return r.eboeger || [];
  },
  async aktiverEbogFra(fraBogId, tilBogId) {
    const fra = await this.ebog(fraBogId);
    if (!fra) throw new Error('Kilde-bogen har ingen e-bog.');
    const { blob } = await this.hentEbog(fraBogId);
    const fil = new File([blob], fra.filnavn || `bog.${fra.format}`, { type: blob.type });
    return this.uploadEbog(tilBogId, fil);
  },
  async ebogAdgang() {
    throw new Error('Deling af e-bøger mellem brugere kommer snart. Brug «Aktivér fra min reol» indtil da.');
  },
  async saetEbogAdgangMasse() {
    throw new Error('Deling af e-bøger mellem brugere kommer snart. Brug «Aktivér fra min reol» indtil da.');
  },
  async saetEbogAdgang() {
    throw new Error('Deling af e-bøger mellem brugere kommer snart. Brug «Aktivér fra min reol» indtil da.');
  },

  async deling() {
    if (demo) return null;
    const r = await api('GET', '/api/deling');
    return r.token || null;
  },
  async lavDeling() {
    if (demo) throw new Error('Deling virker ikke i demoen.');
    const r = await api('POST', '/api/deling', {});
    return r.token;
  },
  async stopDeling() {
    if (demo) return;
    await api('DELETE', '/api/deling');
  },
  async delt(token) {
    if (demo) throw new Error('Deling virker ikke i demoen.');
    return api('GET', `/api/delt/${encodeURIComponent(token)}`);
  },

  async brugere() {
    if (demo) return { profiler: [{ id: 'demo', navn: 'Demo', rolle: 'admin' }], invitationer: [] };
    return api('GET', '/api/brugere');
  },
  async funktion(body) {
    if (demo) throw new Error('Brugerstyring virker ikke i demoen.');
    return api('POST', '/api/brugere', body);
  },
  async adminOversigt() {
    if (demo) {
      const t = f => boeger.filter(f).length;
      const aar = String(new Date().getFullYear());
      return [{
        id: 'demo', navn: 'Demo', email: 'demo@eksempel.dk', rolle: 'admin', oprettet: nu(), sidst_logget_ind: nu(),
        boeger: boeger.length, paa_reolen: t(b => b.hylde === 'reol'), laest: t(b => b.laesestatus === 'laest'),
        laest_i_aar: t(b => b.laesestatus === 'laest' && (b.laest_dato || '').startsWith(aar)),
        vil_laese: t(b => ['skal_laeses', 'laeser'].includes(b.laesestatus)), oenskes_koebt: t(b => b.hylde === 'oensket'),
        sider_laest: boeger.filter(b => b.laesestatus === 'laest').reduce((a, b) => a + (Number(b.sider) || 0), 0),
        sidst_aktiv: boeger.reduce((a, b) => (b.opdateret > a ? b.opdateret : a), ''),
      }];
    }
    const { oversigt } = await api('GET', '/api/admin/oversigt');
    return oversigt || [];
  },
  inviter(inv, igen = false) { return this.funktion({ inviter: inv, igen }); },
  fjern(bruger) { return this.funktion({ slet: bruger }); },
  async saetNavn(id, navn) {
    if (demo) throw new Error('Brugerstyring virker ikke i demoen.');
    await api('POST', '/api/brugere/navn', { id, navn: navn.trim().slice(0, 100) });
  },
  async saetAi(id, til) {
    if (demo) throw new Error('Brugerstyring virker ikke i demoen.');
    await api('POST', '/api/brugere/ai', { id, til: !!til });
  },
  async saetRolle(id, rolle) {
    if (demo) throw new Error('Brugerstyring virker ikke i demoen.');
    await api('POST', '/api/brugere/rolle', { id, rolle: rolle === 'admin' ? 'admin' : 'bruger' });
  },
};
