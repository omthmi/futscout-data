// EA 능력치 표 만들기: 앱이 다루는 245팀(engine_data WD.teams)의 ESPN 스쿼드를 앱 엔진으로 EA와 짝지어
// ESPN 선수 번호 -> EA 능력치(compactEa) 표를 ea_index.json 으로 쓴다. 앱은 이 표를 받아 EA 접속·짝짓기 없이 바로 씀.
// 실행: node tools/ea_index.js   (GitHub Actions: ea_index.yml, 한 달에 한 번)
const fs = require("fs");
const W = global.window = global;
global.localStorage = { _: {}, getItem(k) { return this._[k] ?? null; }, setItem(k, v) { this._[k] = String(v); } };
W.FS_NO_PREBUILT = true;   // 지난달 표가 아니라 EA에서 새로 짝지음
eval(fs.readFileSync("engine/engine_data.js", "utf8").replace("window.FS_DATA", "W.FS_DATA"));
eval(fs.readFileSync("engine/engine.js", "utf8"));
const E = W.FSEngine;
(async () => {
  const ids = Object.keys(W.FS_DATA.WD.teams), players = {}, none = new Set(), stats = [];
  let i = 0, done = 0, total = 0, withEa = 0;
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (i < ids.length) {
      const id = ids[i++];
      try {
        const t = await E.handle(`/api/team?id=${id}`);
        const mem = (t.squad || []).flatMap(g => g.members);
        let n = 0;
        for (const m of mem) { if (!m.fmId) continue; if (m.ea) { players[m.fmId] = m.ea; n++; } else none.add(String(m.fmId)); }
        total += mem.length; withEa += n; done++;
        stats.push(`${t.team.name}: ${n}/${mem.length}`);
      } catch (e) { stats.push(`${id} 실패: ${e.message}`); }
    }
  }));
  // ESPN 팀 -> EA 팀 (표에 없는 선수를 앱이 직접 찾을 때 씀)
  const teamMap = {}; for (const [k, v] of Object.entries(E.EA.teamMap)) if (k.startsWith("es")) teamMap[k] = v;
  // 크기 줄이기: 국기·팀 로고·플레이 스타일 설명은 한 번만 적고, 능력치는 정해진 순서의 숫자 배열로 (앱 엔진의 eaUnpack 이 되돌림)
  const keys = W.FS_DATA.STAT_KEYS, flags = {}, logos = {}, styles = {}, packed = {};
  for (const [pid, e] of Object.entries(players)) {
    const x = Object.assign({}, e);
    if (x.nation && x.nationFlag) flags[x.nation] = x.nationFlag; delete x.nationFlag;
    if (x.teamId && x.teamLogo) logos[x.teamId] = x.teamLogo; delete x.teamLogo;
    x.attrs = keys.map(k => (e.attrs || {})[k] ?? null);
    x.styles = (e.styles || []).map(st => { styles[st.label] = [st.desc, st.img]; return st.plus ? [st.label, 1] : [st.label]; });
    if (x.name === (x.common || `${x.first} ${x.last}`.trim())) delete x.name;
    packed[pid] = x;
  }
  // none: 짝짓기를 해 봤지만 EA에 없는 선수 (앱이 다시 찾느라 느려지지 않게)
  const out = { v: 2, generated: new Date().toISOString().slice(0, 10), keys, flags, logos, styles, players: packed, none: [...none].filter(id => !packed[id]), teamMap };
  const prev = fs.existsSync("ea_index.json") ? JSON.parse(fs.readFileSync("ea_index.json", "utf8")) : null;
  // 이번에 EA가 막혀 거의 못 찾았으면 지난 표를 지우지 않음
  if (prev && Object.keys(players).length < Object.keys(prev.players || {}).length * 0.7) {
    console.log(`EA_INDEX 이번 결과가 너무 적음 (${Object.keys(players).length} < 지난번 ${Object.keys(prev.players).length}) -> 저장 안 함`);
  } else {
    fs.writeFileSync("ea_index.json", JSON.stringify(out));
    fs.writeFileSync("ea_index_meta.json", JSON.stringify({ generated: out.generated, players: Object.keys(packed).length }));   // 앱은 이것만 매일 확인
  }
  stats.sort().forEach(x => console.log("  " + x));
  console.log(`EA_INDEX teams ${done}/${ids.length} players ${withEa}/${total} (${Math.round(withEa / Math.max(1, total) * 100)}%) teamMap ${Object.keys(teamMap).length} size ${Math.round(JSON.stringify(out).length / 1024)}KB`);
  process.exit(0);
})();
