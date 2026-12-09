# -*- coding: utf-8 -*-
"""EA에도 API-Football에도 사진이 없는 선수: 위키백과/Wikidata 사진 -> 배경 지우고 얼굴 기준 머리·어깨로 잘라 EA 카드처럼.
대상: ea_index.json 의 none(EA에 없는 선수) 중 pphoto/<번호>.webp 가 아직 없는 선수. 한 번에 최대 MAX명, 30일마다 다시 시도.
API-Football 사진이 나중에 생기면 그쪽이 덮어씀 (af_collect.js -> af_photos_webp.py).
실행: python tools/wiki_cutout.py   (GitHub Actions: af_photos.yml 안에서)
"""
import io, json, os, sys, time, urllib.parse, urllib.request
import cv2
import numpy as np
from PIL import Image
from rembg import new_session, remove

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PDIR, STATE = os.path.join(ROOT, "pphoto"), os.path.join(ROOT, "state", "wiki_state.json")
UA = "FutScout/3.0 (https://github.com/omthmi/futscout-data; personal football app; player photo cutouts) python-urllib"
MAX, RETRY_DAYS, SIZE = int(os.environ.get("WIKI_MAX", "250")), 30, 256


def get(url, binary=False):
    last = None
    for a in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=40) as r:
                b = r.read()
                return b if binary else json.loads(b.decode("utf-8"))
        except Exception as e:  # noqa: BLE001
            last = e; time.sleep(2 * (a + 1))
    raise last


def espn_person(pid):
    """ESPN 선수 이름 + 태어난 해 (같은 이름 다른 사람을 거르는 데 씀)"""
    d = get(f"https://site.web.api.espn.com/apis/common/v3/sports/soccer/athletes/{pid}")
    a = d.get("athlete") or {}
    y = (a.get("dateOfBirth") or "")[:4]
    if not y.isdigit():   # ESPN 표기: "31/8/1993" 또는 나이만
        m = str(a.get("displayDOB") or "").split("/")
        y = m[-1] if len(m) == 3 else ""
    if not y.isdigit() and str(a.get("age") or "").isdigit():
        y = str(time.gmtime().tm_year - int(a["age"]))
    return a.get("displayName") or a.get("fullName") or "", int(y) if y.isdigit() else None


def born_year(ent):
    p = ((ent or {}).get("claims") or {}).get("P569") or []
    try:
        return int(p[0]["mainsnak"]["datavalue"]["value"]["time"][1:5])
    except Exception:  # noqa: BLE001
        return None


def entities(ids):
    if not ids:
        return {}
    return get("https://www.wikidata.org/w/api.php?" + urllib.parse.urlencode({"action": "wbgetentities", "format": "json", "ids": "|".join(ids), "props": "claims"})).get("entities") or {}


def same_person(ent, year):
    """태어난 해가 둘 다 있고 1년 안에서 같아야 같은 사람으로 봄 (하나라도 모르면 쓰지 않음 - 엉뚱한 사람보다 실루엣이 나음)"""
    by = born_year(ent)
    return year is not None and by is not None and abs(by - year) <= 1


def photo_url(name, year):
    """위키백과 문서 사진(설명에 football, 태어난 해 일치) -> 없으면 Wikidata 검색(악센트 무시) 축구 선수 항목의 P18"""
    q = urllib.parse.urlencode({"action": "query", "format": "json", "formatversion": 2, "redirects": 1, "prop": "pageimages|description|pageprops",
                                "piprop": "thumbnail", "pithumbsize": 640, "ppprop": "wikibase_item", "titles": name})
    d = get("https://en.wikipedia.org/w/api.php?" + q)
    for pg in (d.get("query") or {}).get("pages") or []:
        if pg.get("thumbnail") and any(w in (pg.get("description") or "").lower() for w in ("football", "soccer")):
            qid = (pg.get("pageprops") or {}).get("wikibase_item")
            if qid and same_person(entities([qid]).get(qid), year):
                return pg["thumbnail"]["source"]
    q = urllib.parse.urlencode({"action": "wbsearchentities", "format": "json", "search": name, "language": "en", "type": "item", "limit": 5})
    sr = get("https://www.wikidata.org/w/api.php?" + q).get("search") or []
    ids = [r["id"] for r in sr if any(w in (r.get("description") or "").lower() for w in ("football", "soccer"))
           and not any(w in (r.get("description") or "").lower() for w in ("club", "team", "season", "manager", "coach", "referee"))][:3]
    if not ids:
        return ""
    ents = entities(ids)
    for i in ids:
        p18 = ((ents.get(i) or {}).get("claims") or {}).get("P18") or []
        if p18 and same_person(ents.get(i), year):
            f = p18[0]["mainsnak"]["datavalue"]["value"]
            return "https://commons.wikimedia.org/wiki/Special:FilePath/" + urllib.parse.quote(f.replace(" ", "_")) + "?width=640"
    return ""


# 얼굴 찾기: OpenCV YuNet (딥러닝 얼굴 검출, 예전 Haar 방식은 옷 무늬를 얼굴로 보는 일이 있었음)
YUNET = os.path.join(ROOT, "state", "face_yunet.onnx")


