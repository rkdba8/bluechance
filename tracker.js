const https = require('https');
const fs = require('node:fs');
const {currentPrice, isOfferUrl} = require('./coolblue-utils');
const STATE = 'dyson-seen.json';
const DRY_RUN = process.env.DRY_RUN === 'true';

const PRODUCT_NAME =
  'Dyson Airwrap Co-anda 2x Straight + Wavy Limited Edition Amber Silk';

const PRODUCT_URL =
  'https://www.coolblue.be/fr/produit/968429/dyson-airwrap-co-anda-2x-straight-wavy-limited-edition-amber-silk.html';

const TELEGRAM_TOKEN = process.env.TELEGRAM_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;

const DEBUG = process.env.DEBUG === 'true';

function fetchPage(url, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    const request = https.get(
      url,
      {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
          Accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'fr-BE,fr;q=0.9,nl;q=0.7,en;q=0.5',
          'Cache-Control': 'no-cache',
          Pragma: 'no-cache'
        }
      },
      res => {
        const isRedirect = [301, 302, 303, 307, 308].includes(
          res.statusCode
        );

        if (isRedirect && res.headers.location) {
          res.resume();

          if (redirectsLeft <= 0) {
            reject(new Error('Trop de redirections'));
            return;
          }

          const nextUrl = new URL(res.headers.location, url);
          if (nextUrl.hostname !== 'www.coolblue.be' || nextUrl.protocol !== 'https:') return reject(new Error('Unexpected redirect'));


          console.log(
            `Redirection (${res.statusCode}) vers : ${nextUrl}`
          );

          resolve(fetchPage(nextUrl, redirectsLeft - 1));
          return;
        }

        let body = '';

        res.setEncoding('utf8');

        res.on('data', chunk => {
          body += chunk;
        });

        res.on('end', () => {
          resolve({
            statusCode: res.statusCode,
            body,
            finalUrl: url
          });
        });
      }
    );

    request.setTimeout(15000, () => {
      request.destroy(new Error('Timeout Coolblue'));
    });

    request.on('error', reject);
  });
}

/**
 * Cherche les URL Deuxième Chance.
 *
 * Coolblue utilise actuellement notamment :
 *
 * /fr/produit-deuxieme-chance/3051786
 *
 * qui peut ensuite rediriger vers :
 *
 * /fr/deuxieme-chance-produit/969442/3055275
 */
function extractSecondChanceUrls(html, baseUrl) {
  const urls = new Set();

  // Cherche d'abord les href normaux, relatifs OU absolus.
  const hrefRegex =
    /href=["']([^"']*(?:produit-deuxieme-chance|deuxieme-chance-produit)[^"']*)["']/gi;

  for (const match of html.matchAll(hrefRegex)) {
    const href = match[1].replace(/&amp;/g, '&');

    try {
      const absolute = new URL(href, baseUrl).toString();

      if (
        /\/fr\/(?:produit-deuxieme-chance\/\d+|deuxieme-chance-produit\/\d+\/\d+)/i.test(
          absolute
        )
      ) {
        urls.add(absolute);
      }
    } catch (_) {
      // URL invalide : on ignore.
    }
  }

  // Fallback si Coolblue met l'URL dans du JSON / JavaScript.
  const rawRegex =
    /(?:https:\/\/www\.coolblue\.be)?\/fr\/(?:produit-deuxieme-chance\/\d+|deuxieme-chance-produit\/\d+\/\d+)/gi;

  for (const match of html.matchAll(rawRegex)) {
    try {
      urls.add(new URL(match[0], baseUrl).toString());
    } catch (_) {}
  }

  return [...urls];
}

/**
 * Coolblue représente actuellement les états avec des inputs.
 *
 * On cherche :
 * value="likeNew"
 *
 * ou :
 * aria-label="Non abimé"
 *
 * Puis on vérifie que l'input n'est PAS disabled.
 */
