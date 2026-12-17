# 가치 모델 실험대: 변형마다 (1) TM 6월 가치 교차검증 (2) 2026 여름 실제 이적료(교차검증 바깥 예측만)로 채점
import sys, os, json, math, datetime, collections
import numpy as np
sys.path.insert(0, "/home/claude/futscout-data/tools")
os.chdir("/home/claude/futscout-data")
import value_model as VM
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.linear_model import Ridge
from sklearn.model_selection import KFold
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.isotonic import IsotonicRegression
load = VM.load
ea = load("ea_index.json")["players"]; TR = load("transfers.json")["p"]; PLAY = load("state/espn_play.json", {})
EA_ALL = load("state/ea_all.json")["players"]; TV = load("state/tm/train_all.json")
pool = EA_ALL
team = collections.defaultdict(list)
for p in pool.values(): team[p.get("team")].append(p["ovr"])
team_top = {t: float(np.mean(sorted(v, reverse=True)[:14])) for t, v in team.items()}
lgc = collections.Counter(p.get("league") for p in pool.values()); leagues = [l for l, _ in lgc.most_common(25)]
# 리그 수준: 리그 안 팀들 team_top 평균(상위 5팀)
lg_teams = collections.defaultdict(set)
for p in pool.values(): lg_teams[p.get("league")].add(p.get("team"))
lg_lvl = {l: float(np.mean(sorted([team_top[t] for t in ts], reverse=True)[:5])) for l, ts in lg_teams.items()}
# 팀 안 순위(능력치 순위)
team_rank = {}
for t, v in team.items(): pass
ea2espn = {str(p.get("id")): e for e, p in ea.items()}
# 위키 조회수 (2025-06 ~ 2026-05: 여름 이적시장 전 12개월만 -> 공정)
try:
    WMAP = load("state/wiki_pv_map.json"); WV = load("state/wiki_views.json")
except Exception: WMAP, WV = {"ea": {}, "es": {}}, {}
def wiki_feat(k, es):
    art = WMAP["ea"].get(str(k)) or (WMAP["es"].get(es) if es else None)
    v = WV.get(art) if art else None
    if not v: return [0, 0, 0, 1]
    m = [v.get(f"{y}{mm:02d}", 0) for y, mm in [(2025, i) for i in range(6, 13)] + [(2026, i) for i in range(1, 6)]]
    tot = sum(m) / 12; rec = sum(m[-3:]) / 3; old = sum(m[:9]) / 9
    return [math.log1p(tot), math.log1p(rec) - math.log1p(old), 1, 0]
REF = VM.REF
def feats(p, on, fee, play, F):
    b = (p.get("birth") or "2000-01-01")[:10]; age = (on - datetime.date.fromisoformat(b)).days / 365.25
    f = p.get("face") or {}; o = p["ovr"]; tt = team_top.get(p.get("team"), 70)
    x = [o, age, p.get("skill") or 3, p.get("weak") or 3, tt]
    x += [f.get(k) or 0 for k in ("PAC", "SHO", "PAS", "DRI", "DEF", "PHY")]
    x += [1 if VM.POS.get(p.get("pos"), 4) == i else 0 for i in range(8)]
    x += [1 if p.get("league") == l else 0 for l in leagues]
    x += [o * o, age * age, o * age, max(o - 80, 0), max(o - 85, 0) ** 2, max(age - 29, 0) * o, x[4] * o]
    if "fee" in F: x += [math.log(fee[0]), on.year + on.month / 12 - fee[1], math.log(fee[2]), 1] if fee else [0, -1, 0, 0]
    if "play" in F:
        if play is None: x += [0, 0, 0, 0, 0, 1]
        else:
            yy = VM.last_season(on); s1, s0 = play["s"].get(str(yy), [0, 0]), play["s"].get(str(yy - 1), [0, 0])
            x += [s1[0], s1[1], s0[0], play.get("nat", 0), s1[0] * o, 0]
    if "lg" in F:
        ll = lg_lvl.get(p.get("league"), 70); x += [ll, ll * o, o - tt, max(age - 23, 0) * max(o - 75, 0), max(23 - age, 0) * o]
    if "wiki" in F:
        x += wiki_feat(p.get("_k"), ea2espn.get(str(p.get("_k"))))
        x += [x[-4] * max(23 - age, 0), x[-4] * o / 100]
    if "youth" in F:
        yg = max(23 - age, 0)
        es_ = ea2espn.get(str(p.get("_k")))
        # ③ 어린 나이 출전 (지난 두 시즌 선발·국대) x 어린 정도
        if play:
            yy = VM.last_season(on); s1, s0 = play["s"].get(str(yy), [0, 0]), play["s"].get(str(yy - 1), [0, 0])
            x += [s1[0] * yg, (s1[0] + s0[0]) * yg, play.get("nat", 0) * yg, 1]
        else: x += [0, 0, 0, 0]
        # ④ 어린데 빅클럽 / 강한 리그
        ll = lg_lvl.get(p.get("league"), 70)
        x += [tt * yg, ll * yg, (o - tt) * yg]
        # ⑤ 23세 전에 받은 최고 이적료 (2026-06-30 이전)
        best, bage = 0.0, 0.0
        if es_:
            for r in TR.get(es_, []):
                if r[1] == "fee" and r[2] and r[0] < "2026-06-30":
                    a_ = (datetime.date.fromisoformat(r[0]) - datetime.date.fromisoformat(b)).days / 365.25
                    if a_ < 23 and r[2] > best: best, bage = float(r[2]), a_
        x += [math.log1p(best), (23 - bage) if best else 0, math.log1p(best) * yg]
    if "pot" in F:
        x += [(p.get("pot") or o) - o if p.get("pot") else 0]
    return x
