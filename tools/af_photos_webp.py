"""tmp_af/*.png (감독은 coach_*.png -> cphoto/) (tools/af_collect.js 가 받은 API-Football 선수 사진) -> app/pphoto/<ESPN 선수 번호>.webp
그리고 app/player_photos.json 에 목록을 적는다 (앱이 FS_DATA.PPH 로 읽음)."""
import json, os, glob, datetime
from PIL import Image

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
        im.thumbnail((128, 128), Image.LANCZOS)
        im.save(os.path.join(out_dir, pid + ".webp"), "WEBP", quality=82, method=6)
        n += 1
    except Exception as e:
        print("skip", f, e)
files = {os.path.splitext(os.path.basename(p))[0]: os.path.basename(p) for p in sorted(glob.glob(os.path.join(dst, "*.webp")))}
with open(os.path.join(ROOT, "player_photos.json"), "w", encoding="utf-8") as fp:
    json.dump({"generated": datetime.datetime.utcnow().strftime("%Y-%m-%d"), "files": files}, fp, separators=(",", ":"))
print(f"converted {n}, total {len(files)} photos")
