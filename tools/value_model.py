"""FutScout 추정 가치: EA FC 능력치·나이·포지션·리그·팀 수준으로 선수 가치를 계산한다.

- 정답(학습용): Transfermarkt 공개 데이터셋의 2026년 6월 시장 가치 (state/tm/values.json, tools/tm_import.py). 앱에는 이 값을 보여주지 않음
- 학습할 때 나이는 2026-06-30 기준, 계산할 때는 오늘 기준 -> 선수가 나이를 먹거나 EA 능력치가 바뀌면(매달 ea_index) 값이 따라 바뀜
- 공식: 그래디언트 부스팅(HistGradientBoosting) + 릿지 회귀. 부스팅은 학습 범위 위쪽(슈퍼스타)을 낮게 잡는 버릇이 있어서
  릿지 값이 더 크면 둘의 평균을 씀 (5겹 교차검증에서 60M+ 선수 치우침 -14% -> -3%)
- 결과: values.json = {generated, model: {n, medianErr, within50}, v: {ESPN 선수: 유로}}
실행: python tools/value_model.py   (GitHub Actions: ea_index.yml 에서 EA 표를 만든 뒤)
"""
import collections, datetime, json
import numpy as np
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.linear_model import Ridge
from sklearn.model_selection import KFold
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

REF = datetime.date(2026, 6, 30)        # Transfermarkt 가치 기준일 무렵
POS = {"GK": 0, "CB": 1, "LB": 2, "RB": 2, "LWB": 2, "RWB": 2, "CDM": 3, "CM": 4, "CAM": 5, "LM": 6, "RM": 6, "LW": 6, "RW": 6, "ST": 7, "CF": 7}


def main():
    ea = json.load(open("ea_index.json"))["players"]
    V = json.load(open("state/tm/values.json"))
    team = collections.defaultdict(list)
    for p in ea.values():
        team[p.get("team")].append(p["ovr"])
    team_top = {t: float(np.mean(sorted(v, reverse=True)[:14])) for t, v in team.items()}
    leagues = [l for l, _ in collections.Counter(p.get("league") for p in ea.values()).most_common(20)]

    def feats(p, on):
        b = (p.get("birth") or "2000-01-01")[:10]
        age = (on - datetime.date.fromisoformat(b)).days / 365.25
        f = p.get("face") or {}
        o = p["ovr"]
        x = [o, age, p.get("skill") or 3, p.get("weak") or 3, team_top.get(p.get("team"), 70)]
        x += [f.get(k) or 0 for k in ("PAC", "SHO", "PAS", "DRI", "DEF", "PHY")]
        x += [1 if POS.get(p.get("pos"), 4) == i else 0 for i in range(8)]
        x += [1 if p.get("league") == l else 0 for l in leagues]
        x += [o * o, age * age, o * age, max(o - 80, 0), max(o - 85, 0) ** 2, max(age - 29, 0) * o, x[4] * o]
        return x

    ids = [e for e, v in V.items() if e in ea and v[1] >= "2025" and v[0] > 0]   # 2025년 이후에도 기록이 있는 선수만 (오래 멈춘 값 빼기)
    X = np.array([feats(ea[e], REF) for e in ids], float)
    y = np.log(np.array([V[e][0] for e in ids], float))
    gb = lambda: HistGradientBoostingRegressor(max_iter=600, learning_rate=0.05, min_samples_leaf=15, l2_regularization=1.0, random_state=1)
    rd = lambda: make_pipeline(StandardScaler(), Ridge(alpha=3))
    comb = lambda g, r: np.where(r > g, 0.5 * g + 0.5 * r, g)

    # 정확도 (5겹 교차검증: 학습에 안 쓴 선수로 맞혀 보기)
    pg, pr = np.zeros(len(y)), np.zeros(len(y))
    for tr, te in KFold(5, shuffle=True, random_state=1).split(X):
        pg[te] = gb().fit(X[tr], y[tr]).predict(X[te])
        pr[te] = rd().fit(X[tr], y[tr]).predict(X[te])
    err = np.abs(np.exp(comb(pg, pr) - y) - 1)
    model = {"n": len(ids), "medianErr": round(float(np.median(err)), 3), "within50": round(float((err <= 0.5).mean()), 3), "trainedOn": "Transfermarkt 2026-06"}
    print(f"학습 {len(ids)}명, 교차검증 중간 오차 {model['medianErr'] * 100:.0f}%, ±50% 안 {model['within50'] * 100:.0f}%")

    G, R = gb().fit(X, y), rd().fit(X, y)
    today = datetime.date.today()
    all_ids = list(ea.keys())
    XA = np.array([feats(ea[e], today) for e in all_ids], float)
    est = np.exp(comb(G.predict(XA), R.predict(XA)))

    def rnd(v):   # 보기 좋게: 1M 미만 25K 단위, 10M 미만 0.1M, 그 위 1M
        if v < 1e6:
            return int(max(25000, round(v / 25000) * 25000))
        if v < 1e7:
            return int(round(v / 1e5) * 1e5)
        return int(round(v / 1e6) * 1e6)
    out = {e: rnd(v) for e, v in zip(all_ids, est)}
    json.dump({"generated": str(today), "model": model, "v": out}, open("values.json", "w"), separators=(",", ":"))
    top = sorted(out.items(), key=lambda x: -x[1])[:10]
    print("위 10:", [((ea[e].get("common") or ea[e].get("last")), v // 1000000) for e, v in top])
    print(f"VALUE_SUMMARY players {len(out)}")


if __name__ == "__main__":
    main()
