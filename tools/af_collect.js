// API-Football 선수 사진 모으기 (GitHub Actions: af_photos.yml)
// - 앱이 다루는 팀(app/wd_snapshot.json 의 245팀)마다 API-Football 스쿼드를 받아
//   EA에 없는 선수만 골라 사진을 tmp_af/<ESPN 선수 번호>.png 로 내려받는다 (선수별 저장 -> 이적해도 그대로 씀)
// - 무료 플랜: 하루 100번, 1분 10번. 사진 내려받기는 횟수에 안 들어감
// - 팀마다 30일에 한 번 다시 받음. 진행 상황은 tools/af_state.json (앱에는 안 들어감)
// 실행: APIFOOTBALL_KEY=... node tools/af_collect.js
// - 감독도 팀마다: 지금 감독의 사진(tmp_af/coach_<번호>.png) + 경력 -> coaches.json
const fs = require("fs"), crypto = require("crypto");
const KEY = process.env.APIFOOTBALL_KEY || "";
const BASE = "https://v3.football.api-sports.io/";
const STATE_F = "state/af_state.json", OUT = "tmp_af";
const REFRESH_DAYS = 30;
// 정지 예방(2026-12-12 첫 계정 정지 뒤): 하루 한도를 꽉 채우지 않고 60%만, 한 번에 25번까지, 부르는 간격 9~15초 들쭉날쭉
const DAY_CAP = +(process.env.AF_DAY_CAP || 60), RUN_CAP = 25;
const W = global.window = global;
global.localStorage = { _: {}, getItem(k) { return this._[k] ?? null; }, setItem(k, v) { this._[k] = String(v); } };
eval(fs.readFileSync("engine/engine_data.js", "utf8").replace("window.FS_DATA", "W.FS_DATA"));
eval(fs.readFileSync("engine/engine.js", "utf8"));
const E = W.FSEngine;
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ESPN 리그 slug 앞부분 -> API-Football 나라 이름
const COUNTRY = { eng: "England", esp: "Spain", ita: "Italy", ger: "Germany", fra: "France", ned: "Netherlands", por: "Portugal",
  usa: "USA", kor: "South-Korea", sco: "Scotland", bel: "Belgium", tur: "Turkey", ksa: "Saudi-Arabia", aut: "Austria", sui: "Switzerland",
  gre: "Greece", den: "Denmark", nor: "Norway", swe: "Sweden", cze: "Czech-Republic", cro: "Croatia", srb: "Serbia", ukr: "Ukraine",
  pol: "Poland", rus: "Russia", mex: "Mexico", bra: "Brazil", arg: "Argentina", jpn: "Japan", chn: "China", aus: "Australia",
  svk: "Slovakia", svn: "Slovenia", hun: "Hungary", rou: "Romania", bul: "Bulgaria", cyp: "Cyprus", isr: "Israel", azr: "Azerbaijan",
  kaz: "Kazakhstan", irl: "Ireland", wal: "Wales", nir: "Northern-Ireland", fin: "Finland", ice: "Iceland", mlt: "Malta", lat: "Latvia",
  lit: "Lithuania", est: "Estonia", bih: "Bosnia", mne: "Montenegro", mkd: "Macedonia", alb: "Albania", geo: "Georgia", arm: "Armenia",
  mda: "Moldova", blr: "Belarus", lux: "Luxembourg", and: "Andorra", fro: "Faroe-Islands", gib: "Gibraltar", kos: "Kosovo", can: "Canada" };

let calls = 0, budget = 0;
async function af(path) {
  if (calls >= budget) throw new Error("BUDGET");
  calls++;
  await sleep(9000 + Math.random() * 6000);   // 1분 10번 제한보다 훨씬 느리게
  const r = await fetch(BASE + path, { headers: { "x-apisports-key": KEY } });
  const j = await r.json();
  const errs = j.errors && (Array.isArray(j.errors) ? j.errors.length : Object.keys(j.errors).length);
  if (errs) throw new Error("api-football: " + JSON.stringify(j.errors));
  return j.response || [];
}
const norm = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/ø/g, "o").replace(/ß/g, "ss")
  .replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
