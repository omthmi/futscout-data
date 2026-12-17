import sys; sys.argv=["x"]; exec(open("tools/value_exp/exp.py").read().split('if __name__ == "__main__":')[0])
import numpy as np, datetime
age = np.array([(REF - datetime.date.fromisoformat((r_[1].get("birth") or "2000-01-01")[:10])).days / 365.25 for r_ in rows]); ha = age[HI]
res = {}
res["지금"] = run("0 지금 공식")
res["+어린 선수 신호"] = run("1 +어린 선수 신호(③④⑤)", F=("base", "fee", "youth"))
res["+어린+play"] = run("2 +어린 선수 신호+출전 기록", F=("base", "fee", "youth", "play"))
res["+어린+위키+lg+play"] = run("3 +어린+위키+lg+play", F=("base", "fee", "youth", "wiki", "lg", "play"))
for nm, P in res.items():
    hp = np.exp(P[HI]); out = []
    for a, b in [(16, 21), (21, 24), (24, 27), (27, 45)]:
        m = (ha >= a) & (ha < b); out.append("%d-%d: 오차 %.0f%% 이적료÷예측 %.2f" % (a, b, np.median(np.abs(hp[m] / HF[m] - 1)) * 100, np.median(HF[m] / hp[m])))
    print(f"{nm:18}", " | ".join(out))
r0 = np.abs(np.exp(res["지금"][HI]) / HF - 1)
rng = np.random.default_rng(0)
for nm in list(res)[1:]:
    r1 = np.abs(np.exp(res[nm][HI]) / HF - 1); d = []
    for _ in range(3000):
        i = rng.integers(0, len(HF), len(HF)); d.append((np.median(r0[i]) - np.median(r1[i])) * 100)
    m = (ha < 21); d2 = []
    for _ in range(3000):
        i = rng.choice(np.where(m)[0], m.sum()); d2.append((np.median(r0[i]) - np.median(r1[i])) * 100)
    print(f"{nm:18} 전체 개선 {np.median(d):+.1f}점 (95% {np.percentile(d,2.5):+.1f}~{np.percentile(d,97.5):+.1f}) | 21세 미만 개선 {np.median(d2):+.1f}점 (95% {np.percentile(d2,2.5):+.1f}~{np.percentile(d2,97.5):+.1f})")
