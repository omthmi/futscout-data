"""(확인용) ESPN 리그 주소가 맞는지: 리그 이름·최근 경기 수·팀 수"""
import json, sys, urllib.request
for s in sys.argv[1].split(","):
    try:
        d = json.load(urllib.request.urlopen(f"https://site.api.espn.com/apis/site/v2/sports/soccer/{s}/scoreboard?dates=20261101-20261210&limit=300", timeout=30))
        L = (d.get("leagues") or [{}])[0]
        t = json.load(urllib.request.urlopen(f"https://site.api.espn.com/apis/site/v2/sports/soccer/{s}/teams", timeout=30))
        ts = t["sports"][0]["leagues"][0]["teams"]
        print(f"{s} => {L.get('name')} | events {len(d.get('events', []))} | teams {len(ts)} {[x['team']['displayName'] for x in ts][:3]} | logo {((L.get('logos') or [{}])[0]).get('href', '')}")
    except Exception as e:
        print(f"{s} => 실패 {e}")
