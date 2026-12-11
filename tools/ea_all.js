// EA FC 전체 선수(남자) 받기 -> state/ea_all.json  ('FutScout 추정 가치' 학습용: 245팀 밖 선수까지 Transfermarkt 가치와 짝지어 학습 자료를 늘림)
// 실행: node tools/ea_all.js   (GitHub Actions: value_train.yml)
const fs = require("fs");
const W = global.window = global;
global.localStorage = { _: {}, getItem(k) { return this._[k] ?? null; }, setItem(k, v) { this._[k] = String(v); } };
eval(fs.readFileSync("engine/engine_data.js", "utf8").replace("window.FS_DATA", "W.FS_DATA"));
eval(fs.readFileSync("engine/engine.js", "utf8").replace("window.FSEngine = { handle,", "window.FSEngine = { eaPage: eaPageProps, compactEa, handle,"));   // EA 쪽 함수 두 개를 꺼내 씀
const E = W.FSEngine;
(async () => {
  const first = (await E.eaPage({})).ratingDetails || {};
  const total = parseInt(first.totalItems, 10) || 0, per = (first.items || []).length || 1;
  const pages = Math.min(400, Math.ceil(total / per));
  console.log(`EA 전체 ${total}명, 한 쪽 ${per}명 -> ${pages}쪽`);
  const out = {};
  const add = items => { for (const it of items || []) { const p = E.compactEa(it); if (p && p.gender !== 1) out[p.id] = { first: p.first, last: p.last, common: p.common, ovr: p.ovr, pos: p.pos, birth: p.birth, skill: p.skill, weak: p.weak, team: p.team, league: p.league, face: p.face }; } };
  add(first.items);
  let next = 2, fails = 0;
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (next <= pages) {
      const pg = next++;
      for (let k = 0; k < 3; k++) {
        try { add(((await E.eaPage({ page: pg })).ratingDetails || {}).items); break; }
        catch (e) { if (k === 2) { fails++; console.log(`  ${pg}쪽 실패: ${e.message}`); } else await new Promise(r => setTimeout(r, 3000)); }
      }
      if (pg % 25 === 0) console.log(`  ${pg}/${pages}쪽, 지금까지 ${Object.keys(out).length}명`);
    }
  }));
  fs.mkdirSync("state", { recursive: true });
  fs.writeFileSync("state/ea_all.json", JSON.stringify({ generated: new Date().toISOString().slice(0, 10), players: out }));
  console.log(`EA_ALL players ${Object.keys(out).length} failedPages ${fails}`);
  process.exit(0);
})();
