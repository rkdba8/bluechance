const test = require('node:test');
const assert = require('node:assert/strict');
const {extractOffers, confirmedOffer} = require('./mac-mini-tracker');
const url = 'https://www.coolblue.be/fr/deuxieme-chance-produit/985432/3058001';
function sample(variant, extras='') {
  return `<html><h1>Apple Mac mini 2026 M6 16 Go 256 Go</h1>
   <input type="radio" value="${variant}" checked>
   <button>Dans mon panier</button><meta itemprop="price" content="799.00">
   ${extras}</html>`;
}
test('finds second chance product links', () => {
  const links=extractOffers('<a href="/fr/deuxieme-chance-produit/985432/3058001">offre</a>',url);
  assert.deepEqual(links,[url]);
});
test('accepts a selected undamaged offer with unique price and cart',()=>{
  const o=confirmedOffer(sample('likeNew'),url);
  assert.equal(o.undamaged,true); assert.equal(o.damaged,false); assert.equal(o.price,799);
});
test('accepts selected damaged offer independently',()=>{
  const o=confirmedOffer(sample('damaged'),url);
  assert.equal(o.undamaged,false); assert.equal(o.damaged,true);
});
test('rejects disabled option',()=>{
  assert.equal(confirmedOffer(sample('likeNew').replace('checked>','checked disabled>'),url),null);
});
test('rejects disabled cart button',()=>{
  assert.equal(confirmedOffer(sample('likeNew').replace('<button>','<button disabled>'),url),null);
});
test('does not invent a price when ambiguous',()=>{
  assert.equal(confirmedOffer(sample('likeNew','<meta itemprop="price" content="922.00">'),url).price,null);
});
test('rejects ambiguous conditions',()=>{
  assert.equal(confirmedOffer(sample('likeNew','<input type="radio" value="damaged" checked>'),url),null);
});
test('rejects non-matching Mac model',()=>{
  assert.equal(confirmedOffer(sample('likeNew').replace('M6','M4'),url),null);
});
test('rejects normal product page without condition',()=>{
  assert.equal(confirmedOffer(sample('other'),'https://www.coolblue.be/fr/produit/985432/mac-mini.html'),null);
});

test('rejects new-product redirect even if conditions exist',()=>assert.equal(confirmedOffer(sample('likeNew'),'https://www.coolblue.be/fr/produit/985432/mac-mini.html'),null));
test('unknown price does not suppress confirmed stock',()=>assert.equal(confirmedOffer(sample('likeNew').replace('<meta itemprop="price" content="799.00">',''),url).price,null));
test('recognizes alternative structured price markup',()=>assert.equal(confirmedOffer(sample('likeNew').replace('<meta itemprop="price" content="799.00">','<p class="webshop-layout-pszl8z">€ 749,-</p>'),url).price,749));
test('rejects aria-disabled cart',()=>assert.equal(confirmedOffer(sample('likeNew').replace('<button>','<button aria-disabled="true">'),url),null));
