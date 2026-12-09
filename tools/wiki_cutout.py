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


def espn_name(pid):
    d = get(f"https://site.web.api.espn.com/apis/common/v3/sports/soccer/athletes/{pid}")
    a = d.get("athlete") or {}
    return a.get("displayName") or a.get("fullName") or ""


def photo_url(name):
    """위키백과 문서 사진(설명에 football) -> 없으면 Wikidata 검색(악센트 무시) 축구 선수 항목의 P18"""
    q = urllib.parse.urlencode({"action": "query", "format": "json", "formatversion": 2, "redirects": 1, "prop": "pageimages|description",
                                "piprop": "thumbnail", "pithumbsize": 640, "titles": name})
    d = get("https://en.wikipedia.org/w/api.php?" + q)
    for pg in (d.get("query") or {}).get("pages") or []:
        if pg.get("thumbnail") and any(w in (pg.get("description") or "").lower() for w in ("football", "soccer")):
            return pg["thumbnail"]["source"]
    q = urllib.parse.urlencode({"action": "wbsearchentities", "format": "json", "search": name, "language": "en", "type": "item", "limit": 5})
    sr = get("https://www.wikidata.org/w/api.php?" + q).get("search") or []
    ids = [r["id"] for r in sr if any(w in (r.get("description") or "").lower() for w in ("football", "soccer"))
           and not any(w in (r.get("description") or "").lower() for w in ("club", "team", "season", "manager", "coach", "referee"))][:3]
    if not ids:
        return ""
    ents = get("https://www.wikidata.org/w/api.php?" + urllib.parse.urlencode({"action": "wbgetentities", "format": "json", "ids": "|".join(ids), "props": "claims"})).get("entities") or {}
    for i in ids:
        p18 = ((ents.get(i) or {}).get("claims") or {}).get("P18") or []
        if p18:
            f = p18[0]["mainsnak"]["datavalue"]["value"]
            return "https://commons.wikimedia.org/wiki/Special:FilePath/" + urllib.parse.quote(f.replace(" ", "_")) + "?width=640"
    return ""


FACE = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
EYE = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_eye.xml")


def face_box(rgb, strict=True):
    """strict: 눈까지 보이는 가장 큰 얼굴 / 느슨하게: 얼굴만 (선글라스·옆모습 등)"""
    g = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    fs = FACE.detectMultiScale(g, scaleFactor=1.1, minNeighbors=6 if strict else 4, minSize=(max(24, g.shape[1] // 20),) * 2)
    for f in sorted(fs, key=lambda f: -f[2] * f[3]):
        x, y, w, h = f
        if not strict:
            return f
        eyes = EYE.detectMultiScale(g[y:y + h // 2 + h // 8, x:x + w], scaleFactor=1.1, minNeighbors=4, minSize=(max(6, w // 10),) * 2)
        if len(eyes) >= 1:
            return f
    return None


def head_from_alpha(a):
    """얼굴을 못 찾을 때: 배경 지운 사람 모양에서 머리 위치를 어림 (맨 위 부분의 가운데, 머리 폭 = 위쪽 15% 줄들의 폭)"""
    ys, xs = np.where(a > 40)
    if len(ys) < 500:
        return None
    top, bot = ys.min(), ys.max()
    band = a[top:top + max(8, int((bot - top) * 0.15))] > 40
    cols = np.where(band.any(axis=0))[0]
    if not len(cols):
        return None
    hw = max(10, cols.max() - cols.min())            # 머리 폭
    cx = (cols.min() + cols.max()) / 2
    return int(cx - hw / 2), int(top + hw * 0.15), int(hw), int(hw * 1.15)   # 얼굴 상자처럼 (x, y, w, h)


def cutout(raw, session):
    """감독 사진과 같은 방식: 배경 제거 -> 얼굴 기준 머리·어깨 정사각형 -> 256px 투명. 얼굴을 못 찾거나 이상하면 None"""
    img = Image.open(io.BytesIO(raw)).convert("RGB")
    rgb = np.array(img)
    cut = remove(img, session=session)
    W, H = cut.size
    alpha = np.array(cut)[:, :, 3]
    fb, how = None, "ok"
    for strict in (True, False):
        f = face_box(rgb, strict)
        if f is not None and (alpha[f[1]:f[1] + f[3], f[0]:f[0] + f[2]] > 40).mean() >= 0.6:
            fb = f; how = "ok" if strict else "ok-loose"; break
    if fb is None:
        fb = head_from_alpha(alpha); how = "ok-shape"
    if fb is None:
        return None, "no face"
    x, y, w, h = fb
    side, cx, top = int(h * 2.6), x + w / 2, int(y - h * 0.62)
    left = int(cx - side / 2)
    canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    canvas.paste(cut.crop((max(0, left), max(0, top), min(W, left + side), min(H, top + side))), (max(0, -left), max(0, -top)))
    cover = (np.array(canvas)[:, :, 3] > 40).mean()
    if not 0.2 <= cover <= 0.78:
        return None, f"coverage {cover:.2f}"
    return canvas.resize((SIZE, SIZE), Image.LANCZOS), how


def main():
    ix = json.load(open(os.path.join(ROOT, "ea_index.json"), encoding="utf-8"))
    st = json.load(open(STATE, encoding="utf-8")) if os.path.exists(STATE) else {}
    now = time.time()
    todo = [pid for pid in ix.get("none", []) if not os.path.exists(os.path.join(PDIR, pid + ".webp"))
            and not (pid in st and now - st[pid].get("t", 0) < RETRY_DAYS * 86400
                     and not (st[pid].get("v", 1) < 2 and st[pid].get("res", "") != "no photo"))][:MAX]
    print(f"wiki cutout: none {len(ix.get('none', []))}, todo now {len(todo)}")
    session, stats = new_session("u2net_human_seg"), {}
    os.makedirs(PDIR, exist_ok=True)
    for k, pid in enumerate(todo, 1):
        res = "error"
        try:
            name = st.get(pid, {}).get("name") or espn_name(pid)
            url = photo_url(name) if name else ""
            if not url:
                res = "no photo"
            else:
                im, res = cutout(get(url, binary=True), session)
                if im is not None:
                    im.save(os.path.join(PDIR, pid + ".webp"), "WEBP", quality=82, method=6)
        except Exception as e:  # noqa: BLE001
            res = f"error {str(e)[:60]}"; name = st.get(pid, {}).get("name", "")
        st[pid] = {"t": now, "name": name, "res": res, "v": 2}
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