function inspectLikeNew(html) {
  const inputTags =
    html.match(/<input\b[^>]*>/gi) || [];

  const candidates = inputTags.filter(
    tag =>
      /value=["']likeNew["']/i.test(tag) ||
      /aria-label=["'](?:Non ab[iî]m(?:é|e|&eacute;)|Non endommagé)["']/i.test(tag)
  );

  if (candidates.length === 0) {
    return {
      present: false,
      available: false,
      tags: []
    };
  }

  const enabled = candidates.filter(
    tag =>
      !/\sdisabled(?:\s*=|\s|\/?>)|\saria-disabled\s*=\s*["']true/i.test(tag)
  );

  return {
    present: true,
    available: enabled.length > 0,
    tags: candidates
  };
}

function sendTelegramMessage(text) {
  return new Promise((resolve, reject) => {
    if (!TELEGRAM_TOKEN || !TELEGRAM_CHAT_ID) {
      reject(
        new Error(
          'TELEGRAM_TOKEN ou TELEGRAM_CHAT_ID manquant'
        )
      );
      return;
    }

    const data = JSON.stringify({
      chat_id: TELEGRAM_CHAT_ID,
      text,
      disable_web_page_preview: false
    });

    const req = https.request(
      {
        hostname: 'api.telegram.org',
        path: `/bot${TELEGRAM_TOKEN}/sendMessage`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(data)
        }
      },
      res => {
        let responseBody = '';

        res.setEncoding('utf8');

        res.on('data', chunk => {
          responseBody += chunk;
        });

        res.on('end', () => {
          if (
            res.statusCode >= 200 &&
            res.statusCode < 300
          ) {
            console.log(
              '✅ Notification Telegram envoyée.'
            );
            resolve();
          } else {
            reject(
              new Error(
                `Telegram HTTP ${res.statusCode}: ${responseBody}`
              )
            );
          }
        });
      }
    );

    req.setTimeout(10000, () => {
      req.destroy(new Error('Timeout Telegram'));
    });

    req.on('error', reject);

    req.write(data);
    req.end();
  });
}

function logPrices(html, label) {
  const values = new Set();
  for (const tag of html.match(/<[^>]+>/g) || []) {
    if (!/itemprop=["']price["']/i.test(tag)) continue;
    const match = tag.match(/content=["'](\d+(?:[.,]\d+)?)["']/i);
    if (match) values.add(match[1]);
  }
  if (!values.size) {
    for (const match of html.matchAll(/<p\b[^>]*class=["'][^"']*webshop-layout-(?:pszl8z|dm6iwq)[^"']*["'][^>]*>([\s\S]*?)<\/p>/gi)) {
      const plain = match[1].replace(/<[^>]*>/g, '').trim();
      const price = plain.match(/^€\s*(\d+(?:[.,]\d{2})?)(?:,-)?$/);
      if (price) values.add(price[1]);
    }
  }
  console.log(label + ': ' + (values.size ? [...values].join(' / ') + ' EUR (prix structurés détectés)' : 'prix non détecté'));
}

async function run() {
  if (!DRY_RUN && (!TELEGRAM_TOKEN || !TELEGRAM_CHAT_ID)) throw new Error('Missing Telegram configuration');
  const seen = new Set(fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE,'utf8')) : []);
  console.log(`🔎 Vérification : ${PRODUCT_NAME}`);
  console.log(`URL : ${PRODUCT_URL}`);

  const productResponse =
    await fetchPage(PRODUCT_URL);

  console.log(
    `HTTP fiche produit : ${productResponse.statusCode}`
  );

  if (productResponse.statusCode !== 200) {
    throw new Error(
      `Coolblue a répondu HTTP ${productResponse.statusCode}`
    );
  }

  logPrices(productResponse.body, 'Prix neuf');
  const secondChanceUrls =
    extractSecondChanceUrls(
      productResponse.body,
      PRODUCT_URL
    );

  const overview = 'https://www.coolblue.be/fr/deuxieme-chance-produit/968429';
  if (productResponse.body.includes('/fr/deuxieme-chance-produit/968429')) {
    const page = await fetchPage(overview);
    if (page.statusCode !== 200 && page.statusCode !== 404) throw new Error('Overview HTTP '+page.statusCode);
    if (page.statusCode === 200) secondChanceUrls.push(...extractSecondChanceUrls(page.body, overview));
  }
  if (DEBUG) {
    console.log(
      'Liens Deuxième Chance trouvés :',
      secondChanceUrls
    );
  }

  if (secondChanceUrls.length === 0) {
    console.log(
      '❌ Aucun exemplaire Deuxième Chance actuellement relié à cette fiche.'
    );
    return;
  }

  console.log(
    `✅ ${secondChanceUrls.length} lien(s) Deuxième Chance trouvé(s).`
  );

  let errors = 0;
  for (const url of new Set(secondChanceUrls)) {
    if (new URL(url).hostname !== 'www.coolblue.be') continue;
    if (url.includes('/deuxieme-chance-produit/') && !isOfferUrl(url,'968429')) continue;
    console.log(`Inspection : ${url}`);

    let scResponse;
    try { scResponse = await fetchPage(url); } catch (e) { errors++; console.warn(e.message); continue; }

    console.log(
      `HTTP Deuxième Chance : ${scResponse.statusCode}`
    );

    console.log(
      `URL finale : ${scResponse.finalUrl}`
    );

    if (scResponse.statusCode !== 200) {
      if (![404,410].includes(scResponse.statusCode)) errors++;
      console.warn('Inspection impossible : disponibilité inconnue');
      continue;
    }

    if (!isOfferUrl(scResponse.finalUrl,'968429')) continue;
    const heading = scResponse.body.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    if (!heading || !/Dyson[\s\S]*?Airwrap/i.test(heading[1])) continue;
    const buttons = scResponse.body.match(/<button\b[^>]*>[\s\S]*?<\/button>/gi) || [];
    if (!buttons.some(b=>!/<button\b[^>]*\s(?:disabled(?:\s|=|\/?>)|aria-disabled\s*=\s*["']true)/i.test(b) && /Dans mon panier|Ajouter au panier/i.test(b.replace(/<[^>]*>/g,' ')))) continue;
    logPrices(scResponse.body, 'Prix Deuxième Chance');
    const state =
      inspectLikeNew(scResponse.body);

    if (DEBUG) {
      console.log(
        'État Non abimé :',
        state
      );
    }

    if (!state.present) {
      console.log(
        'Option "Non abimé" introuvable.'
      );
      continue;
    }

    if (!state.available) {
      console.log(
        'Option "Non abimé" présente mais indisponible.'
      );
      continue;
    }

    console.log(
      '🎉🎉🎉 NON ABIMÉ DISPONIBLE !'
    );

    const price = currentPrice(scResponse.body);
    const final = new URL(scResponse.finalUrl);
    const canonical = final.origin + final.pathname.replace(/\/$/,'');
    const key = canonical + ':' + (price ?? 'unknown');
    if (seen.has(key)) continue;
    const message = '🎉 DYSON AIRWRAP NON ABIMÉ DISPONIBLE !\n\n' + PRODUCT_NAME +
      '\nPrix : '+(price === null ? 'à vérifier' : price.toFixed(2)+' €')+'\n'+canonical;
    if (DRY_RUN) console.log('[DRY RUN]',message);
    else {
      await sendTelegramMessage(message);
      seen.add(key);
      fs.writeFileSync(STATE,JSON.stringify([...seen].sort())+'\n');
    }
  }

  if (errors) throw new Error('Incomplete stock check: '+errors+' failed candidate(s)');
  console.log('Fin du contrôle Dyson.');
}

run().catch(error => {
  console.error('❌ Erreur :', error);
  process.exitCode = 1;
});
