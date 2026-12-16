// EA 능력치 페이지가 주는 선수 항목 이름 확인 (잠재력 값이 있는지). 저장소는 바꾸지 않음
// 실행: node tools/ea_probe.js   (GitHub Actions: ea_probe.yml, 수동)
const fs = require("fs");
const W = global.window = global;
global.localStorage = { _: {}, getItem(k) { return this._[k] ?? null; }, setItem(k, v) { this._[k] = String(v); } };
eval(fs.readFileSync("engine/engine_data.js", "utf8").replace("window.FS_DATA", "W.FS_DATA"));
eval(fs.readFileSync("engine/engine.js", "utf8").replace("window.FSEngine = { handle,", "window.FSEngine = { eaPage: eaPageProps, compactEa, handle,"));
const E = W.FSEngine;
(async () => {
  const rd = (await E.eaPage({})).ratingDetails || {};
  const items = rd.items || [];
  console.log("ratingDetails keys:", Object.keys(rd).join(", "));
  console.log("items on page:", items.length, "total:", rd.totalItems);
  if (!items.length) return;
  const it = items[0];
  console.log("ITEM KEYS:", Object.keys(it).join(", "));
  const flat = (o, p = "") => Object.entries(o || {}).flatMap(([k, v]) => v && typeof v === "object" && !Array.isArray(v) ? flat(v, p + k + ".") : [[p + k, v]]);
  const all = flat(it);
  console.log("POTENTIAL-LIKE:", JSON.stringify(all.filter(([k]) => /pot|growth|future|dev/i.test(k))));
  console.log("NUMERIC TOP-LEVEL:", JSON.stringify(Object.entries(it).filter(([, v]) => typeof v === "number")));
  for (const x of items.slice(0, 5)) console.log("  ", x.firstName, x.lastName, "ovr", x.overallRating, "age?", x.birthdate, "pot?", x.potential ?? x.potentialRating ?? "(없음)");
})().catch(e => { console.log("PROBE FAIL", e.message); process.exit(0); });