for _k, _p in pool.items(): _p["_k"] = _k
rows = []
for k, v in TV.items():
    if k in pool and v[1] >= "2025" and v[0] > 0:
        es = ea2espn.get(k); fee = VM.fee_info(TR.get(es), "2026-06-30") if es else None
        if not fee and len(v) >= 5 and v[2]: fee = (v[2], v[3], v[4])
        rows.append((k, pool[k], v[0], fee, PLAY.get(es) if es else None, es is not None, es))
y = np.log(np.array([r[2] for r in rows], float)); ours = np.array([r[5] for r in rows])
# 여름 이적료 (ESPN 번호 -> 학습 행 번호)
hold = {}
for i, r in enumerate(rows):
    es = r[6]
    if not es: continue
    fs = [t for t in TR.get(es, []) if t[1] == "fee" and t[2] and "2026-07-01" <= t[0] <= "2026-09-15"]
    if fs: hold[i] = max(fs, key=lambda t: t[2])[2]
HI = np.array(sorted(hold)); HF = np.array([hold[i] for i in HI], float)
def run(name, F=("base", "fee"), gbp=None, alpha=3, comb="max", w=None, calib=None, seeds=(1,)):
    X = np.array([feats(r[1], REF, r[3], r[4], F) for r in rows], float)
    P = np.zeros(len(y))
    for sd in seeds:
        pg, pr = np.zeros(len(y)), np.zeros(len(y))
        for tr, te in KFold(5, shuffle=True, random_state=sd).split(X):
            kw = dict(max_iter=600, learning_rate=0.05, min_samples_leaf=15, l2_regularization=1.0, random_state=1); kw.update(gbp or {})
            sw = None if w is None else w(y[tr])
            pg[te] = HistGradientBoostingRegressor(**kw).fit(X[tr], y[tr], sample_weight=sw).predict(X[te])
            pr[te] = make_pipeline(StandardScaler(), Ridge(alpha=alpha)).fit(X[tr], y[tr]).predict(X[te])
        if comb == "max": pc = np.where(pr > pg, 0.5 * pg + 0.5 * pr, pg)
        elif comb == "gb": pc = pg
        else: pc = comb * pg + (1 - comb) * pr
        if calib:   # 교차검증 바깥 예측 -> TM 정답으로 보정 (이적료는 안 씀). 보정도 바깥 예측으로 평가
            pc2 = np.zeros_like(pc)
            for tr, te in KFold(5, shuffle=True, random_state=7).split(X):
                if calib == "lin": b, a = np.polyfit(pc[tr], y[tr], 1); pc2[te] = a + b * pc[te]
                else: pc2[te] = IsotonicRegression(out_of_bounds="clip").fit(pc[tr], y[tr]).predict(pc[te])
            pc = pc2
        P += pc / len(seeds)
    err = np.abs(np.exp(P - y) - 1); k0 = ours
    hp = np.exp(P[HI]); r = hp / HF; he = np.abs(r - 1)
    # 예측값 구간별 치우침 (TM 대비, 245팀)
    pv = np.exp(P)
    bins = []
    for lo, hi in [(0, 5e6), (5e6, 15e6), (15e6, 40e6), (40e6, 1e12)]:
        m = k0 & (pv >= lo) & (pv < hi); bins.append("%+.0f" % ((np.median(np.exp(y[m]) / pv[m]) - 1) * 100))
    tv = np.exp(y); top = k0 & (tv >= 3e7)
    print(f"{name:34} TM: 오차 {np.median(err[k0])*100:4.1f}% ±50 {(err[k0]<=.5).mean()*100:4.1f}% | TM€30M+ 치우침 {(np.median(pv[top]/tv[top])-1)*100:+.0f}% | TM/예측 구간 {'/'.join(bins)} || 이적료 n={len(HI)}: 오차 {np.median(he)*100:4.1f}% ±50 {(he<=.5).mean()*100:4.1f}% 치우침 {(np.median(r)-1)*100:+.0f}%")
    return P
if __name__ == "__main__":
    tmh = []
    for i in HI:
        es = rows[i][6]; t = load("state/tm/values.json").get(es); tmh.append(t[0] if t else np.nan)
    tmh = np.array(tmh); m = ~np.isnan(tmh); r = tmh[m] / HF[m]; e = np.abs(r - 1)
    print(f"학습 {len(rows)}명, 여름 이적료 {len(HI)}건 | Transfermarkt 자체: 오차 {np.median(e)*100:.1f}% ±50 {(e<=.5).mean()*100:.1f}% 치우침 {(np.median(r)-1)*100:+.0f}% (n={m.sum()})")
    run("0 지금 공식")
