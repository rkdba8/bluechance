// Mac mini M6 Coolblue Deuxième Chance watcher.
// Fail closed: ambiguous markup is NOT an availability signal.
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PRODUCT_URL = 'https://www.coolblue.be/fr/produit/985432/apple-mac-mini-2026-m6-16-go-256-go.html';
const PRODUCT_ID = '985432';
const STATE_FILE = path.join(__dirname, '.mac-mini-alert-state.json');
const DEBUG = process.env.DEBUG === 'true';
const DRY_RUN = process.env.DRY_RUN === 'true';

function fetchPage(url, redirects = 5) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; StockMonitor/1.0; +https://github.com/rkdba8/bluechance)',
      'Accept': 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'fr-BE,fr;q=0.9,nl;q=0.7',
      'Cache-Control': 'no-cache'
    }}, response => {
      if ([301,302,303,307,308].includes(response.statusCode) && response.headers.location) {
        response.resume();
        if (!redirects) return reject(new Error('Too many redirects'));
        const next = new URL(response.headers.location, url);
        if (next.hostname !== 'www.coolblue.be' || next.protocol !== 'https:') {
          return reject(new Error('Unexpected redirect host'));
        }
        return resolve(fetchPage(next.href, redirects - 1));
      }
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { body += chunk; if (body.length > 4_000_000) req.destroy(new Error('Page too large')); });
      response.on('end', () => resolve({status:response.statusCode, body, url}));
    });
    req.setTimeout(18000, () => req.destroy(new Error('Coolblue timeout')));
    req.on('error', reject);
  });
}

