// 한 번만 쓰는 확인용: API-Football 이적 정보 모양 보기 (호출 수 = 팀 수). 결과 요약을 로그에 찍음
const KEY = process.env.APIFOOTBALL_KEY, teams = (process.env.TEAMS || "157").split(",");
const H = { headers: { "x-apisports-key": KEY } };
(async () => {
  for (const t of teams) {
    const j = await (await fetch("https://v3.football.api-sports.io/transfers?team=" + t, H)).json();
    const R = j.response || [];
    console.log(`TEAM ${t} errors ${JSON.stringify(j.errors)} players ${R.length}`);
    const types = {}, years = {}; let n = 0, own = 0;
    for (const p of R) for (const tr of p.transfers || []) {
      n++; const ty = tr.type == null ? "null" : /\d/.test(tr.type) ? "FEE" : tr.type; types[ty] = (types[ty] || 0) + 1;
      const y = (tr.date || "????").slice(0, 4); years[y] = (years[y] || 0) + 1;
      if ((tr.teams.in || {}).id == t || (tr.teams.out || {}).id == t) own++;
    }
    console.log(` transfers ${n} (this team involved ${own}) types ${JSON.stringify(types)}`);
    console.log(` years ${JSON.stringify(Object.entries(years).sort().slice(-14))}`);
    console.log(` fee samples ${JSON.stringify(R.flatMap(p => p.transfers).map(x => x.type).filter(x => x && /\d/.test(x)).slice(0, 25))}`);
    const recent = R.flatMap(p => p.transfers.map(x => [p.player.name, x.date, x.type, x.teams.out.name, "->", x.teams.in.name])).filter(x => x[1] >= "2025-06").slice(0, 30);
    console.log(` recent ${JSON.stringify(recent)}`);
    console.log(` sample ${JSON.stringify(R.find(p => p.transfers.length > 3)).slice(0, 1500)}`);
    await new Promise(r => setTimeout(r, 7000));
  }
})();
