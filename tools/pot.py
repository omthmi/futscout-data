# FutScout 잠재력: 5년 안 예상 최고 능력치 범위 (10/25/50/75/90% 선)
#  공식(tools/pot_model.json) = FIFA15~23 실제 성장 37,017건으로 배운 나무 모델 + 나이대별 실제 오차 분포 (비공개 저장소에서 학습)
#  재료: 나이, 능력치, 팀 안 위치(능력치 - 팀 상위14 평균), 리그 수준(상위 5팀 평균), 포지션, [ESPN: 지난 시즌 팀 안 선발 순위, 국가대표]
#  최정상에 가까울수록 느려짐: '천장(97)까지 남은 거리 중 몇 %를 채우나'로 학습
# 실행: python3 tools/pot.py  -> pot.json {generated, p: {EA번호: [10,25,50,75,90% 선]}}
import json, math, datetime, collections, os, sys
sys.path.insert(0, os.path.dirname(__file__))
M = json.load(open(os.path.join(os.path.dirname(__file__), "pot_model.json")))
def tree_pred(m, x):
    s = m["base"]
    for t in m["trees"]:
        i = 0
        while not t["leaf"][i]:
            v = x[t["f"][i]]
            go_left = t["ml"][i] if v is None or (isinstance(v, float) and math.isnan(v)) else v <= t["t"][i]
            i = t["l"][i] if go_left else t["r"][i]
        s += t["v"][i]
    return s
def digit(x, bins): return sum(1 for b in bins if x >= b)
def potential(age, ovr, rel, lglvl, pos, role=None, nat=None):
    pg = M["pg_map"].get(pos, "CM"); pgc = M["pgs"].index(pg)
    use = M["play"] if role is not None else M["base"]
    feat = {"age": age, "overall": ovr, "rel": rel, "lglvl": lglvl, "pgc": pgc, "role_c": role, "natteam": nat}
    fr = tree_pred(use["model"], [feat[f] for f in use["feats"]])
    C = M["ceil"] - ovr
    b = digit(age, M["band"]["age"]) * 3 + digit(fr * C, M["band"]["grow"])
    rq = use["rq"].get(str(b)) or use["rq"][max(use["rq"], key=int)]
    return [int(round(ovr + max((fr + q) * C, 0))) for q in rq]
def last_season(d):   # 시즌 시작 해 (7월 넘으면 그해 시즌이 '지난 시즌'은 아님)
    return d.year - 1 if d.month >= 7 else d.year - 2
def build(today=None):
    today = today or datetime.date.today()
    pool = json.load(open("state/ea_all.json"))["players"]
    ix = json.load(open("ea_index.json"))["players"]; ea2es = {str(p["id"]): e for e, p in ix.items()}
    try: PLAY = json.load(open("state/espn_play.json"))
    except Exception: PLAY = {}
    team = collections.defaultdict(list)
    for p in pool.values(): team[p.get("team")].append(p["ovr"])
    tl = {t: sum(sorted(v, reverse=True)[:14]) / min(len(v), 14) for t, v in team.items()}
    lgt = collections.defaultdict(set)
    for p in pool.values(): lgt[p.get("league")].add(p.get("team"))
    ll = {l: (lambda a: sum(a) / len(a))(sorted([tl[t] for t in ts], reverse=True)[:5]) for l, ts in lgt.items()}
    ys = str(last_season(today))
    byteam = collections.defaultdict(list)
    for k, p in pool.items():
        es = ea2es.get(k)
        if es and es in PLAY: byteam[p.get("team")].append((PLAY[es]["s"].get(ys, [0, 0])[0], k))
    role = {}
    for t, L in byteam.items():
        for i, (v, k) in enumerate(sorted(L, reverse=True)): role[k] = 2 if i < 11 and v > 0 else (1 if i < 18 and v > 0 else 0)
    # 나이 기준일: EA 새 버전 출시(9월 1일)부터 1년 동안 같은 기준 (학습과 같은 정의)
    ref = datetime.date(today.year if today.month >= 9 else today.year - 1, 9, 1)
    out = {}
    for k, p in pool.items():
        if not p.get("birth"): continue
        age = (ref - datetime.date.fromisoformat(p["birth"][:10])).days / 365.25
        es = ea2es.get(k)
        out[k] = potential(age, p["ovr"], p["ovr"] - tl[p.get("team")], ll[p.get("league")], p.get("pos"),
                           float(role[k]) if k in role else None, float(PLAY[es]["nat"]) if es in PLAY and k in role else None)
    return out
if __name__ == "__main__":
    out = build()
    json.dump({"generated": str(datetime.date.today()), "note": "5년 안 예상 최고 능력치 [10,25,50,75,90% 선]", "p": out}, open("pot.json", "w"), separators=(",", ":"))
    print("잠재력", len(out), "명")
