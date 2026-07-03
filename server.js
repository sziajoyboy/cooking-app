/* Konyhamemória — minimál import-backend.
   Statikusan kiszolgálja az index.html-t, és a POST /api/import-recipe
   végponton valódi oldalbeolvasást próbál: JSON-LD → microdata → oldal-szöveg. */

const express = require('express');
const cheerio = require('cheerio');
const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');

const app = express();
app.set('trust proxy', 1);
app.use(express.json({limit: '18mb'}));

const PORT = process.env.PORT || 3210;
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, 'data');
const UPLOAD_DIR = process.env.UPLOAD_DIR ? path.resolve(process.env.UPLOAD_DIR) : path.join(__dirname, 'uploads');
const STATE_FILE = path.join(DATA_DIR, 'konyhamemoria.json');
const API_TOKEN = process.env.API_TOKEN || '';
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || '').replace(/\/$/, '');
const CORS_ORIGINS = (process.env.CORS_ORIGINS || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);
fs.mkdirSync(DATA_DIR, {recursive: true});
fs.mkdirSync(UPLOAD_DIR, {recursive: true});

function isAllowedOrigin(origin){
  if (!origin) return false;
  if (CORS_ORIGINS.includes(origin)) return true;
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)
    || /^capacitor:\/\/localhost$/i.test(origin)
    || /^konyhamemoria:\/\/localhost$/i.test(origin);
}
app.use((req, res, next) => {
  const origin = req.get('origin');
  if (isAllowedOrigin(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-KM-Token');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    app: 'konyhamemoria',
    savedAt: new Date().toISOString(),
    hasApiToken: !!API_TOKEN,
    dataDir: DATA_DIR,
    uploadDir: UPLOAD_DIR,
  });
});

app.use('/api', (req, res, next) => {
  if (!API_TOKEN) return next();
  const auth = req.get('authorization') || '';
  const headerToken = req.get('x-km-token') || '';
  const bearer = auth.match(/^Bearer\s+(.+)$/i);
  const token = headerToken || (bearer ? bearer[1] : '');
  if (token === API_TOKEN) return next();
  return res.status(401).json({ok:false, message:'Privát Konyhamemória API: hiányzó vagy hibás token.'});
});

app.use(express.static(__dirname));
app.use('/uploads', express.static(UPLOAD_DIR));

const VIDEO_RE = /tiktok|youtube|youtu\.be|instagram|reels|shorts/i;
const UA_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'hu-HU,hu;q=0.9,en;q=0.7',
};

/* ---------- kis segédek ---------- */

const UNITS = ['dkg','kg','g','db','ek','tk','dl','ml','l','csipet','gerezd','csokor','szál','csomag','bögre','marék','evőkanál','teáskanál','kanál','fej','szelet','tasak','doboz','konzerv','tbsp','tsp','cup','cups','clove','cloves','oz','lb'];