function extractOffers(html, base) {
  const cleaned = html.replace(/\\u002F/gi, '/').replace(/\\\//g, '/').replace(/&amp;/g, '&');
  const matches = cleaned.match(/(?:https:\/\/www\.coolblue\.be)?\/fr\/(?:produit-deuxieme-chance\/\d+|deuxieme-chance-produit\/\d+\/\d+)(?:[?#][^\s"'<>]*)?/gi) || [];
  const offers = new Set();
  for (const match of matches) {
    const url = new URL(match, base);
    if (url.hostname === 'www.coolblue.be' && url.protocol === 'https:') {
      offers.add(url.origin + url.pathname);
    }
  }
  return [...offers];
}

function plain(html) {
  return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi,' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ').replace(/&eacute;/g, 'é')
    .replace(/\s+/g,' ').trim();
}

function condition(html) {
  const parts = html.match(/<input\b[^>]*>/gi) || [];
  let undamaged = false;
  let damaged = false;
  for (const tag of parts) {
    const disabled = /(?:^|\s)disabled(?:\s|=|>)|\baria-disabled\s*=\s*["']true/i.test(tag);
    if (disabled) continue;
    if (/value=["']likeNew["']|aria-label=["'](?:Non abimé|Non abîmé|Non endommagé|Undamaged)["']/i.test(tag)) undamaged = true;
    if (/value=["'](?:damaged|visiblyDamaged)["']|aria-label=["'](?:Endommagé|Visiblement endommagé|Damaged)["']/i.test(tag)) damaged = true;
  }
  return {undamaged, damaged};
}

function confirmedOffer(html, url) {
  const text = plain(html);
  if (!/Mac mini/i.test(text) || !/\bM6\b/i.test(text) ||
      !/16\s*(?:Go|GB)/i.test(text) || !/256\s*(?:Go|GB)/i.test(text)) return null;

  // A stock option needs a distinct, identifiable selection. Never infer both
  // conditions from controls shown in an overview, nor use the new-product cart.
  const inputs = html.match(/<input\b[^>]*>/gi) || [];
  const selected = inputs.filter(tag => /\bchecked(?:\s|=|>)/i.test(tag));
  const eligible = selected.filter(tag => !/(?:^|\s)disabled(?:\s|=|>)/i.test(tag) &&
      !/\baria-disabled\s*=\s*["']true/i.test(tag));
  let undamaged = eligible.some(tag => /value=["']likeNew["']|aria-label=["'](?:Non abimé|Non abîmé|Non endommagé|Undamaged)["']/i.test(tag));
  let damaged = eligible.some(tag => /value=["'](?:damaged|visiblyDamaged)["']|aria-label=["'](?:Endommagé|Visiblement endommagé|Damaged)["']/i.test(tag));
  // On individual offer URLs, use a displayed condition only when the page
  // contains precisely one condition, not multiple selectable variants.
  if (!undamaged && !damaged && /\/fr\/(?:produit-deuxieme-chance\/\d+|deuxieme-chance-produit\/985432\/\d+)/.test(url)) {
    const choices = condition(html);
    if (choices.undamaged !== choices.damaged) {
      undamaged = choices.undamaged;
      damaged = choices.damaged;
    }
  }
  if (undamaged === damaged) return null;

  const buttons = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/gi) || [];
  const buyable = buttons.some(tag =>
    !/<button\b[^>]*\bdisabled(?:\s|=|>)/i.test(tag) &&
    !/<button\b[^>]*\baria-disabled=["']true/i.test(tag) &&
    /(?:Dans mon panier|Ajouter au panier|Add to cart|In winkelwagen)/i.test(plain(tag)));
  if (!buyable) return null;

  // An exact unique structured price is required: catalog or financing prices
  // are not usable for a second-chance alert.
  const explicit = [...html.matchAll(/itemprop=["']price["'][^>]*content=["'](\d+(?:[.,]\d{1,2})?)["']|content=["'](\d+(?:[.,]\d{1,2})?)["'][^>]*itemprop=["']price["']/gi)]
    .map(x => Number((x[1] || x[2]).replace(',','.')));
  const prices = [...new Set(explicit.filter(x=>x>0))];
  if (prices.length !== 1) return null;
  return {url, price:prices[0], undamaged, damaged};
}

function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return {sent:{}}; throw e; }
}
function saveState(state) { fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2)+'\n'); }
function fingerprint(o, type) { return crypto.createHash('sha256').update([o.url,type,o.price].join('|')).digest('hex'); }

function telegram(message) {
  return new Promise((resolve,reject) => {
    const token = process.env.TELEGRAM_TOKEN, chat = process.env.TELEGRAM_CHAT_ID;
    if (!token || !chat) return reject(new Error('Missing TELEGRAM_TOKEN or TELEGRAM_CHAT_ID'));
    const bytes = Buffer.from(JSON.stringify({chat_id:chat,text:message,disable_web_page_preview:false}));
    const req = https.request({hostname:'api.telegram.org',path:'/bot'+token+'/sendMessage',method:'POST',
      headers:{'Content-Type':'application/json','Content-Length':bytes.length}}, res => {
      let body=''; res.on('data',x=>body+=x);
      res.on('end',()=>res.statusCode>=200&&res.statusCode<300&&JSON.parse(body).ok ? resolve() : reject(new Error('Telegram response '+res.statusCode)));
    });
    req.setTimeout(12000,()=>req.destroy(new Error('Telegram timeout')));
    req.on('error',reject); req.end(bytes);
  });
}

async function main() {
  const root = await fetchPage(PRODUCT_URL);
  if (root.status !== 200) throw new Error('Product page HTTP '+root.status);
  const urls = extractOffers(root.body, PRODUCT_URL)
    .filter(url=>!url.includes('/deuxieme-chance-produit/') || url.includes('/'+PRODUCT_ID+'/'));
  // Coolblue also sometimes exposes an overview page instead of individual offers.
  const overview = 'https://www.coolblue.be/fr/deuxieme-chance-produit/'+PRODUCT_ID;
  if (root.body.includes('/fr/deuxieme-chance-produit/'+PRODUCT_ID)) {
    const r = await fetchPage(overview);
    if (r.status===200) urls.push(...extractOffers(r.body, overview));
  }
  const unique = [...new Set(urls)];
  const offers = [];
  for (const url of unique) {
    const response = await fetchPage(url);
    if (response.status !== 200) { console.log('Unverifiable',url,response.status); continue; }
    const offer = confirmedOffer(response.body, url);
    if (offer) offers.push(offer);
    else console.log('No verified purchasable variant:',url);
  }
  const sorted = offers.sort((a,b)=>Number(b.undamaged)-Number(a.undamaged));
  const state = loadState();
  for (const o of sorted) {
    for (const [condition, available] of [['Non endommagé',o.undamaged],['Endommagé',o.damaged]]) {
      if (!available) continue;
      const hash=fingerprint(o,condition);
      if (state.sent[hash]) continue;
      const message = '🖥️ Mac mini M6 16 Go / 256 Go — Deuxième Chance\n'
        + 'État : '+condition+'\nPrix : '+o.price.toFixed(2)+' €\n'+o.url;
      if (DRY_RUN) console.log('[DRY RUN]',message);
      else {
        await telegram(message);
        state.sent[hash] = new Date().toISOString();
        saveState(state);
        console.log('Telegram delivered:',condition,o.url);
      }
    }
  }
  if (!sorted.length) console.log('No confirmed purchasable second-chance offer.');
  if (DEBUG) console.log('Offer candidates:',unique.length,'verified:',sorted.length);
}
if (require.main === module) main().catch(e=>{ console.error(e); process.exitCode=1; });
module.exports = {extractOffers, condition, confirmedOffer};
