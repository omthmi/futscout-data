// 한 번만 쓰는 확인용: API-Football 이적 정보 모양 보기 (호출 수 = 팀 수)
const fs = require("fs");
const KEY = process.env.APIFOOTBALL_KEY, teams = (process.env.TEAMS || "157").split(",");
(async () => {
  fs.mkdirSync("probe_out", { recursive: true });
  const s = await (await fetch("https://v3.football.api-sports.io/status", { headers: { "x-apisports-key": KEY } })).json();
  console.log("used", JSON.stringify(s.response.requests));
  for (const t of teams) {
    const j = await (await fetch("https://v3.football.api-sports.io/transfers?team=" + t, { headers: { "x-apisports-key": KEY } })).json();
    fs.writeFileSync(`probe_out/transfers_${t}.json`, JSON.stringify(j));
    console.log(t, "errors", JSON.stringify(j.errors), "players", (j.response || []).length);
    await new Promise(r => setTimeout(r, 7000));
  }
})();
