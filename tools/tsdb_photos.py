# -*- coding: utf-8 -*-
"""EA에 없는 선수 사진: TheSportsDB (무료 공개 키, 가입 없음) — API-Football 정지(2026-12-11) 뒤 대신 씀
- 대상: ea_index.json 의 none(EA에 없는 선수) 중 pphoto/<ESPN 번호>.webp 가 아직 없는 선수
- ESPN에서 이름·태어난 해 -> TheSportsDB 선수 검색(이름) -> 축구 선수이고 태어난 해가 1년 안이며 이름이 맞는 사람이 하나일 때만
- 사진: 배경 없는 컷아웃(strCutout) 우선, 없으면 일반 사진(strThumb) -> tmp_af/<번호>.png -> tools/af_photos_webp.py 가 webp로
- 못 찾은 선수는 30일 뒤 다시. 한 번에 최대 TSDB_MAX명, 부를 때마다 4초 쉼(너무 많다고 하면 1분 쉼) (무료 키를 조심해서)
실행: python tools/tsdb_photos.py   (GitHub Actions: af_photos.yml 안에서, 위키 사진 단계보다 먼저)
"""
import json, os, sys, time, urllib.parse, urllib.request, unicodedata, re
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PDIR, TMP, STATE = os.path.join(ROOT, "pphoto"), os.path.join(ROOT, "tmp_af"), os.path.join(ROOT, "state", "tsdb_state.json")
UA = "FutScout/3.0 (https://github.com/omthmi/futscout-data; personal football app)"
MAX, RETRY_DAYS = int(os.environ.get("TSDB_MAX", "300")), 30
BASE = "https://www.thesportsdb.com/api/v1/json/123/"


def get(url, binary=False):
    last = None
    for a in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=40) as r:
                b = r.read()
                return b if binary else json.loads(b.decode("utf-8") or "null")
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(65 if "429" in str(e) else 5 * (a + 1))   # 너무 많이 부름 -> 1분 넘게 쉼
    raise last


def norm(s):
    s = unicodedata.normalize("NFD", str(s or "")).encode("ascii", "ignore").decode().lower()
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9 ]", " ", s)).strip()


def name_ok(a, b):
    a, b = norm(a), norm(b)
    if not a or not b:
        return False
    if a == b:
        return True
    at, bt = a.split(), b.split()
    return at[-1] == bt[-1] and at[0][0] == bt[0][0]


def espn_person(pid):
    d = get(f"https://site.web.api.espn.com/apis/common/v3/sports/soccer/athletes/{pid}")
    a = (d or {}).get("athlete") or {}
    y = (a.get("dateOfBirth") or "")[:4]
    if not y.isdigit():
        m = str(a.get("displayDOB") or "").split("/")
        y = m[-1] if len(m) == 3 else ""
    if not y.isdigit() and str(a.get("age") or "").isdigit():
        y = str(time.gmtime().tm_year - int(a["age"]))
    return a.get("displayName") or a.get("fullName") or "", int(y) if y.isdigit() else None


def find(name, year):
    d = get(BASE + "searchplayers.php?" + urllib.parse.urlencode({"p": name.replace(" ", "_")}))
    ps = [p for p in ((d or {}).get("player") or []) if (p.get("strSport") or "") == "Soccer"]
    ok = []
    for p in ps:
        by = (p.get("dateBorn") or "")[:4]
        if year and by.isdigit() and abs(int(by) - year) > 1:
            continue
        if not year and not by.isdigit():
            continue
        if name_ok(name, p.get("strPlayer")):
            ok.append(p)
    return ok[0] if len(ok) == 1 else None


def main():
    ix = json.load(open(os.path.join(ROOT, "ea_index.json")))
    st = json.load(open(STATE)) if os.path.exists(STATE) else {}
    now = time.time()
    todo = [pid for pid in ix.get("none", []) if not os.path.exists(os.path.join(PDIR, pid + ".webp"))
            and not (pid in st and now - st[pid].get("t", 0) < RETRY_DAYS * 86400)]
    print(f"TheSportsDB: EA에 없는 선수 {len(ix.get('none', []))}, 이번에 찾을 {min(len(todo), MAX)}/{len(todo)}")
    os.makedirs(TMP, exist_ok=True)
    got = miss = err = 0
    for pid in todo[:MAX]:
        name = ""
        try:
            name, year = espn_person(pid)
            p = find(name, year) if name else None
            time.sleep(4)
            url = p and (p.get("strCutout") or p.get("strThumb"))
            if url:
                b = get(url, binary=True)
                if len(b) > 2000:
                    open(os.path.join(TMP, pid + ".png"), "wb").write(b)
                    got += 1
                    res = "cutout" if p.get("strCutout") else "thumb"
                else:
                    res = "tiny"
            else:
                miss += 1
                res = "none"
        except Exception as e:  # noqa: BLE001
            err += 1
            st[pid] = {"t": 0, "name": name, "res": f"error {str(e)[:60]}"}   # 오류는 다음 실행 때 다시
            continue
        st[pid] = {"t": now, "name": name, "res": res}
    json.dump(st, open(STATE, "w"), ensure_ascii=False, separators=(",", ":"))
    print(f"TSDB_SUMMARY got {got} none {miss} errors {err}")


if __name__ == "__main__":
    main()
