# -*- coding: utf-8 -*-
"""감독 정보(경력·사진): Wikidata + 위키미디어 사진 — API-Football 정지(2026-12-11) 뒤 대신 씀
- 팀(앱 우승 기록 목록의 Wikidata 번호)마다 '현재 감독'(P286, 끝난 날짜 없는 것) -> 감독 항목
- 감독 항목: 이름, 생년월일(P569), 국적(P27), 출생지(P19), 사진(P18), 감독 경력(P6087 '지도한 팀' + 시작/끝 날짜)
- 사진: 위키미디어 사진 -> 배경 지우고 얼굴 기준 머리·어깨로 (tools/wiki_cutout.py 와 같은 방식) -> cphoto/w<Q번호>.webp
- coaches.json: API-Football로 받아 둔 감독은 그대로 두고, 없는 팀이나 감독이 바뀐 팀만 이걸로 (src: "wikidata")
- 같은 팀은 30일마다 다시 확인 (감독 교체 반영). 한 번에 최대 WD_COACH_MAX팀
실행: python tools/wd_coaches.py   (GitHub Actions: af_photos.yml 안에서)
"""
import json, os, sys, time, urllib.parse, urllib.request, unicodedata, re, datetime
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATE, CDIR = os.path.join(ROOT, "state", "wd_coaches.json"), os.path.join(ROOT, "cphoto")
UA = "FutScout/3.0 (https://github.com/omthmi/futscout-data; personal football app; coach info)"
MAX, RETRY_DAYS = int(os.environ.get("WD_COACH_MAX", "150")), 30


def get(url):
    last = None
    for a in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=40) as r:
                return r.read()
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(3 * (a + 1))
    raise last


def ents(ids, props="claims|labels"):
    out = {}
    ids = [i for i in ids if i]
    for k in range(0, len(ids), 40):
        q = urllib.parse.urlencode({"action": "wbgetentities", "format": "json", "ids": "|".join(ids[k:k + 40]), "props": props, "languages": "en|ko"})
        out.update(json.loads(get("https://www.wikidata.org/w/api.php?" + q)).get("entities") or {})
        time.sleep(0.3)
    return out


def label(e, langs=("en",)):
    for l in langs:
        v = ((e or {}).get("labels") or {}).get(l)
        if v:
            return v["value"]
    return ""


def val_id(st):
    return (((st.get("mainsnak") or {}).get("datavalue") or {}).get("value") or {}).get("id")


def qual_time(st, p):
    q = ((st.get("qualifiers") or {}).get(p) or [])
    try:
        t = q[0]["datavalue"]["value"]["time"]
        y, m, d = t[1:5], t[6:8], t[9:11]
        return f"{y}-{m if m != '00' else '01'}-{d if d != '00' else '01'}"
    except Exception:  # noqa: BLE001
        return ""


def claim_time(e, p):
    try:
        t = e["claims"][p][0]["mainsnak"]["datavalue"]["value"]["time"]
        return t[1:11] if t[6:8] != "00" else t[1:5]
    except Exception:  # noqa: BLE001
        return ""


def norm(s):
    s = unicodedata.normalize("NFD", str(s or "")).encode("ascii", "ignore").decode().lower()
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9 ]", " ", s)).strip()


