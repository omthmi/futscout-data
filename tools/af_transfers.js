// 선수 이적 기록 모으기 (GitHub Actions: af_photos.yml 안에서 사진 수집 전에 실행)
// - 팀마다 API-Football /transfers?team= 를 1번 부름 -> 그 팀이 낀 이적 전부 (몇 년 치)
// - 팀 번호(API-Football)는 사진 수집(af_collect.js)이 찾아 둔 state/af_state.json 을 씀 (없는 팀은 다음에)
// - 팀별 원본은 state/tr/<API-Football 팀 번호>.json (그 팀을 다시 받을 때만 바뀜 -> 저장소가 덜 커짐)
// - 선수 짝짓기: 그 팀의 ESPN 스쿼드 + 이번 시즌 영입/방출 선수 이름과 API-Football 이름
// - 결과: transfers.json = { generated, clubs: {AF팀: 이름}, p: {ESPN선수: [[날짜, 종류, 이적료(유로)|null, 보낸팀AF, 받은팀AF], ...]} }
//   종류: fee(이적료 공개) tr(이적, 이적료 비공개) free(자유 이적) loan(임대) ret(임대 복귀) rel(계약 해지) na(모름)
// - 다시 받는 때: 처음 한 번 + 이적시장이 끝난 뒤(2월 4일·11일, 9월 3일·10일 지나면 한 번씩)
// 실행: APIFOOTBALL_KEY=... node tools/af_transfers.js   (TR_MAX=이번에 쓸 최대 호출 수, 기본 = 남은 한도 전부)
const fs = require("fs");
const KEY = process.env.APIFOOTBALL_KEY || "";
const BASE = "https://v3.football.api-sports.io/";
const AF_STATE = "state/af_state.json", TR_STATE = "state/tr_state.json", TR_DIR = "state/tr";
const RUN_MAX = +(process.env.TR_MAX || 25), DAY_CAP = +(process.env.AF_DAY_CAP || 60);   // 이적 기록이 먼저 (사진은 남는 만큼). 정지 예방: 하루 60번·한 번에 25번까지
const W = global.window = global;
global.localStorage = { _: {}, getItem(k) { return this._[k] ?? null; }, setItem(k, v) { this._[k] = String(v); } };
eval(fs.readFileSync("engine/engine_data.js", "utf8").replace("window.FS_DATA", "W.FS_DATA"));
eval(fs.readFileSync("engine/engine.js", "utf8"));
const E = W.FSEngine;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);

const norm = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/ø/g, "o").replace(/ß/g, "ss")
  .replace(/ı/g, "i").replace(/ł/g, "l").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

// 이적 종류 + 이적료(유로)
function kindOf(type) {
  const t = String(type == null ? "" : type).trim();
  if (/\d/.test(t)) {
    const m = t.replace(",", ".").match(/([\d.]+)\s*([MK]|mln|bn)?/i);
    let v = m ? parseFloat(m[1]) : NaN; const u = m && m[2] ? m[2].toUpperCase() : "";
    if (u === "M" || u === "MLN") v *= 1e6; else if (u === "K") v *= 1e3; else if (u === "BN") v *= 1e9;
    const cur = /£/.test(t) ? "GBP" : /\$/.test(t) ? "USD" : "EUR";
    if (cur === "GBP") v *= 1.17; else if (cur === "USD") v *= 0.92;    // 대충 유로로 (표시는 € 기준)
    return isFinite(v) && v > 0 ? ["fee", Math.round(v)] : ["na", null];
  }
  const l = t.toLowerCase();
  if (l === "loan") return ["loan", null];
  if (/return from loan|back from loan|end of loan/.test(l)) return ["ret", null];
  if (l === "free agent") return ["rel", null];
  if (/^free/.test(l)) return ["free", null];
  if (l === "transfer") return ["tr", null];
  return ["na", null];
}
const RANK = { fee: 6, tr: 5, free: 4, loan: 4, rel: 3, ret: 2, na: 1 };
const days = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 864e5;
const clubSim = (a, b) => { const x = norm(a), y = norm(b); return x && y && (x === y || x.startsWith(y) || y.startsWith(x)); };