function stripHtml(s){
  if (!s) return '';
  return cheerio.load('<div>' + String(s) + '</div>')('div').text().replace(/\s+/g, ' ').trim();
}
function isoDurToMin(d){
  if (!d || typeof d !== 'string') return null;
  const m = d.match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?/i);
  if (!m) return null;
  const min = (parseInt(m[1]) || 0) * 1440 + (parseInt(m[2]) || 0) * 60 + (parseInt(m[3]) || 0);
  return min > 0 ? min : null;
}
function firstStr(x){
  if (x == null) return null;
  if (typeof x === 'string') return x.trim() || null;
  if (typeof x === 'number') return String(x);
  if (Array.isArray(x)) { for (const it of x){ const s = firstStr(it); if (s) return s; } return null; }
  if (typeof x === 'object') return firstStr(x.url || x['@id'] || x.contentUrl || x.name || x.text);
  return null;
}
function parseServings(y){
  const s = firstStr(y);
  if (!s) return null;
  const m = s.match(/\d+/);
  if (m) return parseInt(m[0]);
  const words = {'egy':1, 'kettő':2, 'két':2, 'három':3, 'négy':4, 'hat':6, 'nyolc':8};
  const w = s.toLowerCase().match(/egy|kettő|két|három|négy|hat|nyolc/);
  return w ? words[w[0]] : s;
}
function tempFromText(text){
  const m = String(text).match(/(\d{2,3})\s*(?:°\s*C|fok)/i);
  return m ? parseInt(m[1]) : null;
}
/* Cím-tisztítás: site-suffixek és "recept …" farok levétele, hogy emberi cím maradjon */
function cleanTitle(t){
  if (!t) return t;
  let s = String(t).replace(/\s+/g, ' ').trim();
  s = s.split(/\s*\|\s*/)[0];
  s = s.replace(/\s*[-–—]\s*(nosalty|mindmegette|street\s?kitchen|receptneked|femina|nlc|mme)(\.hu)?\s*$/i, '');
  const noRecept = s.replace(/\s+recept(je|jei|ek)?\b.*$/i, '').trim();
  if (noRecept.length >= 4) s = noRecept;
  return s.trim() || t;
}
/* Nyers hozzávaló-sor → {q,u,n,raw}; a finom parsolást a frontend úgyis újrafuttatja */
function ingLine(raw){
  // "0 ízlés szerint Só" típusú sorok: a nulla mennyiség nem mennyiség
  const line = String(raw).replace(/\s+/g, ' ').replace(/^0\s+(?!\d)/, '').trim();
  let q = null, u = null, n = line;
  const range = line.match(/^(\d+(?:[.,]\d+)?)\s*-\s*(\d+(?:[.,]\d+)?)\s*(.*)$/);
  if (range){
    q = `${range[1].replace(',', '.')}-${range[2].replace(',', '.')}`;
    let rest = range[3];
    const first = (rest.split(/\s+/)[0] || '').toLowerCase().replace(/[.,]$/, '');
    if (UNITS.includes(first)){
      u = first;
      rest = rest.split(/\s+/).slice(1).join(' ');
    }
    return {q, u, n: rest.trim() || line, raw: line};
  }
  const m = line.match(/^(\d+(?:[.,]\d+)?|½|¼|¾|\d+\s*\/\s*\d+)\s*(.*)$/);
  let rest = line;
  if (m){
    const rawQ = m[1].replace(',', '.');
    if (rawQ === '½') q = 0.5; else if (rawQ === '¼') q = 0.25; else if (rawQ === '¾') q = 0.75;
    else if (rawQ.includes('/')){ const [a, b] = rawQ.split('/').map(parseFloat); q = b ? a / b : null; }
    else q = parseFloat(rawQ);
    rest = m[2];
  }
  const first = (rest.split(/\s+/)[0] || '').toLowerCase().replace(/[.,]$/, '');
  if (UNITS.includes(first)){
    u = first;
    rest = rest.split(/\s+/).slice(1).join(' ');
  }
  n = rest.trim() || line;
  return {q, u, n, raw: line};
}

/* ---------- lokális app-adat mentés ---------- */

async function readStateFile(){
  try{
    const raw = await fsp.readFile(STATE_FILE, 'utf8');
    return JSON.parse(raw);
  }catch(e){
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}
async function writeStateFile(state){
  const payload = {
    ...state,
    app: 'konyhamemoria',
    savedAt: new Date().toISOString(),
  };
  const tmp = STATE_FILE + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(payload, null, 2), 'utf8');
  await fsp.rename(tmp, STATE_FILE);
  return payload;
}
function publicUrl(req, relativePath){
  if (/^https?:\/\//i.test(relativePath)) return relativePath;
  const clean = relativePath.startsWith('/') ? relativePath : '/' + relativePath;
  if (PUBLIC_BASE_URL) return PUBLIC_BASE_URL + clean;
  return req.protocol + '://' + req.get('host') + clean;
}

app.get('/api/state', async (req, res) => {
  try{
    const state = await readStateFile();
    res.json({ok: true, state, empty: !state});
  }catch(e){
    res.status(500).json({ok: false, message: 'Nem sikerült beolvasni a mentett adatokat.'});
  }
});

app.post('/api/state', async (req, res) => {
  try{
    const body = req.body || {};
    if (!Array.isArray(body.recipes)) return res.status(400).json({ok:false, message:'Hiányzó receptlista.'});
    const saved = await writeStateFile({
      recipes: body.recipes,
      pool: Array.isArray(body.pool) ? body.pool : [],
      todayId: body.todayId ?? null,
      noShop: !!body.noShop,
      checkedAuto: body.checkedAuto || {},
      haveHome: body.haveHome || {},
      staples: Array.isArray(body.staples) ? body.staples : [],
    });
    res.json({ok:true, savedAt:saved.savedAt});
  }catch(e){
    res.status(500).json({ok:false, message:'Nem sikerült menteni az adatokat.'});
  }
});

app.post('/api/upload-photo', async (req, res) => {
  try{
    const dataUrl = String((req.body || {}).dataUrl || '');
    const m = dataUrl.match(/^data:image\/(png|jpe?g|webp);base64,([a-z0-9+/=]+)$/i);
    if (!m) return res.status(400).json({ok:false, message:'Csak png/jpg/webp képet tudunk menteni.'});
    const ext = m[1].toLowerCase().replace('jpeg', 'jpg');
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > 8 * 1024 * 1024) return res.status(413).json({ok:false, message:'A kép túl nagy. Max. kb. 8 MB.'});
    const name = 'cook-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.' + ext;
    await fsp.writeFile(path.join(UPLOAD_DIR, name), buf);
    res.json({ok:true, url:publicUrl(req, '/uploads/' + name)});
  }catch(e){
    res.status(500).json({ok:false, message:'Nem sikerült menteni a képet.'});
  }
});

