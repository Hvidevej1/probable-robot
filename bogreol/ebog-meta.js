// Læs titel, forfatter og ISBN ud af EPUB/PDF (til masse-upload).
import * as ISBN from './isbn.js';

const hentScriptEn = src => new Promise((ok, fejl) => {
  if ([...document.scripts].some(s => s.src.endsWith(src))) return ok();
  const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = fejl; document.head.appendChild(s);
});

function xmlTekst(xml, lokal) {
  const re = new RegExp(`<(?:[\\w.-]+:)?${lokal}[^>]*>([\\s\\S]*?)</(?:[\\w.-]+:)?${lokal}>`, 'i');
  const m = xml.match(re);
  return m ? m[1].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).trim() : '';
}
function xmlAlle(xml, lokal) {
  const re = new RegExp(`<(?:[\\w.-]+:)?${lokal}[^>]*>([\\s\\S]*?)</(?:[\\w.-]+:)?${lokal}>`, 'gi');
  const out = [];
  let m;
  while ((m = re.exec(xml))) {
    const t = m[1].replace(/<[^>]+>/g, '').trim();
    if (t) out.push(t);
  }
  return out;
}

function isbnFraTekst(s) {
  const kandidater = String(s || '').match(/(?:97[89][-\s]?)?(?:\d[-\s]?){9}[\dXx]/g) || [];
  for (const k of kandidater) {
    const r = ISBN.rens(k);
    if (ISBN.gyldig(r)) return ISBN.til13(r);
  }
  return '';
}

function metaFraFilnavn(navn) {
  const base = String(navn || '').replace(/\.(epub|pdf)$/i, '').replace(/[_]+/g, ' ').trim();
  const isbn = isbnFraTekst(base);
  // "Forfatter - Titel" / "Forfatter-Titel"
  let forfattere = [], titel = base;
  const m = base.match(/^(.+?)\s*[-–—]\s*(.+)$/);
  if (m) {
    forfattere = [m[1].replace(/\s+/g, ' ').trim()].filter(Boolean);
    titel = m[2].replace(/\s+/g, ' ').trim();
  }
  if (isbn) titel = titel.replace(new RegExp(isbn.replace(/(\d)/g, '$1[-\\s]?'), 'i'), '').replace(/^[-_\s]+|[-_\s]+$/g, '').trim() || titel;
  return { titel: titel || base || 'Uden titel', forfattere, isbn };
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
  return {
    titel: titel || '',
    forfattere,
    isbn,
    udgivet,
    forlag,
    beskrivelse: beskrivelse.slice(0, 5000),
    sprog,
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
  const titel = felt('Title');
  const author = felt('Author');
  const isbn = isbnFraTekst(tekst.slice(0, 200000)) || isbnFraTekst(titel + ' ' + author);
  return {
    titel: titel || '',
    forfattere: author ? author.split(/\s*;\s*|\s+and\s+|\s*[&/]\s*/i).map(s => s.trim()).filter(Boolean) : [],
    isbn,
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
  const titel = (meta?.titel || fraNavn.titel || 'Uden titel').slice(0, 500);
  const forfattere = (meta?.forfattere?.length ? meta.forfattere : fraNavn.forfattere).map(s => String(s).slice(0, 200)).filter(Boolean).slice(0, 10);
  const isbn = meta?.isbn || fraNavn.isbn || '';
  return {
    titel,
    forfattere,
    isbn: isbn && ISBN.gyldig(isbn) ? ISBN.til13(isbn) : '',
    undertitel: '',
    forlag: meta?.forlag || '',
    udgivet: meta?.udgivet || '',
    beskrivelse: meta?.beskrivelse || '',
    sprog: meta?.sprog || '',
    format: 'E-bog',
    kilde: meta?.kilde || 'E-bog-fil',
    filnavn: navn,
  };
}
