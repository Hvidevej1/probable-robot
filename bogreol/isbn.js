// ISBN: kontrol, omregning og opslag af bogdata (titel, forfatter, forlag, udgave, cover).
// Kilder (gratis, uden nøgle): Google Books og Open Library. Der sendes kun ISBN eller søgeord – aldrig brugerdata.

// Rens input: stregkode, "978-87-...", ISBN-10 med X
export function rens(input) {
  return String(input || '').toUpperCase().replace(/[^0-9X]/g, '');
}

export function gyldig(isbn) {
  const s = rens(isbn);
  if (/^\d{13}$/.test(s)) {
    const sum = [...s].reduce((a, c, i) => a + Number(c) * (i % 2 ? 3 : 1), 0);
    return sum % 10 === 0;
  }
  if (/^\d{9}[\dX]$/.test(s)) {
    const sum = [...s].reduce((a, c, i) => a + (c === 'X' ? 10 : Number(c)) * (10 - i), 0);
    return sum % 11 === 0;
  }
  return false;
}

// Alt gemmes som ISBN-13 (bøgernes stregkode er det samme tal)
export function til13(isbn) {
  const s = rens(isbn);
  if (s.length === 13) return s;
  if (s.length !== 10) return s;
  const base = '978' + s.slice(0, 9);
  const sum = [...base].reduce((a, c, i) => a + Number(c) * (i % 2 ? 3 : 1), 0);
  return base + ((10 - (sum % 10)) % 10);
}

// Stregkoden på en bog: EAN-13 der starter med 978/979 (ISBN). Andre koder er fx prismærker.
export function erBogStregkode(kode) {
  const s = rens(kode);
  return /^97[89]\d{10}$/.test(s) && gyldig(s);
}

export function vis(isbn) {
  const s = rens(isbn);
  return s.length === 13 ? `${s.slice(0, 3)}-${s.slice(3)}` : s;
}

const hent = async (url, ms = 8000) => {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; } finally { clearTimeout(t); }
};

// Google Books: helst via vores eget serveropslag (Supabase Edge Function "bogopslag" med en hemmelig nøgle),
// for uden nøgle deler alle apps én fælles daglig kvote hos Google, som tit er brugt op.
// Serveropslaget sættes af appen med brugProxy(); virker det ikke, prøves Google direkte.
let googleProxy = null;
export function brugProxy(fn) { googleProxy = fn; }
// Seneste problem med Google ('kvote' = dagens grænse nået, 'net' = ingen forbindelse), så appen kan forklare det
export const status = { google: '' };

async function gVolumes(q, max) {
  status.google = '';
  if (googleProxy) {
    try {
      const r = await googleProxy(q, max);
      if (r && r.status === 200) return r.data;
      if (r && r.status === 429) status.google = 'kvote';
    } catch { /* prøv direkte */ }
  }
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=${max}&printType=books`, { signal: ctl.signal });
    if (r.status === 429 || r.status === 403) { status.google = 'kvote'; return null; }
    if (!r.ok) return null;
    status.google = '';
    return await r.json();
  } catch { status.google = status.google || 'net'; return null; } finally { clearTimeout(t); }
}

const httpsCover = u => u ? u.replace(/^http:/, 'https:').replace('&edge=curl', '') : '';

function fraGoogle(v) {
  const i = v.volumeInfo || {};
  const ids = i.industryIdentifiers || [];
  const isbn13 = ids.find(x => x.type === 'ISBN_13')?.identifier || '';
  const isbn10 = ids.find(x => x.type === 'ISBN_10')?.identifier || '';
  const img = i.imageLinks || {};
  return {
    isbn: isbn13 || (isbn10 ? til13(isbn10) : ''),
    titel: i.title || '',
    undertitel: i.subtitle || '',
    forfattere: i.authors || [],
    forlag: i.publisher || '',
    udgivet: i.publishedDate || '',
    sider: i.pageCount || null,
    sprog: i.language || '',
    beskrivelse: (i.description || '').replace(/<[^>]+>/g, ''),
    cover: httpsCover(img.thumbnail || img.smallThumbnail || ''),
    kilde: v.kilde || 'Google Books',
  };
}

async function google(isbn) {
  const d = await gVolumes(`isbn:${isbn}`, 1);
  const v = d?.items?.[0];
  return v ? fraGoogle(v) : null;
}

const OL_MAANED = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
function olDato(s) {
  if (!s) return '';
  if (/^\d{4}(-\d{2}(-\d{2})?)?$/.test(s)) return s;
  const m = s.match(/([A-Za-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})/);
  if (m && OL_MAANED[m[1].toLowerCase()]) return `${m[3]}-${OL_MAANED[m[1].toLowerCase()]}-${m[2].padStart(2, '0')}`;
  const y = s.match(/\d{4}/);
  return y ? y[0] : '';
}
const OL_FORMAT = { hardcover: 'Indbundet', paperback: 'Paperback', 'mass market paperback': 'Paperback', ebook: 'E-bog', 'audio cd': 'Lydbog' };

async function openLibrary(isbn) {
  const [d, ed] = await Promise.all([
    hent(`https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`),
    hent(`https://openlibrary.org/isbn/${isbn}.json`),
  ]);
  const b = d?.[`ISBN:${isbn}`];
  if (!b && !ed) return null;
  const fmt = (ed?.physical_format || '').toLowerCase();
  return {
    isbn,
    titel: b?.title || ed?.title || '',
    undertitel: b?.subtitle || ed?.subtitle || '',
    forfattere: (b?.authors || []).map(a => a.name),
    forlag: b?.publishers?.[0]?.name || ed?.publishers?.[0] || '',
    udgivet: olDato(b?.publish_date || ed?.publish_date),
    sider: b?.number_of_pages || ed?.number_of_pages || null,
    udgave: ed?.edition_name || '',
    format: OL_FORMAT[fmt] || '',
    cover: b?.cover?.large || b?.cover?.medium || '',
    serie: (ed?.series?.[0] || '').replace(/\s*;.*$/, ''),
    kilde: 'Open Library',
  };
}