/* ---------- kalória becslés: konyhai, nem diet tracking ---------- */

function caloriesFromSchema(nutrition, servings){
  if (!nutrition) return null;
  const cal = firstStr(nutrition.calories || nutrition.energy);
  if (!cal) return null;
  const m = String(cal).replace(',', '.').match(/(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const per = Math.round(parseFloat(m[1]));
  if (!per) return null;
  const s = parseInt(servings) || null;
  return {
    kcalTotal: s ? per * s : null,
    kcalPerServing: per,
    source: 'schema',
    confidence: 'magas',
    warnings: [],
  };
}

const KCAL_TABLE = [
  {keys:['liszt','búzaliszt','finomliszt'], kcal:364},
  {keys:['cukor','porcukor','kristálycukor','vaníliás cukor'], kcal:387},
  {keys:['vaj'], kcal:717},
  {keys:['margarin'], kcal:720},
  {keys:['olaj','olívaolaj','napraforgóolaj'], kcal:884},
  {keys:['tészta','spagetti','penne','csuszatészta'], kcal:360},
  {keys:['rizs','rizottórizs'], kcal:360},
  {keys:['krumpli','burgonya'], kcal:77},
  {keys:['csirkemell','csirkemellfilé','csirke'], kcal:165},
  {keys:['darált hús','sertéshús','karaj','tarja'], kcal:250},
  {keys:['kolbász','bacon','szalonna'], kcal:450},
  {keys:['tojás'], kcalEach:70, eachG:55, kcal:143},
  {keys:['tejföl'], kcal:200},
  {keys:['tejszín','főzőtejszín'], kcal:190},
  {keys:['tej'], kcal:60},
  {keys:['sajt','parmezán','mozzarella','feta'], kcal:350},
  {keys:['túró','juhtúró'], kcal:160},
  {keys:['paradicsom'], kcal:18},
  {keys:['vöröshagyma','hagyma'], kcal:40},
  {keys:['fokhagyma'], kcal:149},
  {keys:['paprika'], kcal:31},
  {keys:['gomba','csiperke'], kcal:22},
  {keys:['bab','csicseriborsó','lencse'], kcal:120},
  {keys:['kókusztej'], kcal:180},
];
function kcalEntry(name){
  const n = String(name || '').toLowerCase();
  return KCAL_TABLE.find(e => e.keys.some(k => n.includes(k)));
}
function qNumber(q){
  if (q == null) return null;
  if (typeof q === 'number') return q;
  const s = String(q).replace(',', '.');
  const range = s.match(/^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)/);
  if (range) return (parseFloat(range[1]) + parseFloat(range[2])) / 2;
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
}
function gramsFor(ing, entry){
  const q = qNumber(ing.q);
  if (q == null) return null;
  const u = String(ing.u || '').toLowerCase();
  if (u === 'kg') return q * 1000;
  if (u === 'dkg') return q * 10;
  if (u === 'g') return q;
  if (u === 'l') return q * 1000;
  if (u === 'dl') return q * 100;
  if (u === 'ml') return q;
  if (u === 'ek' || u === 'evőkanál' || u === 'tbsp') return q * (/olaj|vaj/i.test(ing.n) ? 14 : 15);
  if (u === 'tk' || u === 'teáskanál' || u === 'tsp') return q * 5;
  if (u === 'gerezd') return q * 5;
  if (u === 'db' && entry?.eachG) return q * entry.eachG;
  return null;
}
function estimateNutrition(ingredients, servings, schemaNutrition){
  if (schemaNutrition) return schemaNutrition;
  const warnings = [];
  let total = 0, known = 0, missingQty = 0, unknown = 0;
  (ingredients || []).forEach(ing => {
    const entry = kcalEntry(ing.n || ing.raw);
    if (!entry){ unknown++; return; }
    const q = qNumber(ing.q);
    if (q == null){ missingQty++; return; }
    if (entry.kcalEach && String(ing.u || '').toLowerCase() === 'db'){
      total += q * entry.kcalEach; known++; return;
    }
    const g = gramsFor(ing, entry);
    if (g == null){ missingQty++; return; }
    total += g * entry.kcal / 100;
    known++;
  });
  if (!known || total < 80 || known < Math.max(2, Math.ceil((ingredients || []).length * 0.25)))
    return {kcalTotal:null, kcalPerServing:null, source:'estimated', confidence:'alacsony', warnings:['nem számolható megbízhatóan — kézzel megadható']};
  if (unknown) warnings.push(unknown + ' alapanyaghoz nincs kalóriaadat');
  if (missingQty) warnings.push(missingQty + ' hozzávalónál hiányzik vagy bizonytalan a mennyiség');
  const s = parseInt(servings) || 1;
  const confidence = known >= 4 && !unknown && !missingQty ? 'magas' : known >= 3 ? 'közepes' : 'alacsony';
  return {
    kcalTotal: Math.round(total),
    kcalPerServing: Math.round(total / s),
    source: 'estimated',
    confidence,
    warnings,
  };
}

/* ---------- 1) JSON-LD Recipe ---------- */

function findRecipeNode(obj){
  const isRecipe = t => {
    if (!t) return false;
    const arr = Array.isArray(t) ? t : [t];
    return arr.some(x => /(^|\/)Recipe$/i.test(String(x)));
  };
  const stack = [obj];
  const seen = new Set();
  while (stack.length){
    const cur = stack.pop();
    if (!cur || typeof cur !== 'object' || seen.has(cur)) continue;
    seen.add(cur);
    if (!Array.isArray(cur) && isRecipe(cur['@type'])) return cur;
    if (Array.isArray(cur)) stack.push(...cur);
    else for (const k of ['@graph', 'mainEntity', 'mainEntityOfPage', 'itemListElement', 'item']){
      if (cur[k]) stack.push(cur[k]);
    }
  }
  return null;
}
function stepsFromInstructions(ri){
  const out = [];
  const walk = x => {
    if (!x) return;
    if (typeof x === 'string'){
      // előfordul, hogy egyetlen HTML-blobban jön az egész
      const txt = stripHtml(x);
      if (txt) out.push(...txt.split(/(?<=[.!?])\s+(?=[A-ZÁÉÍÓÖŐÚÜŰ])/).map(s => s.trim()).filter(Boolean));
      return;
    }
    if (Array.isArray(x)) return x.forEach(walk);
    if (typeof x === 'object'){
      const t = String(x['@type'] || '');
      if (/HowToSection/i.test(t)) return walk(x.itemListElement || x.text);
      if (x.text) return walk(x.text);
      if (x.itemListElement) return walk(x.itemListElement);
      if (x.name) return walk(x.name);
    }
  };
  walk(ri);
  return out;
}
function fromJsonLd($){
  let node = null;
  $('script[type="application/ld+json"]').each((_, el) => {
    if (node) return;
    const txt = $(el).contents().text();
    if (!txt) return;
    try{
      node = findRecipeNode(JSON.parse(txt));
    }catch(e){
      // néhány oldal érvénytelen vezérlőkaraktereket hagy a JSON-ban
      try{ node = findRecipeNode(JSON.parse(txt.replace(/[\u0000-\u001f]+/g, ' '))); }catch(e2){}
    }
  });
  if (!node) return null;
  const ingredients = (node.recipeIngredient || node.ingredients || [])
    .map(x => stripHtml(firstStr(x))).filter(Boolean).map(ingLine);
  const steps = stepsFromInstructions(node.recipeInstructions).map(s => s.trim()).filter(Boolean);
  const time = isoDurToMin(firstStr(node.totalTime))
    || ((isoDurToMin(firstStr(node.cookTime)) || 0) + (isoDurToMin(firstStr(node.prepTime)) || 0) || null);
  return {
    rawSourceType: 'schema',
    // részleges: van Recipe node, de nincs benne használható hozzávaló/lépés
    partial: !(ingredients.length >= 2 && steps.length >= 1),
    title: stripHtml(firstStr(node.name)) || null,
    image: firstStr(node.image) || null,
    servings: parseServings(node.recipeYield),
    time,
    temp: tempFromText(steps.join(' ')),
    ingredients, steps,
    notes: stripHtml(firstStr(node.description) || '').slice(0, 200),
    nutrition: caloriesFromSchema(node.nutrition, parseServings(node.recipeYield)),
  };
}

/* ---------- 2) microdata Recipe ---------- */

function fromMicrodata($){
  const scope = $('[itemtype*="schema.org/Recipe"], [itemtype*="Recipe"]').first();
  if (!scope.length) return null;
  const prop = name => scope.find('[itemprop="' + name + '"]');
  const propText = name => prop(name).map((_, el) => {
    const $el = $(el);
    return ($el.attr('content') || $el.text()).replace(/\s+/g, ' ').trim();
  }).get().filter(Boolean);
  const ingredients = [...propText('recipeIngredient'), ...propText('ingredients')].map(ingLine);
  const steps = [];
  prop('recipeInstructions').each((_, el) => {
    const $el = $(el);
    const items = $el.find('li, p');
    if (items.length) items.each((_, li) => { const t = $(li).text().replace(/\s+/g, ' ').trim(); if (t) steps.push(t); });
    else { const t = ($el.attr('content') || $el.text()).replace(/\s+/g, ' ').trim(); if (t) steps.push(t); }
  });
  if (!ingredients.length && !steps.length) return null;
  const timeEl = prop('totalTime').first();
  return {
    rawSourceType: 'microdata',
    partial: !(ingredients.length >= 2 && steps.length >= 1),
    title: propText('name')[0] || null,
    image: prop('image').first().attr('src') || prop('image').first().attr('content') || null,
    servings: parseServings(propText('recipeYield')[0]),
    time: isoDurToMin(timeEl.attr('datetime') || timeEl.attr('content')) || null,
    temp: tempFromText(steps.join(' ')),
    ingredients, steps,
    notes: '',
  };
}

/* ---------- 3) főtartalom-kivonás (readability-lite) ---------- */

/* Metaadat-sorok, amiket sem hozzávalónak, sem lépésnek nem tekintünk */
const META_ROW_RE = /^(elkészítési idő|sütési idő|főzési idő|várakozási idő|pihentetési idő|összesen|adagok|kalória|szénhidrát|fehérje|zsír|nehézség|költség)\b/i;
/* Promó/CTA bekezdések, amik nem főzési lépések */
const STEP_JUNK_RE = /magazin|hirdetés|iratkozz|kövess|instagram|facebook|tiktok|youtube|megrendel|nyeremény|applikáció|hírlevél|webshop|kattints/i;
const ING_SECTION_RE = /^(a |az )?(tésztához|tesztahoz|összesütéshez|osszesuteshez|tálaláshoz|talalashoz|krémhez|kremhez|szószhoz|szoszhoz|feltéthez|feltethez|páchoz|pachoz)$/i;
const RECIPE_CARD_RE = /(recept|rántott|rantott|saláta|salata|leves|tészta|teszta|csirke|cukkini|süti|suti)$/i;
/* Egy sorba ragadt csoport ("150 g krumpli 180 g liszt…") szétvágása az egyes
   "szám + egység" tételek előtt */
const SPLIT_UNIT_SRC = '(?<![\\d.,])(?=\\d+(?:[.,]\\d+)?\\s*(?:' + UNITS.join('|') + ')\\b)';
const UNIT_SRC = UNITS.join('|');
const RANGE_UNIT_RE = new RegExp('\\b(\\d+(?:[.,]\\d+)?)\\s*-\\s*(\\d+(?:[.,]\\d+)?)\\s*(' + UNIT_SRC + ')\\b', 'gi');
const GLUED_AMOUNT_RE = new RegExp('^(\\d+\\s*(?:db|darab)\\s+[^0-9]+?)\\s+(\\d+(?:[.,]\\d+)?(?:-\\d+(?:[.,]\\d+)?)?\\s*(?:' + UNIT_SRC + ')\\b.*)$', 'i');
function splitCompoundRow(row){
  const cleaned = row.replace(/\(\s+/g, '(').replace(/\s+\)/g, ')');
  const normalized = cleaned.replace(RANGE_UNIT_RE, '$1-$2 $3');
  const parts = normalized.split(new RegExp(SPLIT_UNIT_SRC, 'gi')).map(s => s.trim()).filter(Boolean);
  return parts.length >= 2 ? parts : [normalized];
}
function looksIngredienty(r){
  const low = r.toLowerCase();
  if (ING_SECTION_RE.test(low)) return false;
  return /^[\d½¼¾]/.test(r)
    || UNITS.some(u => low.includes(' ' + u + ' ') || low.startsWith(u + ' ') || low.endsWith(' ' + u))
    || /ízlés szerint|csipet|kevés|szükség szerint/.test(low);
}
function cleanIngredientRows(rows){
  const cleaned = rows
    .map(t => t.replace(/\s+/g, ' ').trim())
    .filter(t => t && !META_ROW_RE.test(t) && !ING_SECTION_RE.test(t.toLowerCase()))
    .map(t => t.replace(RANGE_UNIT_RE, '$1-$2 $3'));
  const out = [];
  for (let i = 0; i < cleaned.length; i++){
    const cur = cleaned[i];
    const dangling = cur.match(/^(.*\S)\s+(\d+(?:[.,]\d+)?)\s*-\s*$/);
    const next = cleaned[i + 1] || '';
    const nextAmount = next.match(/^(\d+(?:[.,]\d+)?)\s+([a-záéíóöőúüű]+)\b(.*)$/i);
    if (dangling && nextAmount && UNITS.includes(nextAmount[2].toLowerCase())){
      out.push(dangling[1].trim());
      out.push(`${dangling[2]}-${nextAmount[1]} ${nextAmount[2]}${nextAmount[3]}`.trim());
      i++;
    } else {
      out.push(cur);
    }
  }
  return out;
}
function cleanStepRows(rows){
  const out = [];
  for (const raw of rows){
    const t = raw.replace(/\s+/g, ' ').trim();
    if (!t || META_ROW_RE.test(t) || STEP_JUNK_RE.test(t)) continue;
    if (RECIPE_CARD_RE.test(t.toLowerCase()) && !/[.!?]/.test(t) && t.length < 80) continue;
    out.push(t);
  }
  return out;
}
/* Egy konténer sorai — a mélyebb spanek/divek szövegét szóközzel fűzzük össze
   ("150 g" + "krumpli" → "150 g krumpli"); túl hosszú csoport-gyerekbe lemegyünk */
function textRows($, container, depth){
  depth = depth || 0;
  const rows = [];
  container.children().each((_, ch) => {
    const $ch = $(ch);
    if ($ch.is('script, style, hr, br')) return;
    const parts = [];
    const walkNode = nd => {
      if (nd.type === 'text'){
        const t = String(nd.data || '').replace(/\s+/g, ' ').trim();
        if (t) parts.push(t);
      } else if (nd.children){
        nd.children.forEach(walkNode);
      }
    };
    ch.children && ch.children.forEach(walkNode);
    if (!parts.length){
      const own = $ch.text().replace(/\s+/g, ' ').trim();
      if (own) parts.push(own);
    }
    const row = parts.join(' ').replace(/\s+/g, ' ').trim();
    if (!row) return;
    if (row.length > 140 && depth < 2){
      rows.push(...textRows($, $ch, depth + 1));
    } else if (row.length >= 2 && row.length <= 140){
      rows.push(row);
    }
  });
  return rows;
}
/* Címsor (h1-h4, strong, vagy rövid "címsornak kinéző" div/span) utáni
   lista / sor-konténer / bekezdések begyűjtése, tartalom-validációval */
function collectAfterHeading($, headingRe, kind){
  let out = [];
  $('h1, h2, h3, h4, strong, b, div, span').each((_, el) => {
    if (out.length) return;
    const $el = $(el);
    const own = $el.clone().children().remove().end().text().replace(/\s+/g, ' ').trim();
    if (!own || own.length > 40 || !headingRe.test(own.toLowerCase())) return;
    let node = $el.next().length ? $el.next() : $el.parent().next();
    let hops = 0;
    while (node && node.length && hops < 8 && !out.length){
      if (node.is('h1, h2, h3, h4')) break;
      const lis = (node.is('ul, ol') ? node.find('> li') : node.find('ul li, ol li'))
        .map((_, li) => $(li).text().replace(/\s+/g, ' ').trim()).get()
        .filter(t => t && t.length <= 300 && !META_ROW_RE.test(t));
      if (kind === 'ings'){
        // csak akkor fogadjuk el, ha tényleg hozzávalóknak néznek ki
        if (lis.length >= 2 && lis.filter(looksIngredienty).length >= Math.max(2, Math.ceil(lis.length / 2))){
          out = lis; break;
        }
        if (node.is('div, section, article')){
          const rows = textRows($, node)
            .flatMap(splitCompoundRow)
            .flatMap(t => {
              const glued = t.match(GLUED_AMOUNT_RE);
              return glued ? [glued[1], glued[2]] : [t];
            })
            .filter(t => !META_ROW_RE.test(t));
          const cleanRows = cleanIngredientRows(rows);
          const numeric = cleanRows.filter(looksIngredienty).length;
          if (cleanRows.length >= 3 && numeric >= Math.floor(cleanRows.length / 2)){
            out = cleanRows; break;
          }
        }
      } else {
        // lépések: mondat-hosszú li-k vagy bekezdések, promó nélkül
        const longLis = cleanStepRows(lis).filter(t => t.length > 25);
        if (longLis.length >= 2){ out = longLis; break; }
        const ps = node.is('p') ? node : node.find('p');
        const texts = cleanStepRows(ps.map((_, p) => $(p).text().replace(/\s+/g, ' ').trim()).get())
          .filter(t => t.length > 30 && t.length < 600);
        if (texts.length >= 2){ out = texts; break; }
      }
      node = node.next(); hops++;
    }
  });
  return out;
}
function pageText($){
  $('script, style, nav, header, footer, aside, form, iframe, noscript').remove();
  const root = $('article').first().length ? $('article').first()
    : $('main').first().length ? $('main').first() : $('body');
  const parts = [];
  root.find('h1, h2, h3, p, li').each((_, el) => {
    const t = $(el).text().replace(/\s+/g, ' ').trim();
    if (t && t.length < 400) parts.push(t);
  });
  return [...new Set(parts)].join('\n').slice(0, 9000);
}
function fromReadability($){
  const ings = collectAfterHeading($, /hozzával|alapanyag|ingredient/, 'ings');
  const steps = collectAfterHeading($, /elkészít|készítés|lépés|így készül|instruction|method|direction/, 'steps');
  const title = $('meta[property="og:title"]').attr('content')
    || $('h1').first().text().replace(/\s+/g, ' ').trim()
    || $('title').text().trim() || null;
  const image = $('meta[property="og:image"]').attr('content') || null;
  if (ings.length >= 2){
    return {
      rawSourceType: 'readability',
      partial: false,
      title, image,
      servings: parseServings((pageText($).match(/(\d+)\s*(adag|főre|személyre)/i) || [])[0]),
      time: null,
      temp: tempFromText(steps.join(' ')),
      ingredients: ings.map(ingLine),
      steps,
      notes: '',
    };
  }
  // nincs lista-szintű adat — a nyers főszöveget adjuk vissza, a frontend parsere dolgozik vele
  return {
    rawSourceType: 'readability',
    partial: true,
    title, image,
    servings: null, time: null, temp: null,
    ingredients: [], steps: [],
    notes: '',
    extractedText: pageText($),
  };
}

/* ---------- 4) site-specifikus adapterek ----------
   Biztonsági háló: ha a generikus pipeline (schema/microdata/readability)
   hiányosat ad, ezek ismert selectorokkal pótolják a lyukakat. */

function selText($, sel){
  return [...new Set($(sel).map((_, el) => $(el).text().replace(/\s+/g, ' ').trim()).get().filter(Boolean))];
}
/* Gyerek-elemek szövege szóközzel fűzve ("40" + "dkg" + "Liszt" → "40 dkg Liszt") */
function joinedRows($, sel){
  return $(sel).map((_, el) => {
    const parts = $(el).children().map((_, c) => $(c).text().replace(/\s+/g, ' ').trim()).get().filter(Boolean);
    return parts.join(' ').trim();
  }).get().filter(Boolean);
}
const SITE_ADAPTERS = [
  {
    name: 'nosalty.hu',
    match: /(^|\.)nosalty\.hu$/i,
    extract($){
      return {
        ingredients: selText($, '.p-recipe__ingredients li'),
        steps: selText($, '.p-recipe__directions li, .p-recipe__directions p'),
      };
    },
  },
  {
    name: 'mindmegette.hu',
    match: /(^|\.)mindmegette\.hu$/i,
    extract($){
      // a hozzávaló-sorok SSR-ben vannak (.ingredients-meta), a lépések csak schemában
      return {
        ingredients: joinedRows($, '.ingredients .ingredients-meta'),
        steps: selText($, '.recipe-instructions li, .recipe-instructions p'),
      };
    },
  },
  {
    name: 'streetkitchen.hu',
    match: /(^|\.)streetkitchen\.hu$/i,
    extract($){
      // a hozzávalókat a generikus heading-kivonás hozza; itt az adag jön
      // a "Hozzávalók" címsor melletti "kettő főre" feliratból
      let servings = null;
      $('h1, h2, h3, h4, div').each((_, el) => {
        if (servings) return;
        const own = $(el).clone().children().remove().end().text().replace(/\s+/g, ' ').trim();
        if (own !== 'Hozzávalók') return;
        const nx = $(el).next().text().replace(/\s+/g, ' ').trim();
        const m = nx.match(/^(\S+)\s+főre$/);
        if (m) servings = m[0];
      });
      return { servings };
    },
  },
  {
    name: 'receptneked.hu',
    match: /(^|\.)receptneked\.hu$/i,
    extract($){
      return {
        ingredients: selText($, '#ingredients-list li, [itemprop="recipeIngredient"]'),
        steps: selText($, '[itemprop="recipeInstructions"] li, [itemprop="recipeInstructions"] p'),
      };
    },
  },
];
function applySiteAdapter($, host, data){
  const adapter = SITE_ADAPTERS.find(a => a.match.test(host));
  if (!adapter) return null;
  const needs = data.partial || data.ingredients.length < 2 || data.steps.length < 1
    || !data.servings || !data.time || !data.temp;
  if (!needs) return null;
  let used = false;
  try{
    const extra = adapter.extract($) || {};
    const exIngs = (extra.ingredients || []).filter(t => t && !META_ROW_RE.test(t));
    // "Elkészítése:" típusú fejléc-sorok és túl rövid töredékek kiszűrése
    const exSteps = cleanStepRows(extra.steps || []).filter(t => t.length > 15 && !/:\s*$/.test(t));
    if (data.ingredients.length < 2 && exIngs.length >= 2){
      data.ingredients = exIngs.map(ingLine); used = true;
    }
    if (data.steps.length < 1 && exSteps.length >= 1){
      data.steps = exSteps; used = true;
    }
    if (!data.servings && extra.servings){
      data.servings = parseServings(extra.servings); used = true;
    }
    if (!data.time && extra.time){ data.time = extra.time; used = true; }
    if (!data.temp && extra.temp){ data.temp = extra.temp; used = true; }
    if (used) data.partial = !(data.ingredients.length >= 2 && data.steps.length >= 1);
  }catch(e){ /* az adapter sose törje el az importot */ }
  return used ? adapter.name : null;
}

/* ---------- endpoint ---------- */

app.post('/api/import-recipe', async (req, res) => {
  const url = (req.body || {}).url;
  if (!url || !/^https?:\/\//i.test(String(url)))
    return res.status(400).json({ok: false, error: 'bad-url', message: 'Hibás vagy hiányzó URL.'});
  if (VIDEO_RE.test(url))
    return res.status(422).json({ok: false, error: 'video-url', message: 'Videólink — másold be a caption/leírás szövegét, abból importálunk.'});

  let html;
  try{
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    const r = await fetch(url, {headers: UA_HEADERS, redirect: 'follow', signal: ctrl.signal});
    clearTimeout(timer);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const ct = r.headers.get('content-type') || '';
    if (ct && !/html|xml|text/i.test(ct)) throw new Error('nem HTML tartalom (' + ct + ')');
    html = await r.text();
  }catch(e){
    const msg = e.name === 'AbortError' ? 'időtúllépés' : (e.message || 'ismeretlen hiba');
    return res.status(502).json({ok: false, error: 'fetch-failed', message: 'Nem sikerült letölteni az oldalt: ' + msg});
  }

  let $;
  try{ $ = cheerio.load(html); }
  catch(e){ return res.status(502).json({ok: false, error: 'parse-failed', message: 'Nem sikerült feldolgozni az oldalt.'}); }

  const warnings = [];
  let data = null;

  const ld = fromJsonLd($);
  if (ld && !ld.partial){
    data = ld;
  } else {
    const md = fromMicrodata($);
    if (md && !md.partial){
      data = md;
    } else {
      data = fromReadability($);
      // részleges schema/microdata metaadat beolvasztása (cím, kép, adag, idő)
      const partialMeta = ld || md;
      if (partialMeta){
        data.title = partialMeta.title || data.title;
        data.image = partialMeta.image || data.image;
        data.servings = data.servings || partialMeta.servings;
        data.time = data.time || partialMeta.time;
        data.notes = partialMeta.notes || data.notes;
        if (!data.partial) warnings.push('részleges strukturált adat + oldal-szöveg összefésülve');
      }
    }
  }

  let host = '';
  try{ host = new URL(url).hostname.replace('www.', ''); }catch(e){}

  // site-specifikus adapter: ismert oldalakon pótolja, amit a generikus kihagyott
  const siteAdapter = applySiteAdapter($, host, data);
  if (siteAdapter) warnings.push('site-adapter kiegészített: ' + siteAdapter);

  const nIngs = data.ingredients.length;
  const nSteps = data.steps.length;
  const nutrition = estimateNutrition(data.ingredients, data.servings, data.nutrition || null);
  if (nutrition.source === 'estimated' && nutrition.confidence !== 'magas')
    warnings.push(...nutrition.warnings);
  if (data.rawSourceType === 'readability') warnings.push('nincs teljes strukturált receptadat');
  if (nIngs > 0 && data.ingredients.filter(i => i.q == null).length >= Math.ceil(nIngs / 2))
    warnings.push('mennyiségek becsültek');
  if (nSteps > 0 && nSteps < 3) warnings.push('lépéseket ellenőrizd');
  if (!data.temp && /sütő|oven|bake|tepsi/i.test(data.steps.join(' '))) warnings.push('hőfok nem található');

  let importConfidence = 'alacsony';
  if ((data.rawSourceType === 'schema' || data.rawSourceType === 'microdata') && nIngs >= 2 && nSteps >= 1 && !siteAdapter)
    importConfidence = 'magas';
  else if (nIngs >= 2 && nSteps >= 1)
    importConfidence = 'közepes';

  res.json({
    ok: true,
    title: cleanTitle(data.title),
    image: data.image,
    sourceUrl: url,
    sourceLabel: host,
    servings: data.servings ?? null,
    time: data.time ?? null,
    temp: data.temp ?? null,
    ingredients: data.ingredients,
    steps: data.steps,
    notes: data.notes || '',
    importConfidence,
    warnings: [...new Set(warnings)],
    rawSourceType: data.rawSourceType,
    siteAdapter: siteAdapter || null,
    nutrition,
    extractedText: data.extractedText || null,
  });
});

app.listen(PORT, () => {
  console.log('Konyhamemória fut: http://localhost:' + PORT);
});