def main():
    s = open(os.path.join(ROOT, "engine", "engine_data.js"), encoding="utf-8").read()
    WD = json.loads(s[s.index("{"):s.rindex("}") + 1])["WD"]["teams"]
    q2es = {v.get("q"): k for k, v in WD.items() if v.get("q")}
    st = json.load(open(STATE)) if os.path.exists(STATE) else {}
    now = time.time()
    todo = [tid for tid, v in WD.items() if v.get("q") and not (tid in st and now - st[tid].get("t", 0) < RETRY_DAYS * 86400)]
    print(f"Wikidata 감독: 팀 {len(WD)}, 이번에 확인 {min(len(todo), MAX)}/{len(todo)}")
    session = None
    try:
        from rembg import new_session
        import wiki_cutout
        session = new_session("u2net_human_seg")
    except Exception as e:  # noqa: BLE001
        print("사진 다듬기 못 씀:", e)
    os.makedirs(CDIR, exist_ok=True)
    got = photos = 0
    for tid in todo[:MAX]:
        tq = WD[tid]["q"]
        try:
            te = ents([tq], "claims").get(tq) or {}
            sts = [x for x in ((te.get("claims") or {}).get("P286") or []) if x.get("rank") != "deprecated" and not (x.get("qualifiers") or {}).get("P582")]
            sts.sort(key=lambda x: ("9" if x.get("rank") == "preferred" else "0") + qual_time(x, "P580"), reverse=True)
            cq = val_id(sts[0]) if sts else None
            if not cq:
                st[tid] = {"t": now, "none": True}
                continue
            ce = ents([cq]).get(cq) or {}
            cl = ce.get("claims") or {}
            # 감독 경력 (P6087 지도한 팀)
            car = []
            for x in cl.get("P6087") or []:
                q = val_id(x)
                if q:
                    car.append([q, qual_time(x, "P580"), qual_time(x, "P582")])
            names = ents(list({c[0] for c in car} | {val_id(x) for x in (cl.get("P27") or [])[:1]} | {val_id(x) for x in (cl.get("P19") or [])[:1]}), "labels")
            dob = claim_time(ce, "P569")
            age = None
            if len(dob) == 10:
                b, n = datetime.date.fromisoformat(dob), datetime.date.today()
                age = n.year - b.year - ((n.month, n.day) < (b.month, b.day))
            nat = label(names.get(val_id((cl.get("P27") or [{}])[0]) or ""), ("en",))
            bp = label(names.get(val_id((cl.get("P19") or [{}])[0]) or ""), ("en",))
            career = [{"af": None, "es": q2es.get(q, ""), "team": label(names.get(q), ("en",)), "start": a, "end": b} for q, a, b in car if label(names.get(q), ("en",))]
            # 사진
            photo = ""
            p18 = cl.get("P18") or []
            if p18 and session:
                fn = os.path.join(CDIR, f"w{cq}.webp")
                if os.path.exists(fn):
                    photo = f"cphoto/w{cq}.webp"
                else:
                    f = p18[0]["mainsnak"]["datavalue"]["value"]
                    raw = get("https://commons.wikimedia.org/wiki/Special:FilePath/" + urllib.parse.quote(f.replace(" ", "_")) + "?width=640")
                    im, how = wiki_cutout.cutout(raw, session)
                    if im is not None:
                        im.thumbnail((128, 128))
                        im.save(fn, "WEBP", quality=82, method=6)
                        photo = f"cphoto/w{cq}.webp"
                        photos += 1
            st[tid] = {"t": now, "q": cq, "name": label(ce, ("en",)), "age": age, "birth": dob, "birthPlace": bp, "nationality": nat,
                       "career": career, "photo": photo}
            got += 1
            time.sleep(0.5)
        except Exception as e:  # noqa: BLE001
            print(f"  {WD[tid].get('name')}: 실패 {str(e)[:80]}")
    json.dump(st, open(STATE, "w"), ensure_ascii=False, separators=(",", ":"))

    # coaches.json: API-Football 감독은 그대로, 없는 팀·감독이 바뀐 팀만 Wikidata로
    cj = json.load(open(os.path.join(ROOT, "coaches.json"))) if os.path.exists(os.path.join(ROOT, "coaches.json")) else {"coaches": {}, "teams": {}}
    co = {k: v for k, v in cj.get("coaches", {}).items() if v.get("src") != "wikidata"}
    last = lambda n: (norm(n).split(" ") or [""])[-1]
    used = 0
    for tid, w in st.items():
        if not w.get("name"):
            continue
        a = co.get(tid)
        if a and (last(a.get("last") or a.get("name")) == last(w["name"]) or last(w["name"]) in norm(a.get("name"))):
            continue   # 같은 감독: API-Football 자료(사진·경력)를 그대로 씀
        co[tid] = {"src": "wikidata", "q": w["q"], "name": w["name"], "first": "", "last": "", "age": w["age"], "birth": w["birth"], "birthPlace": w["birthPlace"],
                   "birthCountry": "", "nationality": w["nationality"], "height": "", "career": w["career"], "t": int(w["t"] * 1000), "photo": w["photo"]}
        used += 1
    cj["coaches"] = co
    cj["generated"] = str(datetime.date.today())
    json.dump(cj, open(os.path.join(ROOT, "coaches.json"), "w"), ensure_ascii=False, separators=(",", ":"))
    print(f"WD_COACH_SUMMARY checked {got} newPhotos {photos} wikidataCoachesInFile {used} totalCoaches {len(co)}")


if __name__ == "__main__":
    main()
