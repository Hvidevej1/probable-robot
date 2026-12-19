// Datalaget. Med Supabase-nøgler i config.js bruges den fælles database med live-opdatering.
// Uden nøgler kører DEMO: alt gemmes i browseren, og faner i samme browser opdaterer hinanden,
// så man kan have "Marken" og "Kontoret" åbne side om side og se det virke.
import { parseBesked, geokod, findMatch, flet, præcistMatch, række, skalIgnoreres } from './supabase/functions/pushover/parse.js';

const cfg = window.FOTOVAGT_CONFIG || {};
const cloud = !!(cfg.supabaseUrl && cfg.supabaseAnonKey) && !/[?&]demo\b/.test(location.search);
const lyttere = new Set();
// Kort navn på denne enhed til push-listen, fx "Chrome på Windows" eller "Safari på iPhone"
export function enhedNavn(ua = navigator.userAgent) {
  const b = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /SamsungBrowser/.test(ua) ? 'Samsung Internet'
    : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${b} på ${os}` : b;
}
const state = { haendelser: [], profiler: [], log: [], sos: [], tilbud: [], kommentarer: [], omraader: [], fotos: {}, indst: {}, helikoptere: [], heliBaser: [], varsler: [], mig: null };
const fejlTekst = e => (e && (e.message || e.error_description)) || String(e);
const ændret = () => lyttere.forEach(f => f(state));
const kodeFejl = m => /different from the old/i.test(m) ? 'Den nye adgangskode skal være forskellig fra den gamle.'
  : /at least|too short|characters/i.test(m) ? 'Adgangskoden er for kort.'
  : /weak|pwned|leaked/i.test(m) ? 'Adgangskoden er for nem at gætte. Vælg en anden.'
  : /reauthenticat|recent/i.test(m) ? 'Log ud og ind igen, og prøv så at skifte adgangskoden.' : m;

// ------------------------------------------------------------------------------------
// Supabase
// ------------------------------------------------------------------------------------
function supabaseBackend() {
  // Kommer man ind via invitationsmailen (eller et login-link), skal man vælge sin adgangskode
  const førsteLogin = /type=(invite|magiclink|signup)/.test(location.hash);
  const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
    auth: { persistSession: true, autoRefreshToken: true },
  });
  let kanal = null;
  // Kommer man ind via "Glemt adgangskode"-mailen, vælges en ny adgangskode her
  sb.auth.onAuthStateChange(async event => {
    if (event !== 'PASSWORD_RECOVERY') return;
    const pw = prompt('Vælg en ny adgangskode (mindst 8 tegn):');
    if (pw) { const { error } = await sb.auth.updateUser({ password: pw }); alert(error ? error.message : 'Adgangskoden er skiftet.'); }
  });
  const rpc = async (fn, args) => { const { error } = await sb.rpc(fn, args); if (error) throw new Error(error.message); };
  const upsertListe = (liste, række, nøgle = 'id') => {
    const i = liste.findIndex(x => x[nøgle] === række[nøgle]);
    if (i >= 0) liste[i] = { ...liste[i], ...række }; else liste.unshift(række);
  };

  async function hentAlt() {
    const døgn = new Date(Date.now() - 24 * 3600e3).toISOString();
    const toDøgn = new Date(Date.now() - 48 * 3600e3).toISOString();
    const [h, p, l, s, t, ind, k] = await Promise.all([
      sb.from('haendelser').select('*').or(`status.in.(ny,taget,ankommet),oprettet.gt.${døgn}`).order('oprettet', { ascending: false }).limit(300),
      sb.from('profiles').select('*').order('navn'),
      sb.from('logbog').select('*').order('tid', { ascending: false }).limit(150),
      sb.from('sos').select('*').or(`aktiv.eq.true,start.gt.${døgn}`).order('start', { ascending: false }).limit(50),
      sb.from('tilbud').select('*').gt('sendt', døgn).order('sendt', { ascending: false }).limit(200),
      sb.from('indstillinger').select('*').eq('id', 1).maybeSingle(),
      sb.from('kommentarer').select('*').gt('oprettet', toDøgn).order('oprettet').limit(1000),
    ]);
    for (const r of [h, p, l, s]) if (r.error) throw new Error(r.error.message);
    state.haendelser = h.data; state.profiler = p.data; state.log = l.data; state.sos = s.data;
    state.tilbud = t.data || []; state.indst = ind.data || {}; state.kommentarer = k.data || [];
    state.mig = state.profiler.find(x => x.id === state.mig?.id) || state.mig;
    await hentOmraader(false);
    await hentFotos(false);
    await hentHelikoptere(false);
    await hentVarsler(false);
    ændret();
  }
  // DMI-farevarsler (vejr2.sql) – hentes igen hvert 15. minut
  async function hentVarsler(vis = true) {
    const { data, error } = await sb.from('vejrvarsler').select('*');
    state.varsler = error ? [] : data;
    if (vis) ændret();
  }
  setInterval(() => { if (state.mig && !document.hidden) hentVarsler().catch(() => {}); }, 15 * 60e3);
  // Lægehelikoptere (helikopter.sql) – findes tabellen ikke, er listen bare tom
  async function hentHelikoptere(vis = true) {
    const { data, error } = await sb.from('helikoptere').select('*');
    state.helikoptere = error ? [] : data;
    if (vis) ændret();
  }
  // Profilbilleder (profilfoto.sql) – findes tabellen ikke endnu, er der bare ingen billeder
  async function hentFotos(vis = true) {
    const { data, error } = await sb.from('profilfoto').select('id,foto');
    state.fotos = error ? {} : Object.fromEntries(data.map(x => [x.id, x.foto]));
    if (vis) ændret();
  }
  // Områder findes først, når omraader.sql er kørt – uden den er listen bare tom
  async function hentOmraader(vis = true) {
    const { data, error } = await sb.from('omraader').select('*').order('navn');
    state.omraader = error ? [] : data;
    if (vis) ændret();
  }

  function abonnér() {
    kanal?.unsubscribe();
    const denne = kanal = sb.channel('fotovagt')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'haendelser' }, e => {
        if (e.eventType === 'DELETE') state.haendelser = state.haendelser.filter(x => x.id !== e.old.id);
        else { const ny = e.eventType === 'INSERT' && !state.haendelser.some(x => x.id === e.new.id); upsertListe(state.haendelser, e.new); if (ny) state.nyHaendelse = e.new; }
        state.haendelser.sort((a, b) => b.oprettet.localeCompare(a.oprettet));
        ændret(); state.nyHaendelse = null;
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, e => {
        if (e.eventType === 'DELETE') state.profiler = state.profiler.filter(x => x.id !== e.old.id);
        else upsertListe(state.profiler, e.new);
        if (state.mig && e.new?.id === state.mig.id) state.mig = { ...state.mig, ...e.new };
        ændret();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sos' }, e => {
        if (e.eventType === 'DELETE') state.sos = state.sos.filter(x => x.id !== e.old.id);
        else { const ny = !state.sos.some(x => x.id === e.new.id); upsertListe(state.sos, e.new); if (ny) state.nySos = e.new; }
        ændret(); state.nySos = null;
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tilbud' }, e => {
        if (e.eventType === 'DELETE') state.tilbud = state.tilbud.filter(x => x.id !== e.old.id);
        else { const ny = !state.tilbud.some(x => x.id === e.new.id); upsertListe(state.tilbud, e.new); if (ny && e.new.fotograf === state.mig?.id) state.nytTilbud = e.new; }
        ændret(); state.nytTilbud = null;
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'omraader' }, () => hentOmraader())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'nyhedsartikler' }, e => {
        if (!state.nyheder) return;   // kun når dashboardet har været åbnet
        if (e.eventType === 'DELETE') state.nyheder = state.nyheder.filter(x => x.id !== e.old.id);
        else { const i = state.nyheder.findIndex(x => x.id === e.new.id); if (i >= 0) state.nyheder[i] = { ...state.nyheder[i], ...e.new }; else state.nyheder.unshift(e.new); }
        ændret();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'helikoptere' }, e => {
        if (e.eventType === 'DELETE') state.helikoptere = state.helikoptere.filter(x => x.hex !== e.old.hex);
        else { const i = state.helikoptere.findIndex(x => x.hex === e.new.hex); if (i >= 0) state.helikoptere[i] = e.new; else state.helikoptere.push(e.new); }
        ændret();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'profilfoto' }, e => {
        if (e.eventType === 'DELETE') delete state.fotos[e.old.id]; else state.fotos[e.new.id] = e.new.foto;
        ændret();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'indstillinger' }, e => {
        if (e.new) state.indst = { ...state.indst, ...e.new }; ændret();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'kommentarer' }, e => {
        if (e.eventType === 'DELETE') state.kommentarer = state.kommentarer.filter(x => x.id !== e.old.id);
        else {
          const i = state.kommentarer.findIndex(x => x.id === e.new.id);
          if (i >= 0) state.kommentarer[i] = { ...state.kommentarer[i], ...e.new };
          else { state.kommentarer.push(e.new); if (e.new.bruger !== state.mig?.id) state.nyKommentar = e.new; }
        }
        ændret(); state.nyKommentar = null;
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'logbog' }, e => {
        state.log.unshift(e.new); state.log.length = Math.min(state.log.length, 150); ændret();
      })
      .subscribe(s => {
        if (denne !== kanal) return;   // svar fra en gammel kanal (efter genabonnement) ignoreres
        // Tabt forbindelse (tunnel, elevator): vis det, og hent det man gik glip af, når den er tilbage
        const før = state.forbindelse;
        if (s === 'SUBSCRIBED') { state.forbindelse = 'ok'; hentAlt().catch(() => {}); }
        else if (s === 'CHANNEL_ERROR' || s === 'TIMED_OUT' || s === 'CLOSED') state.forbindelse = 'tabt';
        if (før !== state.forbindelse) ændret();
      });
  }
  // Nettet er tilbage, eller appen kommer frem igen efter at have været tabt: abonnér forfra
  window.addEventListener('online', () => { if (kanal && state.mig) abonnér(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && kanal && state.mig && state.forbindelse === 'tabt') abonnér(); });

  async function startSession(user) {
    const { data, error } = await sb.from('profiles').select('*').eq('id', user.id).single();
    if (error || !data) throw new Error('Din bruger har ingen profil. Kontakt kontoret.');
    state.mig = data;
    await hentAlt();
    abonnér();
    return data;
  }

  return {
    async init() {
      const { data } = await sb.auth.getSession();
      return data.session ? startSession(data.session.user) : null;
    },
    async login(email, password) {
      const { data, error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw new Error(error.message === 'Invalid login credentials' ? 'Forkert e-mail eller adgangskode.' : error.message);
      return startSession(data.user);
    },
    // Ny bruger med invitation: databasen afviser e-mails, der ikke er inviteret
    async opretBruger(email, password) {
      const { data, error } = await sb.auth.signUp({ email, password, options: { emailRedirectTo: location.href.split('#')[0].split('?')[0] } });
      if (error) {
        if (/database error|not invited|ikke inviteret/i.test(error.message)) throw new Error('Din e-mail er ikke inviteret til Fotovagt. Kontakt kontoret.');
        throw new Error(kodeFejl(error.message));
      }
      if (data.session) return { profil: await startSession(data.user) };
      return { bekræft: true };
    },
    // Invitationer (kun kontoret)
    async hentInvitationer() {
      const { data, error } = await sb.from('invitationer').select('*').order('oprettet', { ascending: false });
      if (error) throw new Error(error.message);
      return data;
    },
    // Opretter invitationen og sender en mail med et link til Fotovagt (edge function "brugere").
    // Svarer { mail: true } eller { mail: false, link, fejl } – så kan kontoret sende linket selv.
    async inviter({ email, navn, telefon, rolle, omraade_id }, { igen = false } = {}) {
      const { data, error } = await sb.functions.invoke('brugere', {
        body: { inviter: { email: email.trim().toLowerCase(), navn: navn || null, telefon: telefon || null, rolle: rolle || 'foto', omraade_id: omraade_id || null }, igen },
      });
      if (error) {
        let m = error.message;
        try { m = (await error.context.json()).fejl || m; } catch {}
        throw new Error(m);
      }
      if (!data?.ok) throw new Error(data?.fejl || 'Invitationen kunne ikke sendes.');
      return data;
    },
    get førsteLogin() { return førsteLogin; },
    async gemFoto(id, foto) {
      const { error } = await sb.from('profilfoto').upsert({ id, foto, opdateret: new Date().toISOString() });
      if (error) throw new Error(/row-level|policy/i.test(error.message) ? 'Du kan kun skifte dit eget billede.' : error.message);
      state.fotos[id] = foto; ændret();
    },
    async sletFoto(id) {
      const { error } = await sb.from('profilfoto').delete().eq('id', id);
      if (error) throw new Error(error.message);
      delete state.fotos[id]; ændret();
    },
    // Stedviden: det Fotovagt har lært om adresser, vejnavne og stationer
    async hentStedviden() {
      const ud = [];
      for (let fra = 0; ; fra += 1000) {
        const { data, error } = await sb.from('stedviden').select('noegle,type,navn,by,lat,lon,kilde,antal,opdateret').order('opdateret', { ascending: false }).range(fra, fra + 999);
        if (error) throw new Error(error.message);
        ud.push(...data); if (data.length < 1000) return ud;
      }
    },
    async glemSted(noegle) {
      const { error } = await sb.rpc('glem_sted', { k: noegle });
      if (error) throw new Error(error.message);
    },
    // Brand-, politi- og ambulancestationer fra OpenStreetMap (tabellen stationer)
    async hentStationer() {
      const ud = [];
      for (let fra = 0; ; fra += 1000) {
        const { data, error } = await sb.from('stationer').select('t,n,a,op,lat,lon').range(fra, fra + 999);
        if (error) throw new Error(error.message);
        ud.push(...data); if (data.length < 1000) return ud;
      }
    },
    // HEMS-baser (akutlægehelikopter) med adresse og hjem-Doc
    async hentHeliBaser() {
      const { data, error } = await sb.from('heli_baser')
        .select('id,navn,lat,lon,radius_km,kilde,adresse,hjem_doc,aktiv')
        .order('navn');
      if (error) throw new Error(error.message);
      return (data || []).filter(b => b.aktiv !== false);
    },
    // Sammenlægning (sammenlaeg.sql): kontoret lægger to hændelser sammen; Fotovagt lærer af det
    async slaaSammen(behold, fjern) {
      const { data, error } = await sb.rpc('slaa_sammen', { behold, fjern });
      if (error) throw new Error(error.message);
      return data;
    },
    async ikkeSamme(a, b) {
      const { error } = await sb.rpc('ikke_samme_par', { x: a, y: b });
      if (error) throw new Error(error.message);
    },
    // Nyheds-dashboard (nyhedsfeed.sql): 112-nyheder fra DR, TV 2-regionerne og Ritzau
    async hentNyheder() {
      const { data, error } = await sb.from('nyhedsartikler').select('id,kilde,titel,resume,url,udgivet,kategori,haendelse_id,koblet,koblet_point')
        .gt('udgivet', new Date(Date.now() - 3 * 864e5).toISOString())
        .not('koblet', 'eq', 'afvist')
        .order('udgivet', { ascending: false }).limit(400);
      if (error) throw new Error(error.message);
      state.nyheder = data || []; ændret();
      return state.nyheder;
    },
    async koblNyhed(artikel, haendelse) {
      const { error } = await sb.rpc('nyhed_kobl', { artikel, haendelse });
      if (error) throw new Error(error.message);
      const a = (state.nyheder || []).find(x => x.id === artikel);
      if (a) { a.haendelse_id = haendelse; a.koblet = haendelse ? 'manuel' : null; }
      ændret();
    },
    // Opret hændelse direkte fra en nyhedsartikel (kontoret)
    async egenNyhed(artikel) {
      const { data, error } = await sb.rpc('nyhed_egen_haendelse', { artikel });
      if (error) throw new Error(error.message);
      const a = (state.nyheder || []).find(x => x.id === artikel);
      if (a) { a.haendelse_id = data; a.koblet = 'egen'; }
      ændret();
      return data;
    },
    async afvisNyhed(artikel) {
      const { error } = await sb.rpc('nyhed_afvis', { artikel });
      if (error) throw new Error(error.message);
      const a = (state.nyheder || []).find(x => x.id === artikel);
      if (a) { a.haendelse_id = null; a.koblet = 'afvist'; }
      ændret();
    },
    async nyhedTilDoegn(artikel) {
      const { data, error } = await sb.rpc('nyhed_til_doegn', { artikel });
      if (error) throw new Error(error.message);
      const a = (state.nyheder || []).find(x => x.id === artikel);
      if (a) { a.haendelse_id = data; a.koblet = 'doegn'; }
      ændret();
      return data;
    },
    async sammenForslag() {
      const { data, error } = await sb.rpc('sammen_forslag');
      if (error) throw new Error(error.message);
      return data || [];
    },
    async hentSammenlaegViden() {
      const [l, n] = await Promise.all([
        sb.rpc('laerte_par'),
        sb.from('ikke_samme').select('a,b').gt('tid', new Date(Date.now() - 3 * 864e5).toISOString()),
      ]);
      return { laert: l.error ? [] : l.data, ikke: n.error ? [] : n.data };
    },
    // Assistenten (databasefunktionen ai_indsigt i ai-indsigt.sql)
    async indsigt(id) {
      const { data, error } = await sb.rpc('ai_indsigt', { h: id });
      if (error) throw new Error(error.message);
      return data;
    },
    // Geografiske områder
    async gemOmraade({ id, navn, farve }) {
      const r = id ? await sb.from('omraader').update({ navn, farve }).eq('id', id) : await sb.from('omraader').insert({ navn, farve });
      if (r.error) throw new Error(/duplicate|unique/i.test(r.error.message) ? 'Der findes allerede et område med det navn.' : r.error.message);
      await hentOmraader();
    },
    // Fotografen skifter selv område (region)
    async skiftOmraade(id) {
      const { error } = await sb.rpc('skift_omraade', { o: id || null });
      if (error) throw new Error(error.message);
      if (state.mig) state.mig.omraade_id = id || null;
    },
    async sletOmraade(id) {
      const { error } = await sb.from('omraader').delete().eq('id', id);
      if (error) throw new Error(error.message);
      await hentOmraader();
    },
    async hentIgnorerede() {
      const { data, error } = await sb.from('ignorerede').select('*').gt('tid', new Date(Date.now() - 24 * 3600e3).toISOString()).order('tid', { ascending: false }).limit(100);
      if (error) throw new Error(error.message);
      return data;
    },
    async sletInvitation(email) {
      const { error } = await sb.from('invitationer').delete().eq('email', email);
      if (error) throw new Error(error.message);
    },
    async glemt(email) {
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.href.split('#')[0] });
      if (error) throw new Error(error.message);
    },
    async logout() {
      // Denne enheds push fjernes først – ellers bliver computeren/telefonen ved med at få beskeder efter log ud
      try {
        const reg = await navigator.serviceWorker?.getRegistration();
        const sub = await reg?.pushManager?.getSubscription();
        if (sub) { await rpc('slet_push', { ep: sub.endpoint }).catch(() => {}); await sub.unsubscribe().catch(() => {}); }
      } catch { /* ingen push på denne enhed */ }
      kanal?.unsubscribe(); await sb.auth.signOut();
    },
    hentAlt,
    tag: h => rpc('tag_haendelse', { h }),
    meldStatus: s => rpc('meld_status', { s }),
    afslut: note => rpc('afslut_haendelse', { note_tekst: note || null }),
    slip: () => rpc('slip_haendelse'),
    meldPosition: (la, lo) => rpc('meld_position', { la, lo }),
    retProfil: (navn, telefon) => rpc('ret_profil', { nyt_navn: navn, ny_telefon: telefon }),
    saetHeliPush: ja => rpc('saet_heli_push', { ja: !!ja }),
    tildel: (h, foto) => rpc('tildel_haendelse', { h, foto }),
    luk: (h, status) => rpc('luk_haendelse', { h, ny_status: status }),
    eskaler: (h, ja) => rpc('eskaler', { h, ja: !!ja }),   // kontoret: opgradér til stor hændelse eller afvis
    saetStatus: (foto, s) => rpc('saet_status', { foto, s }),
    // Kommentarer på hændelser (interne eller til døgnrapporten)
    kommenter: (h, tekst, offentlig) => rpc('kommenter', { h, tekst, offentlig: !!offentlig }),
    retKommentar: (k, offentlig) => rpc('ret_kommentar', { k, offentlig: !!offentlig }),
    sletKommentar: k => rpc('slet_kommentar', { k }),
    // Helikopternes historik: landinger/letninger og flyvespor (fanen 🚁 Helikoptere på kontoret)
    async hentHeliHistorik(dage = 7) {
      const fra = new Date(Date.now() - dage * 864e5).toISOString(), sporFra = new Date(Date.now() - Math.min(dage, 2) * 864e5).toISOString();
      const [b, sp] = await Promise.all([
        sb.from('heli_begivenheder').select('id, hex, kaldesignal, reg, type, tid, lat, lon, anslaaet, sted, kilde, haendelse_id, sted_type, hospital, fra_begivenhed, mod_retning, mod_base, sidst_kt, sidst_ft').gt('tid', fra).order('tid', { ascending: false }).limit(500),
        sb.from('heli_spor').select('hex, kaldesignal, tid, lat, lon, hoejde_ft').gt('tid', sporFra).order('tid').limit(5000),
      ]);
      if (b.error) throw new Error(b.error.message);
      return { begivenheder: b.data || [], spor: sp.data || [] };
    },
    // Kort spor for helikoptere i luften (kortet): seneste N minutter for de givne hex-koder
    async hentHeliSpor(hexes, minutter = 30) {
      if (!hexes?.length) return [];
      const fra = new Date(Date.now() - minutter * 60e3).toISOString();
      const { data, error } = await sb.from('heli_spor').select('hex, tid, lat, lon').in('hex', hexes).gt('tid', fra).order('tid').limit(1000);
      if (error) throw new Error(error.message);
      return data || [];
    },
    // Revisionsspor: alt i logbogen for én hændelse (hvem har gjort hvad)
    async hentLog(h) {
      const { data, error } = await sb.from('logbog').select('tid, bruger, handling').eq('haendelse_id', h).order('tid').limit(1000);
      if (error) throw new Error(error.message);
      return data || [];
    },
    // Fotografrapport: alle hændelser i perioden, som en fotograf har taget/fået, + deres kommentarer
    async fotografRapport(fra, til) {
      const { data: hs, error } = await sb.from('haendelser')
        .select('id, oprettet, titel, kategori, adresse, status, taget_af, taget_tid, ankommet_tid, afsluttet_tid, note, auto_lukket')
        .gte('oprettet', fra).lt('oprettet', til).not('taget_af', 'is', null).order('oprettet').limit(5000);
      if (error) throw new Error(error.message);
      const kommentarer = [];
      for (let i = 0; i < hs.length; i += 150) {
        const { data: k, error: e } = await sb.from('kommentarer').select('haendelse_id, bruger, tekst, oprettet')
          .in('haendelse_id', hs.slice(i, i + 150).map(h => h.id)).order('oprettet');
        if (e) throw new Error(e.message);
        kommentarer.push(...k);
      }
      return { haendelser: hs, kommentarer };
    },
    async skiftKode(ny) {
      const { error } = await sb.auth.updateUser({ password: ny });
      if (error) throw new Error(kodeFejl(error.message));
    },
    async ret(id, felter) {
      const { error } = await sb.from('haendelser').update(felter).eq('id', id);
      if (error) throw new Error(error.message);
    },
    async retFotograf(id, felter) {
      const { error } = await sb.from('profiles').update(felter).eq('id', id);
      if (error) throw new Error(error.message);
    },
    async opret(felter) {
      const { error } = await sb.from('haendelser').insert({ kilde: 'manuel', ...felter });
      if (error) throw new Error(error.message);
    },
    // SOS
    async sosStart(la, lo, noej) {
      const { data, error } = await sb.rpc('sos_start', { la, lo, noej });
      if (error) throw new Error(error.message);
      return data;
    },
    sosStop: () => rpc('sos_stop'),
    sosKvitter: id => rpc('sos_kvitter', { s: id }),
    sosPåVej: id => rpc('sos_paa_vej', { s: id }),
    // Tilbud om opgaver
    svarTilbud: (id, ja) => rpc('svar_tilbud', { t: id, ja }),
    sætAutoTilbud: til => rpc('saet_auto_tilbud', { til }),
    sosAfslut: id => rpc('sos_afslut', { s: id }),
    // Push-beskeder til den låste telefon
    async pushNøgle() {
      const { data, error } = await sb.rpc('push_noegle');
      if (error) throw new Error(error.message);
      return data;
    },
    gemPush: s => rpc('gem_push', { ep: s.endpoint, nøgle: s.keys.p256dh, hemmelig: s.keys.auth, enhed: enhedNavn() }),
    // Enheder med push for den, der er logget ind (id = sha256 af adressen)
    async minePush() { const { data, error } = await sb.rpc('mine_push'); if (error) throw new Error(error.message); return data || []; },
    fjernPush: id => rpc('fjern_push', { id }),
    sletPush: endpoint => rpc('slet_push', { ep: endpoint }),
    async testPush() {
      const { data, error } = await sb.functions.invoke('push', { body: { test: true } });
      if (error) throw new Error(fejlTekst(error));
      return data;
    },
    async pushover(body) {
      const { data, error } = await sb.functions.invoke('pushover', { body });
      if (error) throw new Error(fejlTekst(error));
      return data;
    },
  };
}

// ------------------------------------------------------------------------------------
// Demo i browseren
// ------------------------------------------------------------------------------------
function demoBackend() {
  const NØGLE = 'fotovagt-demo-v2';
  const bc = 'BroadcastChannel' in window ? new BroadcastChannel('fotovagt-demo') : null;
  const nu = () => new Date().toISOString();
  const minSiden = m => new Date(Date.now() - m * 60e3).toISOString();
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2));

  function frø() {
    const p = (id, navn, status, lat, lon, extra = {}) => ({
      id, navn, telefon: '', rolle: 'foto', status, status_tid: minSiden(Math.random() * 60 | 0),
      haendelse_id: null, lat, lon, pos_tid: minSiden(2), sidst_set: minSiden(1), ...extra,
    });
    const profiler = [
      p('f1', 'Mads', 'ledig', 56.162, 10.203, { telefon: '20 00 00 01' }),
      p('f7', 'Anna', 'ledig', 56.13, 10.15, { telefon: '20 00 00 07' }),
      p('f2', 'Sofie', 'optaget', 55.69, 12.56, { haendelse_id: 'h2', telefon: '20 00 00 02' }),
      p('f3', 'Jonas', 'pause', 55.396, 10.388),
      p('f4', 'Ida', 'ledig', 57.048, 9.919),
      p('f5', 'Peter', 'ankommet', 55.47, 8.45, { haendelse_id: 'h4' }),
      p('f6', 'Line', 'offline', 55.71, 9.53, { sidst_set: minSiden(300) }),
      { id: 'k1', navn: 'Kontoret', rolle: 'kontor', status: 'offline', telefon: '' },
    ];
    const h = (id, min, titel, tekst, adresse, kategori, lat, lon, extra = {}) => ({
      id, oprettet: minSiden(min), kilde: 'pushover', titel, tekst, adresse, kategori, prioritet: 0,
      lat, lon, status: 'ny', taget_af: null, taget_tid: null, ankommet_tid: null, afsluttet_tid: null, note: null, ...extra,
    });
    const haendelser = [
      h('h0', 12, 'Skorst.brand-Hårdt tag', '🔥 Skorst.brand-Hårdt tag\nBeredskab: Midtjysk Brand & Redning\nStation: Stoholm\n\nStyrker sendt: \n\nISL - Viborg - 1 ISL\nStige - Viborg - 2 brandmænd\nAutosprøjte - Stoholm - 4 brandmænd\nTankvogn Stoholm - 2 brandmænd', 'Lånumvej, Lånum, 7850 Stoholm Jyll', 'Brand', 56.4492, 9.1102,
        { app: '112Meldinger', omraade: 'Lånum, 7850 Stoholm Jyll', antal_enheder: 4, vejr: { tekst: 'Overskyet', symbol: 'cloudy', temp: 0.4, vind: 8.2, stoed: 14.4, retning: 132, fugt: 80, kilder: ['met.no', 'DMI'], udsigt: { stoed_max_6t: 12.5, temp_min_6t: 0.2, nedboer_6t: 0, kilde: 'DMI HARMONIE' } } }),
      h('h1', 3, 'Brand i etageejendom', 'Melding om brand i lejlighed på 3. sal. Flere vogne kørt.', 'Frederiks Allé 40, 8000 Aarhus C', 'Brand', 56.1497, 10.2039),
      h('h2', 18, 'Større politiaktion', 'Politiet har afspærret området. Bevæbnet indsats.', 'Nørrebrogade 45, 2200 København N', 'Politi', 55.6905, 12.5527, { status: 'taget', taget_af: 'f2', taget_tid: minSiden(15) }),
      h('h3', 7, 'Færdselsuheld E45', 'Trafikuheld E45 ved Vejle, to biler involveret. Kø nordgående.', 'E45 ved Vejle', 'Trafik', 55.7255, 9.5007),
      h('h4', 40, 'Skybrud – oversvømmede veje', 'Beredskabet pumper vand i flere kældre.', 'Torvegade 1, 6700 Esbjerg', 'Vejr', 55.4677, 8.4519, { status: 'ankommet', taget_af: 'f5', taget_tid: minSiden(35), ankommet_tid: minSiden(10) }),
      h('h9s', 5, 'Varmeafbrydelse - Ledningsbrud', 'Varmeafbrydelse pga. ledningsbrud. Forventet udbedret kl. 16.', '5330 Munkebo', 'Forsyning', 55.455, 10.556, { app: '112Meldinger', cirka: true }),
      h('h5', 1, 'Person i vandet', 'Redningsaktion ved havnen. Helikopter tilkaldt.', 'Havnegade, 5000 Odense C', 'Redning', 55.4085, 10.3866),
      h('h6', 200, 'Containerbrand', 'Brand i container ved skole. Slukket.', '9000 Aalborg', 'Brand', 57.0488, 9.9217, { status: 'afsluttet', taget_af: 'f4', afsluttet_tid: minSiden(150), note: '12 billeder sendt' }),
    ];
    const log = [
      { id: 3, tid: minSiden(10), bruger: 'f5', haendelse_id: 'h4', handling: 'meldte ankommet' },
      { id: 2, tid: minSiden(15), bruger: 'f2', haendelse_id: 'h2', handling: 'tog hændelsen' },
      { id: 1, tid: minSiden(18), bruger: null, haendelse_id: 'h2', handling: 'ny hændelse fra pushover' },
    ];
    return { haendelser, profiler, log, sos: [], tilbud: [], indst: { ...DEMO_INDST }, pushover: { forbundet: false, kun_apps: null, ignorer: ['(Bus)'] } };
  }

  // ?demo&hurtig giver korte tider, så tilbud kan afprøves uden at vente
  const DEMO_INDST = /[?&]hurtig\b/.test(location.search)
    ? { auto_tilbud: true, tilbud_sek: 6, blink_sek: 12, max_km: 35, pos_max_min: 30, kategorier_fra: ['Forsyning'] }
    : { auto_tilbud: true, tilbud_sek: 60, blink_sek: 120, max_km: 35, pos_max_min: 30, kategorier_fra: ['Forsyning'] };
  const DEMO_OMR = () => [['o1', 'Nordjylland', '#0ea5e9'], ['o2', 'Midtjylland', '#16a34a'], ['o3', 'Syddanmark', '#f59e0b'], ['o4', 'Sjælland', '#8b5cf6'], ['o5', 'Hovedstaden', '#e11d48']]
    .map(([id, navn, farve]) => ({ id, navn, farve }));
  let db, kSpejlet = false;
  const læs = () => { try { db = JSON.parse(localStorage.getItem(NØGLE)) || frø(); } catch { db = frø(); } };
  const gem = () => {
    try { localStorage.setItem(NØGLE, JSON.stringify(db)); } catch { /* privat vindue */ }
    bc?.postMessage('ændret'); spejl();
  };
  const spejl = (nyH = null) => {
    state.haendelser = [...db.haendelser].sort((a, b) => b.oprettet.localeCompare(a.oprettet));
    state.profiler = [...db.profiler].sort((a, b) => a.navn.localeCompare(b.navn));
    state.log = db.log.slice(0, 150);
    db.kommentarer ||= [];
    const førK = new Set(state.kommentarer.map(x => x.id));
    state.kommentarer = [...db.kommentarer];
    state.nyKommentar = kSpejlet ? state.kommentarer.find(x => !førK.has(x.id) && x.bruger !== state.mig?.id) || null : null;
    kSpejlet = !!state.mig;
    db.tilbud ||= []; db.indst = { ...DEMO_INDST, ...(db.indst || {}) };
    const førTilbud = new Set(state.tilbud.map(x => x.id));
    state.tilbud = [...db.tilbud]; state.indst = db.indst;
    if (!db.omraader || db.omraader.some(o => o.navn === 'Østjylland')) db.omraader = DEMO_OMR();
    state.omraader = [...db.omraader].sort((a, b) => a.navn.localeCompare(b.navn));
    state.fotos = { ...(db.fotos || {}) };
    state.nytTilbud = state.tilbud.find(x => !førTilbud.has(x.id) && x.fotograf === state.mig?.id && !x.svar) || null;
    db.sos ||= [];
    const førSos = new Set(state.sos.map(x => x.id));
    state.sos = [...db.sos].sort((a, b) => b.start.localeCompare(a.start));
    state.nySos = state.sos.find(x => !førSos.has(x.id) && x.aktiv && x.bruger !== state.mig?.id) || null;
    if (state.mig) state.mig = db.profiler.find(p => p.id === state.mig.id) || state.mig;
    state.nyHaendelse = nyH; ændret(); state.nyHaendelse = null; state.nySos = null; state.nytTilbud = null; state.nyKommentar = null;
  };
  const udefra = () => {
    const før = new Set(db.haendelser.map(h => h.id)); læs();
    spejl(db.haendelser.find(h => !før.has(h.id)) || null);
  };
  bc && (bc.onmessage = udefra);
  window.addEventListener('storage', e => { if (e.key === NØGLE) udefra(); });
  læs();

  const mig = () => db.profiler.find(p => p.id === state.mig?.id);

  // Tilbudsmotor i demoen (samme regler som tilbud.sql). Kører kun i kontorets fane.
  const kmD0 = (a, b) => Math.hypot((a.lat - b.lat) * 111.2, (a.lon - b.lon) * 111.2 * Math.cos(a.lat * Math.PI / 180));
  const sidsteOpgave = id => db.haendelser.filter(h => h.taget_af === id && h.taget_tid).map(h => h.taget_tid).sort().pop() || '';
  function demoNæste(h) {
    const ind = db.indst;
    // Som i databasen: aktuel position, ellers udgangspunktet (bopæl/kontor)
    const frisk = p => p.lat != null; // demoens positioner opdateres ikke løbende, så alder tælles ikke
    const kmD = (h, p) => kmD0(h, frisk(p) ? p : { lat: p.base_lat, lon: p.base_lon });
    const kand = db.profiler.filter(p => p.rolle === 'foto' && p.status === 'ledig' && (frisk(p) || p.base_lat != null) && !p.haendelse_id
      && !db.tilbud.some(t => t.haendelse_id === h.id && t.fotograf === p.id) && kmD(h, p) <= ind.max_km)
      .sort((a, b) => Math.floor(kmD(h, a) / 2) - Math.floor(kmD(h, b) / 2) || sidsteOpgave(a.id).localeCompare(sidsteOpgave(b.id)) || kmD(h, a) - kmD(h, b));
    const f = kand[0];
    if (!f) return false;
    db.tilbud.unshift({ id: uid(), haendelse_id: h.id, fotograf: f.id, nr: db.tilbud.filter(t => t.haendelse_id === h.id).length + 1,
      afstand_km: kmD(h, f), sendt: nu(), udloeber: new Date(Date.now() + ind.tilbud_sek * 1000).toISOString(), svar: null });
    log(h.id, `tilbød opgaven til ${f.navn} (${kmD(h, f).toFixed(1)} km)`, null);
    return true;
  }
  function demoTilbudTjek() {
    if (state.mig?.rolle !== 'kontor') return;
    læs(); db.tilbud ||= []; db.indst = { ...DEMO_INDST, ...(db.indst || {}) };
    let ændring = false; const ind = db.indst;
    for (const t of db.tilbud) if (!t.svar && new Date(t.udloeber) < new Date()) { t.svar = 'udloebet'; ændring = true; }
    for (const h of db.haendelser) {
      if (h.status !== 'ny') {
        for (const t of db.tilbud) if (t.haendelse_id === h.id && !t.svar) { t.svar = 'lukket'; ændring = true; }
        if (h.tilbud_status === 'afventer' || h.tilbud_status === 'ingen_svar') { h.tilbud_status = 'taget'; ændring = true; }
        continue;
      }
      // (kun hændelser oprettet efter start – ikke de indbyggede eksempler)
      if (h.tilbudKlar && !h.tilbud_status && h.lat != null && !h.cirka && ind.auto_tilbud && !ind.kategorier_fra.includes(h.kategori) && !/pressemeddelelse/.test(h.url || '')) {
        h.tilbud_status = 'afventer'; h.tilbud_start = nu(); ændring = true;
        if (!demoNæste(h)) h.tilbud_status = 'ingen_svar';
      } else if (h.tilbud_status === 'afventer') {
        if (Date.now() - new Date(h.tilbud_start) >= ind.blink_sek * 1000) {
          for (const t of db.tilbud) if (t.haendelse_id === h.id && !t.svar) t.svar = 'lukket';
          h.tilbud_status = 'ingen_svar'; log(h.id, 'ingen tog tilbuddet – kontoret skal tildele', null); ændring = true;
        } else if (!db.tilbud.some(t => t.haendelse_id === h.id && !t.svar)) { if (demoNæste(h)) ændring = true; }
      }
    }
    if (ændring) gem();
  }
  setInterval(demoTilbudTjek, 1500);
  const H = id => db.haendelser.find(h => h.id === id);
  const P = id => db.profiler.find(p => p.id === id);
  const log = (h, handling, bruger = state.mig?.id) => db.log.unshift({ id: Date.now(), tid: nu(), bruger, haendelse_id: h, handling });
  const kontor = () => { if (mig()?.rolle !== 'kontor') throw new Error('Kun kontoret.'); };
  const kør = fn => async (...a) => { læs(); const r = await fn(...a); gem(); return r; };

  return {
    demo: true,
    profilerTilLogin: () => (læs(), db.profiler),
    async init() {
      const id = sessionStorage.getItem('fotovagt-demo-bruger');
      if (!id || !P(id)) return null;
      state.mig = P(id); spejl(); return state.mig;
    },
    async login(id) {
      sessionStorage.setItem('fotovagt-demo-bruger', id);
      state.mig = P(id); spejl(); return state.mig;
    },
    async logout() { sessionStorage.removeItem('fotovagt-demo-bruger'); state.mig = null; },
    async glemt() {},
    async hentAlt() { læs(); spejl(); },
    nulstil() { localStorage.removeItem(NØGLE); læs(); gem(); },
    async pushNøgle() { return ''; },
    async hentHeliSpor() { return []; },
    // HEMS-baser i demoen: de fem officielle (samme som heli_baser i drift)
    async hentHeliBaser() {
      return [
        { id: 1, navn: 'Base Ringsted', lat: 55.4285, lon: 11.8125, radius_km: 2, adresse: 'Haslevvej 54, 4100 Ringsted', hjem_doc: 'DOC02', aktiv: true },
        { id: 2, navn: 'Base Saltum', lat: 57.3014, lon: 9.7599, radius_km: 2, adresse: 'Ingstrupvej 46c, 9700 Brønderslev', hjem_doc: 'DOC05', aktiv: true },
        { id: 3, navn: 'Base Niebüll (CHXE5)', lat: 54.7943, lon: 8.845, radius_km: 2, adresse: 'Klanxbüller Straße, 25899 Niebüll, Tyskland', hjem_doc: 'CHXE5', aktiv: true },
        { id: 4, navn: 'Base Billund', lat: 55.7403, lon: 9.1518, radius_km: 2, adresse: 'Firhøjevej 20, 7190 Billund', hjem_doc: 'DOC03', aktiv: true },
        { id: 5, navn: 'Base Skive', lat: 56.5573, lon: 8.9758, radius_km: 2, adresse: 'Folmentoftvej, Lundbro, 7800 Skive', hjem_doc: 'DOC04', aktiv: true },
      ];
    },
    svarTilbud: kør((id, ja) => {
      const t = db.tilbud.find(x => x.id === id && x.fotograf === mig().id);
      if (!t) throw new Error('Tilbuddet findes ikke.');
      if (t.svar || new Date(t.udloeber) < new Date()) throw new Error('Tilbuddet er udløbet eller lukket.');
      if (ja) {
        const m = mig(), h = H(t.haendelse_id);
        if (m.haendelse_id) throw new Error('Du har allerede en opgave. Afslut eller slip den først.');
        if (!h || h.status !== 'ny') throw new Error('Hændelsen er allerede taget af en anden.');
        Object.assign(h, { status: 'taget', taget_af: m.id, taget_tid: nu(), tilbud_status: 'taget' });
        Object.assign(m, { haendelse_id: h.id, status: 'optaget', status_tid: nu() });
        for (const x of db.tilbud) if (x.haendelse_id === h.id && !x.svar) x.svar = 'lukket';
        t.svar = 'ja'; log(h.id, 'tog hændelsen');
      } else { t.svar = 'nej'; log(t.haendelse_id, 'sagde nej tak til tilbuddet'); }
      t.svar_tid = nu();
    }),
    sætAutoTilbud: kør(til => { kontor(); db.indst = { ...db.indst, auto_tilbud: til }; log(null, til ? 'slog automatiske tilbud til' : 'slog automatiske tilbud fra'); }),
    sosStart: kør((la, lo, noej) => {
      const m = mig(); db.sos ||= [];
      let s = db.sos.find(x => x.bruger === m.id && x.aktiv);
      if (!s) {
        s = { id: uid(), bruger: m.id, start: nu(), lat: la ?? null, lon: lo ?? null, noejagtighed: noej ?? null, pos_tid: la != null ? nu() : null, aktiv: true, kvitteret_af: null };
        db.sos.unshift(s); log(null, '🆘 trykkede SOS');
      } else if (la != null) Object.assign(s, { lat: la, lon: lo, noejagtighed: noej, pos_tid: nu() });
      if (la != null) Object.assign(m, { lat: la, lon: lo, pos_tid: nu() });
      return s.id;
    }),
    sosStop: kør(() => {
      const s = (db.sos || []).find(x => x.bruger === mig().id && x.aktiv);
      if (s) { Object.assign(s, { aktiv: false, slut_tid: nu(), slut_af: mig().id }); log(null, '✅ stoppede sin SOS (er OK)'); }
    }),
    sosKvitter: kør(id => {
      const s = (db.sos || []).find(x => x.id === id);
      if (s && s.aktiv && !s.kvitteret_af) Object.assign(s, { kvitteret_af: mig().id, kvitteret_tid: nu() });
      log(null, 'så SOS fra ' + (P(s?.bruger)?.navn || ''));
    }),
    sosPåVej: kør(id => {
      const s = (db.sos || []).find(x => x.id === id), m = mig();
      if (!s || !s.aktiv || (s.paa_vej || []).includes(m.id)) return;
      s.paa_vej = [...(s.paa_vej || []), m.id];
      if (!s.kvitteret_af) Object.assign(s, { kvitteret_af: m.id, kvitteret_tid: nu() });
      log(null, 'kører til SOS fra ' + (P(s.bruger)?.navn || ''));
    }),
    sosAfslut: kør(id => {
      kontor(); const s = (db.sos || []).find(x => x.id === id);
      if (s) { Object.assign(s, { aktiv: false, slut_tid: nu(), slut_af: mig().id }); log(null, 'afsluttede SOS fra ' + (P(s.bruger)?.navn || '')); }
    }),
    async gemPush() { throw new Error('Push-beskeder virker først, når Fotovagt er sat op med Supabase.'); },
    async sletPush() {},
    async minePush() { return []; },
    async fjernPush() {},
    async testPush() { throw new Error('Push-beskeder virker først, når Fotovagt er sat op med Supabase.'); },
    tag: kør(id => {
      const m = mig(), h = H(id);
      if (m.haendelse_id && m.haendelse_id !== id) throw new Error('Du har allerede en opgave. Afslut eller slip den først.');
      if (!h || h.status !== 'ny') throw new Error('Hændelsen er allerede taget af en anden.');
      Object.assign(h, { status: 'taget', taget_af: m.id, taget_tid: nu() });
      Object.assign(m, { haendelse_id: id, status: 'optaget', status_tid: nu(), sidst_set: nu() });
      log(id, 'tog hændelsen');
    }),
    meldStatus: kør(s => {
      const m = mig();
      if (s === 'ankommet' && !m.haendelse_id) throw new Error('Du har ingen opgave at være ankommet til.');
      Object.assign(m, { status: s, status_tid: nu(), sidst_set: nu() });
      if (s === 'ankommet') { const h = H(m.haendelse_id); h.status = 'ankommet'; h.ankommet_tid ||= nu(); }
      log(m.haendelse_id, 'meldte ' + s);
    }),
    afslut: kør(note => {
      const m = mig(), h = H(m.haendelse_id);
      if (!h) throw new Error('Du har ingen opgave.');
      Object.assign(h, { status: 'afsluttet', afsluttet_tid: nu(), note: note || h.note });
      Object.assign(m, { haendelse_id: null, status: 'ledig', status_tid: nu() });
      log(h.id, 'afsluttede opgaven' + (note ? ': ' + note : ''));
    }),
    slip: kør(() => {
      const m = mig(), h = H(m.haendelse_id);
      if (!h) throw new Error('Du har ingen opgave.');
      Object.assign(h, { status: 'ny', taget_af: null, taget_tid: null, ankommet_tid: null });
      Object.assign(m, { haendelse_id: null, status: 'ledig', status_tid: nu() });
      log(h.id, 'slap opgaven');
    }),
    meldPosition: kør((la, lo) => {
      const m = mig(); m.sidst_set = nu();
      if (la != null) Object.assign(m, { lat: la, lon: lo, pos_tid: nu() });
    }),
    retProfil: kør((navn, telefon) => { const m = mig(); if (navn) m.navn = navn; m.telefon = telefon || ''; }),
    saetHeliPush: kør(ja => { mig().heli_push = !!ja; }),
    tildel: kør((id, foto) => {
      kontor(); const h = H(id);
      const gammel = h.taget_af && P(h.taget_af);
      if (gammel && gammel.haendelse_id === id) Object.assign(gammel, { haendelse_id: null, status: 'ledig', status_tid: nu() });
      if (!foto) { Object.assign(h, { status: 'ny', taget_af: null, taget_tid: null, ankommet_tid: null }); log(id, 'fjernede fotografen fra opgaven'); return; }
      const f = P(foto);
      if (f.haendelse_id && f.haendelse_id !== id) throw new Error('Fotografen har allerede en opgave.');
      Object.assign(h, { status: 'taget', taget_af: foto, taget_tid: nu(), ankommet_tid: null });
      Object.assign(f, { haendelse_id: id, status: 'optaget', status_tid: nu() });
      log(id, 'gav opgaven til ' + f.navn);
    }),
    luk: kør((id, s) => {
      kontor(); const h = H(id);
      db.profiler.filter(p => p.haendelse_id === id).forEach(p => Object.assign(p, { haendelse_id: null, status: 'ledig', status_tid: nu() }));
      Object.assign(h, { status: s, afsluttet_tid: s === 'ny' ? null : nu() });
      if (s === 'ny') h.taget_af = null;
      log(id, s === 'ny' ? 'genåbnede hændelsen' : 'satte hændelsen til ' + s);
    }),
    kommenter: kør((h, tekst, offentlig) => {
      const t = String(tekst || '').trim(); if (!t) throw new Error('Skriv en kommentar.');
      db.kommentarer ||= [];
      db.kommentarer.push({ id: uid(), haendelse_id: h, bruger: mig().id, tekst: t.slice(0, 2000), offentlig: !!offentlig, oprettet: nu() });
      log(h, `skrev en ${offentlig ? 'offentlig' : 'intern'} kommentar`);
    }),
    retKommentar: kør((id, offentlig) => {
      const k = (db.kommentarer || []).find(x => x.id === id);
      if (!k || (k.bruger !== mig().id && mig().rolle !== 'kontor')) throw new Error('Du kan kun ændre dine egne kommentarer.');
      k.offentlig = !!offentlig;
    }),
    sletKommentar: kør(id => {
      const k = (db.kommentarer || []).find(x => x.id === id);
      if (!k || (k.bruger !== mig().id && mig().rolle !== 'kontor')) throw new Error('Du kan kun slette dine egne kommentarer.');
      db.kommentarer = db.kommentarer.filter(x => x.id !== id);
    }),
    async skiftKode() { throw new Error('I demoen er der ingen adgangskoder.'); },
    async opretBruger() { throw new Error('I demoen logger man ind ved at vælge en bruger.'); },
    async hentIgnorerede() { return []; },
    async hentInvitationer() { læs(); return [...(db.invitationer || [])]; },
    inviter: kør(({ email, navn, telefon, rolle, omraade_id }, { igen = false } = {}) => {
      kontor(); db.invitationer ||= [];
      const e = email.trim().toLowerCase();
      if (!e.includes('@')) throw new Error('Skriv en gyldig e-mail.');
      if (!igen && db.invitationer.some(i => i.email === e)) throw new Error('Den e-mail er allerede inviteret.');
      if (!igen) db.invitationer.unshift({ email: e, navn, telefon, rolle: rolle || 'foto', omraade_id: omraade_id || null, oprettet: nu(), brugt: null });
      return { ok: true, mail: false, link: 'https://vagt.hrc-fotos.dk/#demo-invitation', fejl: 'I demoen sendes der ikke mails.' };
    }),
    førsteLogin: false,
    gemFoto: kør((id, foto) => { if (id !== mig().id) kontor(); db.fotos ||= {}; db.fotos[id] = foto; }),
    sletFoto: kør(id => { if (id !== mig().id) kontor(); if (db.fotos) delete db.fotos[id]; }),
    async hentStedviden() {
      læs(); db.stedviden ||= [
        { noegle: 'vej:uglehøjenhøjby', type: 'vej', navn: 'Uglehøjen', by: 'Højby', lat: 55.335, lon: 10.444, kilde: 'nyhed', antal: 1, opdateret: nu() },
        { noegle: 'station:åsumodense', type: 'station', navn: 'Åsum - Odense', by: null, lat: 55.400, lon: 10.464, kilde: 'osm', antal: 3, opdateret: nu() },
        { noegle: 'adresse:nymunkegade1148000aarhusc', type: 'adresse', navn: 'Ny Munkegade 114, 8000 Aarhus C', by: null, lat: 56.163, lon: 10.205, kilde: 'kontor', antal: 2, opdateret: nu() },
      ];
      return [...db.stedviden];
    },
    glemSted: kør(k => { kontor(); db.stedviden = (db.stedviden || []).filter(x => x.noegle !== k); }),
    slaaSammen: kør((behold, fjern) => {
      kontor();
      const a = H(behold), b = H(fjern);
      if (!a || !b || a === b) throw new Error('Vælg to forskellige hændelser');
      a.tekst = [a.tekst, ...String(b.tekst || b.titel).split('\n').map(l => l.startsWith('— ') ? l : `— ${b.app || 'Lagt sammen'}: ${l}`)].filter(Boolean).join('\n');
      if ((a.lat == null || (a.cirka && !b.cirka)) && b.lat != null) Object.assign(a, { lat: b.lat, lon: b.lon, adresse: b.adresse || a.adresse, cirka: b.cirka });
      a.nyheder = [...(a.nyheder || []), ...(b.nyheder || [])].filter((n, i, l) => l.findIndex(m => m.url === n.url) === i);
      a.prio = Math.min(a.prio || 2, b.prio || 2);
      b.status = 'annulleret'; b.note = `Lagt sammen med "${a.titel}"`;
      (db.sammenlaegninger ||= []).push({ a: a.titel, b: b.titel });
      return { ok: true, beholdt: a.id };
    }),
    ikkeSamme: kør((a, b) => { kontor(); (db.ikkeSamme ||= []).push({ a: a < b ? a : b, b: a < b ? b : a }); }),
    async hentSammenlaegViden() { læs(); return { laert: [], ikke: db.ikkeSamme || [] }; },
    async sammenForslag() { return []; },
    async hentHeliHistorik() {
      const t = m => new Date(Date.now() - m * 60e3).toISOString();
      const spor = [[56.17, 10.19], [56.25, 10.0], [56.36, 9.6], [56.44, 9.25], [56.449, 9.115]].map(([lat, lon], i) => ({ hex: '47c1a3', kaldesignal: 'DOC03', tid: t(40 - i * 5), lat, lon, hoejde_ft: i === 4 ? 0 : 1500 }));
      return { spor, begivenheder: [
        { id: 4, hex: '47c1a3', kaldesignal: 'DOC03', reg: 'LN-OTS', type: 'landet', tid: t(2), lat: 56.4494, lon: 9.3940, anslaaet: false, sted: 'Heibergs Allé, 8800 Viborg', kilde: 'adsb.lol', haendelse_id: null, sted_type: 'hospital', hospital: 'Regionshospital Viborg', fra_begivenhed: 3 },
        { id: 3, hex: '47c1a3', kaldesignal: 'DOC03', reg: 'LN-OTS', type: 'landet', tid: t(20), lat: 56.449, lon: 9.115, anslaaet: false, sted: 'Lånumvej, 7850 Stoholm Jyll', kilde: 'adsb.lol', haendelse_id: 'h0', sted_type: 'felt' },
        { id: 2, hex: '47c1a3', kaldesignal: 'DOC03', reg: 'LN-OTS', type: 'lettet', tid: t(40), lat: 56.17, lon: 10.19, anslaaet: false, sted: 'Aarhus Universitetshospital, Palle Juul-Jensens Boulevard, 8200 Aarhus N', kilde: 'adsb.lol', haendelse_id: null },
        { id: 1, hex: '47c0f1', kaldesignal: 'DOC05', reg: 'LN-OTQ', type: 'landet', tid: t(300), lat: 56.7404, lon: 9.2937, anslaaet: true, sted: 'Dørslundvej', kilde: 'adsb.lol', haendelse_id: null, sted_type: 'felt', mod_retning: 'nord', sidst_kt: 155, sidst_ft: 1000 },
      ] };
    },
    async hentLog(h) { læs(); return (db.log || []).filter(x => x.haendelse_id === h).map(({ tid, bruger, handling }) => ({ tid, bruger, handling })).reverse(); },
    hentNyheder: kør(async () => {
      const t = m => new Date(Date.now() - m * 60e3).toISOString();
      db.nyheder ||= [
        { id: 1, kilde: 'TV SYD', titel: 'Brand i etageejendom i Aarhus – beboere evakueret', resume: 'Beredskabet er kørt til Frederiks Allé, hvor der er brand i en lejlighed.', url: 'https://www.tvsyd.dk/demo/brand', udgivet: t(12), kategori: 'Brand', haendelse_id: null, koblet: null },
        { id: 2, kilde: 'TV 2 Fyn', titel: 'Person i vandet ved Odense Havn', resume: 'Redningsfolk leder efter en person i havnebassinet.', url: 'https://www.tv2fyn.dk/demo/havn', udgivet: t(25), kategori: 'Redning', haendelse_id: null, koblet: null },
        { id: 3, kilde: 'DR', titel: 'Færdselsuheld spærrer E45 ved Vejle', resume: 'To biler er stødt sammen i nordgående retning.', url: 'https://www.dr.dk/demo/e45', udgivet: t(40), kategori: 'Trafik', haendelse_id: null, koblet: null },
      ];
      state.nyheder = db.nyheder; return db.nyheder;
    }),
    koblNyhed: kør((artikel, haendelse) => {
      kontor();
      const a = (db.nyheder || []).find(x => x.id === artikel); if (!a) throw new Error('Nyheden findes ikke');
      for (const h of db.haendelser) h.nyheder = (h.nyheder || []).filter(n => n.url !== a.url);
      a.haendelse_id = haendelse; a.koblet = haendelse ? 'manuel' : null;
      const h = haendelse && H(haendelse); if (h) h.nyheder = [...(h.nyheder || []), { url: a.url, titel: a.titel, tid: a.udgivet }];
      state.nyheder = db.nyheder;
    }),
    egenNyhed: kør(artikel => {
      kontor();
      const a = (db.nyheder || []).find(x => x.id === artikel); if (!a) throw new Error('Nyheden findes ikke');
      const hid = uid();
      db.haendelser.unshift({
        id: hid, oprettet: nu(), kilde: 'nyhed', titel: a.titel,
        tekst: `${a.resume || ''}\n\nLæs mere: ${a.url}`.trim(), adresse: null,
        kategori: a.kategori || 'Andet', url: a.url, app: a.kilde, cirka: true, status: 'ny', offentlig: true, nyheder: [{ url: a.url, titel: a.titel, tid: a.udgivet }],
      });
      a.haendelse_id = hid; a.koblet = 'egen';
      state.nyheder = db.nyheder;
      log(hid, `oprettede hændelsen fra nyhed (${a.kilde})`);
      return hid;
    }),
    afvisNyhed: kør(artikel => {
      kontor();
      const a = (db.nyheder || []).find(x => x.id === artikel); if (!a) throw new Error('Nyheden findes ikke');
      if (a.haendelse_id) {
        const h = H(a.haendelse_id);
        if (h) h.nyheder = (h.nyheder || []).filter(n => n.url !== a.url);
      }
      a.haendelse_id = null; a.koblet = 'afvist';
      state.nyheder = db.nyheder;
    }),
    nyhedTilDoegn: kør(artikel => {
      kontor();
      const a = (db.nyheder || []).find(x => x.id === artikel); if (!a) throw new Error('Nyheden findes ikke');
      const hid = uid();
      db.haendelser.unshift({
        id: hid, oprettet: nu(), kilde: 'nyhed', titel: a.titel,
        tekst: `${a.resume || ''}\n\nLæs mere: ${a.url}`.trim(), adresse: null,
        kategori: a.kategori || 'Andet', url: a.url, app: a.kilde, cirka: true, status: 'afsluttet',
        afsluttet_tid: nu(), offentlig: true, offentlig_titel: a.titel.slice(0, 80),
        nyheder: [{ url: a.url, titel: a.titel, tid: a.udgivet }],
      });
      a.haendelse_id = hid; a.koblet = 'doegn';
      state.nyheder = db.nyheder;
      log(hid, `lagde nyhed på døgnrapporten (${a.kilde})`);
      return hid;
    }),
    // Demo: et par stationer, så filteret kan prøves
    async hentStationer() {
      return [
        { t: 'brand', n: 'Brandstation (demo)', op: 'Østjyllands Brandvæsen', lat: 56.124, lon: 10.197 },
        { t: 'brand', n: 'Brandstation (demo)', op: 'Midtjysk Brand & Redning', lat: 56.452, lon: 9.393 },
        { t: 'politi', n: 'Politistation (demo)', op: 'Østjyllands Politi', lat: 56.158, lon: 10.209 },
        { t: 'politi', n: 'Politistation (demo)', op: 'Midt- og Vestjyllands Politi', lat: 56.451, lon: 9.404 },
        { t: 'ambulance', n: 'Ambulancestation (demo)', lat: 56.170, lon: 10.190 },
      ];
    },
    // Demo: samme slags svar som ai_indsigt, regnet på demoens få hændelser
    async indsigt(id) {
      læs();
      const h = H(id); if (!h) return null;
      const lign = db.haendelser.filter(x => x.id !== id && x.kategori === h.kategori);
      if (!lign.length) return { n: 0 };
      const koder = x => [...new Set((`${x.titel} ${x.tekst || ''}`.match(/\b([A-ZÆØÅ]{2,3}[\s-]?(?:MR|[MVSRBTKH])[\s-]?\d{1,2}|ISL\s+[A-ZÆØÅ]{2,3}|OC)\b/g) || [])
        .map(k => k.replace(/\s+/g, ' ').replace(/^([A-ZÆØÅ]{2,3})[\s-]?(MR|[MVSRBTKH])[\s-]?(\d+)$/, '$1-$2$3')))];
      const type = k => k.startsWith('ISL') ? 'ISL' : k === 'OC' ? 'OC' : k.replace(/^[A-ZÆØÅ]+-([A-Z]+)\d+$/, '$1');
      const med = lign.map(koder).filter(e => e.length);
      const tæl = {}; for (const e of med) for (const t of new Set(e.map(type))) tæl[t] = (tæl[t] || 0) + 1;
      const høj = lign.filter(x => x.prio === 1 || x.eskaleret || x.opgraderet).length;
      const forslag = /bygn\.?\s?brand|eksplosion|redn\.|drukn|fastklemt|frontal/i.test(h.titel) ? 1 : /aba|eftersyn|kø|advarsel/i.test(h.titel) ? 3 : 2;
      return {
        n: lign.length, niveau: 'samme kategori', n_med_enheder: med.length,
        typisk_antal: med.length ? Math.round(med.reduce((s, e) => s + e.length, 0) / med.length) : null,
        enhedstyper: Object.entries(tæl).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([t, c]) => ({ type: t, andel: c / med.length })),
        enheder_her: [], andel_hoej: høj / lign.length, andel_foto: lign.filter(x => x.taget_af).length / lign.length,
        varighed_min: null, forslag_prio: forslag, alvor: ['', 'stor', 'normal', 'lille'][forslag],
        grund: [`ud fra typen – lærer stadig (demo, ${lign.length} lignende)`],
      };
    },
    gemOmraade: kør(({ id, navn, farve }) => {
      kontor(); db.omraader ||= DEMO_OMR();
      if (!navn?.trim()) throw new Error('Skriv et navn.');
      if (db.omraader.some(o => o.navn.toLowerCase() === navn.trim().toLowerCase() && o.id !== id)) throw new Error('Der findes allerede et område med det navn.');
      const o = id && db.omraader.find(x => x.id === id);
      if (o) Object.assign(o, { navn: navn.trim(), farve }); else db.omraader.push({ id: uid(), navn: navn.trim(), farve });
    }),
    skiftOmraade: kør(id => { const m = P(mig().id); m.omraade_id = id || null; log(null, `skiftede område til ${(db.omraader || DEMO_OMR()).find(o => o.id === id)?.navn || 'intet'}`); }),
    sletOmraade: kør(id => {
      kontor(); db.omraader = (db.omraader || DEMO_OMR()).filter(o => o.id !== id);
      for (const p of db.profiler) if (p.omraade_id === id) p.omraade_id = null;
    }),
    sletInvitation: kør(email => { kontor(); db.invitationer = (db.invitationer || []).filter(i => i.email !== email); }),
    async fotografRapport(fra, til) {
      læs();
      const hs = db.haendelser.filter(h => h.taget_af && h.oprettet >= fra && h.oprettet < til).sort((a, b) => a.oprettet.localeCompare(b.oprettet));
      return { haendelser: hs, kommentarer: (db.kommentarer || []).filter(k => hs.some(h => h.id === k.haendelse_id)) };
    },
    eskaler: kør((id, ja) => {
      kontor(); const h = H(id);
      if (ja) Object.assign(h, { eskaleret: true, eskalering_afvist: false, opgraderet: nu(), prio: 1, eskalering_forslag: h.eskalering_forslag || nu() });
      else h.eskalering_afvist = true;
      log(id, ja ? 'opgraderede hændelsen til stor hændelse' : 'afviste opgradering');
    }),
    saetStatus: kør((foto, s) => { kontor(); const f = P(foto); Object.assign(f, { status: s, status_tid: nu() }); log(null, `satte ${f.navn} til ${s}`); }),
    ret: kør((id, felter) => {
      kontor(); const h = H(id); Object.assign(h, felter);
      if (felter.status === 'afsluttet' || felter.status === 'annulleret') {
        db.profiler.filter(p => p.haendelse_id === id).forEach(p => Object.assign(p, { haendelse_id: null, status: 'ledig', status_tid: nu() }));
      }
    }),
    retFotograf: kør((id, felter) => { kontor(); Object.assign(P(id), felter); }),
    opret: kør(felter => {
      const h = { id: uid(), oprettet: nu(), kilde: 'manuel', status: 'ny', prioritet: 0, kategori: 'Andet', tilbudKlar: true, ...felter };
      db.haendelser.unshift(h);
      log(h.id, h.kilde === 'manuel' ? 'oprettede hændelsen' : 'ny hændelse fra ' + h.kilde, h.kilde === 'manuel' ? state.mig?.id : null);
    }),
    async pushover(body) {
      læs();
      if (body.forbind) db.pushover = { ...db.pushover, forbundet: true, device_id: 'demo', sidst_hentet: nu() };
      if (body.afbryd) db.pushover = { ...db.pushover, forbundet: false };
      const liste = v => String(v || '').split(',').map(s => s.trim()).filter(Boolean);
      if ('kun_apps' in body) db.pushover.kun_apps = liste(body.kun_apps);
      if ('ignorer' in body) db.pushover.ignorer = liste(body.ignorer);
      gem();
      return { ok: true, ...db.pushover };
    },
  };
}

const backend = cloud ? supabaseBackend() : demoBackend();

// Fælles for begge: en Pushover-besked tastet ind på kontoret bliver læst præcis som de rigtige.
// Samme alarm fra en anden kilde lægges ind i den eksisterende hændelse, ligesom på serveren.
async function simulerBesked(title, message, url, app, ignorer = []) {
  const h = parseBesked({ title, message, url, app });
  if (skalIgnoreres(h, ignorer)) return { ...h, ignoreret: true };
  let match = findMatch(h, state.haendelser);
  if (!match && h.lat == null && h.adresse) {
    // (112meldinger-links kan kun slås op på serveren; her bruges adressen)
    const pos = await geokod(h.adresse).catch(() => null);
    if (pos) { h.lat = pos.lat; h.lon = pos.lon; }
    match = findMatch(h, state.haendelser);
  }
  if (match && (match.cirka || match.lat == null || (h.ophoert && h.lat == null)) && h.adresse) {
    // den eksisterende mangler en god placering, eller ophør skal kunne måles præcist
    const pos = await geokod(h.adresse).catch(() => null);
    if (pos) { h.lat = pos.lat; h.lon = pos.lon; }
  }
  if (match) {
    if (h.ophoert && !præcistMatch(h, match)) return { ...h, ignoreret: true };
    const felter = flet(match, h, app);
    if (felter.adresse && felter.lat === null) {
      const pos = await geokod(felter.adresse).catch(() => null);
      if (pos) { felter.lat = pos.lat; felter.lon = pos.lon; }
    }
    const luk = h.ophoert && præcistMatch(h, match) && ['ny', 'taget', 'ankommet'].includes(match.status);
    if (luk) { felter.status = 'afsluttet'; felter.afsluttet_tid = new Date().toISOString(); }
    await backend.ret(match.id, felter);
    if (luk) {
      for (const p of state.profiler.filter(x => x.haendelse_id === match.id)) {
        await backend.retFotograf(p.id, { haendelse_id: null, status: 'ledig', status_tid: new Date().toISOString() });
      }
    }
    return { ...h, lat: h.lat ?? match.lat, slaaetSammen: match, lukket: !!luk };
  }
  if (h.opfoelgning || h.ophoert) return { ...h, ignoreret: true }; // ophør uden match bliver ikke en ny hændelse
  await backend.opret({ ...række(h), kilde: cloud ? 'manuel' : 'pushover' });
  return h;
}

export const store = {
  cloud,
  demo: !cloud,
  state,
  lyt(fn) { lyttere.add(fn); return () => lyttere.delete(fn); },
  ...backend,
  simulerBesked,
  geokod: a => geokod(a),
  fejlTekst,
};