const STOP = new Set(["fc", "cf", "afc", "sc", "ac", "cd", "club", "de", "sk", "fk", "if", "bk", "ssc", "as", "ss", "us", "sv", "vfb", "vfl", "tsg", "1", "rc", "ud", "sd", "ca", "real", "the"]);
const toks = s => norm(s).split(" ").filter(t => t && !STOP.has(t));
function teamScore(a, b) {
  const A = toks(a), B = toks(b);
  if (!A.length || !B.length) return 0;
  if (A.join(" ") === B.join(" ")) return 1;
  const inter = A.filter(t => B.includes(t)).length;
  return inter / Math.max(A.length, B.length) + (norm(b).includes(norm(a)) || norm(a).includes(norm(b)) ? 0.3 : 0);
}
// ESPN 이름 -> API-Football 이름 (이름이 아주 다른 팀)
const ALIAS = { "internazionale": "Inter", "bayern munich": "Bayern München", "fc cologne": "1. FC Köln", "hamburg sv": "Hamburger SV",
  "deportivo": "Deportivo La Coruna", "athletic club": "Athletic Club", "paris saint-germain": "Paris Saint Germain", "sporting cp": "Sporting CP",
  "fc porto": "FC Porto", "manchester united": "Manchester United", "wolverhampton wanderers": "Wolves", "brighton & hove albion": "Brighton",
  "tottenham hotspur": "Tottenham", "west ham united": "West Ham", "newcastle united": "Newcastle", "nottingham forest": "Nottingham Forest",
  "borussia monchengladbach": "Borussia Mönchengladbach", "1. fc union berlin": "Union Berlin", "tsg hoffenheim": "1899 Hoffenheim",
  "mainz": "FSV Mainz 05", "rb leipzig": "RB Leipzig", "fc st. pauli": "FC St. Pauli", "olympique lyonnais": "Lyon", "olympique de marseille": "Marseille",
  "as monaco": "Monaco", "stade rennais": "Rennes", "ogc nice": "Nice", "rc lens": "Lens", "lille": "Lille", "atletico madrid": "Atletico Madrid",
  "d.c. united": "DC United", "swansea city": "Swansea", "cardiff city": "Cardiff",
  "real betis": "Real Betis", "la galaxy": "Los Angeles Galaxy", "lafc": "Los Angeles FC", "inter miami cf": "Inter Miami", "new york city fc": "New York City FC" };
const BAD_TEAM = /\b(u1\d|u2\d|ii|b|w|women|reserves?|youth|academy)\b/i;
function pickTeam(name, list, country) {
  const al = ALIAS[norm(name)] || ALIAS[String(name).toLowerCase()];
  let best = null, bs = 0;
  for (const t of list) {
    if (t.national || BAD_TEAM.test(t.name)) continue;
    if (country && t.country && norm(t.country) !== norm(country)) continue;
    if (al && norm(t.name) === norm(al)) return t;
    const s = teamScore(name, t.name) - (toks(t.name).length - toks(name).length > 0 ? 0.15 * (toks(t.name).length - toks(name).length) : 0);
    if (s > bs) { bs = s; best = t; }
  }
  return bs >= 0.6 ? best : null;
}
// API-Football 스쿼드 선수 <-> ESPN 선수: 성(마지막 단어) + 이름 첫 글자 + 나이(±1) + 등번호
function matchPlayer(p, list) {
  const last = norm(p.last || (p.name || "").split(" ").pop()), first = norm(p.first || (p.name || "").split(" ")[0]);
  const full = norm(p.name);
  const cands = list.filter(a => {
    const an = norm(a.name), at = an.split(" ");
    if (an === full) return true;
    if (!last || !(at.includes(last) || an.endsWith(" " + last) || an === last || full.includes(an))) return false;
    if (first && at.length > 1 && at[0].length <= 2) return at[0][0] === first[0];   // "L. Goretzka"
    return true;
  });
  const ok = cands.filter(a => !(p.age && a.age && Math.abs(p.age - a.age) > 1));
  if (ok.length === 1) return ok[0];
  if (ok.length > 1 && p.num) { const n = ok.filter(a => String(a.number) === String(p.num)); if (n.length === 1) return n[0]; }
  if (ok.length > 1) { const ex = ok.filter(a => norm(a.name) === full); if (ex.length === 1) return ex[0]; }
  return null;
}

