"""이적료 채우기: API-Football에 이적료가 없는 이적(종류 tr/na)을 위키백과 리그별 이적 목록으로 채운다.

- 문서: "List of {나라} football transfers summer 2026", "... winter 2025–26" (영어 위키백과)
  표 모양이 나라마다 달라서(한 표 / 팀별 In·Out 표) '선수 + 보낸 팀/받은 팀 + 이적료' 열이 있는 표를 다 읽음
- 받은 문서는 state/wiki_tr/ 에 보관. 끝난 이적시장 문서는 마감 45일 뒤까지만 다시 받고 그 뒤로는 안 받음
- 짝짓기: 선수 이름 + (보낸 팀 또는 받은 팀) + 같은 이적시장 기간
- 파운드는 대충 유로로 바꿈 (1.17). 앱은 € 로 보여줌
실행: python tools/wiki_fees.py   (transfers.json 을 고쳐 씀)
"""
import json, os, re, sys, time, unicodedata, datetime, io, urllib.request, urllib.parse

UA = {"User-Agent": "FutScoutData/1.0 (https://github.com/omthmi/futscout-data; personal hobby app)"}
CACHE = "state/wiki_tr"
COUNTRIES = ["English", "Spanish", "Italian", "German", "French", "Dutch", "Portuguese", "Scottish", "Belgian", "Turkish",
             "Austrian", "Swiss", "Greek", "Danish", "Norwegian", "Swedish", "Saudi Arabian", "Brazilian", "Argentine", "Mexican",
             "South Korean", "Japanese"]
FIRST_YEAR = 2022
RATE = {"£": 1.17, "€": 1.0, "$": 0.92}
STOP = set("fc cf afc sc ac cd club de sk fk if bk ssc as ss us sv vfb vfl tsg 1 rc ud sd ca the calcio football cp sl".split())
ALIAS = {"spurs": "tottenham", "qpr": "queens park rangers", "munich": "munchen", "internazionale": "inter", "wolverhampton": "wolves", "utd": "united", "manchester united": "man united"}


