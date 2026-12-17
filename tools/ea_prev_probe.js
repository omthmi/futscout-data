// EA 사이트에 작년(FC 26) 능력치가 남아 있는지 확인 (저장소는 안 바꿈)
const fs = require("fs");
const W = global.window = global;
global.localStorage = { _: {}, getItem(k) { return this._[k] ?? null; }, setItem(k, v) { this._[k] = String(v); } };
eval(fs.readFileSync("engine/engine_data.js", "utf8").replace("window.FS_DATA", "W.FS_DATA"));
eval(fs.readFileSync("engine/engine.js", "utf8").replace("window.FSEngine = { handle,", "window.FSEngine = { eaPage: eaPageProps, compactEa, handle,"));
const E = W.FSEngine;
const show = (tag, pp) => { const rd = pp.ratingDetails || {}; const it = (rd.items || [])[0] || {};
  console.log(tag, "| pageProps keys:", Object.keys(pp).join(","), "| total", rd.totalItems, "| first", it.firstName, it.lastName, it.overallRating);
  const s = JSON.stringify(pp); const m = s.match(/"[a-zA-Z]*(game|edition|season|year|fc2\d|fc 2\d)[a-zA-Z]*"\s*:\s*("[^"]{0,40}"|\d+)/gi); if (m) console.log("   game-ish:", [...new Set(m)].slice(0, 15).join(" ; ")); };
(async () => {
  for (const [tag, params] of [["default", {}], ["gameId=fc26", { gameId: "fc26" }], ["game=fc26", { game: "fc26" }], ["edition=26", { edition: "26" }], ["version=fc26", { version: "fc26" }]]) {
    try { show(tag, await E.eaPage(params, "en")); } catch (e) { console.log(tag, "FAIL", e.message); }
  }
})();
