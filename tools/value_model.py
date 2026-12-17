"""FutScout 추정 가치: EA FC 능력치·나이·포지션·리그·팀 수준 (+ 최근 이적료, 출전 기록) 으로 선수 가치를 계산한다.

- 정답(학습용): Transfermarkt 공개 데이터셋의 2026년 6월 시장 가치. 앱에는 이 값을 보여주지 않음
    245팀 선수: state/tm/values.json (ESPN 번호) / EA 전체 선수: state/tm/train_all.json (EA 번호, tools/tm_import.py)
- 학습할 때는 2026-06-30 기준(나이, 그 전 이적료, 2025/26 시즌 출전), 계산할 때는 오늘 기준
- 재료 묶음(FEATS, 쉼표): base = EA·나이·포지션·리그·팀 / fee = 최근 이적료·가장 큰 이적료·몇 년 전 / play = 지난 시즌 선발·골·국가대표
    이적료: 계산할 때는 transfers.json(ESPN 번호), 학습할 때 EA 전체 선수는 train_all.json 의 TM 이적료
    출전: state/espn_play.json (245팀 선수만, tools/espn_play.js). 없는 선수는 '모름' 표시
- 공식: 그래디언트 부스팅 + 릿지 회귀. 릿지 값이 더 크면 둘의 평균 (부스팅이 슈퍼스타를 낮게 잡는 버릇 보정)
- 결과: values.json = {generated, model: {...}, v: {ESPN 선수: 유로}}
실행: python tools/value_model.py            (FEATS 기본값은 아래 DEFAULT_FEATS)
      python tools/value_model.py --compare  (재료 묶음별 정확도만 비교, 저장 안 함)
"""
import collections, datetime, json, math, os, sys
import numpy as np
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.linear_model import Ridge
from sklearn.model_selection import KFold
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

DEFAULT_FEATS = "base,fee"
REF = datetime.date(2026, 6, 30)        # Transfermarkt 가치 기준일 무렵
POS = {"GK": 0, "CB": 1, "LB": 2, "RB": 2, "LWB": 2, "RWB": 2, "CDM": 3, "CM": 4, "CAM": 5, "LM": 6, "RM": 6, "LW": 6, "RW": 6, "ST": 7, "CF": 7}
load = lambda f, d=None: json.load(open(f)) if os.path.exists(f) else d


def last_season(on):     # 그 날짜 기준으로 끝난 가장 최근 시즌의 시작 해 (유럽식 8월~5월)
    return on.year - 1 if on.month >= 6 else on.year - 2


def fee_info(rows, before):
    fs = [(r[0], r[2]) for r in rows or [] if r[1] == "fee" and r[2] and r[0] < before]
    if not fs:
        return None
    fs.sort()
    return (fs[-1][1], int(fs[-1][0][:4]), max(f for _, f in fs))