// 한 선수의 이적 목록 정리: 같은 이동이 날짜만 조금 다르게 두 번 들어간 것, 이름만 다른 같은 팀("Hull"/"Hull City") 합치기
function clean(moves) {
  const L = moves.filter(m => m[0] && m[3] !== m[4]).sort((a, b) => a[0].localeCompare(b[0]));
  const out = [];
  for (const m of L) {
    // 같은 이동이 두 번: 15일 안 / 보낸·받은 팀이 같으면 75일 안 (발표일·계약 시작일이 따로 들어감)
    const dup = out.find(o => days(o[0], m[0]) <= ((o[3] && o[3] === m[3] && o[4] && o[4] === m[4]) ? 75 : 15) &&
      ((o[3] === m[3] || !o[3] || !m[3] || clubSim(o[5], m[5])) && (o[4] === m[4] || !o[4] || !m[4] || clubSim(o[6], m[6]))));   // 팀 번호가 0(빈칸)인 줄은 같은 이동으로 봄
    if (!dup) { out.push(m); continue; }
    if (!dup[3] && m[3]) { dup[3] = m[3]; dup[5] = m[5]; }
    if (!dup[4] && m[4]) { dup[4] = m[4]; dup[6] = m[6]; }
    if (RANK[m[1]] > RANK[dup[1]] || (m[1] === dup[1] && m[2] && !dup[2])) { dup[1] = m[1]; dup[2] = m[2]; }
  }
  // 'Free agent'인데 받은 팀이 있음 = 자유 이적. 받은 팀 없는 계약 만료 뒤 120일 안에 같은 팀에서 다른 팀으로 간 기록이 있으면 그 줄만 남김
  for (const m of out) if (m[1] === "rel" && m[4]) m[1] = "free";
  const keep = out.filter(m => !(m[1] === "rel" && !m[4] && out.some(o => o !== m && o[4] && (o[3] === m[3] || clubSim(o[5], m[5])) && days(o[0], m[0]) <= 120)));
  // 모름(na)인데 바로 전 임대를 거꾸로 되돌리는 이동 = 임대 복귀
  for (const m of keep) if (m[1] === "na" && keep.some(o => o[1] === "loan" && o[0] < m[0] && days(o[0], m[0]) <= 1200 &&
    (o[3] === m[4] || clubSim(o[5], m[6])) && (o[4] === m[3] || clubSim(o[6], m[5])))) m[1] = "ret";
  return keep;
}

// API-Football 이름("L. Sané", "Gibson Nana Adu") <-> ESPN 이름
function nameMatch(afName, espnName) {
  const a = norm(afName), e = norm(espnName);
  if (!a || !e) return 0;
  if (a === e) return 3;
  const at = a.split(" "), et = e.split(" ");
  const aLast = at[at.length - 1], eLast = et[et.length - 1];
  if (at.length > 1 && at[0].length === 1) {        // "l sane"
    const rest = at.slice(1).join(" ");
    return (e.endsWith(" " + rest) || et.slice(1).join(" ") === rest) && et[0][0] === at[0] ? 2 : 0;
  }
  if (aLast === eLast && at[0] === et[0]) return 2;   // 가운데 이름만 다름
  if (at.length === 1 || et.length === 1) return (et.includes(a) || at.includes(e)) ? 1 : 0;   // "Breno" 같은 한 단어 이름
  const common = at.filter(t => t.length > 2 && et.includes(t)).length;
  return common >= 2 ? 2 : 0;
}

