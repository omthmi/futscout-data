# 선수 위키피디아(영어) 월별 조회수 -> 가치 모델의 '화제성' 재료 (잠재력 대신 쓰는 신호)
#  1) Wikidata: 생년(1983~2011)별로 축구 선수 + 영어 위키 문서 + 생년월일 (한 달에 한 번)
#  2) 우리 선수와 짝짓기: 생년월일 같고 이름(성) 겹치면 -> state/wiki_pv_map.json {ea:{EA번호:문서}, es:{ESPN번호:문서}}
#  3) Wikimedia 공식 조회수 API로 월별 조회수 -> state/wiki_views.json {문서: {YYYYMM: 수}}  (새 달만 추가로 받음)
# 위키미디어 규칙: User-Agent에 연락처, 초당 몇 건 이내. 실행: python tools/wiki_views.py
import json, os, re, sys, time, unicodedata, urllib.parse, urllib.request, datetime
UA = "FutScout/3.0 (https://github.com/omthmi/futscout-data; personal football app; player page views)"
ST = "state"; os.makedirs(f"{ST}/wiki_players", exist_ok=True)
def get(url, tries=4):
    for a in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"}), timeout=90) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code == 404: return None
            if e.code == 429: time.sleep(30 * (a + 1)); continue
            time.sleep(5 * (a + 1))
        except Exception:
            time.sleep(5 * (a + 1))
    return None
def norm(s):
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z ]", " ", s)
def toks(s): return {t for t in norm(s).split() if len(t) > 1}

# 1) Wikidata (생년별, 30일마다 새로)
SPARQL = """SELECT ?p ?dob ?label ?art WHERE {{ ?p wdt:P106 wd:Q937857; wdt:P569 ?dob.
 FILTER(?dob >= "{y}-01-01T00:00:00Z"^^xsd:dateTime && ?dob < "{y1}-01-01T00:00:00Z"^^xsd:dateTime)
 ?art schema:about ?p; schema:isPartOf <https://en.wikipedia.org/>.
 OPTIONAL {{ ?p rdfs:label ?label FILTER(lang(?label)="en") }} }}"""
wp = {}
for y in range(1983, 2012):
    f = f"{ST}/wiki_players/{y}.json"
    if os.path.exists(f) and time.time() - os.path.getmtime(f) < 30 * 86400 and os.path.getsize(f) > 100:
        rows = json.load(open(f))
    else:
        q = urllib.parse.urlencode({"query": SPARQL.format(y=y, y1=y + 1), "format": "json"})
        d = get("https://query.wikidata.org/sparql?" + q)
        if not d: print("sparql fail", y); rows = json.load(open(f)) if os.path.exists(f) else []
        else:
            rows = []
            for b in d["results"]["bindings"]:
                art = urllib.parse.unquote(b["art"]["value"].rsplit("/wiki/", 1)[-1])
                rows.append([b["dob"]["value"][:10], art, b.get("label", {}).get("value", art.replace("_", " "))])
            json.dump(rows, open(f, "w"))
        time.sleep(2)
    for dob, art, lab in rows: wp.setdefault(dob, []).append((art, lab))
print("wikidata players with enwiki:", sum(len(v) for v in wp.values()))

# 2) 짝짓기
def match(dob, names):
    c = wp.get(dob or "", [])
    if not c: return None
    want = set().union(*[toks(n) for n in names if n]) if names else set()
    best, bs = None, 0
    for art, lab in c:
        t = toks(lab) | toks(art.replace("_", " ").split("(")[0])
        s = len(t & want)
        if s > bs: best, bs = art, s
    return best if bs >= 1 else None
ea = json.load(open("ea_index.json"))["players"]
eall = json.load(open(f"{ST}/ea_all.json"))["players"] if os.path.exists(f"{ST}/ea_all.json") else {}
M = {"ea": {}, "es": {}}
for es, p in ea.items():
    a = match((p.get("birth") or "")[:10], [p.get("first", "") + " " + p.get("last", ""), p.get("common"), p.get("last")])
    if a: M["es"][es] = a
for k, p in eall.items():
    a = match((p.get("birth") or "")[:10], [(p.get("first") or "") + " " + (p.get("last") or ""), p.get("common"), p.get("last")])
    if a: M["ea"][k] = a
json.dump(M, open(f"{ST}/wiki_pv_map.json", "w"), separators=(",", ":"))
print(f"matched: espn {len(M['es'])}/{len(ea)}  ea_all {len(M['ea'])}/{len(eall)}")

# 3) 조회수 (월별, 2024-06부터 지난달까지. 이미 받은 달은 건너뜀)
VF = f"{ST}/wiki_views.json"
V = json.load(open(VF)) if os.path.exists(VF) else {}
today = datetime.date.today(); last = (today.replace(day=1) - datetime.timedelta(days=1))
end = last.strftime("%Y%m"); start = "202406"
arts = sorted(set(M["es"].values()) | set(M["ea"].values()))
MAX = int(os.environ.get("WV_MAX", "40000")); n = 0; t0 = time.time()
for art in arts:
    have = V.get(art, {})
    if have.get("_to") == end: continue
    fr = have.get("_to") and (datetime.date(int(have["_to"][:4]), int(have["_to"][4:]), 1) + datetime.timedelta(days=32)).strftime("%Y%m") or start
    url = ("https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/en.wikipedia/all-access/user/"
           + urllib.parse.quote(art.replace(" ", "_"), safe="") + f"/monthly/{fr}0100/{end}2800")
    d = get(url)
    for it in (d or {}).get("items", []): have[it["timestamp"][:6]] = it["views"]
    have["_to"] = end; V[art] = have; n += 1
    if n % 500 == 0:
        json.dump(V, open(VF, "w"), separators=(",", ":")); print(f"  views {n}/{len(arts)}  {time.time()-t0:.0f}s")
    if n >= MAX: break
    time.sleep(0.08)   # 초당 10건 남짓
json.dump(V, open(VF, "w"), separators=(",", ":"))
print(f"WIKI_VIEWS done {n} fetched, total {len(V)} articles, months to {end}")
