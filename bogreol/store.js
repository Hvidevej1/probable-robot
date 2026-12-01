// Lager for Hyldest.
// Med Supabase i config.js: login, egen reol pr. bruger og brugerstyring.
// Uden (eller med ?demo i adressen): alt gemmes kun i denne browser – til at prøve appen.

const cfg = window.HYLDEST_CONFIG || {};
const demo = /[?&]demo\b/.test(location.search) || !(cfg.supabaseUrl && cfg.supabaseAnonKey && window.supabase);
// Kom man fra en mail (invitation / nulstil adgangskode)? Læses før Supabase rydder adressen.
const fraMail = /type=(invite|recovery|signup|magiclink)/.exec(location.hash)?.[1] || '';

const sb = demo ? null : window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
  auth: { persistSession: true, autoRefreshToken: true, storageKey: 'hyldest-login', flowType: 'implicit', detectSessionInUrl: true },
});

const LOKAL = 'hyldest-demo-v1';
const lyttere = new Set();
let boeger = [];
let profil = null;
let som = null;      // admin-support: { id, navn } for den bruger, hvis reol admin retter

const nyId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const nu = () => new Date().toISOString();
const tomTilNull = v => (v === '' || v === undefined ? null : v);
const fejlTekst = e => {
  const m = e?.message || String(e || 'Ukendt fejl');
  if (/Invalid login credentials/i.test(m)) return 'Forkert e-mail eller adgangskode.';
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return 'Ingen forbindelse. Prøv igen om lidt.';
  if (/Password should be at least/i.test(m)) return 'Adgangskoden skal være mindst 8 tegn.';
  if (/rate limit/i.test(m)) return 'For mange forsøg. Vent lidt og prøv igen.';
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
  // Tillad kun sikre covers (https eller data:image) – blokér javascript:/data:text m.m.
  if (r.cover) {
    const c = String(r.cover);
    if (!/^https:\/\//i.test(c) && !/^data:image\/(jpeg|png|webp);base64,/i.test(c)) r.cover = null;
    else if (c.length > 400000) r.cover = null;
  }
  // Kilde er kun et label; strip spoof af betroede kilder i frit tekstfelt
  if (r.kilde) r.kilde = String(r.kilde).slice(0, 100);
  return r;
}

function meld() { for (const f of lyttere) f(); }

// ---------- demo ----------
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

export const Store = {
  demo,
  fraMail,
  get boeger() { return boeger; },
  get profil() { return profil; },
  get som() { return som; },
  // Hvis bøger der vises (egen eller brugerens i support)
  get ejer() { return som?.id || profil?.id; },

  // Admin åbner en brugers reol. Databasen tillader kun admin (og logger alle rettelser).
  async supportFor(id) {
    if (demo || profil?.rolle !== 'admin' || !id || id === profil.id) { som = null; return null; }
    const { data, error } = await sb.from('profiles').select('id, navn').eq('id', id).maybeSingle();
    if (error || !data) throw new Error('Brugeren findes ikke.');
    som = data;
    return som;
  },
  // AI-forbrug (tokens og pris pr. AI-forslag) – kun admin kan læse
  async aiForbrug(graense = 5000) {
    if (demo) return [];
    const { data, error } = await sb.from('ai_forbrug').select('tid, bruger, model, input_tokens, output_tokens, cache_laes, cache_skriv, pris_usd, resultat, forslag, ms').order('tid', { ascending: false }).limit(graense);
    if (error) throw new Error(fejlTekst(error));
    return data;
  },
  async aiBudget() {
    if (demo) return { forbrugt: 0, graense: 3, maaned_start: null };
    const { data, error } = await sb.rpc('ai_budget');
    if (error) throw new Error(fejlTekst(error));
    const r = Array.isArray(data) ? data[0] : data;
    return { forbrugt: Number(r?.forbrugt || 0), graense: Number(r?.graense ?? 3), maaned_start: r?.maaned_start || null };
  },
  async saetAiGraense(usd) {
    const v = Math.min(1000, Math.max(0, Number(usd)));
    if (demo) return v;
    const { error } = await sb.from('app_indstillinger').update({ ai_graense_usd: v, opdateret: new Date().toISOString() }).eq('id', 1);
    if (error) throw new Error(fejlTekst(error));
    return v;
  },
  async adminBeskeder() {
    if (demo) return [];
    const { data, error } = await sb.from('admin_beskeder').select('id, tid, type, noegle, tekst, set_af, set_tid').order('tid', { ascending: false }).limit(50);
    if (error) throw new Error(fejlTekst(error));
    return data || [];
  },
  async markerBesked(id) {
    if (demo) return;
    const { error } = await sb.from('admin_beskeder').update({ set_af: profil.id, set_tid: new Date().toISOString() }).eq('id', id);
    if (error) throw new Error(fejlTekst(error));
  },
  async adminLog(graense = 300) {
    if (demo) return [];
    const { data, error } = await sb.from('admin_log').select('tid, admin, bruger, handling, titel, felter').order('tid', { ascending: false }).limit(graense);
    if (error) throw new Error(fejlTekst(error));
    return data;
  },
  lyt(f) { lyttere.add(f); return () => lyttere.delete(f); },

  // Returnerer profilen, hvis man er logget ind (eller i demo)
  async start() {
    if (demo) {
      boeger = demoLaes()?.boeger || demoData();
      demoGem();
      profil = { id: 'demo', navn: 'Demo', rolle: 'admin', email: 'demo' };
      return profil;
    }
    const { data } = await sb.auth.getSession();
    if (!data.session) return null;
    await this.hentProfil(data.session.user);
    return profil;
  },

  async hentProfil(user) {
    const { data: p, error } = await sb.from('profiles').select('id, navn, rolle, ai_tilladt').eq('id', user.id).maybeSingle();
    if (error) throw new Error(fejlTekst(error));
    profil = { ...(p || { id: user.id, navn: '', rolle: 'bruger' }), email: user.email };
    return profil;
  },

  async login(email, adgangskode) {
    const { data, error } = await sb.auth.signInWithPassword({ email: email.trim(), password: adgangskode });
    if (error) throw new Error(fejlTekst(error));
    return this.hentProfil(data.user);
  },
  async logud() {
    if (!demo) await sb.auth.signOut();
    profil = null; boeger = [];
  },
  async glemt(email) {
    const { error } = await sb.auth.resetPasswordForEmail(email.trim(), { redirectTo: location.origin + location.pathname });
    if (error) throw new Error(fejlTekst(error));
  },
  async nyAdgangskode(kode) {
    const { error } = await sb.auth.updateUser({ password: kode });
    if (error) throw new Error(fejlTekst(error));
  },
  async gemNavn(navn) {
    navn = navn.trim().slice(0, 100);
    if (!demo) {
      const { error } = await sb.from('profiles').update({ navn }).eq('id', profil.id);
      if (error) throw new Error(fejlTekst(error));
    }
    profil.navn = navn;
  },

  // ---------- bøger ----------
  async hent() {
    if (demo) { meld(); return boeger; }
    // Admin må se alle bøger i databasen – vis kun dem, der hører til den valgte reol
    const { data, error } = await sb.from('boeger').select('*').eq('ejer', this.ejer).order('oprettet', { ascending: false });
    if (error) throw new Error(fejlTekst(error));
    boeger = data;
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
    const q = bog.id ? sb.from('boeger').update(r).eq('id', bog.id) : sb.from('boeger').insert({ ...r, ejer: this.ejer });
    const { data, error } = await q.select().single();
    if (error) throw new Error(fejlTekst(error));
    const i = boeger.findIndex(b => b.id === data.id);
    if (i >= 0) boeger[i] = data; else boeger.unshift(data);
    meld();
    return data;
  },

  async slet(id) {
    if (!demo) {
      const { error } = await sb.from('boeger').delete().eq('id', id);
      if (error) throw new Error(fejlTekst(error));
    }
    boeger = boeger.filter(b => b.id !== id);
    if (demo) demoGem();
    meld();
  },

  // Flere bøger på én gang (import fra fil)
  async importer(liste) {
    if (demo) { for (const b of liste) await this.gem(b); return liste.length; }
    const rows = liste.map(tilRaekke);
    for (let i = 0; i < rows.length; i += 200) {
      const { error } = await sb.from('boeger').insert(rows.slice(i, i + 200).map(x => ({ ...x, ejer: this.ejer })));
      if (error) throw new Error(fejlTekst(error));
    }
    await this.hent();
    return rows.length;
  },

  // Google Books via vores serveropslag (hemmelig nøgle i Supabase) – kun for indloggede
  async googleBooks(q, max) {
    if (demo) return null;
    const { data, error } = await sb.functions.invoke('bogopslag', { body: { q, max } });
    if (error) return { status: error.context?.status || 500, data: null };
    return { status: data?.status || 200, data: data?.data ?? null };
  },

  // Katalogets oplysninger om en udgave (ISBN) – til at udfylde det, en bog mangler
  async katalogUdgave(isbn) {
    if (demo || !isbn) return null;
    const { data } = await sb.from('udgaver').select('isbn, titel, undertitel, forlag, udgivet, udgave, format, sider, sprog, cover, beskrivelse, kilde, vaerker(originaltitel, serie, serie_nr)').eq('isbn', isbn).maybeSingle();
    if (!data) return null;
    return { ...data, originaltitel: data.vaerker?.originaltitel || null, serie: data.vaerker?.serie || null, serie_nr: data.vaerker?.serie_nr || null };
  },

  // Forslag mens man skriver (katalog + Google) og AI-tolkning – via serveropslaget, kun for indloggede
  async forslag(q) {
    if (demo) return null;
    const { data, error } = await sb.functions.invoke('bogopslag', { body: { forslag: q } });
    return error ? null : data;
  },
  async aiForslag(q, kandidater) {
    if (demo) return null;
    const { data, error } = await sb.functions.invoke('bogopslag', { body: { ai: q, kandidater } });
    if (data) return data;
    // Non-2xx fra Edge Function: prøv at læse JSON-svaret alligevel
    try {
      const raw = error?.context;
      if (raw && typeof raw.json === 'function') return await raw.json();
    } catch { /* ignorer */ }
    return null;
  },

  // Dansk opslag (Bog & idé) via serveropslaget – kun for indloggede
  // Forsider fra andre udgaver af bogen (titel + forfatter) – brugeren vælger selv
  async findCovers(titel, forfatter) {
    if (demo) return [];
    const { data, error } = await sb.functions.invoke('bogopslag', { body: { covers: { titel, forfatter } } });
    return error ? [] : (data?.covers || []);
  },

  // ---------- forslag til felterne i "Ny bog"/"Ret bog" (kataloget; tåler Jacob/Jakob) ----------
  async feltForslag(felt, q) {
    if (demo || (q || '').trim().length < 2) return [];
    const { data } = await sb.rpc('katalog_feltforslag', { felt, q, antal: 8 });
    return (data || []).map(x => typeof x === 'string' ? x : Object.values(x)[0]).filter(Boolean);
  },
  async forlagFor(navn) {
    if (demo || !navn) return [];
    const { data } = await sb.rpc('katalog_forlag_for', { p_navn: navn });
    return data || [];
  },
  // Læs tekst fra et foto af bogen (AI – tæller med i månedens AI-grænse). Billedet gøres mindre først og gemmes ikke.
  async laesFoto(fil) {
    if (demo) throw new Error('Læs fra foto virker, når du er logget ind.');
    const url = URL.createObjectURL(fil);
    try {
      const img = await new Promise((ok, fejl) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => fejl(new Error('Billedet kunne ikke åbnes.')); i.src = url; });
      const maks = 1600, skala = Math.min(1, maks / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * skala); c.height = Math.round(img.naturalHeight * skala);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      const data = c.toDataURL('image/jpeg', 0.82).split(',')[1];
      const { data: svar, error } = await sb.functions.invoke('bogopslag', { body: { foto: { data, type: 'image/jpeg' } } });
      if (error) throw new Error('Billedet kunne ikke læses lige nu.');
      if (svar?.fejl) throw new Error(svar.fejl);
      return svar?.felter || {};
    } finally { URL.revokeObjectURL(url); }
  },

  // ---------- e-bøger: EPUB/PDF i privat fillager (ejer + admin i "Åbn reol") ----------
  // kanEboeger = må håndtere filer (upload/læs/fjern). Admin i support må også.
  get kanEboeger() { return !demo && !!profil; }, // egen reol eller admin i "Åbn reol"
  get kanLaeseEbog() { return !demo && !som && !!profil; }, // læser/læseposition kun på egen reol
  async ebog(bogId) {
    if (!this.kanEboeger) return null;
    const { data } = await sb.from('eboeger').select('bog_id, sti, format, filnavn, stoerrelse, position, procent, ejer').eq('bog_id', bogId).maybeSingle();
    return data || null;
  },
  async uploadEbog(bogId, fil) {
    if (!this.kanEboeger) throw new Error('E-bøger kan ikke lægges op her.');
    const ejerId = this.ejer; // brugerens id i support – ellers egen
    if (!ejerId) throw new Error('Mangler bruger.');
    const navn = fil.name || '';
    const format = fil.type === 'application/pdf' || /\.pdf$/i.test(navn) ? 'pdf' : fil.type === 'application/epub+zip' || /\.epub$/i.test(navn) ? 'epub' : null;
    if (!format) throw new Error('Vælg en EPUB- eller PDF-fil.');
    if (fil.size > 50 * 1024 * 1024) throw new Error('Filen er for stor (højst 50 MB).');
    const gammel = await this.ebog(bogId);
    const sti = `${ejerId}/${bogId}.${format}`;
    const { error } = await sb.storage.from('eboeger').upload(sti, fil, { contentType: format === 'pdf' ? 'application/pdf' : 'application/epub+zip', upsert: true });
    if (error) throw new Error(fejlTekst(error));
    const { error: e2 } = await sb.from('eboeger').upsert({
      bog_id: bogId, ejer: ejerId, sti, format, filnavn: navn.slice(0, 200), stoerrelse: fil.size,
      position: null, procent: null, opdateret: nu(),
    });
    if (e2) { await sb.storage.from('eboeger').remove([sti]); throw new Error(fejlTekst(e2)); }
    // Fjern gammel fil kun hvis ingen andre bøger deler den
    if (gammel?.sti && gammel.sti !== sti) await this._fjernEbogFilHvisLedig(gammel.sti);
  },
  async hentEbog(bogId) {
    const r = await this.ebog(bogId);
    if (!r) throw new Error('Bogen har ingen e-bog.');
    const { data, error } = await sb.storage.from('eboeger').download(r.sti);
    if (error) throw new Error(fejlTekst(error));
    return { info: r, blob: data };
  },
  async gemLaeseposition(bogId, position, procent) {
    if (!this.kanLaeseEbog) return;
    await sb.from('eboeger').update({ position, procent, opdateret: nu() }).eq('bog_id', bogId);
  },
  async harEbog(bogId) {
    if (demo) return false;
    if (this.kanEboeger) {
      const r = await this.ebog(bogId).catch(() => null);
      if (r) return true;
    }
    const { data } = await sb.rpc('har_ebog', { p_bog: bogId });
    return !!data;
  },
  async _fjernEbogFilHvisLedig(sti) {
    if (!sti) return;
    const { data: n } = await sb.rpc('ebog_sti_antal', { p_sti: sti });
    if (Number(n) > 0) return; // andre bøger deler stadig filen
    await sb.storage.from('eboeger').remove([sti]);
  },
  async fjernEbog(bogId) {
    if (!this.kanEboeger) throw new Error('E-bogen kan ikke fjernes her.');
    const r = await this.ebog(bogId);
    if (!r) return;
    const { error } = await sb.from('eboeger').delete().eq('bog_id', bogId);
    if (error) throw new Error(fejlTekst(error));
    await this._fjernEbogFilHvisLedig(r.sti);
  },
  /** Adminens egne e-bøger (til “aktivér fra min reol” uden at kopiere filen). */
  async mineEboeger() {
    if (demo || !profil || profil.rolle !== 'admin') return [];
    const { data, error } = await sb.from('eboeger')
      .select('bog_id, sti, format, filnavn, stoerrelse, boeger(id, titel, forfattere, isbn)')
      .eq('ejer', profil.id)
      .order('opdateret', { ascending: false });
    if (error) throw new Error(fejlTekst(error));
    return data || [];
  },
  /** Aktivér samme fil på brugerens bog – ingen ekstra plads. Kun admin i support. */
  async aktiverEbogFra(fraBogId, tilBogId) {
    if (demo || !som || profil?.rolle !== 'admin') throw new Error('Kun admin i “Åbn reol” kan aktivere fra egen reol.');
    await this._saetEbogPaaBog(fraBogId, tilBogId, this.ejer);
  },

  /** Hvem har adgang til e-bog-filen på din bog? (admin, egen reol) */
  async ebogAdgang(fraBogId) {
    if (demo || profil?.rolle !== 'admin') return { sti: '', brugere: [] };
    const { data: kilde, error } = await sb.from('eboeger')
      .select('sti, ejer').eq('bog_id', fraBogId).maybeSingle();
    if (error) throw new Error(fejlTekst(error));
    if (!kilde?.sti) return { sti: '', brugere: [] };
    const [{ data: profiler }, { data: delte }] = await Promise.all([
      sb.from('profiles').select('id, navn, email, rolle').order('navn'),
      sb.from('eboeger').select('bog_id, ejer').eq('sti', kilde.sti),
    ]);
    if (!profiler) return { sti: kilde.sti, brugere: [] };
    const har = new Map((delte || []).map(d => [d.ejer, d.bog_id]));
    return {
      sti: kilde.sti,
      brugere: profiler
        .filter(p => p.id !== profil.id)
        .map(p => ({
          id: p.id,
          navn: p.navn || p.email || 'Bruger',
          email: p.email || '',
          harAdgang: har.has(p.id),
          bogId: har.get(p.id) || null,
        })),
    };
  },

  /**
   * Masse-deling: giv valgte brugere adgang til flere af dine e-bøger (kun tilføj – fjerner ikke).
   * Samme fil deles; mangler brugeren bogen, oprettes den.
   */
  async saetEbogAdgangMasse(bogIds, brugerIds) {
    if (demo || som || profil?.rolle !== 'admin') {
      throw new Error('Masse-deling kræver admin på din egen reol.');
    }
    const boger = [...new Set((bogIds || []).filter(Boolean))];
    const brugere = [...new Set((brugerIds || []).filter(id => id && id !== profil.id))];
    if (!boger.length) throw new Error('Vælg mindst én e-bog.');
    if (!brugere.length) throw new Error('Vælg mindst én bruger.');

    let tilfoejet = 0, allerede = 0, bogFejl = 0;
    const fejlListe = [];
    for (const bogId of boger) {
      try {
        const { data: kilde, error } = await sb.from('eboeger')
          .select('sti, ejer').eq('bog_id', bogId).maybeSingle();
        if (error) throw new Error(fejlTekst(error));
        if (!kilde?.sti || kilde.ejer !== profil.id) { bogFejl++; fejlListe.push('En bog mangler e-bog-fil'); continue; }
        const { data: delte } = await sb.from('eboeger').select('ejer').eq('sti', kilde.sti);
        const har = new Set((delte || []).map(d => d.ejer));
        const mangler = brugere.filter(uid => !har.has(uid));
        allerede += brugere.length - mangler.length;
        if (!mangler.length) continue;
        // Genbrug saetEbogAdgang med nuværende + nye (uden at fjerne andre)
        const nuvIds = [...har].filter(id => id !== profil.id);
        const r = await this.saetEbogAdgang(bogId, [...new Set([...nuvIds, ...mangler])]);
        tilfoejet += r.tilfoejet;
      } catch (err) {
        bogFejl++;
        fejlListe.push(err?.message || 'Ukendt fejl');
      }
    }
    return { tilfoejet, allerede, bogFejl, boger: boger.length, brugere: brugere.length, fejl: fejlListe[0] || '' };
  },

  /**
   * Fra din egen bog: sæt hvilke brugere der må læse e-bogen (samme fil, ingen kopi).
   * Opretter bogen på brugerens reol hvis den mangler. Fjerner adgang for fravalgte.
   */
  async saetEbogAdgang(fraBogId, brugerIds) {
    if (demo || som || profil?.rolle !== 'admin') {
      throw new Error('Del e-bog med brugere fra din egen reol (som admin).');
    }
    const { data: kilde, error } = await sb.from('eboeger')
      .select('bog_id, sti, format, filnavn, stoerrelse, ejer')
      .eq('bog_id', fraBogId).maybeSingle();
    if (error) throw new Error(fejlTekst(error));
    if (!kilde) throw new Error('Bogen har ingen e-bog.');
    if (kilde.ejer !== profil.id) throw new Error('Du kan kun dele e-bøger fra din egen reol.');

    const { data: minBog, error: eBog } = await sb.from('boeger')
      .select('id, titel, undertitel, forfattere, isbn, cover, forlag, udgivet, beskrivelse, sprog, serie, serie_nr, originaltitel')
      .eq('id', fraBogId).maybeSingle();
    if (eBog) throw new Error(fejlTekst(eBog));
    if (!minBog) throw new Error('Bogen blev ikke fundet.');

    const ønsket = new Set((brugerIds || []).filter(id => id && id !== profil.id));
    const { data: nuv } = await sb.from('eboeger').select('bog_id, ejer, sti').eq('sti', kilde.sti);
    const nuvMap = new Map((nuv || []).filter(r => r.ejer !== profil.id).map(r => [r.ejer, r]));

    // Fjern adgang for fravalgte (filen beholdes så længe du har den)
    for (const [ejer, r] of nuvMap) {
      if (ønsket.has(ejer)) continue;
      const { error: eSlet } = await sb.from('eboeger').delete().eq('bog_id', r.bog_id);
      if (eSlet) throw new Error(fejlTekst(eSlet));
    }

    let tilfoejet = 0, beholdholdt = 0, fjernet = [...nuvMap.keys()].filter(id => !ønsket.has(id)).length;
    for (const uid of ønsket) {
      if (nuvMap.has(uid)) { beholdt++; continue; }
      const tilBogId = await this._findEllerOpretBogTilBruger(uid, minBog);
      await this._saetEbogPaaBog(fraBogId, tilBogId, uid);
      tilfoejet++;
    }
    return { tilfoejet, beholdt, fjernet };
  },

  async _findEllerOpretBogTilBruger(brugerId, kildeBog) {
    const { data: egne, error } = await sb.from('boeger')
      .select('id, titel, isbn, forfattere')
      .eq('ejer', brugerId);
    if (error) throw new Error(fejlTekst(error));
    const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z0-9æøå]+/gi, ' ').trim();
    const isbn = kildeBog.isbn || '';
    const t = norm(kildeBog.titel);
    const forf0 = norm((kildeBog.forfattere || [])[0] || '');
    const hit = (egne || []).find(b => {
      if (isbn && b.isbn && isbn === b.isbn) return true;
      if (!t || norm(b.titel) !== t) return false;
      if (!forf0) return true;
      return (b.forfattere || []).some(f => norm(f).includes(forf0) || forf0.includes(norm(f)));
    });
    if (hit) return hit.id;
    const raekke = tilRaekke({
      titel: kildeBog.titel,
      undertitel: kildeBog.undertitel || '',
      originaltitel: kildeBog.originaltitel || '',
      forfattere: kildeBog.forfattere || [],
      isbn: kildeBog.isbn || null,
      cover: kildeBog.cover || '',
      forlag: kildeBog.forlag || '',
      udgivet: kildeBog.udgivet || '',
      beskrivelse: kildeBog.beskrivelse || '',
      sprog: kildeBog.sprog || '',
      serie: kildeBog.serie || '',
      serie_nr: kildeBog.serie_nr || '',
      format: 'E-bog',
      hylde: 'reol',
      laesestatus: 'ulaest',
      kilde: 'Delt e-bog',
    });
    const { data: ny, error: e2 } = await sb.from('boeger')
      .insert({ ...raekke, ejer: brugerId })
      .select('id').single();
    if (e2) throw new Error(fejlTekst(e2));
    return ny.id;
  },

  async _saetEbogPaaBog(fraBogId, tilBogId, tilEjer) {
    const { data: kilde, error } = await sb.from('eboeger')
      .select('bog_id, sti, format, filnavn, stoerrelse, ejer')
      .eq('bog_id', fraBogId).maybeSingle();
    if (error) throw new Error(fejlTekst(error));
    if (!kilde) throw new Error('Den bog på din reol har ingen e-bog.');
    if (kilde.ejer !== profil.id) throw new Error('Du kan kun dele e-bøger fra din egen reol.');

    const { data: gammel } = await sb.from('eboeger')
      .select('sti').eq('bog_id', tilBogId).maybeSingle();
    const raekke = {
      bog_id: tilBogId, ejer: tilEjer, sti: kilde.sti, format: kilde.format,
      filnavn: kilde.filnavn, stoerrelse: kilde.stoerrelse, position: null, procent: null, opdateret: nu(),
    };
    // Upsert undgår “duplicate key” når bogen allerede har en e-bog-række
    let e2 = (await sb.from('eboeger').upsert(raekke, { onConflict: 'bog_id' })).error;
    if (e2 && /duplicate|unique|23505/i.test(String(e2.message || '') + String(e2.code || ''))) {
      e2 = (await sb.from('eboeger').update({
        ejer: tilEjer, sti: kilde.sti, format: kilde.format, filnavn: kilde.filnavn, stoerrelse: kilde.stoerrelse,
        position: null, procent: null, opdateret: nu(),
      }).eq('bog_id', tilBogId)).error;
    }
    if (e2) throw new Error(fejlTekst(e2));
    if (gammel?.sti && gammel.sti !== kilde.sti) await this._fjernEbogFilHvisLedig(gammel.sti);
  },

  async danskOpslag(isbn) {
    if (demo) return null;
    const { data, error } = await sb.functions.invoke('bogopslag', { body: { isbn } });
    return error ? null : (data?.data || null);
  },

  // ---------- delt ønskeliste ----------
  async deling() {
    if (demo) return null;
    const { data } = await sb.from('deling').select('token').maybeSingle();
    return data?.token || null;
  },
  async lavDeling() {
    if (demo) throw new Error('Deling virker ikke i demoen.');
    await sb.from('deling').delete().eq('ejer', profil.id);
    const { data, error } = await sb.from('deling').insert({ ejer: profil.id }).select('token').single();
    if (error) throw new Error(fejlTekst(error));
    return data.token;
  },
  async stopDeling() {
    if (demo) return;
    const { error } = await sb.from('deling').delete().eq('ejer', profil.id);
    if (error) throw new Error(fejlTekst(error));
  },
  async delt(token) {
    if (demo) throw new Error('Deling virker ikke i demoen.');
    const { data, error } = await sb.rpc('delt_oenskeliste', { t: token });
    if (error) throw new Error(fejlTekst(error));
    return data;
  },

  // ---------- brugerstyring (admin) ----------
  async brugere() {
    if (demo) return { profiler: [{ id: 'demo', navn: 'Demo', rolle: 'admin' }], invitationer: [] };
    const [p, i] = await Promise.all([
      sb.from('profiles').select('id, navn, rolle, email, oprettet').order('oprettet'),
      sb.from('invitationer').select('email, navn, rolle, oprettet, brugt').order('oprettet'),
    ]);
    if (p.error) throw new Error(fejlTekst(p.error));
    return { profiler: p.data, invitationer: i.data || [] };
  },
  async funktion(body) {
    if (demo) throw new Error('Brugerstyring virker ikke i demoen.');
    const { data, error } = await sb.functions.invoke('brugere', { body });
    if (error) {
      let m = error.message;
      try { m = (await error.context.json()).fejl || m; } catch { /* brug standard */ }
      throw new Error(fejlTekst({ message: m }));
    }
    if (!data?.ok) throw new Error(data?.fejl || 'Det lykkedes ikke.');
    return data;
  },
  // Tal pr. bruger til admin-rapporterne (ingen bogtitler)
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
    const { data, error } = await sb.rpc('admin_oversigt');
    if (error) throw new Error(fejlTekst(error));
    return data;
  },
  inviter(inv, igen = false) { return this.funktion({ inviter: inv, igen }); },
  fjern(bruger) { return this.funktion({ slet: bruger }); },
  async saetNavn(id, navn) {
    if (demo) throw new Error('Brugerstyring virker ikke i demoen.');
    const { error } = await sb.from('profiles').update({ navn: navn.trim().slice(0, 100) }).eq('id', id);
    if (error) throw new Error(fejlTekst(error));
  },
  async saetAi(id, til) {
    if (demo) throw new Error('Brugerstyring virker ikke i demoen.');
    const { error } = await sb.rpc('admin_saet_ai', { p_id: id, p_ai: !!til });
    if (error) throw new Error(fejlTekst(error));
  },
  async saetRolle(id, rolle) {
    if (demo) throw new Error('Brugerstyring virker ikke i demoen.');
    const { error } = await sb.rpc('admin_saet_rolle', { p_id: id, p_rolle: rolle === 'admin' ? 'admin' : 'bruger' });
    if (error) throw new Error(fejlTekst(error));
  },
};
