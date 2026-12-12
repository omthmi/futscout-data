"""(확인용) ESPN 이적 자료(transactions): 해마다 몇 건, 종류·이적료가 얼마나 차 있는지"""
import json, collections, urllib.request
UA = {"User-Agent": "FutScoutData/1.0"}
def j(u):
    return json.load(urllib.request.urlopen(urllib.request.Request(u, headers=UA), timeout=60))
C = "https://sports.core.api.espn.com/v2/sports/soccer/leagues/{lg}/seasons/{y}/transactions?limit=1000&page={p}"
for lg in ["eng.1", "esp.1", "ita.1", "ger.1", "fra.1", "all"]:
    for y in [2026, 2025, 2024, 2020, 2015]:
        try:
            d = j(C.format(lg=lg, y=y, p=1))
            items = d.get("items", [])
            pc = d.get("pageCount", 1)
            for p in range(2, min(pc, 5) + 1):
                items += j(C.format(lg=lg, y=y, p=p)).get("items", [])
            t = collections.Counter(x.get("type") for x in items)
            fee = sum(1 for x in items if (x.get("amount") or 0) > 0)
            months = collections.Counter(x.get("date", "")[:7] for x in items)
            print(f"{lg} {y}: count {d.get('count')} pages {pc} got {len(items)} types {dict(t.most_common(6))} withFee {fee} months {sorted(months.items())[-4:]}")
            ex = [x for x in items if (x.get("amount") or 0) > 0][:2]
            for x in ex: print("    ex:", x.get("date"), x.get("type"), x.get("amount"), x.get("displayAmount"), x["athlete"]["$ref"].split("/athletes/")[1][:12])
        except Exception as e:
            print(f"{lg} {y}: 실패 {e}")
