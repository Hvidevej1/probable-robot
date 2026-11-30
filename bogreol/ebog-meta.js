// Læs titel, forfatter, ISBN og cover ud af EPUB/PDF (til masse-upload).
import * as ISBN from './isbn.js';

const hentScriptEn = src => new Promise((ok, fejl) => {
  if ([...document.scripts].some(s => s.src.endsWith(src))) return ok();
  const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = fejl; document.head.appendChild(s);
});

function xmlTekst(xml, lokal) {
  const re = new RegExp(`<(?:[\\w.-]+:)?${lokal}[^>]*>([\\s\\S]*?)</(?:[\\w.-]+:)?${lokal}>`, 'i');
  const m = xml.match(re);
  return m ? afkodXml(m[1]) : '';
}
function xmlAlle(xml, lokal) {
  const re = new RegExp(`<(?:[\\w.-]+:)?${lokal}[^>]*>([\\s\\S]*?)</(?:[\\w.-]+:)?${lokal}>`, 'gi');
  const out = [];
  let m;
  while ((m = re.exec(xml))) {
    const t = afkodXml(m[1]);
    if (t) out.push(t);
  }
  return out;
}
function afkodXml(s) {
  return String(s || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .trim();
}

/** Afvis placeholder-/test-ISBN (fx 9782222222224) der teknisk er gyldige. */
export function mistænkeligIsbn(isbn) {
  const s = ISBN.rens(isbn);
  if (!ISBN.gyldig(s)) return true;
  const kerne = s.length === 13 ? s.slice(3, 12) : s.slice(0, 9);
  if (/^(\d)\1+$/.test(kerne)) return true;           // samme ciffer hele vejen
  if (/^0+$/.test(kerne) || /^1+$/.test(kerne)) return true;
  if (/^(012345678|123456789|987654321)$/.test(kerne)) return true;
  return false;
}

/** Titel der ligner test-affald (Bbbb…, xxxxx…). */
export function mistænkeligTitel(t) {
  const s = String(t || '').trim();
  if (!s) return true;
  if (s.length >= 40) {
    const uniq = new Set([...s.toLowerCase()].filter(c => /[a-zæøå]/i.test(c)));
    if (uniq.size <= 3) return true;
  }
  if (/^(.)\1{15,}$/i.test(s.replace(/\s/g, ''))) return true;
  return false;
}

export function normTitel(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z0-9æøå]+/gi, ' ').trim();
}

/** Delte ord (længde > 2) – bruges til at tjekke om ISBN-træf matcher filen. */
export function titelLigner(a, b) {
  const na = normTitel(a), nb = normTitel(b);
  if (!na || !nb || na === 'uden titel' || nb === 'uden titel') return false;
  if (na.includes(nb) || nb.includes(na)) return true;
  const wa = new Set(na.split(' ').filter(w => w.length > 2));
  const wb = nb.split(' ').filter(w => w.length > 2);
  if (!wa.size || !wb.length) return false;
  const hit = wb.filter(w => wa.has(w)).length;
  return hit >= Math.min(2, wb.length, wa.size);
}

function isbnFraTekst(s) {
  const kandidater = String(s || '').match(/(?:97[89][-\s]?)?(?:\d[-\s]?){9}[\dXx]/g) || [];
  for (const k of kandidater) {
    const r = ISBN.rens(k);
    if (ISBN.gyldig(r) && !mistænkeligIsbn(r)) return ISBN.til13(r);
  }
  return '';
}

