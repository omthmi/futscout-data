"""ESPN 이적 기록 받기 (2008 ~ 2025년 9월, ESPN이 2026년부터 업데이트를 멈춤)
- 리그·해마다 ESPN transactions (키·한도 없음): 선수·팀이 ESPN 번호라 짝짓기 필요 없음. 임대·자유 이적·비공개·이적료 모두
- 받은 것은 state/espn_tr/<리그>_<해>.json = [[날짜, 선수, 보낸 팀, 받은 팀, 종류, 이적료 글자], ...]
  지난 해는 한 번만 받음 (올해·작년만 다시). 팀 이름은 state/espn_teams.json
- tools/wiki_fees.py 가 transfers.json 에 합침 (팀 키 = "e"+ESPN 팀 번호)
실행: python tools/espn_transfers.py
"""
import json, os, re, sys, time, datetime, urllib.request

UA = {"User-Agent": "FutScoutData/1.0 (personal hobby app; github.com/omthmi/futscout-data)"}
LEAGUES = ["eng.1", "eng.2", "esp.1", "ita.1", "ger.1", "fra.1", "ned.1", "por.1", "usa.1",
           "sco.1", "bel.1", "tur.1", "aut.1", "sui.1", "den.1", "nor.1", "swe.1", "rou.1", "irl.1", "ksa.1", "arg.1", "mex.1"]
FIRST, DIR, TEAMS = 2008, "state/espn_tr", "state/espn_teams.json"
C = "https://sports.core.api.espn.com/v2/sports/soccer/leagues/{lg}/seasons/{y}/transactions?limit=1000&page={p}"


def get(u, tries=3):
    for k in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(u, headers=UA), timeout=60) as r:
                return json.load(r)
        except Exception as e:
            if k == tries - 1:
                raise
            time.sleep(3 + 3 * k)


ref_id = lambda ref, kind: (re.search(rf"/{kind}/(\d+)", ref or "") or [None, ""])[1]


def main():
    os.makedirs(DIR, exist_ok=True)
    teams = json.load(open(TEAMS)) if os.path.exists(TEAMS) else {}
    this = datetime.date.today().year
    got = calls = 0
    for lg in LEAGUES:
        for y in range(FIRST, this + 1):
            fn = f"{DIR}/{lg}_{y}.json"
            if os.path.exists(fn) and y < this - 1:
                continue
            rows, p, pc = [], 1, 1
            try:
                while p <= pc:
                    d = get(C.format(lg=lg, y=y, p=p)); calls += 1
                    pc = d.get("pageCount") or 1
                    for x in d.get("items", []):
                        a = ref_id(x.get("athlete", {}).get("$ref"), "athletes")
                        fr = ref_id((x.get("from") or {}).get("$ref"), "teams")
                        to = ref_id((x.get("to") or {}).get("$ref"), "teams")
                        if a:
                            rows.append([(x.get("date") or "")[:10], a, fr, to, x.get("type") or "", x.get("displayAmount") or "", x.get("amount") or 0])
                        for tid, key in ((fr, "from"), (to, "to")):
                            if tid and tid not in teams:
                                teams[tid] = {"ref": (x.get(key) or {}).get("$ref", "")}
                    p += 1
                    time.sleep(0.4)
            except Exception as e:
                print(f"  {lg} {y}: 실패 {e}")
                continue
            json.dump(rows, open(fn, "w"), separators=(",", ":"))
            got += len(rows)
        print(f"{lg}: 끝 (지금까지 새로 {got}건)")
    # 팀 이름 (처음 보는 팀만)
    need = [t for t, v in teams.items() if not v.get("name")]
    print(f"팀 이름 받기 {len(need)}팀")
    for i, t in enumerate(need):
        ref = teams[t].get("ref") or f"https://sports.core.api.espn.com/v2/sports/soccer/teams/{t}"
        try:
            d = get(ref.replace("http://", "https://")); calls += 1
            teams[t] = {"name": d.get("displayName") or d.get("name") or "", "short": d.get("shortDisplayName") or ""}
        except Exception as e:
            teams[t]["name"] = ""
        time.sleep(0.25)
        if i % 300 == 299:
            json.dump(teams, open(TEAMS, "w"), separators=(",", ":"), ensure_ascii=False)
    json.dump(teams, open(TEAMS, "w"), separators=(",", ":"), ensure_ascii=False)
    # 요약
    tot, kinds, fees = 0, {}, []
    for f in os.listdir(DIR):
        for r in json.load(open(f"{DIR}/{f}")):
            tot += 1; kinds[r[4]] = kinds.get(r[4], 0) + 1
            if r[4] == "Fee" and len(fees) < 12:
                fees.append((r[5], r[6]))
    print(f"ESPN_TR rows {tot} kinds {kinds} teams {len(teams)} calls {calls}")
    print("fee 예:", fees)


if __name__ == "__main__":
    main()