// Findes der et cover hos Open Library? (svarer 404 med ?default=false, hvis ikke)
function olCover(isbn) {
  return new Promise(ok => {
    const url = `https://covers.openlibrary.org/b/isbn/${isbn}-L.jpg?default=false`;
    const img = new Image();
    const t = setTimeout(() => ok(''), 6000);
    img.onload = () => { clearTimeout(t); ok(img.naturalWidth > 10 ? url : ''); };
    img.onerror = () => { clearTimeout(t); ok(''); };
    img.src = url;
  });
}

// Slår et ISBN op i begge kilder og fletter: det bedste fra hver
// Dansk kilde (Bog & idé via serveropslaget): udgave, format, sider, forlag, originaltitel og stort cover
let dkProxy = null;
export function brugDansk(fn) { dkProxy = fn; }
async function dansk(isbn) {
  if (!dkProxy) return null;
  try { const r = await dkProxy(isbn); return r && r.titel ? r : null; } catch { return null; }
}

export async function opslag(input) {
  const isbn = til13(input);
  const [d, g, o] = await Promise.all([dansk(isbn), google(isbn), openLibrary(isbn)]);
  if (!d && !g && !o) {
    const cover = await olCover(isbn);
    return cover ? { isbn, cover, kilde: 'Open Library' } : null;
  }
  // Rækkefølge: dansk boghandel → Google → Open Library (første kilde med en værdi vinder)
  const k = [d, g, o].filter(Boolean);
  const v = (felt) => k.map(x => x[felt]).find(x => x && (!Array.isArray(x) || x.length)) || '';
  // Beskrivelse: Googles er hel; boghandlens er en forkortet smagsprøve
  let beskrivelse = g?.beskrivelse || '';
  if (!beskrivelse && d?.beskrivelse) beskrivelse = d.beskrivelse + (/[.!?]$/.test(d.beskrivelse) ? '' : ' …');
  const res = {
    isbn,
    titel: v('titel'), undertitel: v('undertitel'), forfattere: v('forfattere') || [],
    forlag: v('forlag'),
    udgivet: [d, g, o].map(x => x?.udgivet || '').sort((a, b) => b.length - a.length)[0] || '',
    sider: v('sider') || null, sprog: v('sprog'),
    udgave: v('udgave'), format: v('format'), serie: v('serie'), originaltitel: v('originaltitel'),
    beskrivelse,
    cover: v('cover'),
    kilde: [d && 'Bog & idé', g && 'Google Books', o && 'Open Library'].filter(Boolean).join(' + '),
  };
  // Googles små billeder bruges kun som sidste udvej
  if (!d?.cover && !o?.cover) res.cover = (await olCover(isbn)) || (g?.cover ? g.cover.replace('zoom=1', 'zoom=2') : '');
  return res;
}

// Søg på titel/forfatter (til at oprette bøger uden stregkode, fx ønsker der ikke er udkommet endnu)
export async function soeg(tekst) {
  const q = tekst.trim();
  if (!q) return [];
  const d = await gVolumes(q, 20);
  const set = new Set();
  return (d?.items || []).map(fraGoogle).filter(b => {
    if (!b.titel) return false;
    const k = b.isbn || `${b.titel}|${b.forfattere.join()}|${b.udgivet}`;
    if (set.has(k)) return false;
    set.add(k);
    return true;
  });
}
