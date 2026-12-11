"""Transfermarkt 공개 데이터셋(dcaribou/transfermarkt-datasets, 2026년 7월에 업데이트 멈춤)을 한 번 받아
우리 선수(ESPN 번호)와 짝짓고, 필요한 숫자만 state/tm/ 에 남긴다.

- 짝짓기: ea_index.json 의 선수(ESPN 번호 -> EA 이름·생년월일·소속)와 Transfermarkt 선수를 생년월일 + 이름(+ 소속)으로
- state/tm/transfers.json : {ESPN 선수: [[날짜, 이적료(유로), 보낸 팀 TM번호, 보낸 팀 이름, 받은 팀 TM번호, 받은 팀 이름], ...]}  이적료 > 0 인 것만
    -> tools/wiki_fees.py 가 transfers.json 의 빈 이적료를 채우고(위키보다 먼저), 우리 기록에 없는 이적은 더함
- state/tm/values.json    : {ESPN 선수: [시장 가치(유로), 날짜, 계약 만료일]}  앱에는 안 보임. 'FutScout 추정 가치' 공식 학습용
실행: python tools/tm_import.py   (GitHub Actions: tm_import.yml, 손으로 한 번)
"""
import csv, gzip, io, json, os, re, sys, unicodedata, urllib.request, zipfile

URL = "https://pub-e682421888d945d684bcae8890b0ec20.r2.dev/data/transfermarkt-datasets.zip"
ZIP = "/tmp/tm.zip"
OUT = "state/tm"
csv.field_size_limit(10 ** 8)


