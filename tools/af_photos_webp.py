"""tmp_af/*.png (감독은 coach_*.png -> cphoto/) (tools/af_collect.js 가 받은 API-Football 선수 사진) -> app/pphoto/<ESPN 선수 번호>.webp
그리고 app/player_photos.json 에 목록을 적는다 (앱이 FS_DATA.PPH 로 읽음)."""
import json, os, glob, datetime
from PIL import Image
try:
    from rembg import remove, new_session
    REMBG = new_session("u2net_human_seg")
except Exception as e:  # rembg 가 없으면 배경 그대로
    print("rembg 없음:", e); REMBG = None

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
src, dst = os.path.join(ROOT, "tmp_af"), os.path.join(ROOT, "pphoto")
os.makedirs(dst, exist_ok=True)
n = 0
cdst = os.path.join(ROOT, "cphoto")
os.makedirs(cdst, exist_ok=True)
for f in glob.glob(os.path.join(src, "*.png")):
    pid = os.path.splitext(os.path.basename(f))[0]
    out_dir = dst
    if pid.startswith("coach_"):
        pid, out_dir = pid[6:], cdst
    try:
        im = Image.open(f).convert("RGBA")
        if REMBG:   # 배경 지우기 (EA 카드처럼)
            im = remove(im, session=REMBG).convert("RGBA")
            bb = im.getchannel("A").point(lambda v: 255 if v > 24 else 0).getbbox()
            if bb:   # 사람 부분만 남기고 정사각형으로 (머리 위 여백 조금, 아래는 어깨에서 자름)
                x0, y0, x1, y1 = bb; side = max(x1 - x0, y1 - y0); cx = (x0 + x1) // 2
                top = max(0, y0 - side // 12); im = im.crop((cx - side // 2, top, cx - side // 2 + side, top + side))
        im.thumbnail((128, 128), Image.LANCZOS)
        im.save(os.path.join(out_dir, pid + ".webp"), "WEBP", quality=82, method=6)
        n += 1
    except Exception as e:
        print("skip", f, e)
files = {os.path.splitext(os.path.basename(p))[0]: os.path.basename(p) for p in sorted(glob.glob(os.path.join(dst, "*.webp")))}
with open(os.path.join(ROOT, "player_photos.json"), "w", encoding="utf-8") as fp:
    json.dump({"generated": datetime.datetime.utcnow().strftime("%Y-%m-%d"), "files": files}, fp, separators=(",", ":"))
print(f"converted {n}, total {len(files)} photos")
