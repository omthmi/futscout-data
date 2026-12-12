"""(확인용) ESPN 이적 자료를 받을 수 있는 주소 찾기"""
import json, re, urllib.request
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36"}
def get(u):
    try:
        r = urllib.request.urlopen(urllib.request.Request(u, headers=UA), timeout=40)
        return r.status, r.read().decode("utf-8", "replace")
    except Exception as e:
        return getattr(e, "code", "ERR"), str(e)
cands = [
  "https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/transactions",
  "https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/transactions?season=2026",
  "https://site.web.api.espn.com/apis/site/v2/sports/soccer/eng.1/transactions?season=2026",
  "https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/transfers",
  "https://site.web.api.espn.com/apis/site/v2/sports/soccer/eng.1/transfers?season=2026",
  "https://sports.core.api.espn.com/v2/sports/soccer/leagues/eng.1/transactions",
  "https://sports.core.api.espn.com/v2/sports/soccer/leagues/eng.1/seasons/2026/transactions",
  "https://sports.core.api.espn.com/v2/sports/soccer/leagues/eng.1/transfers",
  "https://site.web.api.espn.com/apis/common/v3/sports/soccer/eng.1/transfers?season=2026",
]
for u in cands:
    s, b = get(u)
    print(f"--- {s} {u}\n    {b[:300].replace(chr(10),' ')}")
# 웹 페이지 안에 데이터가 박혀 있는지
for u in ["https://www.espn.com/soccer/transfers/_/league/eng.1/season/2026", "https://www.espn.com/soccer/transfers/_/league/esp.1"]:
    s, b = get(u)
    print(f"=== PAGE {s} {u} len {len(b)}")
    m = re.search(r"window\['__espnfitt__'\]\s*=\s*(\{.*?\});</script>", b, re.S)
    if m:
        try:
            j = json.loads(m.group(1))
            txt = json.dumps(j)
            i = txt.find("transfers")
            print("   fitt keys:", list(j.get("page", {}).get("content", {}).keys())[:20])
            for k in ("transfers", "fee", "Fee"):
                i = txt.find(f'"{k}"')
                if i >= 0: print(f"   [{k}] ...{txt[max(0,i-300):i+700]}")
        except Exception as e:
            print("   fitt parse fail", e)
    for api in sorted(set(re.findall(r"https?://[a-z.]*espn\.com/apis/[^\"'\s<>]+", b)))[:30]:
        print("   api:", api)