def face_box(rgb):
    """가장 확실한 얼굴 하나 (x, y, w, h). 점수 0.85 미만이면 None"""
    h0, w0 = rgb.shape[:2]
    det = cv2.FaceDetectorYN.create(YUNET, "", (w0, h0), 0.85, 0.3, 50)
    _, faces = det.detect(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR))
    if faces is None or not len(faces):
        return None
    f = max(faces, key=lambda r: r[14] * r[2] * r[3])   # 점수 x 크기
    x, y, w, h = [int(v) for v in f[:4]]
    if w < max(20, w0 // 30):
        return None
    # YuNet 상자는 이마 위가 빠져서 조금 크게 (예전 방식 상자와 비슷하게)
    return x - int(w * 0.08), y - int(h * 0.12), int(w * 1.16), int(h * 1.12)


def cutout(raw, session):
    """감독 사진과 같은 방식: 배경 제거 -> 얼굴 기준 머리·어깨 정사각형 -> 256px 투명. 얼굴을 못 찾거나 이상하면 None"""
    img = Image.open(io.BytesIO(raw)).convert("RGB")
    rgb = np.array(img)
    cut = remove(img, session=session)
    W, H = cut.size
    alpha = np.array(cut)[:, :, 3]
    fb, how = face_box(rgb), "ok"
    if fb is None:
        return None, "no face"
    x, y, w, h = fb
    if (alpha[max(0, y):y + h, max(0, x):x + w] > 40).mean() < 0.6:
        return None, "face not on cut-out person"
    side, cx, top = int(h * 2.2), x + w / 2, int(y - h * 0.42)   # EA 사진처럼 머리가 크게, 위 여백 조금
    left = int(cx - side / 2)
    canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    canvas.paste(cut.crop((max(0, left), max(0, top), min(W, left + side), min(H, top + side))), (max(0, -left), max(0, -top)))
    cover = (np.array(canvas)[:, :, 3] > 40).mean()
    if not 0.08 <= cover <= 0.8:
        return None, f"coverage {cover:.2f}"
    return canvas.resize((SIZE, SIZE), Image.LANCZOS), how


def main():
    ix = json.load(open(os.path.join(ROOT, "ea_index.json"), encoding="utf-8"))
    st = json.load(open(STATE, encoding="utf-8")) if os.path.exists(STATE) else {}
    now = time.time()
    for pid, v in st.items():   # 예전 방식(v<3)으로 만든 사진은 지우고 다시
        if v.get("v", 1) < 5 and v.get("res", "") != "no photo":
            if v.get("res", "").startswith("ok") and os.path.exists(os.path.join(PDIR, pid + ".webp")) and not v.get("af"):
                os.remove(os.path.join(PDIR, pid + ".webp"))
            v["t"] = 0
    todo = [pid for pid in ix.get("none", []) if not os.path.exists(os.path.join(PDIR, pid + ".webp"))
            and not (pid in st and now - st[pid].get("t", 0) < RETRY_DAYS * 86400)][:MAX]
    print(f"wiki cutout: none {len(ix.get('none', []))}, todo now {len(todo)}")
    session, stats = new_session("u2net_human_seg"), {}
    os.makedirs(PDIR, exist_ok=True)
    for k, pid in enumerate(todo, 1):
        res = "error"
        try:
            name, year = espn_person(pid)
            url = photo_url(name, year) if name else ""
            if not url:
                res = "no photo"
            else:
                im, res = cutout(get(url, binary=True), session)
                if im is not None:
                    im.save(os.path.join(PDIR, pid + ".webp"), "WEBP", quality=82, method=6)
        except Exception as e:  # noqa: BLE001
            res = f"error {str(e)[:60]}"; name = st.get(pid, {}).get("name", "")
        st[pid] = {"t": now, "name": name, "res": res, "v": 5}
        stats[res.split(" ")[0]] = stats.get(res.split(" ")[0], 0) + 1
        if k % 25 == 0:
            print(f"  {k}/{len(todo)} {stats}")
            json.dump(st, open(STATE, "w", encoding="utf-8"), ensure_ascii=False)
        time.sleep(0.3)
    json.dump(st, open(STATE, "w", encoding="utf-8"), ensure_ascii=False)
    print(f"WIKI_CUTOUT {stats}")
    made = [pid for pid in todo if st[pid]["res"].startswith("ok")]
    if made and "--montage" in sys.argv:   # 확인용 한 장 (카드 노란 바탕 위)
        t = 96; cols = 12; rows = (len(made) + cols - 1) // cols
        m = Image.new("RGB", (cols * t, rows * t), (255, 255, 255))
        for k, pid in enumerate(made):
            bg = Image.new("RGBA", (t, t), (254, 243, 199, 255)); bg.alpha_composite(Image.open(os.path.join(PDIR, pid + ".webp")).convert("RGBA").resize((t, t)))
            m.paste(bg.convert("RGB"), ((k % cols) * t, (k // cols) * t))
        m.save(sys.argv[sys.argv.index("--montage") + 1])


if __name__ == "__main__":
    main()