(async () => {
  const afSt = fs.existsSync(AF_STATE) ? JSON.parse(fs.readFileSync(AF_STATE, "utf8")) : { teams: {} };
  const st = fs.existsSync(TR_STATE) ? JSON.parse(fs.readFileSync(TR_STATE, "utf8")) : {};
  st.teams = st.teams || {}; st.match = st.match || {}; st.names = st.names || {}; st.day = st.day || {};
  fs.mkdirSync(TR_DIR, { recursive: true });
  const save = () => fs.writeFileSync(TR_STATE, JSON.stringify(st));
  const now = Date.now(), today = new Date().toISOString().slice(0, 10);

  // 다시 받아야 하는 기준 시각: 가장 최근에 지난 (2월 4일·11일, 9월 3일·10일)
  const y = new Date().getUTCFullYear();
  const points = [y - 1, y].flatMap(Y => [`${Y}-02-04`, `${Y}-02-11`, `${Y}-09-03`, `${Y}-09-10`]).map(d => Date.parse(d + "T12:00:00Z")).filter(t => t <= now);
  const lastPoint = Math.max(0, ...points);
  const due = Object.keys(W.FS_DATA.WD.teams)
    .filter(id => afSt.teams[id] && afSt.teams[id].af)
    .filter(id => !st.teams[id] || !st.teams[id].done || (st.teams[id].done < lastPoint && st.teams[id].done < now - 3 * 864e5))
    .sort((a, b) => ((st.teams[a] || {}).done || 0) - ((st.teams[b] || {}).done || 0));
  const noAf = Object.keys(W.FS_DATA.WD.teams).filter(id => !(afSt.teams[id] && afSt.teams[id].af)).length;
  console.log(`이적: 받을 팀 ${due.length} (API-Football 팀 번호를 아직 모르는 팀 ${noAf})`);

  let budget = 0, calls = 0;
  if (KEY && due.length) {
    const sj = await (await fetch(BASE + "status", { headers: { "x-apisports-key": KEY } })).json();
    const rq = ((sj.response || {}).requests) || {};
    if (sj.errors && Object.keys(sj.errors).length) { console.log("::warning::API-Football 키 오류 — 이번엔 건너뜀:", JSON.stringify(sj.errors)); }
    else {
      for (const d of Object.keys(st.day)) if (d !== today) delete st.day[d];
      budget = Math.max(0, Math.min(RUN_MAX, DAY_CAP - (rq.current || 0)));
      console.log(`API-Football 오늘 ${rq.current}/${rq.limit_day}, 이적에 쓴 것 ${st.day[today] || 0} -> 이번에 ${budget}`);
    }
  } else if (!KEY) console.log("APIFOOTBALL_KEY 가 없어서 새로 받지 않고 transfers.json 만 다시 만듦");

  for (const id of due) {
    if (calls >= budget) break;
    const af = afSt.teams[id].af;
    try {
      // ESPN 쪽 선수: 지금 스쿼드 + 이번 시즌 영입/방출
      const t = await withTimeout(E.handle(`/api/team?id=${id}&fast=1`), 120000);
      const T = t.team || {};
      const espn = new Map();
      for (const m of (t.squad || []).flatMap(g => g.members)) if (m.fmId) espn.set(String(m.fmId), { name: m.name, cur: true });
      try {
        const w = await withTimeout(E.handle(`/api/team_wd?id=${id}&name=${encodeURIComponent(T.name || "")}&slug=${encodeURIComponent(T.slug || "")}`), 180000);
        for (const x of [...(w.transfers.in || []), ...(w.transfers.out || [])]) if (x.fmId && !espn.has(String(x.fmId))) espn.set(String(x.fmId), { name: x.name, cur: false });
      } catch (e) { console.log(`  ${T.name}: 영입/방출 목록 실패 (${e.message})`); }

      calls++; st.day[today] = (st.day[today] || 0) + 1;
      await sleep(9000 + Math.random() * 6000);
      const r = await fetch(BASE + `transfers?team=${af}`, { headers: { "x-apisports-key": KEY } });
      const j = await r.json();
      const errs = j.errors && (Array.isArray(j.errors) ? j.errors.length : Object.keys(j.errors).length);
      if (errs) throw new Error("api-football: " + JSON.stringify(j.errors));
      const R = j.response || [];
      // 팀별 원본 (짧게): {AF선수: [이름, [[날짜, type, 보낸팀, 보낸이름, 받은팀, 받은이름], ...]]}
      const raw = {};
      for (const p of R) {
        const pid = p.player && p.player.id; if (!pid) continue;
        raw[pid] = [p.player.name || "", (p.transfers || []).map(x => [x.date || "", x.type == null ? "" : String(x.type),
          (x.teams.out || {}).id || 0, (x.teams.out || {}).name || "", (x.teams.in || {}).id || 0, (x.teams.in || {}).name || ""])];
      }
      fs.writeFileSync(`${TR_DIR}/${af}.json`, JSON.stringify(raw));

      // 짝짓기: ESPN 선수마다 이름이 맞는 API-Football 선수가 하나뿐일 때만
      //  지금 스쿼드 선수는 최근 이 팀으로 들어온 기록이 있는 사람을 우선
      let ok = 0, amb = 0;
      const lastIn = pid => raw[pid][1].filter(x => x[4] === af).map(x => x[0]).sort().pop() || "";
      for (const [eid, info] of espn) {
        let best = [], bs = 0;
        for (const pid of Object.keys(raw)) {
          // 지금 스쿼드 선수: 이 팀이 낀 마지막 이적이 '이 팀으로 들어옴'이어야 함 / 이번 시즌 방출 선수: 2024년 이후 기록이 있어야 함 (옛날 동명이인 막기)
          const mine = raw[pid][1].filter(x => x[2] === af || x[4] === af).sort((a, b) => a[0].localeCompare(b[0]));
          const lastMine = mine[mine.length - 1];
          if (info.cur ? !(lastMine && lastMine[4] === af) : !(mine.some(x => x[0] >= "2024"))) continue;
          const s = nameMatch(raw[pid][0], info.name);
          if (s > bs) { bs = s; best = [pid]; } else if (s && s === bs) best.push(pid);
        }
        if (best.length > 1 && info.cur) { const rec = best.map(p => [p, lastIn(p)]).sort((a, b) => b[1].localeCompare(a[1])); if (rec[0][1] && rec[0][1] !== rec[1][1]) best = [rec[0][0]]; }
        if (best.length === 1) { st.match[best[0]] = eid; st.names[eid] = info.name; ok++; } else if (best.length > 1) amb++;
      }
      st.teams[id] = { af, name: T.name || afSt.teams[id].name, done: now, n: R.length, matched: ok };
      console.log(`  ${T.name} (AF ${af}): API-Football 선수 ${R.length}명, ESPN ${espn.size}명 중 짝 ${ok}${amb ? `, 애매 ${amb}` : ""}`);
      save();
    } catch (e) {
      console.log(`  ${id} 실패: ${e.message}`);
      if (/api-football/.test(e.message) && /limit|request/i.test(e.message)) break;
    }
  }
  save();

  // transfers.json 만들기: 모든 팀 원본을 선수별로 합침 (같은 선수가 여러 팀 목록에 나옴)
  const byAf = {}, clubs = {};
  for (const f of fs.readdirSync(TR_DIR)) {
    if (!f.endsWith(".json")) continue;
    const raw = JSON.parse(fs.readFileSync(`${TR_DIR}/${f}`, "utf8"));
    for (const [pid, [name, list]] of Object.entries(raw)) {
      if (!st.match[pid]) continue;
      const L = byAf[pid] = byAf[pid] || [];
      for (const x of list) {
        const [k, fee] = kindOf(x[1]);
        let toId = x[4], toName = x[5];
        if (k === "rel" && nameMatch(name, toName)) { toId = 0; toName = ""; }   // "Free agent" 받은 팀 자리에 선수 이름이 들어간 경우
        L.push([x[0], k, fee, x[2], toId, x[3], toName]);
      }
    }
  }
  const p = {};
  let nMoves = 0, nFee = 0;
  for (const [pid, L] of Object.entries(byAf)) {
    const c = clean(L);
    // 같은 이동의 'na' 줄은 위에서 합쳐짐. 남은 것만
    const rows = c.map(m => { if (m[3]) clubs[m[3]] = clubs[m[3]] || m[5]; if (m[4]) clubs[m[4]] = clubs[m[4]] || m[6]; return [m[0], m[1], m[2], m[3], m[4]]; })
      .sort((a, b) => b[0].localeCompare(a[0]));
    if (!rows.length) continue;
    const eid = st.match[pid];
    if (p[eid] && p[eid].length >= rows.length) continue;   // 같은 ESPN 선수에 두 AF 선수가 붙으면 기록이 많은 쪽
    p[eid] = rows; nMoves += rows.length; nFee += rows.filter(r => r[1] === "fee").length;
  }
  // 이적료가 빠진 최근 이적은 다음 단계(tools/wiki_fees.py)가 위키백과 이적 목록으로 채움
  fs.writeFileSync("transfers.json", JSON.stringify({ generated: new Date().toISOString().slice(0, 10), clubs, p }));
  const done = Object.values(st.teams).filter(t => t.done).length;
  console.log(`TR_SUMMARY calls ${calls} teamsDone ${done}/${Object.keys(W.FS_DATA.WD.teams).length} players ${Object.keys(p).length} moves ${nMoves} withFee ${nFee} size ${fs.statSync("transfers.json").size}`);
  process.exit(0);
})();