function serUdSomPersonnavn(s) {
  const t = String(s || '').trim();
  if (!t || t.length > 55) return false;
  if (/\b(book|vol\.?|volume|del|bind|anthology|collection|edition|serie|#\d|\d\s*[-–]\s*\d)/i.test(t)) return false;
  if (/[:(]/.test(t) && t.length > 30) return false;
  const w = t.split(/\s+/).filter(Boolean);
  return w.length >= 1 && w.length <= 5;
}

function metaFraFilnavn(navn) {
  const base = String(navn || '').replace(/\.(epub|pdf)$/i, '').replace(/[_]+/g, ' ').trim();
  const isbn = isbnFraTekst(base);
  let forfattere = [], titel = base;

  // Ren ISBN-fil: "9780385543910.epub"
  if (isbn && normTitel(base.replace(new RegExp(isbn.replace(/(\d)/g, '$1[-\\s]?'), 'i'), '')).length < 2) {
    return { titel: '', forfattere: [], isbn };
  }

  const m = base.match(/^(.+?)\s*[-–—]\s*(.+)$/);
  if (m) {
    const venstre = m[1].replace(/\s+/g, ' ').trim();
    const hoejre = m[2].replace(/\s+/g, ' ').trim();
    // E-bogsfiler er oftest "Titel - Forfatter" (Archer - Dr Rebecca Sharp)
    if (serUdSomPersonnavn(hoejre) && (!serUdSomPersonnavn(venstre) || venstre.length >= hoejre.length)) {
      titel = venstre;
      forfattere = [hoejre];
    } else if (serUdSomPersonnavn(venstre) && !serUdSomPersonnavn(hoejre)) {
      forfattere = [venstre];
      titel = hoejre;
    } else {
      titel = venstre;
      forfattere = [hoejre];
    }
  }

  if (isbn) {
    titel = titel.replace(new RegExp(isbn.replace(/(\d)/g, '$1[-\\s]?'), 'i'), '')
      .replace(/^[-_\s]+|[-_\s]+$/g, '').trim() || titel;
  }
  return { titel: titel || base || 'Uden titel', forfattere, isbn };
}

async function coverFraEpub(zip, opf, opfSti) {
  try {
    const mappe = opfSti.includes('/') ? opfSti.replace(/[^/]+$/, '') : '';
    let href = '';
    const metaCover = opf.match(/<meta[^>]+name=["']cover["'][^>]+content=["']([^"']+)["']/i)
      || opf.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']cover["']/i);
    if (metaCover) {
      const id = metaCover[1];
      const item = opf.match(new RegExp(`<item[^>]+id=["']${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'][^>]*>`, 'i'))
        || opf.match(new RegExp(`<item[^>]+id=["']${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'][^/]*/>`, 'i'));
      href = item?.[0]?.match(/href=["']([^"']+)["']/i)?.[1] || '';
    }
    if (!href) {
      const coverItem = opf.match(/<item[^>]+properties=["'][^"']*cover-image[^"']*["'][^>]*>/i);
      href = coverItem?.[0]?.match(/href=["']([^"']+)["']/i)?.[1] || '';
    }
    if (!href) {
      // Fald tilbage: fil der hedder cover.*
      const fil = Object.keys(zip.files).find(n => /cover\.(jpe?g|png|webp|gif)$/i.test(n) && !zip.files[n].dir);
      if (fil) href = fil.startsWith(mappe) ? fil.slice(mappe.length) : fil;
    }
    if (!href) return '';
    const sti = href.startsWith('/') ? href.slice(1)
      : (href.includes('/') || !mappe ? decodeURIComponent(href) : mappe + decodeURIComponent(href));
    const entry = zip.file(sti) || zip.file(decodeURIComponent(sti))
      || Object.values(zip.files).find(f => !f.dir && f.name.toLowerCase().endsWith(sti.split('/').pop().toLowerCase()));
    if (!entry) return '';
    const buf = await entry.async('uint8array');
    if (!buf?.length || buf.length > 280000) return ''; // hold under cover-grænsen (~400k base64)
    const ext = (sti.split('.').pop() || 'jpeg').toLowerCase().replace('jpg', 'jpeg');
    const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < buf.length; i += chunk) bin += String.fromCharCode(...buf.subarray(i, i + chunk));
    return `data:${mime};base64,${btoa(bin)}`;
  } catch {
    return '';
  }
}

async function metaFraEpub(fil) {
  await hentScriptEn('vendor/jszip-3.10.1.min.js');
  const zip = await window.JSZip.loadAsync(fil);
  const container = await zip.file('META-INF/container.xml')?.async('text');
  if (!container) return null;
  const opfSti = container.match(/full-path\s*=\s*"([^"]+)"/i)?.[1];
  if (!opfSti) return null;
  const opf = await zip.file(opfSti)?.async('text');
  if (!opf) return null;
  const titel = xmlTekst(opf, 'title');
  const forfattere = xmlAlle(opf, 'creator');
  const ids = xmlAlle(opf, 'identifier');
  let isbn = '';
  for (const id of ids) {
    const f = isbnFraTekst(id);
    if (f) { isbn = f; break; }
  }
  if (!isbn) isbn = isbnFraTekst(opf);
  const udgivet = (xmlTekst(opf, 'date') || '').slice(0, 10);
  const forlag = xmlTekst(opf, 'publisher');
  const beskrivelse = xmlTekst(opf, 'description');
  const sprog = (xmlTekst(opf, 'language') || '').slice(0, 10);
  const cover = await coverFraEpub(zip, opf, opfSti);
  return {
    titel: titel || '',
    forfattere,
    isbn,
    udgivet,
    forlag,
    beskrivelse: beskrivelse.slice(0, 5000),
    sprog,
    cover,
    format: 'E-bog',
    kilde: 'EPUB-fil',
  };
}

async function metaFraPdf(fil) {
  const buf = new Uint8Array(await fil.arrayBuffer());
  const lim = Math.min(buf.length, 800000);
  const tekst = new TextDecoder('latin1').decode(buf.subarray(0, lim));
  const felt = (navn) => {
    const m = tekst.match(new RegExp(`/${navn}\\s*\\(((?:\\\\.|[^\\\\)])*)\\)`));
    if (!m) return '';
    return m[1]
      .replace(/\\\(/g, '(').replace(/\\\)/g, ')')
      .replace(/\\n/g, ' ').replace(/\\r/g, ' ')
      .replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)))
      .replace(/\\\\/g, '\\')
      .trim();
  };
  let titel = felt('Title');
  const author = felt('Author');
  if (mistænkeligTitel(titel)) titel = '';
  const isbn = isbnFraTekst(tekst.slice(0, 200000)) || isbnFraTekst(titel + ' ' + author);
  return {
    titel: titel || '',
    forfattere: author && !mistænkeligTitel(author)
      ? author.split(/\s*;\s*|\s+and\s+|\s*[&/]\s*/i).map(s => s.trim()).filter(Boolean)
      : [],
    isbn: mistænkeligIsbn(isbn) ? '' : isbn,
    format: 'E-bog',
    kilde: 'PDF-fil',
  };
}

/** Udtræk metadata fra én EPUB/PDF. Falder tilbage til filnavn. */
export async function metaFraEbogFil(fil) {
  const navn = fil?.name || '';
  const fraNavn = metaFraFilnavn(navn);
  let meta = null;
  try {
    if (/\.epub$/i.test(navn) || fil.type === 'application/epub+zip') meta = await metaFraEpub(fil);
    else if (/\.pdf$/i.test(navn) || fil.type === 'application/pdf') meta = await metaFraPdf(fil);
  } catch { /* brug filnavn */ }

  let titel = meta?.titel || '';
  let forfattere = meta?.forfattere?.length ? meta.forfattere : [];
  let isbn = meta?.isbn || '';

  if (mistænkeligTitel(titel)) titel = '';
  if (mistænkeligIsbn(isbn)) isbn = '';

  // Filnavn vinder når intern meta mangler eller ikke ligner filnavnet
  if (!titel || (fraNavn.titel && !mistænkeligTitel(fraNavn.titel) && !titelLigner(titel, fraNavn.titel) && fraNavn.forfattere.length)) {
    if (fraNavn.titel && !mistænkeligTitel(fraNavn.titel)) {
      titel = fraNavn.titel;
      if (fraNavn.forfattere.length) forfattere = fraNavn.forfattere;
    }
  }
  if (!forfattere.length && fraNavn.forfattere.length) forfattere = fraNavn.forfattere;
  if (!isbn && fraNavn.isbn) isbn = fraNavn.isbn;

  titel = (titel || fraNavn.titel || 'Uden titel').slice(0, 500);
  forfattere = forfattere.map(s => String(s).slice(0, 200)).filter(Boolean).slice(0, 10);

  return {
    titel,
    forfattere,
    isbn: isbn && ISBN.gyldig(isbn) && !mistænkeligIsbn(isbn) ? ISBN.til13(isbn) : '',
    undertitel: '',
    forlag: meta?.forlag || '',
    udgivet: meta?.udgivet || '',
    beskrivelse: meta?.beskrivelse || '',
    sprog: meta?.sprog || '',
    cover: meta?.cover || '',
    format: 'E-bog',
    kilde: meta?.kilde || 'E-bog-fil',
    filnavn: navn,
  };
}