def norm(s):
    s = unicodedata.normalize("NFD", str(s or "")).encode("ascii", "ignore").decode().lower()
    s = s.replace("-", " ")
    s = re.sub(r"[^a-z0-9 ]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


STOP = set("fc cf afc sc ac cd club de sk fk if bk ssc as ss us sv vfb vfl tsg 1 rc ud sd ca the calcio football cp sl real r".split())


def club_toks(s):
    return [x for x in norm(s).split() if x and x not in STOP]


def club_sim(a, b):
    A, B = club_toks(a), club_toks(b)
    return bool(A and B and (A == B or any(x in B and len(x) > 2 for x in A)))


def read_csv(z, base):
    """zip 안에서 base(.csv 또는 .csv.gz) 를 찾아 dict 행으로"""
    names = [n for n in z.namelist() if re.search(rf"(^|/){base}\.csv(\.gz)?$", n)]
    if not names:
        print(f"  {base}: zip 안에 없음. 들어 있는 것: {z.namelist()[:30]}")
        return []
    raw = z.read(names[0])
    if names[0].endswith(".gz"):
        raw = gzip.decompress(raw)
    rows = list(csv.DictReader(io.StringIO(raw.decode("utf-8"))))
    print(f"  {names[0]}: {len(rows)}줄, 열 {list(rows[0].keys()) if rows else []}")
    if rows:
        print(f"    예: {json.dumps(rows[0], ensure_ascii=False)[:400]}")
    return rows


def num(v):
    try:
        f = float(v)
        return f if f == f else None
    except (TypeError, ValueError):
        return None


def match_players(ea, by_dob):
    """EA 선수(dict: 번호 -> first/last/common/birth/team) <-> Transfermarkt 선수. 생년월일이 같고 이름 낱말이 겹치는 사람이 하나일 때"""
    match, miss, amb = {}, 0, 0
    for eid, e in ea.items():
        d = (e.get("birth") or "")[:10]
        cands = by_dob.get(d, [])
        if not cands:
            miss += 1
            continue
        names = set()
        for n in (e.get("common"), f"{e.get('first', '')} {e.get('last', '')}", e.get("name")):
            names.update(t for t in norm(n).split() if len(t) > 2)
        def score(p):
            pt = set(t for t in norm(f"{p.get('name', '')} {p.get('first_name', '')} {p.get('last_name', '')}").split() if len(t) > 2)
            return len(names & pt)
        sc = sorted(((score(p), p) for p in cands), key=lambda x: -x[0])
        good = [p for s, p in sc if s > 0 and s == sc[0][0]]
        if len(good) > 1:
            good = [p for p in good if club_sim(p.get("current_club_name", ""), e.get("team", ""))] or good
        if len(good) == 1:
            match[eid] = good[0]
        elif good:
            amb += 1
        else:
            miss += 1
    return match, miss, amb


def main():
    if not os.path.exists(ZIP):
        print("받는 중", URL)
        req = urllib.request.Request(URL, headers={"User-Agent": "FutScoutData/1.0"})
        with urllib.request.urlopen(req, timeout=600) as r, open(ZIP, "wb") as f:
            while True:
                b = r.read(1 << 20)
                if not b:
                    break
                f.write(b)
    print("zip", os.path.getsize(ZIP) // (1 << 20), "MB")
    z = zipfile.ZipFile(ZIP)
    players = read_csv(z, "players")
    transfers = read_csv(z, "transfers")

    ea = json.load(open("ea_index.json"))["players"]
    # Transfermarkt 선수: 생년월일별
    by_dob = {}
    for p in players:
        d = (p.get("date_of_birth") or "")[:10]
        if d:
            by_dob.setdefault(d, []).append(p)

    match, miss, amb = match_players(ea, by_dob)
    print(f"짝짓기: EA 표 선수 {len(ea)}명 중 {len(match)}명 ({len(match) * 100 // max(1, len(ea))}%), 못 찾음 {miss}, 애매 {amb}")

    tm2e = {p["player_id"]: eid for eid, p in match.items()}
    tr = {}
    for t in transfers:
        eid = tm2e.get(t.get("player_id"))
        if not eid:
            continue
        fee = num(t.get("transfer_fee"))
        if not fee or fee <= 0 or (t.get("transfer_date") or "") > "2026-08-31":   # 미래 날짜(계약 끝나는 날 등) 빼기
            continue
        tr.setdefault(eid, []).append([(t.get("transfer_date") or "")[:10], int(fee), t.get("from_club_id") or "", t.get("from_club_name") or "",
                                       t.get("to_club_id") or "", t.get("to_club_name") or ""])
    for v in tr.values():
        v.sort(key=lambda x: x[0], reverse=True)
    values = {}
    for eid, p in match.items():
        mv = num(p.get("market_value_in_eur"))
        if mv:
            values[eid] = [int(mv), p.get("last_season") or "", (p.get("contract_expiration_date") or "")[:10]]
    os.makedirs(OUT, exist_ok=True)
    json.dump(tr, open(f"{OUT}/transfers.json", "w"), ensure_ascii=False, separators=(",", ":"))
    json.dump(values, open(f"{OUT}/values.json", "w"), ensure_ascii=False, separators=(",", ":"))
    json.dump({"source": "dcaribou/transfermarkt-datasets (current to 2026-07-06)", "matched": len(match), "eaPlayers": len(ea),
               "withFees": len(tr), "fees": sum(len(v) for v in tr.values()), "values": len(values)}, open(f"{OUT}/meta.json", "w"))
    # EA 전체 선수(state/ea_all.json, tools/ea_all.js)가 있으면: 학습 자료를 245팀 밖까지 늘림 -> state/tm/train_all.json {EA 번호: [가치, 마지막 시즌]}
    if os.path.exists("state/ea_all.json"):
        ea_all = json.load(open("state/ea_all.json"))["players"]
        m2, miss2, amb2 = match_players(ea_all, by_dob)
        # 학습용 '최근 이적료': 2026-06-30 전 이적료 > 0 중 가장 최근 것, 가장 큰 것
        fees = {}
        for t in transfers:
            f = num(t.get("transfer_fee"))
            d = (t.get("transfer_date") or "")[:10]
            if f and f > 0 and d and d < "2026-06-30":
                fees.setdefault(t.get("player_id"), []).append((d, int(f)))
        train = {}
        for k, p in m2.items():
            mv = num(p.get("market_value_in_eur"))
            if mv:
                fl = sorted(fees.get(p["player_id"], []))
                train[k] = [int(mv), p.get("last_season") or "", fl[-1][1] if fl else 0, int(fl[-1][0][:4]) if fl else 0, max((x[1] for x in fl), default=0)]
        json.dump(train, open(f"{OUT}/train_all.json", "w"), separators=(",", ":"))
        print(f"EA 전체 {len(ea_all)}명 중 짝 {len(m2)} (못 찾음 {miss2}, 애매 {amb2}), 가치 있음 {len(train)}")
    top = sorted(values.items(), key=lambda x: -x[1][0])[:12]
    print("시장 가치 위:", [(ea[e].get("common") or ea[e].get("last"), v[0] // 1000000) for e, v in top])
    print(f"TM_SUMMARY matched {len(match)} playersWithFees {len(tr)} fees {sum(len(v) for v in tr.values())} values {len(values)}")


if __name__ == "__main__":
    main()
