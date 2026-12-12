"""(확인용) ESPN 이적 자료를 받을 수 있는 주소 찾기"""
import json, re, urllib.request
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36"}
def get(u):
    try:
        r = urllib.request.urlopen(urllib.request.Request(u, headers=UA), timeout=40)
        return r.status, r.read().decode("utf-8", "replace")
    except Exception as e:
        return getattr(e, "code", "ERR"), str(e)
base = "https://site.api.espn.com/apis/site/v2/sports/soccer/"
cands = [base + x for x in [
  "eng.1/transactions?season=2025", "eng.1/transactions?season=2024", "eng.1/transactions?season=2023",
  "esp.1/transactions?season=2025", "ger.1/transactions?season=2025", "usa.1/transactions?season=2026", "usa.1/transactions?season=2025",
  "all/transactions?season=2025", "eng.1/transactions?season=2025&limit=200",
  "eng.1/transactions?dates=20250601-20250901", "eng.1/teams/364/transactions",
]] + ["https://sports.core.api.espn.com/v2/sports/soccer/leagues/eng.1/seasons/2025/transactions?limit=100",
      "https://sports.core.api.espn.com/v2/sports/soccer/leagues/usa.1/seasons/2025/transactions?limit=100"]
for u in cands:
    s, b = get(u)
    print(f"--- {s} {u}\n    {b[:200].replace(chr(10),' ')}")
    try:
        j = json.loads(b); L = j.get("transactions") or j.get("items") or []
        if L: print("    FIRST:", json.dumps(L[0])[:900])
    except Exception: pass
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
