// EA FC 전체 선수(남자) 받기
//  -> state/ea_all.json : 가치 공식 학습용 (짧은 모양)
//  -> ea_all.json       : 앱용 '나머지 EA 표' — 245팀 표(ea_index.json)에 없는 EA 선수 전부를 같은 v2 모양으로 (EA 번호 기준)
//     앱은 245팀 밖 팀 라인업에서 ESPN 선수를 생년월일 + 이름으로 이 표에서 바로 찾음 (EA 사이트 접속 없이)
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
  const out = {}, full = {};
  const add = items => { for (const it of items || []) { const p = E.compactEa(it); if (p && p.gender !== 1) { full[p.id] = p; out[p.id] = { first: p.first, last: p.last, common: p.common, ovr: p.ovr, pos: p.pos, birth: p.birth, skill: p.skill, weak: p.weak, team: p.team, league: p.league, face: p.face }; } } };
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
  // 앱용 나머지 EA 표 (ea_index.json 과 같은 v2 포장: 국기·로고·스타일 사전 + 능력치 숫자 배열)
  const ix = fs.existsSync("ea_index.json") ? JSON.parse(fs.readFileSync("ea_index.json", "utf8")) : { players: {} };
  const inIx = new Set(Object.values(ix.players || {}).map(e => String(e.id)));
  const keys = W.FS_DATA.STAT_KEYS, flags = {}, logos = {}, styles = {}, packed = {};
  for (const [id, e] of Object.entries(full)) {
    if (inIx.has(String(id)) || !e.birth) continue;
    const x = Object.assign({}, e);
    if (x.nation && x.nationFlag) flags[x.nation] = x.nationFlag; delete x.nationFlag;
    if (x.teamId && x.teamLogo) logos[x.teamId] = x.teamLogo; delete x.teamLogo;
    x.attrs = keys.map(k => (e.attrs || {})[k] ?? null);
    x.styles = (e.styles || []).map(st => { styles[st.label] = [st.desc, st.img]; return st.plus ? [st.label, 1] : [st.label]; });
    if (x.name === (x.common || `${x.first} ${x.last}`.trim())) delete x.name;
    delete x.gender;
    packed[id] = x;
  }
  const gen = new Date().toISOString().slice(0, 10);
  if (Object.keys(full).length > 10000) {
    fs.writeFileSync("ea_all.json", JSON.stringify({ v: 2, generated: gen, keys, flags, logos, styles, players: packed }));
    fs.writeFileSync("ea_all_meta.json", JSON.stringify({ generated: gen, players: Object.keys(packed).length }));
    console.log(`EA_ALL_APP players ${Object.keys(packed).length} size ${Math.round(fs.statSync("ea_all.json").size / 1024)}KB`);
  }
  fs.mkdirSync("state", { recursive: true });
  fs.writeFileSync("state/ea_all.json", JSON.stringify({ generated: new Date().toISOString().slice(0, 10), players: out }));
  console.log(`EA_ALL players ${Object.keys(out).length} failedPages ${fails}`);
  process.exit(0);
})();