def norm(s):
    s = unicodedata.normalize("NFD", str(s or "")).encode("ascii", "ignore").decode().lower()
    s = re.sub(r"\[[^\]]*\]", " ", s)            # 각주 [12]
    s = re.sub(r"[^a-z0-9 ]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def toks(s):
    t = [ALIAS.get(x, x) for x in norm(s).split()]
    return [x for x in t if x and x not in STOP]


def club_sim(a, b):
    A, B = toks(a), toks(b)
    if not A or not B:
        return False
    if A == B or " ".join(A).startswith(" ".join(B)) or " ".join(B).startswith(" ".join(A)):
        return True
    inter = [x for x in A if x in B and len(x) > 2]
    return len(inter) >= 1 and len(inter) >= min(len(A), len(B)) / 2


def name_match(af, es):
    a, e = norm(af), norm(es)
    if not a or not e:
        return 0
    if a == e:
        return 3
    at, et = a.split(), e.split()
    if len(at) > 1 and len(at[0]) == 1:
        rest = " ".join(at[1:])
        return 2 if (e.endswith(" " + rest) or " ".join(et[1:]) == rest) and et[0][0] == at[0] else 0
    if at[-1] == et[-1] and at[0] == et[0]:
        return 2
    if len(at) == 1 or len(et) == 1:
        return 1 if (a in et or e in at) else 0
    common = [t for t in at if len(t) > 2 and t in et]
    return 2 if len(common) >= 2 else 0


def parse_fee(t):
    t = str(t or "")
    m = re.search(r"([£€$])\s*([\d.,]+)\s*(bn|billion|m|million|k|thousand)?", t, re.I)
    if not m:
        return None
    num = m.group(2).replace(",", "")
    try:
        v = float(num)
    except ValueError:
        return None
    u = (m.group(3) or "").lower()
    if u in ("m", "million"):
        v *= 1e6
    elif u in ("k", "thousand"):
        v *= 1e3
    elif u in ("bn", "billion"):
        v *= 1e9
    elif v < 1000:           # "£15.5" 처럼 단위가 빠진 경우 = 백만으로 봄
        v *= 1e6
    v *= RATE[m.group(1)]
    return int(round(v)) if v >= 10000 else None


def windows(today):
    """(제목 꼬리, 시작, 끝) — 끝 = 이적시장 마감 무렵"""
    out = []
    for y in range(FIRST_YEAR, today.year + 1):
        out.append((f"summer {y}", datetime.date(y, 5, 15), datetime.date(y, 9, 15)))
        out.append((f"winter {y}–{str(y + 1)[2:]}", datetime.date(y, 12, 15), datetime.date(y + 1, 2, 20)))
    return [w for w in out if w[1] <= today]


def fetch(title):
    q = urllib.parse.urlencode({"action": "parse", "page": title, "prop": "text", "format": "json", "formatversion": "2", "redirects": "1"})
    req = urllib.request.Request("https://en.wikipedia.org/w/api.php?" + q, headers=UA)
    with urllib.request.urlopen(req, timeout=60) as r:
        j = json.loads(r.read().decode("utf-8"))
    if "error" in j:
        return None
    return j["parse"]["text"]


def parse_page(html, page_club=""):
    """문서의 표들 -> [날짜, 선수, 보낸 팀, 받은 팀, 이적료 글자]
    page_club: 팀 시즌 문서("2026–27 Real Madrid CF season")면 그 팀 — 보낸/받은 팀 열이 하나뿐인 표의 나머지 쪽"""
    import pandas as pd
    from bs4 import BeautifulSoup
    soup = BeautifulSoup(html, "lxml")
    rows, section = [], ""
    for el in soup.find_all(["h2", "h3", "h4", "table"]):
        if el.name != "table":
            section = el.get_text(" ", strip=True).replace("[edit]", "").strip()
            continue
        if "wikitable" not in (el.get("class") or []):
            continue
        if "football-squad" in (el.get("class") or []):
            # 팀별 In/Out 명단 (독일·스페인·프랑스식): "선수 (from 팀)", "(on loan to 팀)" — 날짜·이적료 없음
            for tr in el.find_all("tr"):
                fn = tr.find(class_="fn")
                it = tr.find("i")
                if not fn or not it:
                    continue
                note = it.get_text(" ", strip=True)
                m = re.search(r"\b(from|to)\s+(.+?)\)?$", note.strip("() "), re.I)
                if not m:
                    continue
                other = m.group(2).strip()
                fr, to = (other, section) if m.group(1).lower() == "from" else (section, other)
                rows.append(["", fn.get_text(" ", strip=True), fr, to, note])
            continue
        try:
            df = pd.read_html(io.StringIO(str(el)))[0]
        except Exception:
            continue
        cols = [" ".join(str(x) for x in (c if isinstance(c, tuple) else (c,)) if "Unnamed" not in str(x)).lower() for c in df.columns]
        def col(*keys):
            for i, c in enumerate(cols):
                if any(re.search(r"\b" + re.escape(k) + r"\b", c) for k in keys):
                    return i
            return None
        ip, ifee = col("player", "name"), col("fee", "price", "cost")
        ifr, ito, idt = col("moving from", "from", "previous", "former"), col("moving to", "to", "new club", "destination"), col("date")
        if ip is None or (ifr is None and ito is None):   # 이적료 칸이 없는 표(스페인·독일식)도 이동 기록으로 읽음
            continue
        cap = (el.find("caption").get_text(" ", strip=True).lower() if el.find("caption") else "")
        for r in df.itertuples(index=False):
            v = lambda i: "" if i is None or str(r[i]) == "nan" else str(r[i])
            fr, to = v(ifr), v(ito)
            if ifr is None:
                fr = page_club or section
            if ito is None:
                to = page_club or section
            rows.append([v(idt), v(ip), fr, to, v(ifee)])
    return rows


def wiki_search(q):
    qs = urllib.parse.urlencode({"action": "query", "list": "search", "srsearch": q, "srlimit": "5", "format": "json", "formatversion": "2"})
    req = urllib.request.Request("https://en.wikipedia.org/w/api.php?" + qs, headers=UA)
    with urllib.request.urlopen(req, timeout=60) as r:
        return [x["title"] for x in json.loads(r.read().decode("utf-8")).get("query", {}).get("search", [])]


def season_rows(team_id, team_name, y, budget):
    """팀 시즌 문서(예: '2025–26 Real Madrid CF season')의 이적 표. y = 시즌이 시작한 해. 받은 것은 state/wiki_season 에 보관"""
    fn = f"state/wiki_season/{team_id}_{y}.json"
    tag = f"{y}\u2013{str(y + 1)[2:]}"
    cached = json.load(open(fn)) if os.path.exists(fn) else None
    today = datetime.date.today()
    season_settled = str(datetime.date(y + 1, 3, 31))      # 겨울 시장 끝나고 한참 뒤면 더 안 바뀜
    if cached and (cached.get("fetched", "") >= season_settled or cached.get("fetched", "") >= str(today - datetime.timedelta(days=20))):
        return cached.get("rows", []), budget
    if budget <= 0:
        return (cached or {}).get("rows", []), budget
    budget -= 1
    title, rows = "", []
    try:
        for t in wiki_search(f"{tag} {team_name} season"):
            if t.startswith(tag + " ") and t.endswith(" season") and club_sim(t[len(tag) + 1:-7], team_name):
                title = t
                break
        if title:
            html = fetch(title)
            rows = parse_page(html, team_name) if html else []
        time.sleep(1)
    except Exception as e:
        print(f"  {team_name} {tag}: 실패 {e}")
        return (cached or {}).get("rows", []), budget
    os.makedirs("state/wiki_season", exist_ok=True)
    json.dump({"title": title, "fetched": str(today), "rows": rows}, open(fn, "w"), ensure_ascii=False)
    return rows, budget


def fill(T, names, clubs, pools):
    """pools(날짜) -> 그 이적에 맞춰 볼 위키 줄들. 이적료를 찾으면 채움"""
    filled = 0
    for eid, moves in T["p"].items():
        nms = names.get(eid)
        if not nms:
            continue
        for m in moves:
            if m[1] not in ("tr", "na") or not m[0]:
                continue
            fr, to = clubs.get(str(m[3]), ""), clubs.get(str(m[4]), "")
            for r in pools(m):
                if max(max(name_match(n, r[1]), name_match(r[1], n)) for n in nms) < 2:
                    continue
                if not (club_sim(fr, r[2]) or club_sim(to, r[3])):
                    continue
                fee = parse_fee(r[4])
                if fee:
                    m[1], m[2] = "fee", fee
                    filled += 1
                    break
    return filled


ESPN_KIND = {"Loan": "loan", "Free": "free", "Undisclosed": "tr", "Swap": "tr", "Allocation": "tr", "Fee": "fee"}


def merge_espn(T):
    """ESPN 이적 기록(tools/espn_transfers.py, 2008~2025): 우리 기록에 없는 이동을 더하고, 종류를 모르던 이동은 ESPN 종류로.
    선수 = ESPN 번호(그대로), 팀 키 = "e"+ESPN 팀 번호"""
    d = "state/espn_tr"
    if not os.path.isdir(d):
        return 0, 0
    teams = json.load(open("state/espn_teams.json")) if os.path.exists("state/espn_teams.json") else {}
    clubs = T.setdefault("clubs", {})
    seen, added, fixed = set(), 0, 0
    for f in sorted(os.listdir(d)):
        for date, aid, fr, to, typ, disp, amt in json.load(open(f"{d}/{f}")):
            if not date or fr == to or (aid, date, fr, to) in seen:
                continue
            seen.add((aid, date, fr, to))
            kind = ESPN_KIND.get(typ, "na")
            fee = (parse_fee(disp) or (int(amt) if amt and amt >= 10000 else None)) if kind == "fee" else None   # ESPN은 통화 없이 숫자만 -> 대략 유로로 봄 (Transfermarkt가 있으면 그 값으로 바뀜)
            if kind == "fee" and not fee:
                kind = "tr"
            fk, tk = ("e" + fr) if fr else "", ("e" + to) if to else ""
            for k, t in ((fk, fr), (tk, to)):
                if k and k not in clubs:
                    clubs[k] = (teams.get(t) or {}).get("name", "")
            fname, tname = clubs.get(fk, ""), clubs.get(tk, "")
            rows = T["p"].setdefault(str(aid), [])
            dup = None
            for r in rows:
                if r[0] and days_between(r[0], date) <= 25 and (club_sim(fname, clubs.get(str(r[3]), "")) or club_sim(tname, clubs.get(str(r[4]), ""))):
                    dup = r
                    break
            if dup:
                if dup[1] in ("tr", "na") and kind in ("loan", "free", "fee"):
                    dup[1] = kind
                    if fee and not dup[2]:
                        dup[2] = fee
                    fixed += 1
                continue
            rows.append([date, kind, fee, fk, tk])
            added += 1
    for rows in T["p"].values():
        rows.sort(key=lambda r: r[0], reverse=True)
    return added, fixed


def merge_tm(T):
    """Transfermarkt 데이터셋(2026년 7월까지, tools/tm_import.py)의 이적료: 빈 이적료를 먼저 채우고(값이 다르면 TM), 우리 기록에 없는 이적은 더함"""
    fn = "state/tm/transfers.json"
    if not os.path.exists(fn):
        return 0, 0
    tm = json.load(open(fn))
    clubs = T.setdefault("clubs", {})
    exact = {}
    for k, n in clubs.items():
        exact.setdefault(" ".join(sorted(toks(n))), k)
    def key(tid, name):
        k = exact.get(" ".join(sorted(toks(name))))
        if k:
            return int(k) if str(k).isdigit() else k
        kk = "t" + str(tid)
        clubs[kk] = name
        return kk
    filled = added = 0
    for eid, moves in tm.items():
        rows = T["p"].setdefault(eid, [])
        for d, fee, fid, fname, tid, tname in moves:
            if not d:
                continue
            best = None
            for r in rows:
                if r[0] and days_between(r[0], d) <= 60 and (club_sim(fname, clubs.get(str(r[3]), "")) or club_sim(tname, clubs.get(str(r[4]), ""))):
                    best = r
                    break
            if best:
                if best[1] != "loan" and best[2] != fee:
                    best[1], best[2] = "fee", fee
                    filled += 1
            else:
                rows.append([d, "fee", fee, key(fid, fname), key(tid, tname)])
                added += 1
        rows.sort(key=lambda r: r[0], reverse=True)
    return filled, added


def days_between(a, b):
    return abs((datetime.date.fromisoformat(a[:10]) - datetime.date.fromisoformat(b[:10])).days)


MONTHS = {m: i + 1 for i, m in enumerate(["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"])}


def wiki_date(txt, ws, we):
    t = norm(txt)
    m = re.search(r"(\d{1,2}) ([a-z]+)(?: (\d{4}))?", t)
    if m and m.group(2) in MONTHS:
        y = int(m.group(3)) if m.group(3) else (ws.year if MONTHS[m.group(2)] >= ws.month else we.year)
        try:
            return str(datetime.date(y, MONTHS[m.group(2)], int(m.group(1))))
        except ValueError:
            pass
    return str(ws + (we - ws) / 2)


def wiki_kind(fee_txt):
    t = norm(fee_txt)
    f = parse_fee(fee_txt)
    if "loan" in t and ("end" in t or "return" in t or "recall" in t):
        return "ret", None
    if "loan" in t:
        return "loan", None
    if f:
        return "fee", f
    if "free" in t or "released" in t or "contract terminated" in t:
        return "free", None
    if "undisclosed" in t or "swap" in t or "exchange" in t:
        return "tr", None
    return "na", None


def merge_wiki_moves(T, pages, since):
    """ESPN이 비어 있는 2025년 10월 이후: 위키백과 이적 목록의 이동을 우리 선수(245팀 EA 표, ESPN 번호)에 붙임
    선수 이름 + (보낸 팀 또는 받은 팀이 그 선수 팀과 같음)이 맞고, 후보가 하나일 때만"""
    ea = json.load(open("ea_index.json"))["players"]
    clubs = T.setdefault("clubs", {})
    exact = {}
    for k, n in clubs.items():
        exact.setdefault(" ".join(sorted(toks(n))), k)
    def key(name):
        k = exact.get(" ".join(sorted(toks(name))))
        if k:
            return int(k) if str(k).isdigit() else k
        kk = "w:" + name.strip()
        clubs[kk] = name.strip()
        return kk
    by_last = {}
    for e, p in ea.items():
        nm = p.get("common") or f"{p.get('first', '')} {p.get('last', '')}".strip()
        last = norm(nm).split(" ")[-1] if norm(nm) else ""
        if last:
            by_last.setdefault(last, []).append((e, nm, p.get("team", "")))
    added = 0
    for tail, (ws, we, wrows) in pages.items():
        if we < since:
            continue
        for r in wrows:
            date_txt, player, fr, to, fee_txt = r[0], r[1], r[2], r[3], r[4]
            pn = norm(re.sub(r"\(.*?\)", "", player))
            if not pn or not (fr or to):
                continue
            named = [(c, max(name_match(c[1], player), name_match(player, c[1]))) for c in by_last.get(pn.split(" ")[-1], [])]
            named = [x for x in named if x[1] >= 2]
            cands = [c for c, sc in named if club_sim(c[2], fr) or club_sim(c[2], to)]
            if not cands:   # EA 팀 이름이 다를 때(Spurs, QPR, 라이선스 없는 가짜 이름): 성·이름이 똑같은 사람이 하나뿐이면
                cands = [c for c, sc in named if sc == 3]
            if len(cands) != 1:
                continue
            eid = cands[0][0]
            date = wiki_date(date_txt, ws, we)
            if date < str(since):
                continue
            kind, fee = wiki_kind(fee_txt)
            rows = T["p"].setdefault(eid, [])
            dup = None
            for x in rows:
                if x[0] and days_between(x[0], date) <= 40 and (club_sim(fr, clubs.get(str(x[3]), "")) or club_sim(to, clubs.get(str(x[4]), ""))):
                    dup = x
                    break
            if dup:
                if dup[1] in ("tr", "na") and kind != "na":
                    dup[1] = kind
                    if fee and not dup[2]:
                        dup[2] = fee
                continue
            rows.append([date, kind, fee, key(fr), key(to)])
            rows.sort(key=lambda x: x[0], reverse=True)
            added += 1
    return added


def main():
    T = json.load(open("transfers.json"))
    st = json.load(open("state/tr_state.json")) if os.path.exists("state/tr_state.json") else {}
    clubs = T.get("clubs", {})
    # ESPN 선수 -> 이름들 (ESPN 이름 + API-Football 이름)
    names = {}
    for eid, n in (st.get("names") or {}).items():
        names.setdefault(eid, set()).add(n)
    match = st.get("match") or {}
    for f in os.listdir("state/tr"):
        raw = json.load(open(f"state/tr/{f}"))
        for pid, (nm, _) in raw.items():
            if pid in match:
                names.setdefault(match[pid], set()).add(nm)

    es_added, es_fixed = merge_espn(T)
    print(f"ESPN(2008~2025): 새로 더한 이적 {es_added}, 종류를 고친 이적 {es_fixed}")
    tm_filled, tm_added = merge_tm(T)
    clubs = T["clubs"]
    print(f"Transfermarkt(2026년 7월까지): 이적료 채움/고침 {tm_filled}, 새로 더한 이적 {tm_added}")
    today = datetime.date.today()
    os.makedirs(CACHE, exist_ok=True)
    pages, fetched, missing = {}, 0, 0
    for tail, ws, we in windows(today):
        wrows = []
        for c in COUNTRIES:
            title = f"List of {c} football transfers {tail}"
            fn = f"{CACHE}/{norm(title).replace(' ', '_')}.json"
            cached = json.load(open(fn)) if os.path.exists(fn) else None
            settled = cached and cached.get("fetched", "") >= str(we + datetime.timedelta(days=45))
            stale = not cached or (cached.get("v") != 3 and ws >= datetime.date(2025, 5, 1)) or (not settled and cached.get("fetched", "") < str(today - datetime.timedelta(days=7)))
            if stale:
                try:
                    html = fetch(title)
                    rows = parse_page(html) if html else []
                    cached = {"v": 3, "title": title, "fetched": str(today), "exists": bool(html), "rows": rows}
                    json.dump(cached, open(fn, "w"), ensure_ascii=False)
                    fetched += 1
                    time.sleep(1)
                except Exception as e:
                    print(f"  {title}: 실패 {e}")
                    if not cached:
                        continue
            if not cached.get("exists"):
                missing += 1
            wrows += [r + [c] for r in cached.get("rows", [])]
        pages[tail] = (ws, we, wrows)
        print(f"{tail}: 위키 이적 {len(wrows)}줄")

    wiki_added = merge_wiki_moves(T, pages, datetime.date(2025, 10, 1))
    print(f"위키 이적 목록에서 더한 이동(2025년 10월 이후): {wiki_added}")
    def by_window(m):
        d = datetime.date.fromisoformat(m[0][:10])
        for tail, (ws, we, wrows) in pages.items():
            if ws - datetime.timedelta(days=30) <= d <= we + datetime.timedelta(days=30):
                return wrows
        return []
    filled = fill(T, names, clubs, by_window)

    # 2단계: 아직 이적료가 빈 이적 -> 그 팀의 시즌 문서 (스페인·독일·프랑스처럼 리그 목록에 이적료가 없는 나라)
    af2team = {}
    for tid, t in (st.get("teams") or {}).items():
        if t.get("af"):
            af2team[str(t["af"])] = (tid, t.get("name", ""))
    need = {}
    for eid, moves in T["p"].items():
        if eid not in names:
            continue
        for m in moves:
            if m[1] in ("tr", "na") and m[0] >= str(FIRST_YEAR):
                d = datetime.date.fromisoformat(m[0][:10])
                y = d.year if d.month >= 5 else d.year - 1
                for side in (m[3], m[4]):
                    if str(side) in af2team:
                        need[(af2team[str(side)], y)] = True
    budget, season_cache = int(os.environ.get("WIKI_SEASON_MAX", "80")), {}
    for (team, y) in sorted(need, key=lambda k: -k[1]):
        rows, budget = season_rows(team[0], team[1], y, budget)
        season_cache[(team[0], y)] = rows
    def by_season(m):
        d = datetime.date.fromisoformat(m[0][:10])
        y = d.year if d.month >= 5 else d.year - 1
        out = []
        for side in (m[3], m[4]):
            t = af2team.get(str(side))
            if t:
                out += season_cache.get((t[0], y), [])
        return out
    filled2 = fill(T, names, clubs, by_season)
    left = sum(1 for mv in T["p"].values() for m in mv if m[1] in ("tr", "na") and m[0] >= str(FIRST_YEAR))
    print(f"WIKI_SUMMARY espnAdded {es_added} wikiMoves {wiki_added} tmFilled {tm_filled} tmAdded {tm_added} listPages {fetched} missingPages {missing} filledFromLists {filled} seasonPages {len(season_cache)} filledFromSeasons {filled2} stillMissing(since {FIRST_YEAR}) {left}")
    json.dump(T, open("transfers.json", "w"), ensure_ascii=False, separators=(",", ":"))


if __name__ == "__main__":
    main()
