function plain(html) {
  return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi,' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ').replace(/&eacute;/g, 'é')
    .replace(/\s+/g,' ').trim();
}

function isOfferUrl(url, id) {
  const u = new URL(url);
  return u.hostname === 'www.coolblue.be' && u.protocol === 'https:' &&
    new RegExp('^/fr/deuxieme-chance-produit/'+id+'/\\d+/?$').test(u.pathname);
}
function currentPrice(html) {
  const prices = new Set();
  for (const tag of html.match(/<[^>]+>/g) || []) {
    if (!/itemprop=["']price["']/i.test(tag)) continue;
    const m=tag.match(/content=["'](\d+(?:[.,]\d{1,2})?)["']/i);
    if (m) prices.add(Number(m[1].replace(',','.')));
  }
  if (!prices.size) {
    for (const m of html.matchAll(/<p\b[^>]*class=["'][^"']*webshop-layout-(?:pszl8z|dm6iwq)[^"']*["'][^>]*>([\s\S]*?)<\/p>/gi)) {
      const t=plain(m[1]).replace(/\s/g,'');
      const p=t.match(/^€(\d+(?:[.,]\d{2})?)(?:,-)?$/);
      if (p) prices.add(Number(p[1].replace(',','.')));
    }
  }
  return prices.size === 1 && [...prices][0] > 0 ? [...prices][0] : null;
}

module.exports = {plain, isOfferUrl, currentPrice};