def main():
    compare = "--compare" in sys.argv
    ea = load("ea_index.json")["players"]
    V = load("state/tm/values.json", {})
    TR = (load("transfers.json", {}) or {}).get("p", {})
    PLAY = load("state/espn_play.json", {})
    EA_ALL = (load("state/ea_all.json", {}) or {}).get("players")
    TV_ALL = load("state/tm/train_all.json")
    big = bool(EA_ALL and TV_ALL)
    pool = EA_ALL if big else ea
    team = collections.defaultdict(list)
    for p in pool.values():
        team[p.get("team")].append(p["ovr"])
    team_top = {t: float(np.mean(sorted(v, reverse=True)[:14])) for t, v in team.items()}
    leagues = [l for l, _ in collections.Counter(p.get("league") for p in pool.values()).most_common(25)]
    ea2espn = {str(p.get("id")): e for e, p in ea.items()}     # EA 번호 -> ESPN 번호 (245팀 선수)

    def feats(p, on, fee, play, F):
        b = (p.get("birth") or "2000-01-01")[:10]
        age = (on - datetime.date.fromisoformat(b)).days / 365.25
        f = p.get("face") or {}
        o = p["ovr"]
        x = [o, age, p.get("skill") or 3, p.get("weak") or 3, team_top.get(p.get("team"), 70)]
        x += [f.get(k) or 0 for k in ("PAC", "SHO", "PAS", "DRI", "DEF", "PHY")]
        x += [1 if POS.get(p.get("pos"), 4) == i else 0 for i in range(8)]
        x += [1 if p.get("league") == l else 0 for l in leagues]
        x += [o * o, age * age, o * age, max(o - 80, 0), max(o - 85, 0) ** 2, max(age - 29, 0) * o, x[4] * o]
        if "fee" in F:
            x += [math.log(fee[0]), on.year + on.month / 12 - fee[1], math.log(fee[2]), 1] if fee else [0, -1, 0, 0]
        if "play" in F:
            if play is None:
                x += [0, 0, 0, 0, 0, 1]
            else:
                y = last_season(on)
                s1, s0 = play["s"].get(str(y), [0, 0]), play["s"].get(str(y - 1), [0, 0])
                x += [s1[0], s1[1], s0[0], play.get("nat", 0), s1[0] * o, 0]
        return x

    # 학습 자료
    rows = []   # (키, EA선수, 가치, 이적료 정보, 출전, 245팀 여부)
    if big:
        for k, v in TV_ALL.items():
            if k in pool and v[1] >= "2025" and v[0] > 0:
                es = ea2espn.get(k)
                fee = fee_info(TR.get(es), "2026-06-30") if es else None
                if not fee and len(v) >= 5 and v[2]:
                    fee = (v[2], v[3], v[4])
                rows.append((k, pool[k], v[0], fee, PLAY.get(es) if es else None, es is not None))
    else:
        for e, v in V.items():
            if e in ea and v[1] >= "2025" and v[0] > 0:
                rows.append((e, ea[e], v[0], fee_info(TR.get(e), "2026-06-30"), PLAY.get(e), True))
    y = np.log(np.array([r[2] for r in rows], float))
    ours = np.array([r[5] for r in rows])
    gb = lambda: HistGradientBoostingRegressor(max_iter=600, learning_rate=0.05, min_samples_leaf=15, l2_regularization=1.0, random_state=1)
    rd = lambda: make_pipeline(StandardScaler(), Ridge(alpha=3))
    comb = lambda g, r: np.where(r > g, 0.5 * g + 0.5 * r, g)

    def cv(F):
        X = np.array([feats(r[1], REF, r[3], r[4], F) for r in rows], float)
        pg, pr = np.zeros(len(y)), np.zeros(len(y))
        for tr, te in KFold(5, shuffle=True, random_state=1).split(X):
            pg[te] = gb().fit(X[tr], y[tr]).predict(X[te])
            pr[te] = rd().fit(X[tr], y[tr]).predict(X[te])
        return X, comb(pg, pr)

    def report(lab, X, pc):
        err = np.abs(np.exp(pc - y) - 1)
        t, age = np.exp(y), X[:, 1]
        k0 = ours
        out = f"{lab:16} 245팀 n={k0.sum()} 중간 오차 {np.median(err[k0]) * 100:.0f}% ±50% {(err[k0] <= .5).mean() * 100:.0f}%"
        for l2, k in [("€10M+", (t >= 1e7)), ("30세+€10M+", (age >= 30) & (t >= 1e7)), ("<€2M", t < 2e6)]:
            k = k & k0
            out += f" | {l2} {np.median(err[k]) * 100:.0f}% ({np.median(np.exp(pc[k] - y[k])) * 100 - 100:+.0f}%)"
        print(out)
        return float(np.median(err[k0])), float((err[k0] <= .5).mean())

    print(f"학습 {len(rows)}명{' (EA 전체)' if big else ''}, 그중 245팀 {ours.sum()}명, 이적료 정보 {sum(1 for r in rows if r[3])}명, 출전 정보 {sum(1 for r in rows if r[4])}명")
    if compare:
        for F in ("base", "base,fee", "base,play", "base,fee,play"):
            X, pc = cv(F.split(","))
            report(F, X, pc)
        return

    F = os.environ.get("FEATS", DEFAULT_FEATS).split(",")
    X, pc = cv(F)
    med, w50 = report(",".join(F), X, pc)
    model = {"n": len(rows), "feats": ",".join(F), "medianErr": round(med, 3), "within50": round(w50, 3), "trainedOn": "Transfermarkt 2026-06" + (" (EA 전체)" if big else "")}
    G, R = gb().fit(X, y), rd().fit(X, y)
    today = datetime.date.today()
    ids = list(ea.keys())
    XA = np.array([feats(ea[e], today, fee_info(TR.get(e), "9999"), PLAY.get(e), F) for e in ids], float)
    est = np.exp(comb(G.predict(XA), R.predict(XA)))

    def youth(p):   # 21세 미만 보정 (2026-12-17 앤디 승인): 20세 이하 x1.5 -> 22세 x1.0 으로 서서히
        b = p.get("birth")   # 근거: 2026 여름 이적료 n=226 한 건 빼기 검증, 21세 미만 오차 50->40%, 치우침 -42->-12% (n=39, 표본 내 -> 2027-02 재확인)
        if not b: return 1.0
        a = (today - datetime.date.fromisoformat(b[:10])).days / 365.25
        return 1.5 if a <= 20 else (1.0 if a >= 22 else 1.5 - 0.25 * (a - 20))
    est = est * np.array([youth(ea[e]) for e in ids])
    model["youthAdj"] = "21세 미만 x1.5 (20세 이하) -> 22세 x1.0"

    def rnd(v):   # 보기 좋게: 1M 미만 25K 단위, 10M 미만 0.1M, 그 위 1M
        if v < 1e6:
            return int(max(25000, round(v / 25000) * 25000))
        if v < 1e7:
            return int(round(v / 1e5) * 1e5)
        return int(round(v / 1e6) * 1e6)
    out = {e: rnd(v) for e, v in zip(ids, est)}
    # 245팀 밖 EA 선수 (EA 번호 기준, 앱의 '나머지 EA 표'와 같은 선수들): 이적료·출전 정보 없이 계산
    ext = {}
    if EA_ALL:
        in_ix = set(str(p.get("id")) for p in ea.values())
        eids = [k for k, p in EA_ALL.items() if k not in in_ix and p.get("birth")]
        if eids:
            XE = np.array([feats(EA_ALL[k], today, None, None, F) for k in eids], float)
            ext = {k: rnd(v * youth(EA_ALL[k])) for k, v in zip(eids, np.exp(comb(G.predict(XE), R.predict(XE))))}
    json.dump({"generated": str(today), "model": model, "v": out, "e": ext}, open("values.json", "w"), separators=(",", ":"))
    print(f"245팀 밖 EA 선수 가치 {len(ext)}명")
    top = sorted(out.items(), key=lambda x: -x[1])[:10]
    print("위 10:", [((ea[e].get("common") or ea[e].get("last")), v // 1000000) for e, v in top])
    print(f"VALUE_SUMMARY players {len(out)}")


if __name__ == "__main__":
    main()
