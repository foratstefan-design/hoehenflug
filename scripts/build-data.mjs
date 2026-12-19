// Erzeugt die Tagesfragen fuer Hoehenflug aus Wikidata.
//
// Ausgabe: data/days/JJJJ-MM-TT.json fuer heute und morgen (Europe/Berlin).
// Das Format entspricht dem, was index.html in loadToday() erwartet:
//   { date, cats: [{ id, cat, sg, g, typed, items: [{ n, y, v }] }] }
// Dabei ist v die Zahl der Wikipedia-Sprachversionen (Sitelinks) und
// y das Erscheinungs-/Entstehungsjahr (0, wenn keins bekannt ist).

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENDPOINT = 'https://query.wikidata.org/sparql';
const MAX_ITEMS = 120;
const CATS_PER_DAY = 6;

// dateProp: Wikidata-Eigenschaft fuer das Jahr. null = Jahr ist optional.
// where: zusaetzliche SPARQL-Bedingungen (ohne die Instanz-Bedingung).
const POOL = [
  { id: 'film', cat: 'Kinofilme', sg: 'Film', g: 'm', typed: true, type: 'Q11424', dateProp: 'P577' },
  { id: 'spiel', cat: 'Videospiele', sg: 'Videospiel', g: 'n', typed: true, type: 'Q7889', dateProp: 'P577' },
  { id: 'buch', cat: 'Bücher', sg: 'Buch', g: 'n', typed: true, type: 'Q7725634', dateProp: 'P577' },
  { id: 'album', cat: 'Musikalben', sg: 'Musikalbum', g: 'n', typed: true, type: 'Q482994', dateProp: 'P577' },
  { id: 'serie', cat: 'Fernsehserien', sg: 'Fernsehserie', g: 'f', typed: true, type: 'Q5398426', dateProp: 'P571' },
  { id: 'gemaelde', cat: 'Gemälde', sg: 'Gemälde', g: 'n', typed: true, type: 'Q3305213', dateProp: 'P571' },
  { id: 'bauwerk', cat: 'Bauwerke', sg: 'Bauwerk', g: 'n', typed: true, type: 'Q41176', dateProp: 'P571' },
  { id: 'stadt', cat: 'Städte in Deutschland', sg: 'Stadt in Deutschland', g: 'f', typed: true, type: 'Q515', dateProp: null, where: '?item wdt:P17 wd:Q183.' },
  { id: 'land', cat: 'Länder', sg: 'Land', g: 'n', typed: true, type: 'Q3624078', dateProp: null },
  { id: 'insel', cat: 'Inseln', sg: 'Insel', g: 'f', typed: true, type: 'Q23442', dateProp: null },
  { id: 'berg', cat: 'Berge', sg: 'Berg', g: 'm', typed: true, type: 'Q8502', dateProp: null },
  { id: 'fluss', cat: 'Flüsse', sg: 'Fluss', g: 'm', typed: true, type: 'Q4022', dateProp: null },
  { id: 'sprache', cat: 'Sprachen', sg: 'Sprache', g: 'f', typed: true, type: 'Q34770', dateProp: null },
  { id: 'element', cat: 'Chemische Elemente', sg: 'chemisches Element', g: 'n', typed: true, type: 'Q11344', dateProp: 'P575' },
];

function berlinDate(offsetDays) {
  const now = new Date(Date.now() + offsetDays * 86400000);
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(now);
}

// Kleiner deterministischer Zufallsgenerator, damit ein Tag immer
// dieselben Kategorien bekommt, auch wenn der Job zweimal laeuft.
function rng(seed) {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pickCategories(date) {
  if (process.argv.includes('--all')) return POOL;
  const r = rng('hoehenflug|' + date);
  const pool = [...POOL];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, CATS_PER_DAY);
}

function sparqlFor(cat) {
  const dateClause = cat.dateProp
    ? `?item wdt:${cat.dateProp} ?date.`
    : 'OPTIONAL { ?item wdt:P571 ?date. }';
  return `
SELECT ?item ?name (MIN(YEAR(?date)) AS ?year) ?v
WHERE {
  ?item wdt:P31/wdt:P279* wd:${cat.type}.
  ${cat.where || ''}
  ${dateClause}
  ?item rdfs:label ?name.
  FILTER(LANG(?name) = "de")
  ?item wikibase:sitelinks ?v.
  FILTER(?v >= 8)
}
GROUP BY ?item ?name ?v
ORDER BY DESC(?v)
LIMIT 400`;
}

async function fetchCategory(cat) {
  const url = ENDPOINT + '?format=json&query=' + encodeURIComponent(sparqlFor(cat));
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          Accept: 'application/sparql-results+json',
          'User-Agent': 'Hoehenflug/1.0 (https://github.com/foratstefan-design/hoehenflug)',
        },
        signal: AbortSignal.timeout(60000),
      });
      if (!res.ok) throw new Error(`Wikidata antwortete mit HTTP ${res.status}`);
      const json = await res.json();
      return json.results.bindings;
    } catch (err) {
      lastError = err;
      console.warn(`Kategorie ${cat.id}, Versuch ${attempt} fehlgeschlagen: ${err.message}`);
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, attempt * 5000));
    }
  }
  throw lastError;
}

function cleanItems(bindings, cat) {
  const byName = new Map();
  const thisYear = new Date().getFullYear();
  for (const b of bindings) {
    const n = (b.name?.value || '').trim();
    const v = Number(b.v?.value || 0);
    let y = Number(b.year?.value || 0);
    if (!n || n.length > 60 || /^Q\d+$/.test(n) || v < 8) continue;
    if (!Number.isFinite(y) || y < 1000 || y > thisYear + 1) y = 0;
    if (cat.dateProp && !y) continue;
    const key = n.toLowerCase();
    const prev = byName.get(key);
    if (!prev || v > prev.v) byName.set(key, { n, y, v });
  }
  return [...byName.values()].sort((a, b) => b.v - a.v).slice(0, MAX_ITEMS);
}

const categoryCache = new Map();

async function buildDay(date) {
  const cats = [];
  for (const cat of pickCategories(date)) {
    try {
      if (!categoryCache.has(cat.id)) {
        categoryCache.set(cat.id, cleanItems(await fetchCategory(cat), cat));
      }
      const items = categoryCache.get(cat.id);
      if (items.length < 8) {
        console.warn(`Kategorie ${cat.id}: nur ${items.length} Eintraege, wird uebersprungen.`);
        continue;
      }
      cats.push({ id: cat.id, cat: cat.cat, sg: cat.sg, g: cat.g, typed: cat.typed, items });
      console.log(`${date} ${cat.id}: ${items.length} Eintraege`);
    } catch (err) {
      console.warn(`Kategorie ${cat.id} faellt aus: ${err.message}`);
    }
  }
  if (cats.length < 4) {
    throw new Error(`Fuer ${date} kamen nur ${cats.length} Kategorien zusammen, mindestens 4 werden gebraucht.`);
  }
  const dir = path.join(ROOT, 'data', 'days');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${date}.json`);
  await writeFile(file, JSON.stringify({ date, cats }) + '\n', 'utf8');
  console.log(`Geschrieben: data/days/${date}.json (${cats.length} Kategorien)`);
}

for (const offset of process.argv.includes('--all') ? [0] : [0, 1]) {
  await buildDay(berlinDate(offset));
}
