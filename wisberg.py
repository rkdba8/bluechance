import os, re, json, pathlib, urllib.request, urllib.parse
from bs4 import BeautifulSoup
URL = "https://www.coolblue.be/fr/machines-a-laver/capacite-de-lavage-de-9-kg/merk:wisberg?trier=prix-les-moins-chers"
STATE = pathlib.Path("wisberg-seen.json")
DRY_RUN = os.environ.get('DRY_RUN') == 'true'
def fetch(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent":"Mozilla/5.0","Accept-Language":"fr-BE,fr;q=0.9"}), timeout=25) as r:
        body=r.read()
        print(f"HTTP {r.status} — {len(body)} octets — {url}")
        soup=BeautifulSoup(body, "html.parser")
        soup.source_url=r.geturl()
        return soup
def prices(text):
    return [float(x.replace(" ","").replace("\u202f","").replace(",",".")) for x in re.findall(r"(?:€\s*)?(\d{2,4}(?:[,.]\d{2})?)\s*(?:€|,-|,–)", text)]
def current_prices(soup):
    nodes=soup.select('[itemprop="price"], [data-testid="sales-price"], .sales-price__current')
    values=set()
    for node in nodes:
        raw=node.get("content")
        if raw and re.fullmatch(r"\d+(?:[.,]\d+)?",raw): values.add(float(raw.replace(",",".")))
        else: values.update(prices(node.get_text(" ",strip=True)))
    if not values:
        for node in soup.select("p.webshop-layout-pszl8z > span.webshop-layout-1070vyg, p.webshop-layout-dm6iwq > span.webshop-layout-1070vyg"):
            raw=node.get_text(" ",strip=True)
            m=re.fullmatch(r"€\s*(\d[\d .\u202f]*)(?:\s*,\s*(-|\d{2}))?",raw)
            if m:
                whole=re.sub(r"\D","",m.group(1))
                values.add(float(whole+"."+ (m.group(2) if m.group(2) and m.group(2)!="-" else "00")))
    return values
def links(soup, base, pattern):
    return {urllib.parse.urljoin(base,a["href"]) for a in soup.select("a[href]") if re.search(pattern,a["href"]) and urllib.parse.urlparse(urllib.parse.urljoin(base,a["href"])).hostname=="www.coolblue.be"}
def send(message):
    token=os.environ["TELEGRAM_TOKEN"]
    data=json.dumps({"chat_id":os.environ["TELEGRAM_CHAT_ID"],"text":message}).encode()
    with urllib.request.urlopen(urllib.request.Request("https://api.telegram.org/bot"+token+"/sendMessage",data=data,headers={"Content-Type":"application/json"}),timeout=15) as r:
        if not json.load(r).get("ok"): raise RuntimeError("Telegram rejected message")
seen=set(json.loads(STATE.read_text())) if STATE.exists() else set()
listing=fetch(URL)
products=links(listing,URL,r"/fr/produit/\d+/[^?#]*wisberg")
print("Wisberg product links:",len(products))
if not DRY_RUN and not all(os.environ.get(k) for k in ("TELEGRAM_TOKEN","TELEGRAM_CHAT_ID")): raise RuntimeError("Missing Telegram secrets")
if not products: raise RuntimeError("No Wisberg product links found; inspect listing structure")
# Listing prices are diagnostic only: last full purchase price before monthly financing.
for card in listing.select(".product-card-price-group-slice"):
    label=card.get_text(" ",strip=True)
    full=re.findall(r"€\s*(\d[\d .\u202f]*)\s*,-",label.split(" par mois")[0])
    print("Prix catalogue:",label.split("€")[0].strip(),full[-1].strip()+" EUR" if full else "non détecté")
for product in sorted(products):
    page=fetch(product)
    title=page.h1.get_text(" ",strip=True) if page.h1 else ""
    if not re.search("wisberg",title,re.I):
        print("WARNING: unexpected product title",repr(title),product)
        continue
    print(title,"— voir prix catalogue ci-dessus")
    offers=links(page,product,r"/fr/(?:produit-deuxieme-chance/\d+|deuxieme-chance-produit/\d+/\d+)")
    product_id=re.search(r"/fr/produit/(\d+)",product).group(1)
    overview=urllib.parse.urljoin(product,"/fr/deuxieme-chance-produit/"+product_id)
    if any(urllib.parse.urlparse(a["href"]).path.rstrip("/")=="/fr/deuxieme-chance-produit/"+product_id for source in (listing,page) for a in source.select("a[href]")):
        print("Page Deuxième Chance détectée:",overview)
        overview_page=fetch(overview)
        found=links(overview_page,overview,r"/fr/(?:produit-deuxieme-chance/\d+|deuxieme-chance-produit/\d+/\d+)")
        print("Liens offres individuelles sur page Deuxième Chance:",len(found))
        offers.update(found)
        if not found:
            print("WARNING: page Deuxième Chance sans lien individuel reconnu; disponibilité non confirmée")
    # Also detect offer paths embedded in page JSON, as in the existing Dyson tracker.
    for path in re.findall(r"/fr/(?:produit-deuxieme-chance/\d+|deuxieme-chance-produit/\d+/\d+)", str(page).replace("\\/","/")):
        offers.add(urllib.parse.urljoin(product,path))
    print(title,"second chance links:",len(offers))
    for offer in sorted(offers):
        detail=fetch(offer)
        final=urllib.parse.urlparse(detail.source_url)
        if final.hostname!="www.coolblue.be" or not re.fullmatch(r"/fr/deuxieme-chance-produit/"+product_id+r"/\d+/?",final.path):
            print("WARNING: offer redirected outside exact product; no alert")
            continue
        detail_title=detail.h1.get_text(" ",strip=True) if detail.h1 else ""
        if not detail_title or not re.search("wisberg",detail_title,re.I):
            print("WARNING: unexpected offer title; no alert")
            continue
        # Only accept a single unambiguous price from explicit current-price markup.
        values=current_prices(detail)
        print("Offer",offer,"current price candidates",sorted(values))
        if len(values)!=1:
            print("WARNING: ambiguous or missing offer price; no alert sent")
            continue
        price=next(iter(values))
        available=any(re.search(r"ajouter au panier|dans le panier|dans mon panier|commander",b.get_text(" ",strip=True),re.I) and not b.has_attr("disabled") and b.get("aria-disabled")!="true" for b in detail.select("button"))
        print("Bouton achat détecté:",available,"— seuil 325 EUR:",0<price<=325)
        if price>325 or price<=0 or not available: continue
        key=re.sub(r"[?#].*","",offer)+":"+str(price)
        if key in seen:
            print("Déjà notifié")
            continue
        message=f"🧺 Wisberg 9 kg — Deuxième Chance\n{title}\n{price:.2f} €\n{offer}"
        if DRY_RUN:
            print("[DRY RUN]",message)
            continue
        send(message)
        print("Telegram envoyé")
        seen.add(key)
        STATE.write_text(json.dumps(sorted(seen)))
print("Check complete")
