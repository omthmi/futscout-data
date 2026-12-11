// 추정 가치 재료: 우리 245팀 선수(ea_index.json 의 ESPN 번호)의 시즌별 선발 수·골, 국가대표 여부 (ESPN, 무료)
// -> state/espn_play.json {ESPN 선수: {s: {시즌 시작 해: [선발, 골]}, nat: 0|1}}
// 실행: node tools/espn_play.js   (GitHub Actions: value_train.yml)
const fs = require("fs");
const W = global.window = global;
global.localStorage = { _: {}, getItem(k) { return this._[k] ?? null; }, setItem(k, v) { this._[k] = String(v); } };
eval(fs.readFileSync("engine/engine_data.js", "utf8").replace("window.FS_DATA", "W.FS_DATA"));
eval(fs.readFileSync("engine/engine.js", "utf8").replace("window.FSEngine = { handle,",
  "window.FSEngine = { espnBio, bioSpan, teamKind, esJson, ESPN_WEB, handle,"));
const E = W.FSEngine;
(async () => {
  const ids = Object.keys(JSON.parse(fs.readFileSync("ea_index.json", "utf8")).players);
  const out = {}; let i = 0, fails = 0, done = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (i < ids.length) {
      const aid = ids[i++];
      try {
        const hist = await E.espnBio(aid);
        const items = hist.map(t => Object.assign({ kind: E.teamKind(t.displayName, "") }, E.bioSpan(t.seasons), { id: String(t.id || "") }));
        const nat = items.some(t => t.kind === "nat") ? 1 : 0;
        const recent = items.filter(t => t.kind === "club" && (t.current || +t.end >= 2024)).slice(0, 3);
        const s = {};
        for (const t of recent) {
          const st = await E.esJson(`${E.ESPN_WEB}athletes/${aid}/stats?team=${t.id}`, 12 * 3600);
          const cat = (st.categories || [])[0] || {}, names = cat.names || [], labels = cat.labels || [];
          const ix = (n, l) => { const a = names.indexOf(n); return a >= 0 ? a : labels.indexOf(l); };
          const iS = ix("starts", "STRT"), iG = ix("totalGoals", "G");
          for (const r of cat.statistics || []) {
            if (String(r.teamId) !== t.id) continue;
            const se = r.season || {}, lbl = se.displayName || "";
            const m = lbl.match(/^(\d{4})/); const yr = m ? +m[1] : (se.year || 0);
            if (yr < 2023) continue;
            const v = k => k >= 0 && r.stats && !isNaN(+r.stats[k]) ? +r.stats[k] : 0;
            const a = s[yr] || (s[yr] = [0, 0]); a[0] += v(iS); a[1] += v(iG);
          }
        }
        out[aid] = { s, nat };
      } catch (e) { fails++; }
      if (++done % 500 === 0) console.log(`  ${done}/${ids.length}`);
    }
  }));
  fs.writeFileSync("state/espn_play.json", JSON.stringify(out));
  console.log(`ESPN_PLAY players ${Object.keys(out).length} fails ${fails}`);
  process.exit(0);
})();