(async () => {
  if (!KEY) { console.log("APIFOOTBALL_KEY 비밀값이 없어요. 저장소 Settings > Secrets and variables > Actions 에 넣어 주세요."); process.exit(0); }
  const st = fs.existsSync(STATE_F) ? JSON.parse(fs.readFileSync(STATE_F, "utf8")) : {};
  st.teams = st.teams || {}; st.countries = st.countries || {}; st.players = st.players || {}; st.hashes = st.hashes || {}; st.coaches = st.coaches || {};
  // 오늘 남은 횟수 (status 호출은 횟수에 안 들어감)
  const sj = await (await fetch(BASE + "status", { headers: { "x-apisports-key": KEY } })).json();
  const rq = ((sj.response || {}).requests) || {};
  // 키 오류(정지 등)는 실패로 끝내지 않고 이 단계만 건너뜀 -> 위키 단계는 계속, 실패 메일도 안 옴
  if (sj.errors && Object.keys(sj.errors).length) { console.log("::warning::API-Football 키 오류 — 이번엔 건너뜀:", JSON.stringify(sj.errors)); process.exit(0); }
  budget = Math.max(0, Math.min(RUN_CAP, DAY_CAP - (rq.current || 0)));
  if (process.env.AF_MAX) budget = Math.min(budget, +process.env.AF_MAX);
  console.log(`plan ${(((sj.response || {}).subscription) || {}).plan} used ${rq.current}/${rq.limit_day} -> 이번에 쓸 수 있는 횟수 ${budget}`);
  fs.mkdirSync(OUT, { recursive: true }); fs.mkdirSync("state", { recursive: true }); fs.mkdirSync("pphoto", { recursive: true }); fs.mkdirSync("cphoto", { recursive: true });
  const save = () => fs.writeFileSync(STATE_F, JSON.stringify(st));

  const now = Date.now();
  const fresh = id => st.teams[id] && st.teams[id].done && now - st.teams[id].done < REFRESH_DAYS * 864e5;
  const coachOld = id => fresh(id) && st.teams[id].af && !(st.coaches[id] && st.coaches[id].v === 2);   // 감독 고르는 방식이 바뀐 뒤 다시
  // AF_TEAMS_ONLY=1: API-Football 팀 번호만 찾음 (이적 기록 수집이 먼저 쓸 수 있게). 사진·감독은 안 받음
  const TEAMS_ONLY = !!process.env.AF_TEAMS_ONLY;
  const due = Object.keys(W.FS_DATA.WD.teams)
    .filter(id => TEAMS_ONLY ? !(st.teams[id] && (st.teams[id].af || st.teams[id].miss)) : (!fresh(id) || coachOld(id)))
    .sort((a, b) => ((st.teams[a] || {}).done || 0) - ((st.teams[b] || {}).done || 0));
  console.log(`다시 받을 팀 ${due.length}/${Object.keys(W.FS_DATA.WD.teams).length}`);
  let newPh = 0, doneTeams = 0, noEaTotal = 0, matched = 0;
  for (const id of due) {
    if (calls >= budget) break;
    try {
      const onlyCoach = coachOld(id);
      const t = (onlyCoach || TEAMS_ONLY) ? await E.handle(`/api/team?id=${id}&fast=1`) : await E.handle(`/api/team?id=${id}`);   // ESPN 스쿼드 + EA 매칭 (EA에 없는 선수 찾기)
      const T = t.team, mem = (t.squad || []).flatMap(g => g.members);
      const noEa = mem.filter(m => !m.ea && m.fmId);
      const ts = st.teams[id] = st.teams[id] || {};
      ts.name = T.name;
      // API-Football 팀 번호
      if (!ts.af) {
        const cc = COUNTRY[String(T.slug || "").split(".")[0]];
        let pick = null;
        if (cc) {
          if (!st.countries[cc]) st.countries[cc] = (await af(`teams?country=${cc}`)).map(x => ({ id: x.team.id, name: x.team.name, national: x.team.national, country: x.team.country }));
          pick = pickTeam(T.name, st.countries[cc]);
        }
        if (!pick) {
          const al = ALIAS[norm(T.name)];
          const q = al ? norm(al).replace(/\b(fc|1)\b/g, "").trim() : (toks(T.name).sort((a, b) => b.length - a.length)[0] || norm(T.name));
          if (q.length >= 3) pick = pickTeam(T.name, (await af(`teams?search=${encodeURIComponent(q)}`)).map(x => ({ id: x.team.id, name: x.team.name, national: x.team.national, country: x.team.country })), cc);
        }
        if (!pick) { if (!TEAMS_ONLY) ts.done = now; ts.miss = "team"; console.log(`  ${T.name}: API-Football 팀을 못 찾음`); continue; }
        ts.af = pick.id; ts.afName = pick.name;
      }
      if (TEAMS_ONLY) { console.log(`  ${T.name}: API-Football 팀 ${ts.af} (${ts.afName})`); save(); continue; }
      // 감독: 지금 이 팀을 맡고 있는(경력에 끝난 날 없음) 사람 -> 사진 + 경력
      const ch = await af(`coachs?team=${ts.af}`);
      // 끝난 날이 없는 이 팀 경력이 여러 명일 수 있음(예전 자료가 안 닫힘) -> 시작일이 가장 늦은 사람
      const startOf = c => Math.max(0, ...(c.career || []).filter(k => k.team && k.team.id === ts.af && !k.end).map(k => Date.parse(k.start) || 0));
      const cur = ch.filter(c => startOf(c) > 0 || (c.career || []).some(k => k.team && k.team.id === ts.af && !k.end)).sort((x, y) => startOf(y) - startOf(x))[0] || null;
      if (cur) {
        const prev = st.coaches[id];
        st.coaches[id] = { af: cur.id, name: cur.name, first: cur.firstname || "", last: cur.lastname || "", age: cur.age || null,
          birth: (cur.birth || {}).date || "", birthPlace: (cur.birth || {}).place || "", birthCountry: (cur.birth || {}).country || "",
          nationality: cur.nationality || "", height: cur.height || "",
          career: (cur.career || []).map(k => ({ af: (k.team || {}).id || null, team: (k.team || {}).name || "", start: k.start || "", end: k.end || "" })), t: now, v: 2 };
        if (cur.photo && !(prev && prev.af === cur.id && prev.h && fs.existsSync(`cphoto/${cur.id}.webp`))) {
          const buf = Buffer.from(await (await fetch(cur.photo)).arrayBuffer());
          const h = crypto.createHash("md5").update(buf).digest("hex");
          st.hashes[h] = (st.hashes[h] || 0) + 1; st.coaches[id].h = h;
          if (buf.length > 500 && st.hashes[h] < 3) { fs.writeFileSync(`${OUT}/coach_${cur.id}.png`, buf); newPh++; }
        } else if (prev) st.coaches[id].h = prev.h;
      } else console.log(`  ${T.name}: 지금 감독을 못 찾음 (${ch.length}명 중)`);
      if (onlyCoach) { console.log(`  ${T.name}: 감독만 다시 -> ${cur ? cur.name : "없음"}`); save(); continue; }
      if (!noEa.length) { ts.done = now; doneTeams++; console.log(`  ${T.name}: EA에 없는 선수 없음`); save(); continue; }
      const sq = ((await af(`players/squads?team=${ts.af}`))[0] || {}).players || [];
      let got = 0; const miss = [];
      for (const p of noEa) {
        noEaTotal++;
        const a = matchPlayer(p, sq);
        if (!a || !a.photo) { miss.push(p.name); continue; }
        matched++;
        const buf = Buffer.from(await (await fetch(a.photo)).arrayBuffer());
        if (buf.length < 500) continue;
        const h = crypto.createHash("md5").update(buf).digest("hex");
        st.hashes[h] = (st.hashes[h] || 0) + 1;
        if (st.hashes[h] >= 3) continue;   // 같은 그림이 여러 선수에게 = 사진 없음 기본 그림
        const prev = st.players[p.fmId];
        st.players[p.fmId] = { af: a.id, name: p.name, h, t: now };
        if (prev && prev.h === h && fs.existsSync(`pphoto/${p.fmId}.webp`)) continue;
        fs.writeFileSync(`${OUT}/${p.fmId}.png`, buf); got++; newPh++;
      }
      ts.done = now; doneTeams++;
      console.log(`  ${T.name} -> ${ts.afName}: EA에 없는 ${noEa.length}명 중 새 사진 ${got} (API-Football 스쿼드 ${sq.length}명)${miss.length ? " | 못 찾음: " + miss.slice(0, 6).join(", ") : ""}`);
      save();
    } catch (e) {
      if (String(e.message) === "BUDGET") break;
      console.log(`  ${id} 실패: ${e.message}`);
      if (/api-football/.test(e.message) && /limit|request/i.test(e.message)) break;
      save();
    }
  }
  // 기본 그림(여러 선수 같은 그림)으로 밝혀진 사진은 지움
  for (const [pid, v] of Object.entries(st.players)) if (st.hashes[v.h] >= 3) { delete st.players[pid]; try { fs.unlinkSync(`${OUT}/${pid}.png`); } catch (e) {} try { fs.unlinkSync(`pphoto/${pid}.webp`); } catch (e) {} }
  // 감독 사진도 같은 그림이 여러 명 = "사진 없음" 그림 -> 지움
  for (const c of Object.values(st.coaches)) if (c.h && st.hashes[c.h] >= 3) { try { fs.unlinkSync(`${OUT}/coach_${c.af}.png`); } catch (e) {} try { fs.unlinkSync(`cphoto/${c.af}.webp`); } catch (e) {} }
  fs.writeFileSync(STATE_F, JSON.stringify(st));
  // 앱이 받는 감독 정보 (ESPN 팀 번호 -> 감독)
  const coachesOut = {};
  for (const [tid, c] of Object.entries(st.coaches)) coachesOut[tid] = Object.assign({}, c, { photo: !(c.h && st.hashes[c.h] >= 3) && (fs.existsSync(`cphoto/${c.af}.webp`) || fs.existsSync(`${OUT}/coach_${c.af}.png`)) ? `cphoto/${c.af}.webp` : "" });
  // API-Football 팀 번호 -> ESPN 팀 번호 (감독 경력에서 우리 앱 팀 페이지로 이동할 때)
  const teamsOut = {}; for (const [tid, t] of Object.entries(st.teams)) if (t.af) teamsOut[t.af] = tid;
  fs.writeFileSync("coaches.json", JSON.stringify({ generated: new Date().toISOString().slice(0, 10), coaches: coachesOut, teams: teamsOut }));
  const left = Object.keys(W.FS_DATA.WD.teams).filter(id => !(st.teams[id] && st.teams[id].done && now - st.teams[id].done < REFRESH_DAYS * 864e5)).length;
  console.log(`AF_SUMMARY calls ${calls} teams ${doneTeams} noEa ${noEaTotal} matched ${matched} newPhotos ${newPh} teamsLeft ${left}`);
  process.exit(0);
})();
