/*
 * FutScout 엔진 - PC와 안드로이드 앱이 함께 쓰는 데이터 로직 (v2.0부터 PC도 이 엔진 사용)
 *  - ESPN: 경기 목록 / 라인업 / 이벤트 / 순위 / 팀 스쿼드(생년월일) (v2.0부터, FotMob API 차단으로 교체)
 *  - EA SPORTS FC 27: 능력치 + 사진 (팀 스쿼드 단위로 받아 캐시)
 *  - 네트워크와 파일 저장은 앱(Android) 쪽 네이티브 브릿지를 사용 (CORS 없음)
 */
(function () {
  "use strict";
  const D = window.FS_DATA;
  const UA = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
  const EA_KO = "https://www.ea.com/ko/games/ea-sports-fc/ratings";
  const EA_EN = "https://www.ea.com/games/ea-sports-fc/ratings";
  const now = () => Date.now() / 1000;
  const LOGS = [];
  const log = (...a) => { const l = new Date().toISOString().slice(5, 19) + " " + a.map(String).join(" "); LOGS.push(l); if (LOGS.length > 300) LOGS.shift(); try { console.log("[FS] " + l); } catch (e) {} };

  // ------------------------------------------------------------------
  // 네이티브 브릿지 (Android) / 브라우저 대체
  // ------------------------------------------------------------------
  const native = window.FSNative || null;
  const pending = {};
  let reqSeq = 0;
  window.__fsNativeDone = function (id, status, body) {
    const p = pending[id]; delete pending[id];
    if (p) p({ status, body });
  };
  function rawGet(url, headers, timeoutMs) {
    if (native) {
      return new Promise((resolve, reject) => {
        const id = "r" + (++reqSeq);
        const t = setTimeout(() => { delete pending[id]; reject(new Error("timeout " + url)); }, timeoutMs + 3000);
        pending[id] = r => { clearTimeout(t); resolve(r); };
        native.httpGet(id, url, JSON.stringify(headers || {}), timeoutMs);
      });
    }
    // 테스트용(브라우저/노드): 주입된 fetch 사용
    return (window.FS_FETCH || fetch)(url, { headers }).then(async r => ({ status: r.status, body: await r.text() }));
  }
  async function httpGet(url, headers = {}, timeoutMs = 15000, retries = 1) {
    const h = Object.assign({ "User-Agent": UA, "Accept": "*/*", "Accept-Language": "ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7" }, headers);
    let last;
    for (let a = 0; a <= retries; a++) {
      try {
        const r = await rawGet(url, h, timeoutMs);
        if (r.status >= 200 && r.status < 300) return r.body;
        last = new Error("HTTP " + r.status + " " + url);
        if ([400, 401, 403, 404].includes(r.status)) break;
      } catch (e) { last = e; }
      await new Promise(r => setTimeout(r, 400 * (a + 1)));
    }
    throw last || new Error("request failed");
  }
  const Store = {
    get(key, def) {
      try {
        const s = native ? native.readFile(key) : localStorage.getItem("fs_" + key);
        return s ? JSON.parse(s) : def;
      } catch (e) { return def; }
    },
    set(key, obj) {
      try {
        const s = JSON.stringify(obj);
        if (native) native.writeFile(key, s); else localStorage.setItem("fs_" + key, s);
      } catch (e) { log("store fail", key, e); }
    },
  };
  async function pool(items, limit, fn) {
    const out = new Array(items.length); let i = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) { const k = i++; try { out[k] = await fn(items[k], k); } catch (e) { out[k] = undefined; log("pool err", e); } }
    });
    await Promise.all(workers);
    return out;
  }

  // ------------------------------------------------------------------
  // 이름 정규화 / 매칭 점수 (futscout.py 와 동일)
  // ------------------------------------------------------------------
  const PARTICLES = new Set(D.PARTICLES);
  const SPECIAL = Object.entries(D.SPECIAL);
  function stripAccents(t) {
    let s = String(t ?? "");
    for (const [k, v] of SPECIAL) s = s.split(k).join(v);
    return s.normalize("NFD").replace(/[̀-ͯ]/g, "");
  }
  function norm(t) {
    let s = stripAccents(t).toLowerCase().replace(/['’`]/g, "");
    return s.replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
  }
  const tokens = t => norm(t).split(" ").filter(Boolean);
  const sigTokens = t => tokens(t).filter(x => !PARTICLES.has(x) && x.length >= 2);

  // difflib.SequenceMatcher.ratio() 와 같은 방식 (최장 공통 부분 문자열을 재귀로)
  function seqRatio(a, b) {
    function lcs(alo, ahi, blo, bhi) {
      let best = [alo, blo, 0]; let prev = new Map();
      for (let i = alo; i < ahi; i++) {
        const cur = new Map();
        for (let j = blo; j < bhi; j++) {
          if (a[i] === b[j]) {
            const k = (prev.get(j - 1) || 0) + 1; cur.set(j, k);
            if (k > best[2]) best = [i - k + 1, j - k + 1, k];
          }
        }
        prev = cur;
      }
      return best;
    }
    function count(alo, ahi, blo, bhi) {
      const [i, j, k] = lcs(alo, ahi, blo, bhi);
      if (!k) return 0;
      return k + count(alo, i, blo, j) + count(i + k, ahi, j + k, bhi);
    }
    const tot = a.length + b.length;
    return tot ? 2 * count(0, a.length, 0, b.length) / tot : 1;
  }
  function tokMatch(a, b) {
    if (a === b) return true;
    if (D.NICK[a] === b || D.NICK[b] === a) return true;
    if (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a))) return true;
    if (a.length >= 5 && b.length >= 5 && seqRatio(a, b) >= 0.86) return true;
    return false;
  }
  function nameScore(src, ea) {
    const eaFull = norm(`${ea.first || ""} ${ea.last || ""}`);
    const eaCommon = norm(ea.common || "");
    const eaToks = new Set([...sigTokens(ea.first), ...sigTokens(ea.last), ...sigTokens(ea.common)]);
    const eaAll = new Set([...tokens(ea.first), ...tokens(ea.last), ...tokens(ea.common)]);
    if (!eaAll.size) return 0;
    const variants = [];
    for (const k of ["display", "full"]) { const v = norm(src[k]); if (v && !variants.includes(v)) variants.push(v); }
    const fl = norm(`${src.first || ""} ${src.last || ""}`); if (fl && !variants.includes(fl)) variants.push(fl);
    let best = 0;
    const pool_ = eaToks.size ? [...eaToks] : [...eaAll];
    for (const v of variants) {
      if (v && (v === eaCommon || v === eaFull)) return 100;
      let vt = v.split(" ").filter(t => !PARTICLES.has(t) && t.length >= 2);
      if (!vt.length) vt = v.split(" ");
      if (!vt.length) continue;
      const matched = vt.filter(t => pool_.some(x => tokMatch(t, x))).length;
      const frac = matched / vt.length;
      let sc = 85 * frac;
      let lastT = sigTokens(src.last); if (!lastT.length) lastT = vt.length > 1 ? vt.slice(-1) : [];
      if (lastT.length && lastT.every(t => [...eaToks].some(x => tokMatch(t, x)))) sc += frac === 1 ? 15 : 8;
      if (vt.length === 1 && matched === 1 && !eaCommon.split(" ").includes(vt[0]) && eaToks.size > 1) sc = Math.min(sc, 70);
      best = Math.max(best, sc);
    }
    return Math.min(100, Math.round(best));
  }
  function parseDateAny(s) {
    if (!s) return null;
    s = String(s).trim();
    let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3]);
    m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (m) return Date.UTC(+m[3], +m[1] - 1, +m[2]);
    return null;
  }
  const isoOf = ms => ms == null ? "" : new Date(ms).toISOString().slice(0, 10);
  function dobRel(a, b) {
    if (a == null || b == null) return "unk";
    return Math.abs(a - b) <= 86400000 ? "eq" : "ne";
  }

  // ------------------------------------------------------------------
  // EA SPORTS FC 27
  // ------------------------------------------------------------------
  function sv(st, k) {
    let v = (st || {})[k];
    if (v && typeof v === "object") v = v.value;
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? n : null;
  }
  function compactEa(item) {
    if (!item || !item.overallRating) return null;
    const P = D.EA_POS_BY_ID;
    const posObj = item.position || {};
    const pos = P[String(parseInt(posObj.id, 10))] || posObj.shortLabel || "CM";
    const alt = [];
    for (const ap of item.alternatePositions || []) {
      const p = P[String(parseInt(ap.id, 10))] || ap.shortLabel;
      if (p && p !== pos && !alt.includes(p)) alt.push(p);
    }
    const st = item.stats || {};
    const attrs = {};
    for (const k of D.STAT_KEYS) { const v = sv(st, k); if (v != null) attrs[k] = v; }
    const isGK = pos === "GK";
    const face = isGK ? {
      DIV: sv(st, "div") || attrs.gkDiving, HAN: sv(st, "han") || attrs.gkHandling, KIC: sv(st, "kic") || attrs.gkKicking,
      REF: sv(st, "ref") || attrs.gkReflexes,
      SPD: sv(st, "spd") || (Math.round(((attrs.acceleration || 0) + (attrs.sprintSpeed || 0)) / 2) || null),
      POS: sv(st, "pos") || attrs.gkPositioning,
    } : { PAC: sv(st, "pac"), SHO: sv(st, "sho"), PAS: sv(st, "pas"), DRI: sv(st, "dri"), DEF: sv(st, "def"), PHY: sv(st, "phy") };
    const bd = parseDateAny(item.birthdate);
    const nat = item.nationality || {}, team = item.team || {};
    const styles = (item.playerAbilities || []).map(pa => {
      const t = ((pa.type || {}).id || "");
      return { label: (pa.label || "").trim(), desc: (pa.description || "").trim(), img: pa.imageUrl || "", plus: t.includes("Plus") || t.endsWith("plus") };
    });
    const first = item.firstName || "", last = item.lastName || "", common = item.commonName || "";
    return {
      id: String(item.id), first, last, common, name: common || `${first} ${last}`.trim(),
      ovr: parseInt(item.overallRating, 10), pos, alt, isGK, birth: isoOf(bd),
      height: item.height || null, weight: item.weight || null,
      foot: item.preferredFoot === 2 ? "왼발" : (item.preferredFoot === 1 ? "오른발" : ""),
      skill: item.skillMoves, weak: item.weakFootAbility,
      nation: nat.label || "", nationFlag: nat.imageUrl || "",
      team: team.label || "", teamId: team.id, teamLogo: team.imageUrl || "",
      league: item.leagueName || "", gender: (item.gender || {}).id ?? 0,
      img: item.avatarUrl || "", face, attrs, styles,
    };
  }
  async function eaPageProps(params, locale = "ko") {
    const base = locale === "ko" ? EA_KO : EA_EN;
    const qs = params && Object.keys(params).length ? "?" + new URLSearchParams(params).toString() : "";
    const html = await httpGet(base + qs, { "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "Referer": EA_KO }, 20000, 2);
    const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!m) throw new Error("EA page has no __NEXT_DATA__");
    return (JSON.parse(m[1]).props || {}).pageProps || {};
  }

  const EA = {
    squads: {}, inflight: {},
    teams: Store.get("ea_teams", {}),
    teamMap: Store.get("team_map", {}),
    links: Store.get("links", {}),
    players: Store.get("ea_players", {}),
    scache: {},
    saveLinks() { Store.set("links", this.links); Store.set("ea_players", this.players); },
    saveTeamMap() { Store.set("team_map", this.teamMap); },
    async teamList(cachedOnly = false) {
      const t = this.teams;
      if (t.groups && (cachedOnly || now() - (t.t || 0) < D.TEAMLIST_TTL)) return t.groups;
      if (cachedOnly) return [];
      if (!this.inflight.teams) this.inflight.teams = (async () => {
        try {
          const pp = await eaPageProps({}, "en");
          const groups = ((pp.ratingsFilters || {}).teamGroups || []).map(g => ({ label: g.label || "", teams: (g.teams || []).map(x => ({ id: x.id, label: x.label || "" })) }));
          if (groups.length) { this.teams = { t: now(), groups }; Store.set("ea_teams", this.teams); }
        } catch (e) { log("team_list fail", e); }
        finally { delete this.inflight.teams; }
      })();
      await this.inflight.teams;
      return this.teams.groups || [];
    },
    async squad(teamId, cachedOnly = false) {
      const tid = String(teamId);
      let cur = this.squads[tid];
      if (!cur) { cur = Store.get("sq_" + tid, null); if (cur) this.squads[tid] = cur; }
      if (cur && now() - (cur.t || 0) < D.SQUAD_TTL) return cur.players;
      if (cachedOnly) return cur ? cur.players : null;
      const stale = cur && cur.players && cur.players.length;
      if (!this.inflight["sq" + tid]) this.inflight["sq" + tid] = (async () => {
        try {
          let players = [], page = 1;
          while (page <= 3) {
            const params = { team: tid }; if (page > 1) params.page = page;
            const rd = (await eaPageProps(params)).ratingDetails || {};
            const items = rd.items || [];
            players = players.concat(items.map(compactEa).filter(Boolean));
            if (players.length >= (parseInt(rd.totalItems, 10) || 0) || !items.length) break;
            page++;
          }
          if (players.length) { const obj = { t: now(), players }; this.squads[tid] = obj; Store.set("sq_" + tid, obj); return players; }
        } catch (e) { log("squad fail", tid, e); }
        finally { delete this.inflight["sq" + tid]; }
        return cur ? cur.players : [];
      })();
      if (stale) { this.inflight["sq" + tid].catch(() => {}); return cur.players; }   // 기한 지난 스쿼드: 옛 데이터 먼저, 새 데이터는 뒤에서
      return await this.inflight["sq" + tid];
    },
    async search(q) {
      const key = q.trim().toLowerCase();
      const hit = this.scache[key];
      if (hit && now() - hit[0] < 3600) return hit[1];
      try {
        const rd = (await eaPageProps({ search: q })).ratingDetails || {};
        const out = (rd.items || []).map(compactEa).filter(Boolean);
        for (const p of out) this.players[p.id] = p;
        this.scache[key] = [now(), out];
        return out;
      } catch (e) { log("search fail", q, e); return null; }
    },
    findPlayer(id) {
      id = String(id);
      if (this.players[id]) return this.players[id];
      for (const obj of Object.values(this.squads)) for (const p of obj.players || []) if (p.id === id) return p;
      return null;
    },
  };

  // ------------------------------------------------------------------
  // 팀 매핑
  // ------------------------------------------------------------------
  const TEAM_STOP = new Set(D.TEAM_STOP);
  const LEAGUE_BY_ID = {}; for (const lg of D.LEAGUES) LEAGUE_BY_ID[lg.id] = lg;
  const teamTokens = n => n.split(" ").filter(t => t && !TEAM_STOP.has(t));
  function teamSimilarity(names, eaLabel) {
    const b = norm(eaLabel); let best = 0;
    for (const raw of names) {
      const a = norm(raw); if (!a) continue;
      if (a === b || D.TEAM_ALIAS[a] === b) return 100;
      const ta = new Set(teamTokens(a)), tb = new Set(teamTokens(b));
      let sc = 0;
      if (ta.size && tb.size) {
        const inter = [...ta].filter(x => tb.has(x)).length;
        if (inter) {
          const uni = new Set([...ta, ...tb]).size;
          sc = 80 * inter / uni;
          if ([...ta].every(x => tb.has(x)) || [...tb].every(x => ta.has(x))) sc = Math.max(sc, 82);
        }
      }
      sc = Math.max(sc, 70 * seqRatio(a, b));
      best = Math.max(best, sc);
    }
    return best;
  }
  async function teamCandidates(names, leagueId, cachedOnly) {
    const pref = (LEAGUE_BY_ID[leagueId] || {}).ea;
    const cands = [], seen = new Set();
    for (const g of await EA.teamList(cachedOnly)) {
      const gl = norm(g.label);
      if (D.WOMEN_WORDS.some(w => gl.includes(w))) continue;
      const inPref = !!pref && g.label === pref;
      for (const t of g.teams) {
        const sc = teamSimilarity(names, t.label) + (inPref ? 15 : 0);
        if (sc >= 55 && !seen.has(t.id)) { seen.add(t.id); cands.push([sc, t.id, t.label]); }
      }
    }
    cands.sort((x, y) => y[0] - x[0]);
    return cands.slice(0, 3);
  }

  // ------------------------------------------------------------------
  // 선수 매칭
  // ------------------------------------------------------------------
  function pairScore(person, ea) {
    const s = nameScore(person, ea);
    const rel = dobRel(person.dob, parseDateAny(ea.birth));
    if (rel === "eq") return [100 + s, rel, s];
    if (rel === "ne") return [s >= 100 ? 85 : -1, rel, s];
    return [s >= 80 ? s : -1, rel, s];
  }
  function assign(persons, squad) {
    const dobCount = {};
    for (const p of squad) dobCount[p.birth] = (dobCount[p.birth] || 0) + 1;
    const pairs = [];
    persons.forEach((pr, i) => squad.forEach((ea, j) => {
      if (ea.gender === 1) return;
      const [tot, rel, s] = pairScore(pr, ea);
      if (tot < 0) return;
      if (rel === "eq" && s < 25) {
        const single = sigTokens(pr.display).length <= 1;
        if (!(single && dobCount[ea.birth] === 1)) return;
      }
      pairs.push([tot, i, j, rel, s]);
    }));
    pairs.sort((x, y) => y[0] - x[0]);
    const usedP = new Set(), usedE = new Set(), out = {};
    for (const [tot, i, j, rel, s] of pairs) {
      if (usedP.has(i) || usedE.has(j)) continue;
      usedP.add(i); usedE.add(j);
      out[persons[i].id] = [squad[j], rel, s];
    }
    return out;
  }
  function searchTerms(person) {
    const clean = t => stripAccents(t).replace(/[-'’.]/g, " ").replace(/\s+/g, " ").trim();
    const disp = clean(person.display || ""), last = clean(person.last || "");
    const toks = disp.split(" ").filter(t => t.length >= 2 && !PARTICLES.has(t.toLowerCase()));
    const terms = [];
    const add = t => { if (t && t.length >= 3 && !terms.some(x => x.toLowerCase() === t.toLowerCase())) terms.push(t); };
    add(disp);
    if (toks.length >= 3) add(toks.slice(1).join(" "));
    if (last && last.toLowerCase() !== disp.toLowerCase()) add(last);
    const longest = toks.slice().sort((a, b) => b.length - a.length);
    if (longest.length && longest[0].length >= 4) add(longest[0]);
    return terms.slice(0, 3);
  }
  async function globalLookup(person, cachedOnly) {
    const pid = person.id;
    const link = pid ? EA.links[pid] : null;
    if (link) {
      if (link.none && link.v === D.SEARCH_VERSION && now() - (link.t || 0) < D.SEARCH_NEG_TTL) return null;
      if (link.err && now() - (link.t || 0) < D.SEARCH_ERR_TTL) return null;
      if (link.ea) { const f = EA.findPlayer(link.ea); if (f) return f; }
    }
    if (cachedOnly) return "PENDING";
    let best = null, hadError = false;
    for (const term of searchTerms(person)) {
      const res = await EA.search(term);
      if (res == null) { hadError = true; continue; }
      for (const ea of res) {
        if (ea.gender === 1) continue;
        const s = nameScore(person, ea);
        const rel = dobRel(person.dob, parseDateAny(ea.birth));
        if ((rel === "eq" && s >= 25) || (rel === "unk" && s >= 92)) {
          const sc = (rel === "eq" ? 100 : 0) + s;
          if (!best || sc > best[0]) best = [sc, ea];
        }
      }
      if (best && best[0] >= 130) break;
    }
    if (pid) {
      EA.links[pid] = best ? { ea: best[1].id, auto: true, t: now() }
        : hadError ? { err: true, t: now() } : { none: true, v: D.SEARCH_VERSION, t: now() };
      EA.saveLinks();
    }
    return best ? best[1] : null;
  }
  // ---- 미리 만든 EA 표 (futscout-data/ea_index.json, 한 달에 한 번 GitHub이 245팀 ESPN↔EA 짝짓기를 끝내 둠) ----
  // ESPN 선수 번호 -> EA 능력치. 여기 있는 선수는 EA 사이트에 접속하지 않고 바로 씀. 하루에 한 번 새 표가 있는지 확인
  const EAIX = { v: null, p: null };
  async function eaIndex(wait) {
    if (window.FS_NO_PREBUILT) return null;   // 표를 만드는 쪽(GitHub)에서는 쓰지 않음
    if (!EAIX.v) { const sv = Store.get("ea_index", null); if (sv && sv.players) { delete sv.noneSet; EAIX.v = sv; } }
    if ((!EAIX.v || now() - (EAIX.v.checked || 0) > 24 * 3600) && !EAIX.p) EAIX.p = (async () => {
      try {
        const base = "https://raw.githubusercontent.com/omthmi/futscout-data/main/", tq = "?t=" + Math.floor(now() / 3600);
        const meta = JSON.parse(await httpGet(base + "ea_index_meta.json" + tq, {}, 15000));   // 작은 파일로 새 표가 있는지만 확인
        if (EAIX.v && EAIX.v.generated && meta && meta.generated === EAIX.v.generated) { EAIX.v.checked = now(); Store.set("ea_index", EAIX.v); return; }
        const d = JSON.parse(await httpGet(base + "ea_index.json" + tq, {}, 60000));
        if (d && d.players) { EAIX.v = Object.assign({}, d, { checked: now() }); EAIX.memo = {}; Store.set("ea_index", EAIX.v); }
      } catch (e) { log("ea index fail", e); if (EAIX.v) EAIX.v.checked = now() - 23 * 3600; else EAIX.v = { checked: now() - 23 * 3600, players: {}, teamMap: {} }; }
      finally { EAIX.p = null; }
    })();
    if (wait && EAIX.p && !(EAIX.v && EAIX.v.generated)) await Promise.race([EAIX.p, new Promise(r => setTimeout(r, wait))]);
    return EAIX.v && EAIX.v.generated ? EAIX.v : null;
  }
  // "찾아봤지만 EA에 없음" 목록 (Set). 저장하는 표 객체에는 붙이지 않음 — 예전 v3.0.10까지는 붙였다가
  // 저장할 때 Set이 빈 객체 {}로 바뀌어, 다시 켜면 .has 오류로 모든 선수의 EA가 사라졌음
  function ixNone(ix) {
    if (!EAIX.none || EAIX.noneFor !== ix) { EAIX.none = new Set(ix.none || []); EAIX.noneFor = ix; }
    return EAIX.none;
  }
  // 표의 한 선수 -> 앱이 쓰는 EA 모양(compactEa)으로 되돌림 (v2: 능력치 숫자 배열·국기/로고/스타일 사전)
  function ixGet(ix, espnId, memoBox) {
    const raw = ix && ix.players[String(espnId)];
    if (!raw) return null;
    if (ix.v !== 2) return raw;
    const box = memoBox || EAIX;
    const memo = box.memo || (box.memo = {});
    if (memo[espnId]) return memo[espnId];
    const e = Object.assign({}, raw), attrs = {};
    (ix.keys || []).forEach((k, i) => { const v = (raw.attrs || [])[i]; if (v != null) attrs[k] = v; });
    e.attrs = attrs;
    e.styles = (raw.styles || []).map(([label, plus]) => ({ label, desc: ((ix.styles || {})[label] || [])[0] || "", img: ((ix.styles || {})[label] || [])[1] || "", plus: !!plus }));
    e.nationFlag = (ix.flags || {})[e.nation] || ""; e.teamLogo = (ix.logos || {})[e.teamId] || "";
    if (!e.name) e.name = e.common || `${e.first} ${e.last}`.trim();
    return (memo[espnId] = e);
  }
  // 나머지 EA 표 (futscout-data ea_all.json, 매달): 245팀 표에 없는 EA 선수 전부 (EA 번호 기준)
  //  -> 245팀 밖 팀 라인업도 ESPN 생년월일 + 이름으로 EA 사이트 접속 없이 바로 찾음
  const EAALL = { v: null, p: null };
  async function eaAll(wait) {
    if (window.FS_NO_PREBUILT) return null;
    if (!EAALL.v) { const sv = Store.get("ea_all", null); if (sv && sv.players) EAALL.v = sv; }
    if ((!EAALL.v || now() - (EAALL.v.checked || 0) > 24 * 3600) && !EAALL.p) EAALL.p = (async () => {
      try {
        const tq = "?t=" + Math.floor(now() / 3600);
        const meta = JSON.parse(await httpGet(DATA_BASE + "ea_all_meta.json" + tq, {}, 15000));
        if (EAALL.v && EAALL.v.generated && meta && meta.generated === EAALL.v.generated) { EAALL.v.checked = now(); Store.set("ea_all", EAALL.v); return; }
        const d = JSON.parse(await httpGet(DATA_BASE + "ea_all.json" + tq, {}, 90000));
        if (d && d.players) { EAALL.v = Object.assign({}, d, { checked: now() }); EAALL.memo = {}; EAALL.byDob = null; Store.set("ea_all", EAALL.v); }
      } catch (e) { log("ea all fail", e); if (EAALL.v) EAALL.v.checked = now() - 23 * 3600; else EAALL.v = { checked: now() - 23 * 3600, players: {} }; }
      finally { EAALL.p = null; }
    })();
    if (wait && EAALL.p && !(EAALL.v && EAALL.v.generated)) await Promise.race([EAALL.p, new Promise(r => setTimeout(r, wait))]);
    return EAALL.v && EAALL.v.generated ? EAALL.v : null;
  }
  function eaAllByDob(all) {
    if (EAALL.byDob && EAALL.byDobFor === all) return EAALL.byDob;
    const m = {};
    for (const [id, e] of Object.entries(all.players || {})) { const k = String(e.birth || "").slice(0, 10); if (k) (m[k] || (m[k] = [])).push(id); }
    EAALL.byDob = m; EAALL.byDobFor = all;
    return m;
  }
  // 생년월일이 같은 EA 선수들 중 이름이 맞는 사람 (assign 과 같은 점수, 생년월일 일치만 받음)
  function matchEaAll(all, persons) {
    const byDob = eaAllByDob(all), out = {};
    const ps = persons.filter(p => p.dob != null);
    if (!ps.length) return out;
    const cand = [], seen = new Set();
    for (const p of ps) for (const id of byDob[new Date(p.dob).toISOString().slice(0, 10)] || []) if (!seen.has(id)) { seen.add(id); cand.push(ixGet(all, id, EAALL)); }
    if (!cand.length) return out;
    for (const [pid, v] of Object.entries(assign(ps, cand))) if (v[1] === "eq") out[pid] = v[0];
    return out;
  }
  async function resolveTeam(srcTeam, leagueId, persons, needIds, fast, state) {
    const tid = String(srcTeam.id || "");
    const result = {}, manual = {};
    for (const p of persons) { const lk = EA.links[p.id]; if (lk && lk.manual) manual[p.id] = lk; }
    for (const [pid, lk] of Object.entries(manual)) {
      if (lk.ea) { const ea = EA.findPlayer(lk.ea); if (ea) result[pid] = ea; } else result[pid] = null;
    }
    // 미리 만든 표에 있는 선수는 바로 (직접 고른 연결은 그대로 우선)
    const ix = await eaIndex(4000);
    if (ix) {
      const noneSet = ixNone(ix);
      for (const p of persons) {
        if (p.id in manual) continue;
        const id = String(p.id).replace(/^e/, ""), e = ixGet(ix, id);
        if (e) result[p.id] = e; else if (noneSet.has(id)) result[p.id] = null;   // 표 만들 때 찾아봤지만 EA에 없던 선수
      }
      if (tid && !EA.teamMap[tid] && ix.teamMap[tid]) { EA.teamMap[tid] = ix.teamMap[tid]; EA.saveTeamMap(); }
      if ([...needIds].every(id => id in result)) return result;
    }
    // 나머지 EA 표 (245팀 밖 선수·새 영입): 생년월일 + 이름
    try {
      const all = await eaAll(4000);
      if (all) {
        const left = persons.filter(p => !(p.id in manual) && !(p.id in result));
        Object.assign(result, matchEaAll(all, left));
        if ([...needIds].every(id => id in result)) return result;
      }
    } catch (e) { log("ea all match fail", e); }
    const auto = persons.filter(p => !(p.id in manual) && !(p.id in result));
    const nDob = auto.filter(p => p.dob != null).length;
    const goodEnough = m => {
      const vals = Object.values(m), eq = vals.filter(v => v[1] === "eq").length;
      if (nDob >= 6) return eq >= Math.max(4, Math.floor(nDob * 0.25));
      return vals.length >= Math.max(3, Math.floor(auto.length * 0.4));
    };
    const national = !!(LEAGUE_BY_ID[leagueId] || {}).national;
    let eaTid = (tid && !national) ? EA.teamMap[tid] : null;
    let matches = {};
    if (!national && eaTid) {
      let squad = await EA.squad(eaTid, fast);
      if (squad == null) { squad = []; if (state) state.pending = true; }
      matches = squad.length ? assign(auto, squad) : {};
      if (squad.length && !goodEnough(matches) && auto.length >= 8) { eaTid = null; matches = {}; }
    }
    if (!eaTid && !national) {
      for (const [sc, candId, label] of await teamCandidates(srcTeam.names || [], leagueId, fast)) {
        const squad = await EA.squad(candId, fast);
        if (squad == null && fast) { if (state) state.pending = true; break; }
        if (!squad || !squad.length) continue;
        const m = assign(auto, squad);
        if (goodEnough(m)) {
          eaTid = candId; matches = m;
          if (tid) { EA.teamMap[tid] = candId; EA.saveTeamMap(); }
          log("team mapped", srcTeam.names, "->", label, candId, "matched", Object.keys(m).length);
          break;
        }
      }
    }
    for (const [pid, v] of Object.entries(matches)) result[pid] = v[0];
    const missing = auto.filter(p => needIds.has(p.id) && !(p.id in result));
    if (missing.length) {
      let found = await pool(missing, 8, p => globalLookup(p, fast));
      if (found.some(f => f === "PENDING") && state) state.pending = true;
      found = found.map(f => f === "PENDING" ? null : f);
      const votes = {};
      missing.forEach((p, k) => {
        const ea = found[k];
        if (ea) { result[p.id] = ea; if (ea.teamId) votes[ea.teamId] = (votes[ea.teamId] || 0) + 1; }
      });
      if (!eaTid && !national && !fast && Object.keys(votes).length) {
        const [top, cnt] = Object.entries(votes).sort((a, b) => b[1] - a[1])[0];
        if (cnt >= 3) {
          const squad = await EA.squad(top);
          const m = assign(auto.filter(p => !(p.id in result)), squad || []);
          for (const [pid, v] of Object.entries(m)) result[pid] = v[0];
          if (tid) { EA.teamMap[tid] = isNaN(+top) ? top : +top; EA.saveTeamMap(); }
        }
      }
    }
    return result;
  }

  // ------------------------------------------------------------------
  // ESPN (경기 목록 / 라인업 / 이벤트 / 순위 / 팀 / 선수) - v2.0부터 FotMob 대신 사용
  //  - site.api.espn.com 공개 JSON (ESPN 웹/앱이 쓰는 데이터, 키 불필요)
  //  - 화면(index.html)이 쓰는 출력 형식은 FotMob 시절과 같게 유지
  // ------------------------------------------------------------------
  const ESPN = "https://site.api.espn.com/apis/site/v2/sports/soccer/";
  const ESPN_STAND = "https://site.api.espn.com/apis/v2/sports/soccer/";
  const ESPN_WEB = "https://site.web.api.espn.com/apis/common/v3/sports/soccer/";
  // 팀 머리 영역 배경색: 글자가 흰색이라 밝은 색(토트넘 흰색 등)은 보조 색, 그것도 밝으면 진한 회색
  function teamColor(tm) {
    const lum = h => { const m = String(h || "").match(/^#?([0-9a-f]{6})$/i); if (!m) return null; const n = parseInt(m[1], 16);
      const c = [n >> 16, (n >> 8) & 255, n & 255].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
    for (const c of [tm && tm.color, tm && tm.alternateColor]) { const l = lum(c); if (l != null && l < 0.4) return "#" + String(c).replace(/^#/, ""); }
    return "#1f2937";
  }
  const ES_TEAM_IMG = id => id ? `https://a.espncdn.com/i/teamlogos/soccer/500/${id}.png` : "";
  const ES_PLAYER_IMG = id => id ? `https://a.espncdn.com/i/headshots/soccer/players/full/${id}.png` : "";
  const SLUG_OF = {}, LG_OF_SLUG = {};
  for (const lg of D.LEAGUES) if (lg.espn) { SLUG_OF[lg.id] = lg.espn; if (!LG_OF_SLUG[lg.espn]) LG_OF_SLUG[lg.espn] = lg; }
  const EV_SLUG = {};      // 경기 id -> 리그 slug (목록/일정에서 기억)
  const LEAGUE_LOGO = {};  // slug -> 로고
  const CACHE = {};
  async function esJson(url, ttl) {
    const hit = CACHE[url];
    if (hit && now() - hit[0] < ttl) return hit[1];
    const txt = await httpGet(url, { "Accept": "application/json" }, 15000, 1);
    const data = JSON.parse(txt);
    CACHE[url] = [now(), data];
    const keys = Object.keys(CACHE);
    if (keys.length > 240) keys.sort((a, b) => CACHE[a][0] - CACHE[b][0]).slice(0, 80).forEach(k => delete CACHE[k]);
    return data;
  }
  function ptDateOf(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return null;
    return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  }
  function ymd(iso, addDays) {
    const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + addDays);
    return d.toISOString().slice(0, 10).replace(/-/g, "");
  }
  // ESPN 시각 "2026-12-05T12:30Z" -> ISO (초 포함)
  const esIso = s => { if (!s) return null; const d = new Date(s); return isNaN(d) ? null : d.toISOString().replace(".000Z", "Z"); };
  function statusOf(st) {
    st = st || {}; const ty = st.type || {}, nm = ty.name || "";
    if (/CANCEL|ABANDON/.test(nm)) return ["CANC", "취소"];
    if (/POSTPONE/.test(nm)) return ["CANC", "연기"];
    if (ty.state === "post") return ["FT", { "FT": "FT", "AET": "AET", "FT-Pens": "PEN" }[ty.shortDetail] || ty.shortDetail || "FT"];
    if (ty.state === "in") return ["LIVE", /HALFTIME/.test(nm) ? "HT" : String(st.displayClock || ty.shortDetail || "LIVE").replace(/'\+(\d+)'/, "+$1'")];
    return ["PRE", ""];
  }
  // ESPN "90'+3'" -> "90+3" (화면이 뒤에 ' 를 붙임, FotMob 시절 형식과 같게)
  const minOf = c => String((c && c.displayValue) || "").replace(/'\+(\d+)'/, "+$1").replace(/['\s]/g, "");
  const cmToIn = v => v ? Math.round(v * 2.54) : null;   // ESPN 키는 인치
  const leagueOfSlug = slug => LG_OF_SLUG[slug] || null;

  // ---- 경기 목록 ----
  async function scoreboard(slug, d, ttl) {
    const sb = await esJson(`${ESPN}${slug}/scoreboard?dates=${d}`, ttl);
    const lgd = (sb.leagues || [])[0] || {};
    const logo = ((lgd.logos || [])[0] || {}).href;
    if (logo) LEAGUE_LOGO[slug] = logo;
    for (const e of sb.events || []) EV_SLUG[String(e.id)] = slug;
    return sb;
  }
  function sbMatch(e, info) {
    const c = (e.competitions || [])[0] || {}, cs = c.competitors || [];
    const h = cs.find(x => x.homeAway === "home") || cs[0] || {}, a = cs.find(x => x.homeAway === "away") || cs[1] || {};
    const [code, txt] = statusOf(c.status || e.status);
    const tm = x => x.team || {};
    const sc = x => code === "PRE" ? "" : (x.score ?? "");
    return { id: String(e.id), leagueId: info.id, dateUtc: esIso(e.date), home: tm(h).displayName || "", away: tm(a).displayName || "",
      homeShort: tm(h).shortDisplayName || tm(h).displayName || "", awayShort: tm(a).shortDisplayName || tm(a).displayName || "",
      homeLogo: tm(h).logo || ES_TEAM_IMG(tm(h).id), awayLogo: tm(a).logo || ES_TEAM_IMG(tm(a).id),
      homeScore: typeof sc(h) === "object" ? (sc(h).displayValue ?? "") : sc(h), awayScore: typeof sc(a) === "object" ? (sc(a).displayValue ?? "") : sc(a),
      status: code, liveTime: txt, round: "" };
  }
  // ---- 경기 일정 저장 (v3.0.31~): 날짜·리그별 경기 목록을 기기에 저장해 두고 앱을 켜면 바로 보여줌 ----
  //  sched_v1 = {"YYYY-MM-DD": {리그id: {t, n, c, f, m:[경기...]}}}  (오늘 기준 -3일 ~ +12일만 보관)
  //  sched_meta = {리그id: 마지막 미리 받기 시각}
  let SCHED = null, schedTimer = null;
  const schedLoad = () => SCHED || (SCHED = Store.get("sched_v1", {}) || {});
  const isoAdd = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const lgById = id => D.LEAGUES.find(l => String(l.id) === String(id)) || null;
  function schedSave() {
    clearTimeout(schedTimer);
    schedTimer = setTimeout(() => {
      const t = ptDateOf(new Date().toISOString()), lo = isoAdd(t, -3), hi = isoAdd(t, 12), S = schedLoad();
      for (const d of Object.keys(S)) if (d < lo || d > hi) delete S[d];
      Store.set("sched_v1", S);
    }, 700);
  }
  function schedPut(date, lgId, g, t) {
    const S = schedLoad(), day = S[date] || (S[date] = {});
    const info = lgById(lgId) || {};
    day[lgId] = { t, n: info.name || (g && g.name) || "", c: info.country || "", f: (g && g.flag) || (day[lgId] || {}).f || "", m: g ? g.matches : [] };
  }
  function groupsOut(list) {   // [{info, flag, matches}] -> 화면용 (리그 순서대로)
    return list.sort((x, y) => ((x.info.order ?? 100) - (y.info.order ?? 100)) || String(x.info.name).localeCompare(String(y.info.name)))
      .map(g => ({ id: g.info.id, name: g.info.name, country: g.info.country, flag: g.flag || "", matches: g.matches }));
  }
  // 저장해 둔 목록 (없으면 null). 켠 리그 중 하나라도 저장돼 있으면 보여줌
  function cachedMatches(isoDate, lgIds) {
    const day = schedLoad()[isoDate];
    if (!day) return null;
    const want = (lgIds && lgIds.length ? lgIds.map(String) : D.LEAGUES.filter(l => l.espn).map(l => String(l.id)));
    let have = 0, t = Infinity;
    const list = [];
    for (const id of want) {
      const e = day[id];
      if (!e) continue;
      have++; t = Math.min(t, e.t || 0);
      if (!e.m || !e.m.length) continue;
      const info = lgById(id) || { id, name: e.n, country: e.c };
      list.push({ info, flag: e.f || "", matches: e.m });
    }
    if (!have) return null;
    return { leagues: groupsOut(list), savedAt: t, complete: have === want.length };
  }
  function eventsToGroups(evs, onlyDate) {   // ESPN 경기들 -> {날짜: {리그id: {info, flag, matches:{}}}}
    const out = {};
    for (const [slug, e] of evs) {
      if (!e.date) continue;
      const d = ptDateOf(e.date);
      if (onlyDate && d !== onlyDate) continue;
      const info = leagueOfSlug(slug);
      const day = out[d] || (out[d] = {});
      const g = day[info.id] || (day[info.id] = { info, flag: LEAGUE_LOGO[slug] || "", matches: {} });
      g.matches[String(e.id)] = sbMatch(e, info);
    }
    for (const d in out) for (const id in out[d]) { const g = out[d][id]; g.matches = Object.values(g.matches).sort((a, b) => (a.dateUtc || "").localeCompare(b.dateUtc || "")); }
    return out;
  }

  // lgIds: 화면 필터에서 켠 리그만 ESPN에 요청 (v3.0.21~, 없으면 전부)
  async function matchesForDate(isoDate, lgIds) {
    const today = ptDateOf(new Date().toISOString());
    const ttl = isoDate === today ? 45 : (isoDate < today ? 3600 : 600);
    const want = lgIds && lgIds.length ? new Set(lgIds.map(String)) : null;
    const slugs = Object.keys(LG_OF_SLUG).filter(s => !want || want.has(String(LG_OF_SLUG[s].id))), days = [ymd(isoDate, 0), ymd(isoDate, 1)];
    if (!slugs.length) return [];
    const jobs = [];
    for (const s of slugs) for (const d of days) jobs.push([s, d]);
    let fails = 0;
    const res = await pool(jobs, 8, ([s, d]) => scoreboard(s, d, ttl).then(sb => [s, sb]).catch(e => { fails++; log("scoreboard fail", s, d, e); return null; }));
    if (fails === jobs.length) throw new Error("ESPN 연결 실패");
    const evs = [], okSlug = {};
    res.forEach((r, k) => { const s = jobs[k][0]; okSlug[s] = (okSlug[s] ?? true) && !!r; if (r) for (const e of r[1].events || []) evs.push([s, e]); });
    const day = eventsToGroups(evs, isoDate)[isoDate] || {};
    // 저장: 두 날짜 모두 받은 리그만 (경기 없는 리그도 '없음'으로 저장)
    const t = Date.now();
    for (const s of slugs) if (okSlug[s]) { const id = String(LG_OF_SLUG[s].id); schedPut(isoDate, id, day[id] ? { flag: day[id].flag, matches: day[id].matches } : null, t); }
    schedSave();
    return groupsOut(Object.values(day));
  }
  // 어제 ~ 7일 뒤 일정을 뒤에서 미리 받아 저장 (리그마다 월 단위 1~2번 요청, 리그별 6시간에 한 번)
  let prefetching = false;
  async function prefetchSchedule(lgIds) {
    if (prefetching) return { busy: true };
    prefetching = true;
    try {
      const today = ptDateOf(new Date().toISOString()), from = isoAdd(today, -1), to = isoAdd(today, 7);
      const want = lgIds && lgIds.length ? new Set(lgIds.map(String)) : null;
      const meta = Store.get("sched_meta", {}) || {};
      const slugs = Object.keys(LG_OF_SLUG).filter(s => (!want || want.has(String(LG_OF_SLUG[s].id))) && Date.now() - (meta[LG_OF_SLUG[s].id] || 0) > 6 * 3600e3);
      if (!slugs.length) return { done: 0 };
      // PT 날짜는 UTC로 다음 날까지 걸치므로 to+1 까지의 달
      const months = [...new Set([from, isoAdd(to, 1)].map(d => d.slice(0, 7).replace("-", "")))];
      const jobs = [];
      for (const s of slugs) for (const m of months) jobs.push([s, m]);
      const res = await pool(jobs, 3, ([s, m]) => esJson(`${ESPN}${s}/scoreboard?dates=${m}&limit=300`, 3 * 3600)
        .then(sb => { const lgd = (sb.leagues || [])[0] || {}, logo = ((lgd.logos || [])[0] || {}).href; if (logo) LEAGUE_LOGO[s] = logo; return sb; })
        .catch(e => { log("prefetch fail", s, m, e); return null; }));
      const bySlug = {};
      res.forEach((r, k) => { const s = jobs[k][0]; const b = bySlug[s] || (bySlug[s] = { ok: true, evs: [] }); if (!r) b.ok = false; else for (const e of r.events || []) b.evs.push([s, e]); });
      const t = Date.now();
      let n = 0;
      for (const s of Object.keys(bySlug)) {
        const b = bySlug[s];
        if (!b.ok) continue;
        const id = String(LG_OF_SLUG[s].id), all = eventsToGroups(b.evs);
        for (let d = from; d <= to; d = isoAdd(d, 1)) {
          const g = (all[d] || {})[id];
          const cur = (schedLoad()[d] || {})[id];
          if (cur && cur.t > t) continue;
          schedPut(d, id, g ? { flag: g.flag, matches: g.matches } : null, t);
        }
        meta[id] = t; n++;
      }
      Store.set("sched_meta", meta);
      schedSave();
      return { done: n };
    } finally { prefetching = false; }
  }

  // ---- 순위 ----
  // 리그 최근 경기 결과로 팀별 최근 5경기(기록) 만들기: 최근 6주 경기를 한 번에 받음 (실패하면 빈 기록)
  async function leagueForm(slug) {
    // ESPN은 날짜 범위 요청을 거절하고 월 단위(dates=YYYYMM)는 받아줌 -> 이번 달 + 지난달 결과
    const t = ptDateOf(new Date().toISOString());
    const mon = (y, m) => `${y}${String(m).padStart(2, "0")}`;
    const y = +t.slice(0, 4), m = +t.slice(5, 7);
    const months = [m === 1 ? mon(y - 1, 12) : mon(y, m - 1), mon(y, m), m === 12 ? mon(y + 1, 1) : mon(y, m + 1)];   // 다음 달은 '다음 경기'용 (휴식기 넘어서도)
    const evs = [];
    for (const mm of months) {
      try { const sb = await esJson(`${ESPN}${slug}/scoreboard?dates=${mm}&limit=300`, mm === months[1] ? 900 : 6 * 3600); evs.push(...(sb.events || [])); }
      catch (e) { log("league form fail", slug, mm, e); }
    }
    const done = evs.filter(e => ((e.status || {}).type || {}).state === "post").sort((a, b) => (a.date || "").localeCompare(b.date || ""));
    const form = {}, seen = new Set();
    for (const e of done) {
      if (seen.has(e.id)) continue; seen.add(e.id);
      const cs = ((e.competitions || [])[0] || {}).competitors || [];
      if (cs.length !== 2) continue;
      const sc = c => +(c.score && typeof c.score === "object" ? c.score.displayValue : c.score);
      const s0 = sc(cs[0]), s1 = sc(cs[1]);
      if (isNaN(s0) || isNaN(s1)) continue;
      cs.forEach((c, k) => {
        const my = k ? s1 : s0, op = k ? s0 : s1, id = String((c.team || {}).id || c.id);
        (form[id] || (form[id] = [])).push(my > op ? "W" : my < op ? "L" : "D");
      });
    }
    for (const k of Object.keys(form)) form[k] = form[k].slice(-5);
    // 다음 경기: 아직 안 한 경기 중 가장 가까운 것 (상대 팀 로고)
    const next = {};
    const up = evs.filter(e => ((e.status || {}).type || {}).state === "pre").sort((a, b) => (a.date || "").localeCompare(b.date || ""));
    for (const e of up) {
      const cs = ((e.competitions || [])[0] || {}).competitors || [];
      if (cs.length !== 2) continue;
      cs.forEach((c, k) => {
        const id = String((c.team || {}).id || c.id), o = cs[1 - k], ot = o.team || {}, oid = String(ot.id || o.id);
        if (!next[id]) next[id] = { id: oid, name: ot.displayName || ot.shortDisplayName || "", logo: ot.logo || ((ot.logos || [])[0] || {}).href || ES_TEAM_IMG(oid), home: c.homeAway === "home", date: e.date || "" };
      });
    }
    form._next = next;
    return form;
  }
  const seasonLabel = y => `${y}/${+y + 1}`;
  async function standings(leagueId, season) {
    const slug = SLUG_OF[leagueId];
    const empty = { title: "", groups: [], seasons: [], season: season || "" };
    if (!slug) return empty;
    const yr = season ? String(season).slice(0, 4) : "";
    let st;
    try { st = await esJson(`${ESPN_STAND}${slug}/standings` + (yr ? `?season=${yr}` : ""), yr ? 24 * 3600 : 600); }
    catch (e) { log("standings fail", leagueId, season, e); return empty; }
    const form = yr ? {} : await leagueForm(slug);
    const statv = (en, k) => { const x = (en.stats || []).find(s => s.name === k); return x ? (x.value ?? x.displayValue) : 0; };
    const groups = [];
    for (const ch of st.children || []) {
      const ents = ((ch.standings || {}).entries || []).slice().sort((a, b) => statv(a, "rank") - statv(b, "rank"));
      const rows = ents.map(en => {
        const t = en.team || {}, gd = statv(en, "pointDifferential");
        return { rank: statv(en, "rank"), id: String(t.id), name: t.displayName || "", short: t.shortDisplayName || t.displayName || "",
          logo: ((t.logos || [])[0] || {}).href || ES_TEAM_IMG(t.id), played: statv(en, "gamesPlayed") || 0, wins: statv(en, "wins") || 0,
          draws: statv(en, "ties") || 0, losses: statv(en, "losses") || 0, gd: (gd > 0 ? "+" : "") + (gd || 0), pts: statv(en, "points") || 0,
          color: (en.note || {}).color || "", form: form[String(t.id)] || [], gf: statv(en, "pointsFor"), ga: statv(en, "pointsAgainst"), next: (form._next || {})[String(t.id)] || null };
      });
      if (rows.length) groups.push({ name: (st.children.length > 1 ? ch.name || ch.abbreviation : "") || "", leagueId, rows });
    }
    const cur = (st.season || {}).year || (st.seasons || [])[0] && st.seasons[0].year;
    const seasons = (st.seasons || []).map(s => seasonLabel(s.year)).slice(0, 8);
    const info = LEAGUE_BY_ID[leagueId] || {};
    return { title: info.name || st.name || "", groups, seasons: seasons.length ? seasons : (cur ? [seasonLabel(cur)] : []),
             season: season || (cur ? seasonLabel(cur) : "") };
  }

  // ---- 라인업 배치: 포메이션 숫자로 줄을 나누고 ESPN 포지션 표기의 깊이/좌우로 순서 결정 ----
  function posDepth(ab) {
    ab = ab || "";
    if (ab === "G") return 0;
    if (/^CD|^SW/.test(ab)) return ab === "SW" ? 1.6 : 1;
    if (/^(RB|LB)$/.test(ab)) return 1.1;
    if (/^(RWB|LWB)$/.test(ab)) return 1.4;
    if (/^DM/.test(ab)) return 1.7;
    if (/^(CM|RM|LM)/.test(ab)) return 2;
    if (/^AM/.test(ab)) return 3;
    if (/^(RCF|LCF)/.test(ab)) return 4.1;
    if (/^CF|^(RF|LF)$/.test(ab)) return 4.2;
    if (/^F$|^ST/.test(ab)) return 4.5;
    return 2.5;
  }
  function posSide(ab) {   // 팀 기준 왼쪽 음수, 오른쪽 양수 (측면 RB/LM/RF 등은 ±2, CD-R 같은 안쪽은 ±1)
    ab = ab || "";
    if (/-L$/.test(ab) || /^LCF$/.test(ab)) return -1;
    if (/-R$/.test(ab) || /^RCF$/.test(ab)) return 1;
    if (/^L/.test(ab)) return -2;
    if (/^R/.test(ab)) return 2;
    return 0;
  }
  function layoutXI(starters, formation) {
    const rowsN = String(formation || "").split("-").map(n => parseInt(n, 10)).filter(n => n > 0);
    const xs = starters.slice();
    const gkIdx = xs.findIndex(p => p._ab === "G" || p._fp === 1);
    const gk = gkIdx >= 0 ? xs.splice(gkIdx, 1)[0] : xs.shift();
    const out = new Map();
    if (gk) out.set(gk, { hx: 0.06, hy: 0.5, row: 0 });
    if (rowsN.reduce((a, b) => a + b, 0) !== xs.length) {   // 포메이션 정보가 이상하면 깊이로만 4-4-2 비슷하게
      rowsN.length = 0; const n = xs.length; rowsN.push(Math.min(4, n)); if (n > 4) rowsN.push(Math.min(4, n - 4)); if (n > 8) rowsN.push(n - 8);
    }
    xs.sort((a, b) => (posDepth(a._ab) - posDepth(b._ab)) || (a._fp - b._fp));
    let k = 0;
    rowsN.forEach((cnt, r) => {
      const row = xs.slice(k, k + cnt); k += cnt;
      row.sort((a, b) => (posSide(a._ab) - posSide(b._ab)) || (a._fp - b._fp));
      // GK(화면 5%)와 수비 라인이 카드 폭(약 8%)보다 넉넉히 떨어지도록: 첫 줄 0.30(15%), 마지막 줄 0.90(45%)
      const x0 = rowsN.length >= 5 ? 0.28 : 0.30, x1 = rowsN.length >= 5 ? 0.93 : 0.90;
      const x = rowsN.length === 1 ? 0.5 : x0 + (x1 - x0) * (r / (rowsN.length - 1));
      row.forEach((p, j) => out.set(p, { hx: +x.toFixed(3), hy: +((j + 1) / (row.length + 1)).toFixed(3), row: r + 1, rows: rowsN.length, n: row.length, j }));
    });
    return out;
  }
  // 화면 표시용 포지션 약어 (EA 연결이 안 된 선수에게만 보임)
  function posLabel(lay) {
    if (!lay || lay.row === 0) return "GK";
    const edge = lay.j === 0 ? "L" : lay.j === lay.n - 1 ? "R" : "";
    if (lay.row === 1) return lay.n >= 5 && edge ? edge + "WB" : lay.n === 4 && edge ? edge + "B" : "CB";
    if (lay.row === lay.rows) return lay.n >= 3 && edge ? edge + "W" : "ST";
    if (lay.n >= 4 && edge) return edge + "M";
    if (lay.rows >= 4 && lay.row === lay.rows - 1 && lay.n <= 3) return lay.n === 3 && edge ? edge + "M" : "CAM";
    if (lay.rows >= 4 && lay.row === 2 && lay.n <= 2) return "CDM";
    return "CM";
  }
  const ROSTER_POS = { G: "GK", D: "DF", M: "MF", F: "FW" };

  // ---- 팀 스쿼드 (생년월일·국적·키) ----
  async function teamRoster(teamId, slug) {
    try {
      const r = await esJson(`${ESPN}${slug || "all"}/teams/${teamId}/roster`, 6 * 3600);
      const out = {};
      for (const a of r.athletes || []) out[String(a.id)] = a;
      return out;
    } catch (e) { log("roster fail", teamId, e); return {}; }
  }
  // 팀 지난 경기: 시즌을 안 붙이면 ESPN이 고른 '현재 시즌 구간'(MLS 플레이오프 단계 등)에 그 팀 경기가 없을 때 0개가 옴
  // (2026-12: 245팀 중 33팀 — 바이에른·아약스·바이킹·MLS 전 팀) -> 끝난 경기가 없으면 시즌 연도를 붙여 다시, 그래도 적으면 작년 시즌까지
  const hasPost = sc => (sc.events || []).some(e => ((((e.competitions || [])[0] || {}).status || {}).type || {}).state === "post");
  async function teamSchedule(teamId) {
    try {
      let sc = await esJson(`${ESPN}all/teams/${teamId}/schedule`, 1800);
      if (!hasPost(sc)) {
        const yr = ((sc.requestedSeason || sc.season || {}).year) || new Date().getUTCFullYear();
        try {
          const s2 = await esJson(`${ESPN}all/teams/${teamId}/schedule?season=${yr}`, 1800);
          if (hasPost(s2)) sc = Object.assign({}, s2, { team: s2.team || sc.team });
          else { const s3 = await esJson(`${ESPN}all/teams/${teamId}/schedule?season=${yr - 1}`, 6 * 3600); if (hasPost(s3)) sc = Object.assign({}, s3, { team: s3.team || sc.team }); }
        } catch (e) { log("schedule season retry fail", teamId, e); }
      }
      for (const e of sc.events || []) if (e.league && e.league.slug) EV_SLUG[String(e.id)] = e.league.slug;
      return sc;
    } catch (e) { log("schedule fail", teamId, e); return { events: [] }; }
  }
  async function summary(eventId, slug, ttl) {
    return await esJson(`${ESPN}${slug || EV_SLUG[eventId] || "all"}/summary?event=${eventId}`, ttl);
  }
  // 예상 라인업: 같은 리그의 직전 경기 선발 (리그 경기가 없으면 아무 대회의 직전 경기)
  async function lastLineup(teamId, slug, beforeEventId, beforeDate) {
    try {
      const sc = await teamSchedule(teamId);
      const done = (sc.events || []).filter(e => {
        const c = (e.competitions || [])[0] || {};
        return String(e.id) !== String(beforeEventId) && ((c.status || {}).type || {}).state === "post" && (!beforeDate || (e.date || "") < beforeDate);
      }).sort((a, b) => (b.date || "").localeCompare(a.date || ""));
      const pick = done.find(e => (e.league || {}).slug === slug) || done[0];
      if (!pick) return null;
      const s = await summary(pick.id, (pick.league || {}).slug, 6 * 3600);
      const r = (s.rosters || []).find(x => String((x.team || {}).id) === String(teamId));
      if (r && (r.roster || []).filter(p => p.starter).length >= 11) return { roster: r, from: pick };
    } catch (e) { log("last lineup fail", teamId, e); }
    return null;
  }
  // 경기 이벤트에서 선수별 골/도움/카드/교체 시간
  function eventStats(keyEvents) {
    const st = {}, get = id => st[id] || (st[id] = { goals: 0, own: 0, assists: 0, yellow: 0, red: 0, penMiss: 0, subIn: "", subOut: "" });
    for (const e of keyEvents || []) {
      const ty = ((e.type || {}).type || "").toLowerCase(), ps = (e.participants || []).map(p => String((p.athlete || {}).id || ""));
      const mn = minOf(e.clock);
      if (/own-goal|own goal/.test(ty)) { if (ps[0]) get(ps[0]).own++; }
      else if (/goal|penalty---scored/.test(ty) && e.scoringPlay !== false && !/shootout/.test(ty)) {
        if (ps[0]) get(ps[0]).goals++; if (ps[1]) get(ps[1]).assists++;
      } else if (/yellow-red|second-yellow/.test(ty)) { if (ps[0]) { get(ps[0]).yellow++; get(ps[0]).red++; } }
      else if (/red-card/.test(ty)) { if (ps[0]) get(ps[0]).red++; }
      else if (/yellow-card/.test(ty)) { if (ps[0]) get(ps[0]).yellow++; }
      else if (/penalty---missed|penalty---saved|missed-penalty/.test(ty)) { if (ps[0]) get(ps[0]).penMiss++; }
      else if (ty === "substitution") { if (ps[0]) get(ps[0]).subIn = mn || "IN"; if (ps[1]) get(ps[1]).subOut = mn || "OUT"; }
    }
    return st;
  }
  function parseEvents(s, homeId) {
    const out = [];
    for (const e of s.keyEvents || []) {
      const ty = ((e.type || {}).type || "").toLowerCase(), ps = (e.participants || []).map(p => (p.athlete || {}).displayName || "");
      const mn = minOf(e.clock), home = String((e.team || {}).id || "") === String(homeId);
      if (/shootout/.test(ty)) continue;
      if (/own-goal|own goal/.test(ty)) out.push({ min: mn, home, type: "goal", player: ps[0] || "", sub: "자책골", own: true });
      else if (/goal|penalty---scored/.test(ty) && e.scoringPlay !== false) {
        const pen = /penalty/.test(ty);
        out.push({ min: mn, home, type: "goal", player: ps[0] || "", sub: ps[1] && !pen ? `도움 ${ps[1]}` : (pen ? "페널티킥" : ""), own: false });
      } else if (/red-card|yellow-red/.test(ty)) out.push({ min: mn, home, type: "card", card: "red", player: ps[0] || "" });
      else if (/yellow-card/.test(ty)) out.push({ min: mn, home, type: "card", card: "yellow", player: ps[0] || "" });
      else if (ty === "substitution") out.push({ min: mn, home, type: "sub", in: ps[0] || "", out: ps[1] || "" });
      else if (/penalty---missed|penalty---saved/.test(ty)) out.push({ min: mn, home, type: "penmiss", player: ps[0] || "" });
    }
    return out;
  }
  // 이 경기 선수 기록 (ESPN 라인업의 stats)
  function matchStats(stats) {
    if (!stats || !stats.length) return null;
    const o = {}; for (const x of stats) o[x.name] = +x.value || 0;
    if (!o.appearances && !o.subIns && !o.totalShots && !o.saves) return null;
    return { sh: o.totalShots || 0, sot: o.shotsOnTarget || 0, fc: o.foulsCommitted || 0, fs: o.foulsSuffered || 0, off: o.offsides || 0, sv: o.saves || 0, gc: o.goalsConceded || 0 };
  }
  function esPlayer(entry, ro, lay, ev, live) {
    const a = entry.athlete || {}, id = String(a.id || ""), m = ro[id] || {}, x = (live && ev[id]) || {};
    const yel = x.yellow || 0, red = x.red || 0;
    return {
      pid: `e${id}`, fmId: id, name: a.displayName || m.displayName || "", first: m.firstName || a.firstName || "", last: m.lastName || a.lastName || "",
      short: a.lastName || m.lastName || (a.displayName || "").split(" ").pop(), num: String(entry.jersey || m.jersey || ""),
      pos: lay ? posLabel(lay) : (ROSTER_POS[((m.position || {}).abbreviation || "")] || ""), age: m.age ?? null,
      nation: m.citizenship || "", ccode: "", captain: !!entry.captain,
      hx: lay ? lay.hx : null, hy: lay ? lay.hy : null, fmImg: ES_PLAYER_IMG(id),
      rating: null, goals: x.goals || 0, ownGoals: x.own || 0, assists: x.assists || 0,
      card: red && yel ? "yellow-red" : red ? "red" : yel ? "yellow" : "", penMiss: x.penMiss || 0,
      subIn: x.subIn || "", subOut: x.subOut || "", height: cmToIn(m.height), value: null,
      ms: live ? matchStats(entry.stats) : null,
    };
  }

  // ---- 경기장·TV·양 팀 최근 5경기 ----
  const COUNTRY_KO = { England: "잉글랜드", Spain: "스페인", Italy: "이탈리아", Germany: "독일", France: "프랑스",
    Scotland: "스코틀랜드", Wales: "웨일스", Netherlands: "네덜란드", Portugal: "포르투갈",
    Belgium: "벨기에", Turkey: "튀르키예", "Türkiye": "튀르키예", USA: "미국", "United States": "미국",
    "Korea Republic": "대한민국", "South Korea": "대한민국", Japan: "일본", Brazil: "브라질",
    Argentina: "아르헨티나", Austria: "오스트리아", Switzerland: "스위스", Greece: "그리스",
    Denmark: "덴마크", Norway: "노르웨이", Sweden: "스웨덴", Czechia: "체코", "Czech Republic": "체코", Croatia: "크로아티아",
    Serbia: "세르비아", Poland: "폴란드", Ukraine: "우크라이나", Azerbaijan: "아제르바이잔", Cyprus: "키프로스", Israel: "이스라엘",
    "Saudi Arabia": "사우디아라비아", Mexico: "멕시코", Ireland: "아일랜드", Hungary: "헝가리", Romania: "루마니아", Bulgaria: "불가리아" };
  function lastFive(s, teamId, teamName) {
    const g = (s.lastFiveGames || []).find(x => String((x.team || {}).id) === String(teamId));
    if (!g) return [];
    return (g.events || []).slice().sort((a, b) => (b.gameDate || "").localeCompare(a.gameDate || "")).slice(0, 5).map(e => {
      const opp = e.opponent || {}, homeIsUs = String(e.homeTeamId) === String(teamId);
      const us = { id: String(teamId), name: teamName, logo: ES_TEAM_IMG(teamId) }, them = { id: String(opp.id || ""), name: opp.displayName || "", logo: opp.logo || ES_TEAM_IMG(opp.id) };
      const h = homeIsUs ? us : them, a = homeIsUs ? them : us;
      return { res: e.gameResult || "", score: `${e.homeTeamScore ?? ""} - ${e.awayTeamScore ?? ""}`, matchId: String(e.id || ""), dateUtc: esIso(e.gameDate),
        home: { ...h, score: e.homeTeamScore ?? null }, away: { ...a, score: e.awayTeamScore ?? null } };
    });
  }
  function matchInfo(s, H, A) {
    const gi = s.gameInfo || {}, v = gi.venue || {}, ad = v.address || {};
    const stadium = v.fullName ? { name: v.fullName, city: ad.city || "", country: COUNTRY_KO[ad.country || ""] || ad.country || "",
      capacity: v.capacity || null, surface: v.grass === true ? "천연 잔디" : v.grass === false ? "인조 잔디" : "", attendance: gi.attendance || null } : null;
    const chans = [];
    for (const b of s.broadcasts || []) {
      if ((b.region || "us") !== "us") continue;
      const n = (b.media || {}).name || (b.media || {}).shortName;
      if (n && !chans.includes(n)) chans.push(n);
    }
    // 상대 전적 (최근 맞대결)
    const curId = String((s.header || {}).id || "");
    const ser = (s.seasonseries || []).find(x => x.type === "head-to-head") || (s.seasonseries || [])[0];
    let h2h = null;
    if (ser) {
      const evs = (ser.events || []).filter(e => String(e.id) !== curId && (e.status === "post" || (e.statusType || {}).completed)).map(e => {
        const cs = e.competitors || [], h = cs.find(x => x.homeAway === "home") || cs[0] || {}, a = cs.find(x => x.homeAway === "away") || cs[1] || {};
        const side = x => ({ id: String((x.team || {}).id || ""), name: (x.team || {}).displayName || "", logo: (x.team || {}).logo || ES_TEAM_IMG((x.team || {}).id), score: x.score ?? "" });
        return { matchId: String(e.id), dateUtc: esIso(e.date), home: side(h), away: side(a) };
      });
      const w = { [H.id]: 0, [A.id]: 0, d: 0 };
      for (const e of evs) { const hs = +e.home.score, as = +e.away.score; if (hs === as) w.d++; else { const win = hs > as ? e.home.id : e.away.id; if (win in w) w[win]++; } }
      if (evs.length) h2h = { events: evs, homeWins: w[H.id], awayWins: w[A.id], draws: w.d };
    }
    // 경기 기록 (박스스코어)
    let stats = null;
    const bt = ((s.boxscore || {}).teams || []);
    const byId = {}; for (const t of bt) { const o = {}; for (const x of t.statistics || []) o[x.name] = x.displayValue; byId[String((t.team || {}).id)] = o; }
    const hs = byId[String(H.id)], as_ = byId[String(A.id)];
    if (hs && as_ && Object.keys(hs).length && (+hs.totalShots || +as_.totalShots || +hs.possessionPct)) {
      const pa = o => +o.totalPasses ? Math.round(100 * (+o.accuratePasses || 0) / +o.totalPasses) : null;
      const row = (key, label, f) => ({ key, label, home: f(hs), away: f(as_) });
      const n = k => o => (o[k] === undefined || o[k] === "" ? null : +o[k]);
      stats = [row("pos", "점유율", n("possessionPct")), row("sh", "슈팅", n("totalShots")), row("sot", "유효 슈팅", n("shotsOnTarget")),
        row("pass", "패스", n("totalPasses")), row("pacc", "패스 성공률", pa), row("cor", "코너킥", n("wonCorners")), row("tk", "태클", n("totalTackles")),
        row("int", "가로채기", n("interceptions")), row("sv", "선방", n("saves")), row("fo", "파울", n("foulsCommitted")), row("off", "오프사이드", n("offsides")),
        row("yc", "경고", n("yellowCards")), row("rc", "퇴장", n("redCards"))].filter(r => r.home != null || r.away != null);
    }
    return { stadium, weather: null, tv: { country: "US", channels: chans },
             form: { home: lastFive(s, H.id, H.name), away: lastFive(s, A.id, A.name) }, h2h, stats };
  }

  // ------------------------------------------------------------------
  // v2.0.11: 슈팅 맵 / 공격 흐름 (ESPN 진행 기록의 좌표·시간)
  //  - fieldPositionX/Y: 0~100, 공격 방향 기준(X 100 = 상대 골문 쪽)으로 보임 -> 화면에서 원정은 뒤집어 그림
  // ------------------------------------------------------------------
  function playsOf(s, H, A) {
    const team = p => { const n = ((p.team || {}).displayName) || ""; return n === H.name ? "home" : n === A.name ? "away" : ""; };
    const kind = t => /own/i.test(t) || /disallow/i.test(t) ? "" : /^goal/i.test(t) ? "goal" : /on target|saved/i.test(t) ? "on"
      : /blocked/i.test(t) ? "blocked" : /off target|woodwork|post|bar|missed|wide/i.test(t) ? "off" : "";
    const shots = [], bins = { home: [0, 0, 0, 0, 0, 0], away: [0, 0, 0, 0, 0, 0] }, corners = { home: [0, 0, 0, 0, 0, 0], away: [0, 0, 0, 0, 0, 0] };
    for (const c of s.commentary || []) {
      const p = c.play; if (!p || !p.type) continue;
      const side = team(p); if (!side) continue;
      const t = p.type.text || "", per = ((p.period || {}).number) || 1;
      if (per > 2) continue;   // 연장전은 흐름 그래프에서 제외
      const sec = +((p.clock || {}).value) || 0, minute = Math.floor(sec / 60);
      const bin = Math.min(5, Math.max(0, per === 1 ? Math.min(2, Math.floor(minute / 15)) : 3 + Math.min(2, Math.floor(Math.max(0, minute - 45) / 15))));
      const k = kind(t);
      if (/corner awarded/i.test(t)) corners[side][bin]++;
      if (!k) continue;
      bins[side][bin]++;
      const x = +p.fieldPositionX, y = +p.fieldPositionY;
      const ps = (p.participants || []).map(q => (q.athlete || {}).displayName || "");
      shots.push({ side, kind: k, min: ((p.clock || {}).displayValue) || "", player: ps[0] || "", assist: k === "goal" ? ps[1] || "" : "",
                   x: isFinite(x) && x > 0 ? x : null, y: isFinite(y) && y > 0 ? y : null, pen: /penalt/i.test(t), head: /head/i.test(t) });
    }
    if (!shots.length) return null;
    return { shots, flow: { shots: bins, corners } };
  }
  // 직전 경기(대회 상관없이) 선발과 비교
  async function prevStarters(teamId, beforeEventId, beforeDate) {
    try {
      const sc = await teamSchedule(teamId);
      const pick = (sc.events || []).filter(e => {
        const c = (e.competitions || [])[0] || {};
        return String(e.id) !== String(beforeEventId) && ((c.status || {}).type || {}).state === "post" && (!beforeDate || (e.date || "") < beforeDate);
      }).sort((a, b) => (b.date || "").localeCompare(a.date || ""))[0];
      if (!pick) return null;
      const s = await summary(pick.id, (pick.league || {}).slug, 6 * 3600);
      const r = (s.rosters || []).find(x => String((x.team || {}).id) === String(teamId));
      const st = ((r || {}).roster || []).filter(p => p.starter);
      if (st.length < 11) return null;
      const c = (pick.competitions || [])[0] || {}, opp = (c.competitors || []).find(x => String(x.id || (x.team || {}).id) !== String(teamId)) || {};
      return { ids: st.map(p => String((p.athlete || {}).id)), names: Object.fromEntries(st.map(p => [String((p.athlete || {}).id), (p.athlete || {}).displayName || ""])),
               opp: ((opp.team || {}).displayName) || "", dateUtc: esIso(pick.date), matchId: String(pick.id), leagueSlug: (pick.league || {}).slug || "" };
    } catch (e) { log("prev starters fail", teamId, e); return null; }
  }

  // ---- 매치 상세 ----
  async function matchDetail(matchId, fast, leagueId) {
    let slug = SLUG_OF[leagueId] || EV_SLUG[String(matchId)] || "";
    const s = await summary(matchId, slug, 20);
    const hc = ((s.header || {}).competitions || [])[0] || {};
    const lgSlug = (((s.header || {}).league || {}).slug) || slug;
    if (lgSlug) slug = lgSlug;
    const info = leagueOfSlug(slug) || LEAGUE_BY_ID[leagueId] || { id: leagueId || "", name: ((s.header || {}).league || {}).name || "", country: "", ea: null };
    const [code, txt] = statusOf(hc.status);
    const state = { FT: "post", LIVE: "in" }[code] || "pre";
    const live = state !== "pre";
    const comps = hc.competitors || [];
    const cOf = side => comps.find(c => c.homeAway === side) || {};
    const H = { id: String((cOf("home").team || {}).id || ""), name: (cOf("home").team || {}).displayName || "" };
    const A = { id: String((cOf("away").team || {}).id || ""), name: (cOf("away").team || {}).displayName || "" };
    const rosterOf = id => (s.rosters || []).find(r => String((r.team || {}).id) === id) || {};
    const need = { home: (rosterOf(H.id).roster || []).filter(p => p.starter).length < 11, away: (rosterOf(A.id).roster || []).filter(p => p.starter).length < 11 };
    const date = esIso(hc.date || (s.header || {}).date) || "";
    const [roH, roA, predH, predA, stand, prevH, prevA, leaders] = await Promise.all([
      teamRoster(H.id, slug), teamRoster(A.id, slug),
      need.home ? lastLineup(H.id, slug, matchId, date) : null,
      need.away ? lastLineup(A.id, slug, matchId, date) : null,
      info.id ? standings(info.id) : { groups: [] },
      need.home ? null : prevStarters(H.id, matchId, date),
      need.away ? null : prevStarters(A.id, matchId, date),
      leagueLeaders(slug).catch(() => null),
    ]);
    const ev = eventStats(s.keyEvents);
    const ros = { home: roH, away: roA }, preds = { home: predH, away: predA }, T = { home: H, away: A }, prevs = { home: prevH, away: prevA };
    const sides = {}, pstate = { pending: false };
    for (const side of ["home", "away"]) {
      let r = rosterOf(T[side].id), predicted = false;
      if (need[side] && preds[side]) { r = preds[side].roster; predicted = true; }
      const entries = (r.roster || []).map(e => Object.assign(e, { _ab: (e.position || {}).abbreviation || "", _fp: parseInt(e.formationPlace, 10) || 99 }));
      const st = entries.filter(e => e.starter), bn = entries.filter(e => !e.starter);
      const lay = st.length >= 11 ? layoutXI(st, r.formation) : new Map();
      const useLive = live && !predicted;
      const starters = st.map(e => esPlayer(e, ros[side], lay.get(e), ev, useLive));
      const bench = bn.map(e => esPlayer(e, ros[side], null, ev, useLive)).sort((a, b) => (b.subIn ? 1 : 0) - (a.subIn ? 1 : 0));
      // 시즌 득점/도움 상위 10위 선수 표시
      if (leaders) for (const p of [...starters, ...bench]) {
        const g = rankIn(leaders.goals, p.fmId), a = rankIn(leaders.assists, p.fmId);
        if (g && g.rank <= 10) p.sea = { k: "g", rank: g.rank, value: g.value };
        else if (a && a.rank <= 10) p.sea = { k: "a", rank: a.rank, value: a.value };
      }
      // 직전 경기 대비 선발 변화 (공식 라인업일 때)
      let changes = null;
      const pv = prevs[side];
      if (pv && !predicted && starters.length >= 11) {
        const prevSet = new Set(pv.ids), curSet = new Set(starters.map(p => p.fmId));
        for (const p of starters) if (!prevSet.has(p.fmId)) p.newStarter = true;
        const outIds = pv.ids.filter(id => !curSet.has(id));
        const ro = ros[side];
        const outPlayers = outIds.map(id => bench.find(p => p.fmId === id) || esPlayer({ athlete: { id, displayName: pv.names[id] || "" } }, ro, null, {}, false));
        changes = { opp: pv.opp, dateUtc: pv.dateUtc, matchId: pv.matchId, leagueId: (leagueOfSlug(pv.leagueSlug) || {}).id || "",
                    in: starters.filter(p => p.newStarter).map(p => p.name), out: outPlayers.map(p => p.name),
                    inPids: starters.filter(p => p.newStarter).map(p => p.pid), outPlayers };
      }
      const c = cOf(side), tm = c.team || {};
      const cc = cacheInfo(`coach4_${T[side].id}`, COACH_TTL);
      sides[side] = {
        coach: await coachPlus(cc.v || null, T[side].id), coachStale: !cc.fresh, changes,
        team: { id: T[side].id, name: tm.displayName || "", short: tm.shortDisplayName || tm.displayName || "",
                logo: ((tm.logos || [])[0] || {}).href || tm.logo || ES_TEAM_IMG(T[side].id), score: live ? (c.score ?? "") : "" },
        formation: r.formation || "", predicted, starters, bench, injuries: [],
      };
    }
    await Promise.all(["home", "away"].map(async side => {
      const sd = sides[side], ro = ros[side];
      const extra = ((sd.changes || {}).outPlayers || []).filter(p => !sd.bench.includes(p));
      const shown = [...sd.starters, ...sd.bench, ...extra];
      const persons = [], byId = {};
      for (const [aid, m] of Object.entries(ro)) {
        const pid = `e${aid}`;
        byId[pid] = { id: pid, display: m.displayName || "", full: m.fullName || m.displayName || "", first: m.firstName || "", last: m.lastName || "",
                      dob: parseDateAny((m.dateOfBirth || "").slice(0, 10)) };
        persons.push(byId[pid]);
      }
      for (const p of shown) if (!byId[p.pid]) { byId[p.pid] = { id: p.pid, display: p.name, full: p.name, first: p.first, last: p.last, dob: null }; persons.push(byId[p.pid]); }
      let res = {};
      try { res = await resolveTeam({ id: "es" + sd.team.id, names: [sd.team.name, sd.team.short] }, info.id, persons, new Set(shown.map(p => p.pid)), fast, pstate); }
      catch (e) { log("resolve fail", e); }
      for (const p of shown) p.ea = res[p.pid] || null;
    }));
    const venue = ((s.gameInfo || {}).venue || {}).fullName || "";
    return {
      meta: { id: String(matchId), leagueId: info.id, leagueName: info.name || "", round: "", dateUtc: date, state, status: code, detail: txt, venue },
      lineupType: (sides.home.predicted || sides.away.predicted) ? "predicted" : ((sides.home.starters.length && sides.away.starters.length) ? "official" : "none"),
      pending: pstate.pending, home: sides.home, away: sides.away, events: parseEvents(s, H.id), standings: stand,
      info: matchInfo(s, { id: H.id, name: sides.home.team.name }, { id: A.id, name: sides.away.team.name }),
      plays: live ? playsOf(s, { name: sides.home.team.name }, { name: sides.away.team.name }) : null,
    };
  }

  // ------------------------------------------------------------------
  // Wikidata (감독 / 우승 기록 / 이적 / 선수 경력) - ESPN에 없는 정보 보충 (v2.0.1)
  //  - 공개 데이터(CC0). 요청은 천천히(SPARQL 한 번에 하나, 간격), 결과는 하루 저장
  // ------------------------------------------------------------------
  const WD_API = "https://www.wikidata.org/w/api.php";
  const WD_SPARQL = "https://query.wikidata.org/sparql";
  const WD_UA = { "User-Agent": "FutScout/2.0 (https://github.com/omthmi/futscout; personal football app) engine/js", "Accept": "application/json", "Accept-Language": "en" };
  const WD_TTL = 24 * 3600;
  const wdMem = {};
  async function wdCached(key, ttl, fn, cachedOnly) {
    const k = "wd_" + key.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 90);
    const hit = wdMem[k] || Store.get(k, null);
    if (hit && now() - hit.t < ttl) { wdMem[k] = hit; return hit.v; }
    if (cachedOnly) return hit ? hit.v : undefined;
    const v = await fn();
    if (v !== undefined) { const rec = { t: now(), v }; wdMem[k] = rec; Store.set(k, rec); }
    return v;
  }
  // Wikidata 요청: 순서대로 하나씩 + 간격, 429/5xx 는 기다렸다가 다시 (최대 3번)
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  function wdQueue(gapMs) {
    let chain = Promise.resolve(), last = 0;
    return fn => {
      const run = async () => { const w = gapMs - (Date.now() - last); if (w > 0) await sleep(w); try { return await fn(); } finally { last = Date.now(); } };
      const p = chain.then(run, run); chain = p.catch(() => {}); return p;
    };
  }
  function wdLimit(n) {   // 동시에 n개까지 (WDQS 정책: IP당 동시 5개 이하)
    let active = 0; const wait = [];
    return async fn => {
      if (active >= n) await new Promise(r => wait.push(r));
      active++;
      try { return await fn(); } finally { active--; const nx = wait.shift(); if (nx) nx(); }
    };
  }
  const wdApiQ = wdQueue(150), sparqlQ = wdLimit(3);
  async function wdGet(url, headers, timeoutMs) {
    const h = Object.assign({ "User-Agent": UA }, headers);
    let last;
    for (let a = 0; a < 4; a++) {
      let r;
      try { r = await rawGet(url, h, timeoutMs); } catch (e) { last = e; await sleep(1500 * (a + 1)); continue; }
      if (r.status >= 200 && r.status < 300) return r.body;
      last = new Error("HTTP " + r.status + (r.body ? " " + String(r.body).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 120) : ""));
      if (r.status === 429 || r.status >= 500 || r.status === 0) { await sleep(a === 0 ? 2500 : 6000 * a); continue; }
      break;
    }
    throw last || new Error("request failed");
  }
  async function wdApi(params) {
    const q = Object.entries(Object.assign({ format: "json" }, params)).map(([a, b]) => a + "=" + encodeURIComponent(b)).join("&");
    return wdApiQ(async () => {
      const d = JSON.parse(await wdGet(`${WD_API}?${q}`, WD_UA, 20000));
      if (d && d.error) throw new Error("wikidata api: " + (d.error.code || "") + " " + (d.error.info || "").slice(0, 100));
      return d;
    });
  }
  function sparql(query) {   // 동시에 최대 3개 (Wikidata 사용 정책 범위 안)
    return sparqlQ(async () => {
      const txt = await wdGet(`${WD_SPARQL}?format=json&query=${encodeURIComponent(query)}`, Object.assign({}, WD_UA, { "Accept": "application/sparql-results+json" }), 45000);
      const j = JSON.parse(txt);
      if (!j || !j.results) throw new Error("sparql: 결과 형식 이상");
      return j.results.bindings || [];
    });
  }
  const bv = (b, k) => (b[k] || {}).value;
  const qidOf = uri => String(uri || "").split("/").pop();
  const wdTime = c => { const t = ((((c || {}).mainsnak || c || {}).datavalue || {}).value || {}).time || (c && c.time) || ""; const m = t.match(/^\+?(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[1]}-${m[2] === "00" ? "01" : m[2]}-${m[3] === "00" ? "01" : m[3]}` : ""; };
  const qualTime = (st, p) => wdTime(((st.qualifiers || {})[p] || [])[0] && { mainsnak: ((st.qualifiers || {})[p] || [])[0] });
  const qualNum = (st, p) => { const q = ((st.qualifiers || {})[p] || [])[0]; const a = q && q.datavalue && q.datavalue.value && q.datavalue.value.amount; return a != null ? +a : null; };
  const claimIds = (ent, p) => (((ent || {}).claims || {})[p] || []).filter(s => s.rank !== "deprecated").map(s => (((s.mainsnak || {}).datavalue || {}).value || {}).id).filter(Boolean);
  const labelOf = (ent, langs = ["en", "ko"]) => { for (const l of langs) { const v = (((ent || {}).labels || {})[l] || {}).value; if (v) return v; } return ""; };
  async function wdEntities(ids, props = "labels|claims") {
    const out = {};
    for (let i = 0; i < ids.length; i += 50) {
      const d = await wdApi({ action: "wbgetentities", ids: ids.slice(i, i + 50).join("|"), props, languages: "en|ko" });
      Object.assign(out, d.entities || {});
    }
    return out;
  }
  const YOUTH_RE = /under[- ]?\d\d|\bu-?\d\d\b|youth|academy|reserves?\b|\bii\b|\bb team\b|women|olympic/i;
  const NATIONAL_RE = /national (association )?football team|national team/i;

  // ESPN 팀 -> Wikidata 항목
  async function wdTeamQ(teamId, name, cachedOnly) {
    const sq = ((D.WD && D.WD.teams) || {})[String(teamId)];
    if (sq && sq.q) return sq.q;
    if (!name) return null;
    const hit = await wdCached(`team2_${teamId}`, 30 * 24 * 3600, async () => {
      const pick = d => (d.search || []).find(x => /football club|soccer club|football team|association football|soccer team/i.test(x.description || "") && !YOUTH_RE.test((x.label || "") + " " + (x.description || "")) && !NATIONAL_RE.test(x.description || ""));
      for (const term of [name, name + " FC", name.replace(/\b(FC|CF|AFC|SC)\b/g, "").trim()]) {
        if (!term) continue;
        const c = pick(await wdApi({ action: "wbsearchentities", search: term, language: "en", type: "item", limit: 10 }));
        if (c) return c.id;
      }
      // 이름 검색으로 안 나오면(예: "PSV Eindhoven", "Lazio") '축구 클럽'(P31=Q476028) 항목 안에서 전문 검색
      const cs = await wdApi({ action: "query", list: "search", srsearch: `${name} haswbstatement:P31=Q476028`, srlimit: 3, srnamespace: 0 });
      const hit = (((cs.query || {}).search) || [])[0];
      if (hit && /^Q\d+$/.test(hit.title)) return hit.title;
      return "-";   // 못 찾음 (검색 자체는 성공) -> 다시 묻지 않도록 저장
    }, cachedOnly);
    return hit === "-" ? null : hit;
  }
  // 감독: 끝 날짜가 없는 가장 최근 head coach(P286)
  async function wdCoach(teamQ, cachedOnly) {
    if (!teamQ) return null;
    return wdCached(`coach_${teamQ}`, WD_TTL, async () => {
      const ents = await wdEntities([teamQ], "claims");
      const sts = ((((ents[teamQ] || {}).claims) || {}).P286 || []).filter(s => s.rank !== "deprecated" && !((s.qualifiers || {}).P582));
      if (!sts.length) return null;
      sts.sort((a, b) => (s => (s.rank === "preferred" ? "9" : "0") + qualTime(s, "P580"))(b).localeCompare((s => (s.rank === "preferred" ? "9" : "0") + qualTime(s, "P580"))(a)));
      const cq = (((sts[0].mainsnak || {}).datavalue || {}).value || {}).id;
      if (!cq) return null;
      const ce = (await wdEntities([cq]))[cq] || {};
      const dob = wdTime(((ce.claims || {}).P569 || [])[0]);
      const natQ = claimIds(ce, "P27")[0];
      let nation = "";
      if (natQ) nation = labelOf((await wdEntities([natQ], "labels"))[natQ], ["ko", "en"]);
      let age = null;
      if (dob) { const b = new Date(dob + "T00:00:00Z"), n = new Date(); age = n.getUTCFullYear() - b.getUTCFullYear() - ((n.getUTCMonth() * 100 + n.getUTCDate()) < (b.getUTCMonth() * 100 + b.getUTCDate()) ? 1 : 0); }
      return { id: null, fmId: null, name: labelOf(ce), age, nation, ccode: "", img: commonsImg(ce) };
    }, cachedOnly);
  }
  // 시즌 라벨 "2019–20 Premier League" -> "2019/2020"
  function seasonFromLabel(l) {
    const m = String(l || "").match(/(\d{4})\s*[–\-\/]\s*(\d{2,4})/);
    if (m) { const a = +m[1], b = m[2].length === 2 ? +(String(a).slice(0, 2) + m[2]) : +m[2]; return `${a}/${b}`; }
    const y = String(l || "").match(/\b(18|19|20)\d{2}\b/); return y ? y[0] : "";
  }
  async function wdTrophies(teamQ, cachedOnly) {
    if (!teamQ) return [];
    return wdCached(`trophies_${teamQ}`, WD_TTL, async () => {
      const rows = await sparql(`SELECT ?comp ?compLabel ?seasonLabel WHERE { ?season wdt:P1346 wd:${teamQ}; wdt:P3450 ?comp. SERVICE wikibase:label { bd:serviceParam wikibase:language "ko,en". } }`);
      const g = {};
      for (const b of rows) {
        const name = bv(b, "compLabel") || "", s = seasonFromLabel(bv(b, "seasonLabel"));
        if (!s || /^Q\d+$/.test(name) || YOUTH_RE.test(name)) continue;
        const x = g[name] || (g[name] = { name, leagueId: "", won: 0, runnerup: 0, seasonsWon: [], seasonsRunnerup: [] });
        if (!x.seasonsWon.includes(s)) x.seasonsWon.push(s);
      }
      const out = Object.values(g);
      for (const x of out) { x.seasonsWon.sort((a, b) => b.localeCompare(a)); x.won = x.seasonsWon.length; }
      return out.sort((a, b) => b.won - a.won);
    }, cachedOnly);
  }
  // ------------------------------------------------------------------
  // v2.0.7: 이적 / 선수 경력은 ESPN, 우승 기록은 미리 모아 둔 Wikidata 자료(FS_DATA.WD), 감독은 Wikipedia -> Wikidata
  // ------------------------------------------------------------------
  const SNAP = (D.WD && D.WD.teams) || {};
  // 저장값 + 신선도: {v, fresh} (없으면 v === undefined)
  function cacheInfo(key, ttl) {
    const k = "wd_" + key.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 90);
    const hit = wdMem[k] || Store.get(k, null);
    return hit ? { v: hit.v, fresh: now() - hit.t < ttl } : { v: undefined, fresh: false };
  }
  function cacheSet(key, v) {
    const k = "wd_" + key.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 90);
    const rec = { t: now(), v }; wdMem[k] = rec; Store.set(k, rec);
  }
  async function limitAll(items, n, fn) {   // 동시에 n개까지, 실패는 undefined
    const out = new Array(items.length); let i = 0;
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) { const k = i++; try { out[k] = await fn(items[k], k); } catch (e) { out[k] = undefined; } }
    }));
    return out;
  }
  const COUNTRIES = new Set(("Afghanistan,Albania,Algeria,Andorra,Angola,Antigua and Barbuda,Argentina,Armenia,Aruba,Australia,Austria,Azerbaijan,Bahamas,Bahrain,Bangladesh,Barbados,Belarus,Belgium,Belize,Benin,Bermuda,Bhutan,Bolivia,Bosnia-Herzegovina,Bosnia and Herzegovina,Botswana,Brazil,Brunei,Bulgaria,Burkina Faso,Burundi,Cambodia,Cameroon,Canada,Cape Verde,Cape Verde Islands,Cabo Verde,Cayman Islands,Central African Republic,Chad,Chile,China,China PR,Chinese Taipei,Colombia,Comoros,Congo,Congo DR,DR Congo,Costa Rica,Croatia,Cuba,Curacao,Curaçao,Cyprus,Czechia,Czech Republic,Denmark,Djibouti,Dominica,Dominican Republic,Ecuador,Egypt,El Salvador,England,Equatorial Guinea,Eritrea,Estonia,Eswatini,Ethiopia,Faroe Islands,Fiji,Finland,France,Gabon,Gambia,The Gambia,Georgia,Germany,Ghana,Gibraltar,Greece,Grenada,Guadeloupe,Guatemala,Guinea,Guinea-Bissau,Guyana,Haiti,Honduras,Hong Kong,Hungary,Iceland,India,Indonesia,Iran,Iraq,Ireland,Republic of Ireland,Israel,Italy,Ivory Coast,Côte d'Ivoire,Cote d'Ivoire,Jamaica,Japan,Jordan,Kazakhstan,Kenya,Kosovo,Kuwait,Kyrgyzstan,Laos,Latvia,Lebanon,Lesotho,Liberia,Libya,Liechtenstein,Lithuania,Luxembourg,Macau,Madagascar,Malawi,Malaysia,Maldives,Mali,Malta,Martinique,Mauritania,Mauritius,Mexico,Moldova,Monaco,Mongolia,Montenegro,Montserrat,Morocco,Mozambique,Myanmar,Namibia,Nepal,Netherlands,New Caledonia,New Zealand,Nicaragua,Niger,Nigeria,North Korea,Korea DPR,North Macedonia,Northern Ireland,Norway,Oman,Pakistan,Palestine,Panama,Papua New Guinea,Paraguay,Peru,Philippines,Poland,Portugal,Puerto Rico,Qatar,Romania,Russia,Rwanda,Saint Kitts and Nevis,Saint Lucia,Saint Vincent and the Grenadines,Samoa,San Marino,Sao Tome and Principe,Saudi Arabia,Scotland,Senegal,Serbia,Seychelles,Sierra Leone,Singapore,Slovakia,Slovenia,Solomon Islands,Somalia,South Africa,South Korea,Korea Republic,South Sudan,Spain,Sri Lanka,Sudan,Suriname,Sweden,Switzerland,Syria,Tahiti,Tajikistan,Tanzania,Thailand,Togo,Tonga,Trinidad and Tobago,Tunisia,Turkey,Türkiye,Turkmenistan,Uganda,Ukraine,United Arab Emirates,UAE,United States,USA,Uruguay,Uzbekistan,Vanuatu,Venezuela,Vietnam,Wales,Yemen,Zambia,Zimbabwe").split(","));
  const AGE_RE = /\s+(U-?\d{2}|Under[- ]\d{2}|Olympic)$/i;
  const CLUB_YOUTH_RE = /\bU-?\d{2}\b|^Jong |\bII$|\sB$|\bReserves?\b|\bAcademy\b|\bYouth\b|\bCastilla\b|\bAtl[eè]tic\b|\bJuvenil\b|\bPrimavera\b/i;
  function teamKind(name, citizenship) {   // "nat" | "natYouth" | "youth" | "club"
    const base = String(name || "").replace(AGE_RE, "").trim();
    if (COUNTRIES.has(base) || (citizenship && base === citizenship)) return AGE_RE.test(name) ? "natYouth" : "nat";
    return CLUB_YOUTH_RE.test(name) ? "youth" : "club";
  }
  // "2017-2026, 2026-CURRENT" -> {start:"2017", end:"2026"|"", current}
  function bioSpan(seasons) {
    const rs = String(seasons || "").split(",").map(x => x.trim().match(/^(\d{4})\s*-\s*(\d{4}|CURRENT)$/i)).filter(Boolean);
    if (!rs.length) return { start: "", end: "", current: false };
    const current = rs.some(m => /current/i.test(m[2]));
    return { start: String(Math.min(...rs.map(m => +m[1]))), end: current ? "" : String(Math.max(...rs.map(m => +m[2]))), current };
  }
  async function espnBio(aid) {
    const d = await esJson(`${ESPN_WEB}athletes/${aid}/bio`, 12 * 3600);
    return (d && d.teamHistory) || [];
  }
  // ESPN 선수 경력: 소속 팀(/bio) + 팀별 시즌 기록(/stats?team=, 그 팀의 리그 기준)
  async function espnCareer(aid, citizenship) {
    const hist = await espnBio(aid);
    const items = hist.map(t => Object.assign({ kind: teamKind(t.displayName, citizenship) }, bioSpan(t.seasons),
      { id: String(t.id || ""), name: t.displayName || "", logo: t.logo || ES_TEAM_IMG(t.id) })).filter(t => t.kind !== "youth" && t.name && !/all[- ]?stars?\b/i.test(t.name));
    const statTeams = items.filter(t => t.kind !== "natYouth").slice(0, 10);
    const stats = await limitAll(statTeams, 5, t => esJson(`${ESPN_WEB}athletes/${aid}/stats?team=${t.id}`, 12 * 3600));
    const seasonsBy = {};
    statTeams.forEach((t, i) => {
      const s = stats[i]; if (!s) return;
      const cat = (s.categories || [])[0] || {}, names = cat.names || [], labels = cat.labels || [];
      const ix = (n, l) => { const a = names.indexOf(n); return a >= 0 ? a : labels.indexOf(l); };
      const iS = ix("starts", "STRT"), iG = ix("totalGoals", "G"), iA = ix("goalAssists", "A");
      const num = (r, k) => k >= 0 && r.stats && r.stats[k] !== "" && r.stats[k] != null && !isNaN(+r.stats[k]) ? +r.stats[k] : null;
      for (const r of cat.statistics || []) {
        if (String(r.teamId) !== t.id) continue;
        const se = r.season || {}, lbl = se.displayName || (se.type || {}).name || "";
        const m = lbl.match(/^(\d{4})(?:-(\d{2}))?/);
        const yr = m ? +m[1] : (se.year || 0);
        const lgx = leagueOfSlug(r.leagueSlug), lo = (s.leagues || {})[r.leagueSlug] || {};
        const lgn = lgx ? lgx.name : (lo.shortName || lo.name || lbl.replace(/^\d{4}(-\d{2})?\s*/, ""));
        (seasonsBy[t.id] || (seasonsBy[t.id] = [])).push({ yr, team: t.name, teamId: t.id, logo: t.logo, leagueId: lgx ? lgx.id : "", leagueName: lgn,
          season: (m && m[2] ? `${m[1]}/${m[2]}` : String(yr)) + (lgn ? " · " + lgn : "") + (/playoff/i.test(lbl) && !/playoff/i.test(lgn) ? " 플레이오프" : ""),
          apps: num(r, iS), goals: num(r, iG), assists: num(r, iA), rating: null, tournaments: [] });
      }
    });
    const sum = (arr, k) => arr.some(x => x[k] != null) ? arr.reduce((a, x) => a + (x[k] || 0), 0) : null;
    const group = (kind, key, title) => {
      const ts = items.filter(t => t.kind === kind);
      const seasons = ts.flatMap(t => seasonsBy[t.id] || []).sort((a, b) => b.yr - a.yr);
      return { key, title, appsLabel: "선발", seasons,
        teams: ts.map(t => { const ss = seasonsBy[t.id] || [];
          // 국가대표는 ESPN이 한 대회 기록만 줘서 합계가 틀림 -> 합계는 클럽만
          const tot = kind === "club";
          return { teamId: t.id, name: t.name, logo: t.logo, start: t.start, end: t.end, active: t.current, apps: tot ? sum(ss, "apps") : null, goals: tot ? sum(ss, "goals") : null, assists: null }; }) };
    };
    return [group("club", "senior", "1군 경력"), group("nat", "national team", "국가대표 팀"), group("natYouth", "national team youth", "연령별 국가대표 팀")].filter(g => g.teams.length);
  }
  // 이번 시즌 영입/방출: ESPN 이번 시즌 스쿼드와 지난 시즌 스쿼드 비교 + 각 선수 /bio 로 상대 팀
  //  - 날짜/이적료는 없음. 유스에서 올라온 선수, 유스로만 뛰다 떠난 선수는 뺌
  async function espnTransfers(teamId, slug) {
    const empty = { in: [], out: [], ext: [] };
    if (!slug) return empty;
    const cur = await esJson(`${ESPN}${slug}/teams/${teamId}/roster`, 6 * 3600);
    const yr = (cur.season || {}).year;
    if (!yr) return empty;
    const key = `tr2_${teamId}_${yr}`, ci = cacheInfo(key, 12 * 3600);
    if (ci.fresh && ci.v) return ci.v;
    // 지난 시즌 스쿼드: 같은 리그 -> 같은 나라 다른 리그(승격/강등 팀)
    const cc = slug.split(".")[0], cands = [slug, ...D.LEAGUES.map(l => l.espn).filter(e => e && e !== slug && e.split(".")[0] === cc)];
    let pa = [];
    for (const sl of [...new Set(cands)]) {
      try { const pr = await esJson(`${ESPN}${sl}/teams/${teamId}/roster?season=${yr - 1}`, 24 * 3600); pa = pr.athletes || []; } catch (e) { pa = []; }
      if (pa.length) break;
    }
    const ca = cur.athletes || [];
    if (!pa.length || !ca.length) { const r = Object.assign({}, empty, { season: (cur.season || {}).displayName || String(yr) }); cacheSet(key, r); return r; }
    const curIds = new Set(ca.map(a => String(a.id))), prevIds = new Set(pa.map(a => String(a.id)));
    const ins = ca.filter(a => !prevIds.has(String(a.id))), outs = pa.filter(a => !curIds.has(String(a.id)));
    const me = { id: String(teamId), name: ((cur.team || {}).displayName) || "", logo: ES_TEAM_IMG(teamId) };
    const myBase = me.name.toLowerCase();
    const isMine = t => String(t.id) === String(teamId) || (myBase && String(t.displayName || "").toLowerCase().startsWith(myBase));
    const clubOf = t => ({ id: String(t.id || ""), name: t.displayName || "", logo: t.logo || ES_TEAM_IMG(t.id) });
    const POSK = { G: "GK", D: "DF", M: "MF", F: "FW" };
    const one = async (a, dir) => {
      const hist = (await espnBio(a.id)).map(t => Object.assign({ kind: teamKind(t.displayName, a.citizenship), span: bioSpan(t.seasons) }, t));
      const others = hist.filter(t => !isMine(t) && t.kind === "club");
      if (!others.length) return null;   // 유스 승격 / 유스 출신 방출
      const base = { fmId: String(a.id), name: a.displayName || "", pos: POSK[((a.position || {}).abbreviation || "")[0]] || "", img: ES_PLAYER_IMG(a.id),
                     dateUtc: null, fee: null, feeText: "", loan: false, until: null };
      // 사진: ESPN 얼굴 사진이 없는 선수가 많음 -> 스쿼드/라인업처럼 EA 사진을 먼저 씀
      const eaTeam = dir === "in" ? teamId : ((others.find(t => t.span.current) || {}).id || "");
      try {
        const dob = parseDateAny((a.dateOfBirth || "").slice(0, 10));
        let ea = null;
        // 떠난 선수: EA 자료에는 아직 우리 팀 소속인 경우가 많음 -> 우리 팀 EA 스쿼드에서 먼저 찾음
        const myEa = dir === "out" && !(EA.links[`e${a.id}`] || {}).ea ? EA.teamMap[`es${teamId}`] : null;
        if (myEa) { const m = assign([{ id: `e${a.id}`, display: a.displayName || "", full: a.fullName || a.displayName || "", first: a.firstName || "", last: a.lastName || "", dob }], (await EA.squad(myEa, true)) || []);
          if (m[`e${a.id}`]) ea = m[`e${a.id}`][0]; }
        if (!ea) ea = await playerEa(a.id, a.displayName || "", a.firstName || "", a.lastName || "", dob, eaTeam);
        if (ea) base.ea = { id: String(ea.id), img: ea.img || "" };
      } catch (e) { log("transfer ea fail", a.id, e); }
      if (dir === "in") {
        const parent = others.find(t => t.span.current);            // 다른 팀도 '현재' -> 그 팀에서 임대 온 것
        const last = parent || others.slice().sort((x, y) => (+y.span.end || 0) - (+x.span.end || 0))[0];
        return Object.assign(base, { from: last ? clubOf(last) : { id: "", name: "", logo: "" }, to: me, loan: !!parent, feeText: parent ? "임대" : "" });
      }
      const stillHere = hist.some(t => isMine(t) && t.span.current);
      const nowAt = others.find(t => t.span.current);
      if (stillHere && !nowAt) return null;                          // 스쿼드 목록 차이일 뿐 (아직 소속)
      return Object.assign(base, { from: me, to: nowAt ? clubOf(nowAt) : { id: "", name: "소속 팀 정보 없음", logo: "" },
                                   loan: !!(stillHere && nowAt), feeText: stillHere && nowAt ? "임대" : "" });
    };
    const order = x => ("GDMF".indexOf((x.pos || "M")[0]) + 1) || 9;
    const [rin, rout] = await Promise.all([limitAll(ins.slice(0, 30), 6, a => one(a, "in")), limitAll(outs.slice(0, 30), 6, a => one(a, "out"))]);
    const res = { in: rin.filter(Boolean).sort((x, y) => order(x) - order(y)), out: rout.filter(Boolean).sort((x, y) => order(x) - order(y)), ext: [],
                  season: (cur.season || {}).displayName || String(yr) };
    // EA에도 ESPN에도 사진이 없는 선수(EA 게임에 없는 선수 등): 위키백과 문서 사진 (축구 선수 문서일 때만)
    await wikiPhotos([...res.in, ...res.out].filter(x => !x.ea && x.name));
    cacheSet(key, res);
    return res;
  }
  // 위키백과 문서 사진 (축구 선수 문서일 때만): EA에도 ESPN에도 사진이 없는 선수용. x.wpImg 에 넣음
  const WP_PH = {};
  async function wikiPhotos(list) {
    const M = WP_PH.m || (WP_PH.m = Store.get("wp_photos", {})), todo = [];
    for (const x of list) { const c = M[x.name]; if (c && now() - c.t < 30 * 24 * 3600) { if (c.u) x.wpImg = c.u; } else todo.push(x); }
    if (!todo.length) return;
    try {
      const d = JSON.parse(await wdGet(`${WP_API}?action=query&format=json&formatversion=2&redirects=1&prop=pageimages|description&piprop=thumbnail&pithumbsize=200&titles=${encodeURIComponent(todo.slice(0, 40).map(x => x.name).join("|"))}`, WD_UA, 15000));
      const q = d.query || {}, alias = {};
      for (const r of [...(q.normalized || []), ...(q.redirects || [])]) alias[r.from] = r.to;
      const pages = {}; for (const pg of q.pages || []) pages[pg.title] = pg;
      for (const x of todo.slice(0, 40)) { let t = x.name; for (let i = 0; i < 3 && alias[t]; i++) t = alias[t];
        const pg = pages[t], u = pg && pg.thumbnail && /football|soccer/i.test(pg.description || "") ? pg.thumbnail.source : "";
        if (u) x.wpImg = u; M[x.name] = { u, t: now() }; }
      // 위키백과 제목이 안 맞는 선수(악센트 없는 이름 등): Wikidata 검색(악센트 무시) -> 축구 선수 항목의 사진(P18)
      const miss = todo.slice(0, 40).filter(x => !x.wpImg).slice(0, 25);
      await Promise.all(miss.map(async x => {
        try {
          const sr = await wdApi({ action: "wbsearchentities", search: x.name, language: "en", type: "item", limit: 5 });
          const ids = (sr.search || []).filter(r => /football|soccer/i.test(r.description || "") && !/club|team|season|manager|coach|referee/i.test(r.description || "")).map(r => r.id).slice(0, 3);
          if (!ids.length) return;
          const ents = await wdEntities(ids, "claims");
          for (const id of ids) { const u = commonsImg(ents[id], 200); if (u) { x.wpImg = u; M[x.name] = { u, t: now() }; return; } }
        } catch (e) { log("wd photo search fail", x.name, e); }
      }));
      Store.set("wp_photos", M);
    } catch (e) { log("wiki photo fail", e); }
  }
  // 우승 기록: 미리 모아 둔 자료(FS_DATA.WD)
  function snapTrophies(teamId) { const s = SNAP[String(teamId)]; return s && s.trophies ? s.trophies : null; }
  // 감독: Wikipedia 팀 문서 정보 상자(가장 빨리 바뀜) -> 안 되면 Wikidata
  const WP_API = "https://en.wikipedia.org/w/api.php";
  async function wpCoachName(title) {
    const d = JSON.parse(await wdGet(`${WP_API}?action=parse&format=json&formatversion=2&redirects=1&prop=wikitext&section=0&page=${encodeURIComponent(title)}`, WD_UA, 15000));
    const wt = ((d.parse || {}).wikitext) || "";
    const P = {};
    for (const m of wt.matchAll(/^\s*\|\s*([A-Za-z_ ]+?)\s*=\s*(.*)$/gm)) { const k = m[1].toLowerCase().replace(/[ _]/g, ""); if (!(k in P)) P[k] = m[2]; }
    // MLS 등은 manager 칸이 단장(GM)일 때가 있음: mgrtitle 이 general manager 면 감독 칸이 아님
    const mt = P.mgrtitle || P.managertitle || "";
    const mgrOk = !mt || (/coach|manager/i.test(mt) && !/general|sporting|director|president|owner/i.test(mt));
    const raw = P.headcoach || (mgrOk ? P.manager : "") || P.coach || "";
    if (!raw.trim()) return null;
    const v = raw.replace(/<!--.*?-->/g, "").replace(/<ref[^>]*\/>|<ref[^>]*>.*?<\/ref>/g, "");
    const interim = /interim|caretaker/i.test(v);
    const lk = v.match(/\[\[([^\]|#]+)(?:\|([^\]]+))?\]\]/);
    const plain = v.replace(/\{\{[^}]*\}\}/g, "").replace(/'{2,}/g, "").replace(/\([^)]*\)/g, "").replace(/[|].*$/, "").trim();
    const name = lk ? (lk[2] || lk[1]).trim() : plain;
    if (!name || name.length > 60) return null;
    return { name, title: lk ? lk[1].trim() : "", interim };
  }
  async function wdPersonByWiki(title) {
    const d = await wdApi({ action: "wbgetentities", sites: "enwiki", titles: title, props: "claims|labels", languages: "en|ko", redirects: "yes" });
    return Object.values(d.entities || {}).find(x => x && x.id && !("missing" in x)) || null;
  }
  async function wdWikiTitle(teamQ) {
    const d = await wdApi({ action: "wbgetentities", ids: teamQ, props: "sitelinks", sitefilter: "enwiki" });
    return ((((d.entities || {})[teamQ] || {}).sitelinks || {}).enwiki || {}).title || "";
  }
  function ageFromDob(dob) {
    if (!dob) return null;
    const b = new Date(dob + "T00:00:00Z"), n = new Date();
    return n.getUTCFullYear() - b.getUTCFullYear() - ((n.getUTCMonth() * 100 + n.getUTCDate()) < (b.getUTCMonth() * 100 + b.getUTCDate()) ? 1 : 0);
  }
  const COACH_TTL = 12 * 3600;
  // 감독 사진: Wikidata P18(Wikimedia Commons) -> 썸네일 주소 (img 태그로 바로 표시)
  function commonsImg(ent, width = 160) {
    const f = ((((((ent || {}).claims || {}).P18 || [])[0] || {}).mainsnak || {}).datavalue || {}).value;
    return f ? `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(String(f).replace(/ /g, "_"))}?width=${width}` : "";
  }
  // ---- 공개 데이터 저장소(omthmi/futscout-data): GitHub Actions가 모아 둔 감독 정보·선수 사진 ----
  // 앱을 다시 깔지 않아도 새 자료를 받음. 저장해 둔 것을 먼저 쓰고, 6시간마다 새로 확인
  const DATA_BASE = "https://raw.githubusercontent.com/omthmi/futscout-data/main/";
  const REMOTE = { v: null, p: null };
  async function remoteData(wait) {
    if (!REMOTE.v) { const sv = Store.get("remote_data", null); if (sv) REMOTE.v = sv; }
    const stale = !REMOTE.v || now() - (REMOTE.v.t || 0) > 6 * 3600;
    if (stale && !REMOTE.p) REMOTE.p = (async () => {
      try {
        const [c, ph] = await Promise.all(["coaches.json", "player_photos.json"].map(async f => JSON.parse(await httpGet(DATA_BASE + f + "?t=" + Math.floor(now() / 3600), {}, 15000))));
        REMOTE.v = { t: now(), coaches: (c && c.coaches) || {}, teams: (c && c.teams) || {}, photos: (ph && ph.files) || {} };
        Store.set("remote_data", REMOTE.v);
      } catch (e) { log("remote data fail", e); if (!REMOTE.v) REMOTE.v = { t: now() - 6 * 3600 + 600, coaches: {}, photos: {} }; }   // 실패하면 10분 뒤 다시
      finally { REMOTE.p = null; }
    })();
    if (wait && REMOTE.p && !REMOTE.v) await Promise.race([REMOTE.p, new Promise(r => setTimeout(r, wait))]);
    return REMOTE.v || { coaches: {}, photos: {} };
  }
  // 선수 이적 기록 (futscout-data/transfers.json: API-Football 팀별 이적 + 위키백과 이적료, 이적시장이 끝날 때마다 새로 모음)
  //  p[ESPN 선수] = [[날짜, 종류, 이적료(유로)|null, 보낸 팀(AF), 받은 팀(AF)], ...] 최근 것부터
  //  종류: fee 이적료 공개 / tr 비공개 / free 자유 이적 / loan 임대 / ret 임대 복귀 / rel 계약 해지 / na 모름
  const TRD = { v: null, p: null };
  async function transfersData(wait) {
    if (!TRD.v) { const sv = Store.get("remote_tr", null); if (sv) TRD.v = sv; }
    // 예전 버전(v3.0.13)이 저장한 것엔 가치(val)가 없음 -> 가치가 비었으면 10분마다 다시 받음
    const noVal = TRD.v && !Object.keys(TRD.v.val || {}).length && now() - (TRD.v.valTry || 0) > 600;
    const stale = !TRD.v || now() - (TRD.v.t || 0) > 12 * 3600 || noVal;
    if (stale && !TRD.p) TRD.p = (async () => {
      try {
        const tq = "?t=" + Math.floor(now() / 3600);
        const [j, vj] = await Promise.all([JSON.parse(await httpGet(DATA_BASE + "transfers.json" + tq, {}, 20000)),
          httpGet(DATA_BASE + "values.json" + tq, {}, 20000).then(JSON.parse).catch(e => { log("values fail", e); return null; })]);
        // values.json: FutScout 추정 가치 (EA 능력치·나이·포지션·리그로 계산, 매달 EA 표와 함께)
        TRD.v = { t: now(), valTry: now(), clubs: j.clubs || {}, p: j.p || {}, generated: j.generated || "", val: (vj && vj.v) || (TRD.v && TRD.v.val) || {}, valEa: (vj && vj.e) || (TRD.v && TRD.v.valEa) || {}, valModel: (vj && vj.model) || null };
        Store.set("remote_tr", TRD.v);
      } catch (e) { log("transfers data fail", e); if (!TRD.v) TRD.v = { t: now() - 12 * 3600 + 600, clubs: {}, p: {} }; TRD.v.valTry = now(); }
      finally { TRD.p = null; }
    })();
    if (wait && TRD.p && (!TRD.v || !Object.keys(TRD.v.val || {}).length)) await Promise.race([TRD.p, new Promise(r => setTimeout(r, wait))]);
    return TRD.v || { clubs: {}, p: {} };
  }
  // FutScout 잠재력 (futscout-data pot.json): {EA 번호: [10,25,50,75,90% 선 5년 안 예상 최고 능력치]} — 하루 한 번 새로 받음
  const POT = { v: null, p: null };
  async function potData(wait) {
    if (!POT.v) { const sv = Store.get("pot_v1", null); if (sv) POT.v = sv; }
    if ((!POT.v || now() - (POT.v.t || 0) > 24 * 3600) && !POT.p) POT.p = (async () => {
      try { const j = JSON.parse(await httpGet(DATA_BASE + "pot.json?t=" + Math.floor(now() / 3600), {}, 20000));
        if (j && j.p && Object.keys(j.p).length) { POT.v = { t: now(), generated: j.generated || "", p: j.p }; Store.set("pot_v1", POT.v); } }
      catch (e) { log("pot fail", e); }
      finally { POT.p = null; }
    })();
    if (wait && POT.p && !POT.v) await Promise.race([POT.p, new Promise(r => setTimeout(r, wait))]);
    return POT.v || { p: {} };
  }
  const TR_LABEL = { fee: "", tr: "이적료 비공개", free: "자유 이적", loan: "임대", ret: "임대 복귀", rel: "계약 해지", na: "" };
  // AF 팀 -> 화면용 팀 (우리 앱에 있는 팀이면 ESPN 번호·로고로 -> 누르면 팀 페이지)
  function trClub(afId, T, R) {
    if (!afId) return { id: "", name: "", logo: "" };
    const k = String(afId);
    if (k[0] === "e") return { id: k.slice(1), name: (T.clubs || {})[k] || "", logo: ES_TEAM_IMG(k.slice(1)), af: "" };   // ESPN 이적 기록(팀 = ESPN 번호)
    if (!/^\d+$/.test(k)) return { id: "", name: (T.clubs || {})[k] || "", logo: "", af: "" };                     // Transfermarkt("t…")·위키("w:…")만 아는 팀
    const es = (R.teams || {})[afId];
    return { id: es ? String(es) : "", name: (T.clubs || {})[afId] || "", logo: es ? ES_TEAM_IMG(es) : `https://media.api-sports.io/football/teams/${afId}.png`, af: String(afId) };
  }
  async function playerTransfers(aid, wait) {
    const [T, R] = await Promise.all([transfersData(wait), remoteData(wait)]);
    const rows = (T.p || {})[String(aid)] || [];
    return rows.map(r => ({ date: r[0], kind: r[1], fee: r[2] || null, label: TR_LABEL[r[1]] || "", from: trClub(r[3], T, R), to: trClub(r[4], T, R) }));
  }
  // 팀 이적 탭(ESPN 스쿼드 비교)의 영입/방출에 날짜·이적료 붙이기
  async function enrichTeamTransfers(tr, teamId) {
    if (!tr || !(tr.in || []).length && !(tr.out || []).length) return tr;
    try {
      const [T, R] = await Promise.all([transfersData(3000), remoteData(3000)]);
      const myAf = Object.keys(R.teams || {}).filter(k => String(R.teams[k]) === String(teamId)).concat(["e" + teamId]);   // API-Football 팀 번호 + ESPN 팀 키
      if (!T.p) return tr;
      const fill = (x, dir) => {
        const rows = (T.p[String(x.fmId)] || []).filter(r => myAf.includes(String(dir === "in" ? r[4] : r[3])) && r[1] !== "ret");
        const r = rows[0];
        if (!r || r[0] < String(new Date().getFullYear() - 2)) return x;
        return Object.assign({}, x, { dateUtc: r[0] + "T12:00:00Z", fee: r[2] || null, feeText: TR_LABEL[r[1]] || x.feeText || "", feeKind: r[1], loan: r[1] === "loan" || x.loan });
      };
      return Object.assign({}, tr, { in: tr.in.map(x => fill(x, "in")), out: tr.out.map(x => fill(x, "out")), feeSrc: true });
    } catch (e) { log("enrich transfers fail", e); return tr; }
  }
  // 감독 페이지: 감독(위키+API-Football) + 팀 + 이번 시즌 이 감독의 성적(ESPN 경기 결과로 계산)
  async function coachPage(teamId) {
    const t = await teamDetail(teamId, true);
    const T = t.team || {};
    const coach = await coachPlus(await coachOf(teamId, T.name || ""), teamId);
    const R = await remoteData(3000);
    let since = "";
    if (coach && coach.af) {
      const myAf = Object.keys(R.teams || {}).find(k => String(R.teams[k]) === String(teamId));
      const cur = (coach.af.career || []).filter(k => !k.end && (!myAf || String(k.af) === myAf)).sort((x, y) => (y.start || "").localeCompare(x.start || ""))[0];
      since = (cur && cur.start) || "";
    }
    const rec = { W: 0, D: 0, L: 0, gf: 0, ga: 0, n: 0 }, recent = [];
    for (const f of (t.fixtures || [])) {
      if (f.status !== "FT" || (since && (f.dateUtc || "") < since)) continue;
      const home = f.home.id === String(teamId), my = +(home ? f.home.score : f.away.score), op = +(home ? f.away.score : f.home.score);
      if (!isFinite(my) || !isFinite(op)) continue;
      const r = my > op ? "W" : my < op ? "L" : "D";
      rec[r]++; rec.gf += my; rec.ga += op; rec.n++;
      recent.push({ id: f.id, leagueId: f.leagueId, tournament: f.tournament, dateUtc: f.dateUtc, res: r, score: `${my}-${op}`, opp: home ? f.away : f.home, home });
    }
    const teams = {}; for (const [af, es] of Object.entries(R.teams || {})) teams[af] = es;
    return { coach, team: { id: String(teamId), name: T.name, logo: T.logo, color: T.color, fontColor: T.fontColor, leagueName: T.leagueName },
             since, record: rec, recent: recent.slice(-10).reverse(), teams };
  }
  // 위키에서 찾은 감독 + API-Football 감독(사진·경력). 이름(성)이 같을 때만 합침 (감독이 바뀌었으면 API-Football 자료는 다음 수집 때까지 안 씀)
  const lastTok = n => { const t = norm(n || "").split(" ").filter(Boolean); return t[t.length - 1] || ""; };
  async function coachPlus(c, teamId) {
    const R = await remoteData(3000), a = R.coaches[String(teamId)];
    if (!a) return c ? Object.assign({}, c, { teamId: String(teamId) }) : c;
    const aName = a.first && a.last ? `${a.first} ${a.last}` : a.name;
    const same = c && (lastTok(c.name) === lastTok(a.last || a.name) || norm(c.name).includes(lastTok(a.last || a.name)) || norm(aName).includes(lastTok(c.name)));
    if (c && !same) return Object.assign({}, c, { teamId: String(teamId) });
    const extra = { teamId: String(teamId), afImg: a.photo ? DATA_BASE + a.photo : "", af: { name: aName, nationality: a.nationality, birth: a.birth, birthPlace: a.birthPlace,
                    birthCountry: a.birthCountry, age: a.age, height: a.height, career: a.career || [], src: a.src === "wikidata" ? "Wikidata" : "API-Football" } };
    if (c) return Object.assign({}, c, extra);
    return Object.assign({ name: aName, img: "", nation: a.nationality || "", age: a.age || null, src: a.src === "wikidata" ? "Wikidata" : "API-Football" }, extra);
  }
  async function coachOf(teamId, name) {
    const snap = SNAP[String(teamId)] || {};
    const tq = snap.q || await wdTeamQ(teamId, name, false);
    let title = snap.wiki || "";
    if (!title && tq) { try { title = await wdWikiTitle(tq); } catch (e) {} }
    let errWp = "";
    if (title) {
      try {
        const c = await wpCoachName(title);
        if (c) {
          let age = null, nation = "", img = "";
          try {
            const ce = c.title ? await wdPersonByWiki(c.title) : null;
            if (ce) {
              age = ageFromDob(wdTime(((ce.claims || {}).P569 || [])[0]));
              img = commonsImg(ce);
              const nq = claimIds(ce, "P27")[0];
              if (nq) nation = labelOf((await wdEntities([nq], "labels"))[nq], ["ko", "en"]);
            }
          } catch (e) {}
          const v = { id: null, fmId: null, name: c.name, age, nation, ccode: "", img, interim: c.interim, src: "Wikipedia" };
          cacheSet(`coach4_${teamId}`, v); return v;
        }
      } catch (e) { errWp = e.message; }
    }
    const w = tq ? await wdCoach(tq, false) : null;
    if (w) { const v = Object.assign({}, w, { src: "Wikidata" }); cacheSet(`coach4_${teamId}`, v); return v; }
    if (errWp) throw new Error("Wikipedia: " + errWp);
    cacheSet(`coach4_${teamId}`, null);
    return null;
  }

  // ------------------------------------------------------------------
  // v2.0.9: 리그 개인 순위 / 팀 시즌 지표 / 지난 시즌 경기 / 친정팀
  // ------------------------------------------------------------------
  const ESPN_CORE = "https://sports.core.api.espn.com/v2/sports/soccer/leagues/";
  const refId = r => { const m = String((r && r.$ref) || "").match(/\/(athletes|teams)\/(\d+)/); return m ? m[2] : ""; };
  // 리그 득점/도움 순위 (선수 이름은 site 통계, 소속 팀은 core 순위에서)
  async function leagueLeaders(slug) {
    if (!slug) return null;
    const st = await esJson(`${ESPN}${slug}/statistics`, 3 * 3600);
    const yr = (st.season || {}).year;
    const teamOf = {};
    try {
      const L = await esJson(`${ESPN_CORE}${slug}/seasons/${yr}/types/1/leaders`, 3 * 3600);
      for (const c of L.categories || []) for (const l of c.leaders || []) { const a = refId(l.athlete), t = refId(l.team); if (a && t && !teamOf[a]) teamOf[a] = t; }
    } catch (e) {}
    const list = name => ((st.stats || []).find(c => c.name === name) || {}).leaders || [];
    const conv = arr => arr.map(l => { const a = l.athlete || {}, id = String(a.id || ""), m = String(l.displayValue || "").match(/Matches:\s*(\d+)/);
      return { id, name: a.displayName || "", value: +l.value || 0, matches: m ? +m[1] : null, teamId: teamOf[id] || "", img: ES_PLAYER_IMG(id) }; }).filter(x => x.id);
    return { season: (st.season || {}).displayName || "", year: yr, goals: conv(list("goalsLeaders")), assists: conv(list("assistsLeaders")) };
  }
  function rankIn(list, id) {   // 같은 기록이면 같은 순위
    const me = list.find(x => x.id === String(id));
    if (!me || !me.value) return null;
    return { rank: 1 + list.filter(x => x.value > me.value).length, value: me.value, of: list.length };
  }
  // 순위 화면: 득점 / 도움 / 선방 (선방은 core 순위라 이름을 따로 받음, 상위 10명)
  async function leadersFor(leagueId) {
    const slug = SLUG_OF[leagueId]; if (!slug) return { goals: [], assists: [], saves: [] };
    const L = await leagueLeaders(slug);
    let saves = [];
    try {
      const C = await esJson(`${ESPN_CORE}${slug}/seasons/${L.year}/types/1/leaders`, 3 * 3600);
      const sv = ((C.categories || []).find(c => c.name === "saves") || {}).leaders || [];
      saves = (await limitAll(sv.slice(0, 10), 5, async l => {
        const id = refId(l.athlete), d = await esJson(`${ESPN_WEB}athletes/${id}`, 24 * 3600), a = d.athlete || {};
        return { id, name: a.displayName || "", value: +l.value || 0, teamId: refId(l.team), img: ES_PLAYER_IMG(id) };
      })).filter(Boolean);
    } catch (e) { log("saves leaders fail", slug, e); }
    const top = arr => arr.slice(0, 10).map(x => Object.assign({}, x, { logo: x.teamId ? ES_TEAM_IMG(x.teamId) : "" }));
    return { season: L.season, goals: top(L.goals), assists: top(L.assists), saves: top(saves) };
  }
  // 팀: 팀 내 득점/도움 (core 팀 순위 + 스쿼드 이름) + 시즌 지표 (홈/원정 성적, 점유율, 클린시트, xG 차이)
  async function teamSeasonExtra(teamId, slug, roster) {
    const out = { top: { goals: [], assists: [] }, season: null, year: null };
    if (!slug) return out;
    const cur = await esJson(`${ESPN}${slug}/teams/${teamId}/roster`, 6 * 3600);
    const yr = (cur.season || {}).year; out.year = yr || null;
    if (!yr) return out;
    const [tl, ts, tm] = await Promise.all([
      esJson(`${ESPN_CORE}${slug}/seasons/${yr}/types/1/teams/${teamId}/leaders`, 3 * 3600).catch(() => null),
      esJson(`${ESPN_CORE}${slug}/seasons/${yr}/types/1/teams/${teamId}/statistics`, 3 * 3600).catch(() => null),
      esJson(`${ESPN}${slug}/teams/${teamId}`, 3 * 3600).catch(() => null)]);
    if (tl) for (const [k, cat] of [["goals", "goals"], ["assists", "assists"]]) {
      const ls = ((tl.categories || []).find(c => c.name === cat) || {}).leaders || [];
      out.top[k] = ls.filter(l => +l.value > 0).slice(0, 3).map(l => { const id = refId(l.athlete), a = roster[id] || {};
        return { fmId: id, name: a.displayName || "", img: ES_PLAYER_IMG(id), value: +l.value }; }).filter(x => x.name);
    }
    const sv = (cat, n) => { const c = (((ts || {}).splits || {}).categories || []).find(x => x.name === cat); const s = c && (c.stats || []).find(x => x.name === n); return s ? +s.value : null; };
    const rec = {}; for (const st of ((((tm || {}).team || {}).record || {}).items || [])[0] ? tm.team.record.items[0].stats : []) rec[st.name] = st.value;
    const wdl = p => rec[p + "GamesPlayed"] ? `${rec[p + "Wins"] || 0}승 ${rec[p + "Ties"] || 0}무 ${rec[p + "Losses"] || 0}패` : "";
    const tt = (tm || {}).team || {};
    if (tt.color || tt.alternateColor) out.colors = { color: tt.color, alternateColor: tt.alternateColor };
    if (ts || tm) out.season = {
      summary: ((tm || {}).team || {}).standingSummary || "",
      rank: (+(String(((tm || {}).team || {}).standingSummary || "").match(/^(\d+)/) || [])[1]) || rec.rank || null,   // MLS record.rank 는 지구 순위라 요약 문구 우선
      played: rec.gamesPlayed || null, points: rec.points ?? null,
      gf: rec.pointsFor ?? null, ga: rec.pointsAgainst ?? null, home: wdl("home"), away: wdl("away"),
      possession: sv("offensive", "possessionPct") != null ? Math.round(sv("offensive", "possessionPct") * 10) / 10 : null,
      cleanSheets: sv("goalKeeping", "cleanSheet"), xgd: sv("general", "avgExpectedGoalDifferential") != null ? Math.round(sv("general", "avgExpectedGoalDifferential") * 100) / 100 : null,
      season: (cur.season || {}).displayName || "" };
    return out;
  }
  // 지난 시즌 경기 (팀 화면 '경기' 탭)
  async function teamFixturesSeason(teamId, yr) {
    const sc = await esJson(`${ESPN}all/teams/${teamId}/schedule?season=${yr}`, 24 * 3600);
    for (const e of sc.events || []) if (e.league && e.league.slug) EV_SLUG[String(e.id)] = e.league.slug;
    return { season: ((sc.requestedSeason || sc.season || {}).displayName) || String(yr),
             fixtures: (sc.events || []).map(teamFixture).sort((a, b) => (a.dateUtc || "").localeCompare(b.dateUtc || "")) };
  }
  // 친정팀: 상대 팀에서 뛴 적 있는 선수 (ESPN /bio)
  async function formerClubs(homeId, awayId, hp, ap) {
    const jobs = [...hp.map(id => [id, awayId]), ...ap.map(id => [id, homeId])].filter(([id]) => /^\d+$/.test(id)).slice(0, 50);
    const out = {};
    await limitAll(jobs, 6, async ([aid, opp]) => {
      const t = (await espnBio(aid)).find(x => String(x.id) === String(opp));
      if (!t) return;
      const sp = bioSpan(t.seasons);
      if (sp.current) return;   // 지금 그 팀 소속(임대 등)은 친정팀이 아님
      out["e" + aid] = { teamId: String(opp), name: t.displayName || "", span: sp.start ? `${sp.start}–${sp.end || ""}` : "" };
    });
    return out;
  }

  // ---- 팀 상세 ----
  const SQUAD_GROUP_KO = { G: "골키퍼", D: "수비수", M: "미드필더", F: "공격수" };
  function teamFixture(e) {
    const c = (e.competitions || [])[0] || {}, cs = c.competitors || [];
    const h = cs.find(x => x.homeAway === "home") || cs[0] || {}, a = cs.find(x => x.homeAway === "away") || cs[1] || {};
    const [code, txt] = statusOf(c.status);
    const lg = leagueOfSlug((e.league || {}).slug);
    const sc = x => code === "PRE" ? null : (x.score && typeof x.score === "object" ? x.score.displayValue : x.score);
    const side = x => ({ id: String((x.team || {}).id || x.id || ""), name: (x.team || {}).displayName || "", logo: ((((x.team || {}).logos) || [])[0] || {}).href || ES_TEAM_IMG((x.team || {}).id), score: sc(x) });
    return { id: String(e.id), leagueId: lg ? lg.id : "", tournament: lg ? lg.name : ((e.league || {}).shortName || (e.league || {}).name || ""),
      dateUtc: esIso(e.date), status: code, liveTime: txt, result: null, tbd: !c.timeValid && c.timeValid !== undefined ? false : false,
      home: side(h), away: side(a) };
  }
  async function teamFixturesUpcoming(teamId) {
    try {
      const sc = await esJson(`${ESPN}all/teams/${teamId}/schedule?fixture=true`, 1800);
      for (const e of sc.events || []) if (e.league && e.league.slug) EV_SLUG[String(e.id)] = e.league.slug;
      return sc.events || [];
    } catch (e) { log("fixtures fail", teamId, e); return []; }
  }
  // 팀 보충 정보(감독 / 우승 기록 / 이적): 셋이 서로 독립 (하나 실패해도 나머지는 보여줌)
  async function teamWiki(teamId, name, slug) {
    const out = { coach: null, trophies: [], transfers: { in: [], out: [], ext: [] }, errors: [] };
    if (!name || !slug) {
      const sc = await teamSchedule(teamId); name = name || (sc.team || {}).displayName || "";
      if (!slug) slug = domesticSlug(sc.events || []);
    }
    const jobs = [
      ["coach", "감독", async () => coachPlus(await coachOf(teamId, name), teamId)],
      ["transfers", "이적", async () => enrichTeamTransfers(await espnTransfers(teamId, slug), teamId)],
      ["trophies", "트로피", async () => { const s = snapTrophies(teamId); if (s) return s; const tq = await wdTeamQ(teamId, name, false); return tq ? wdTrophies(tq, false) : []; }],
    ];
    await Promise.all(jobs.map(async ([k, ko, fn]) => {
      try { const v = await fn(); if (v) out[k] = v; }
      catch (e) { out.errors.push(ko + ": " + e.message); log("team extra " + k + " fail", teamId, e); }
    }));
    return out;
  }
  // 저장된 값만 (네트워크 없이): 팀 화면을 바로 띄우고, 모자라면 화면이 /api/team_wd 로 따로 불러옴
  async function teamWikiCached(teamId, name, slug) {
    let pending = false;
    const c = cacheInfo(`coach4_${teamId}`, COACH_TTL);
    if (!c.fresh) pending = true;
    let transfers = { in: [], out: [], ext: [] };
    try {
      const cur = slug ? await esJson(`${ESPN}${slug}/teams/${teamId}/roster`, 6 * 3600) : null;
      const yr = cur && (cur.season || {}).year;
      const t = yr ? cacheInfo(`tr2_${teamId}_${yr}`, 12 * 3600) : { v: undefined, fresh: false };
      if (t.v) transfers = t.v;
      if (!t.fresh && slug) pending = true;
    } catch (e) { pending = true; }
    let trophies = snapTrophies(teamId);
    if (!trophies) {
      const q = await wdTeamQ(teamId, name, true);
      const t = q ? await wdTrophies(q, true) : (q === null ? [] : undefined);
      if (t === undefined) pending = true;
      trophies = t || [];
    }
    return { coach: await coachPlus(c.v || null, teamId), transfers, trophies, pending };
  }
  // 팀의 국내 리그 slug: 앱 리그 목록에 있는 리그 우선, 없으면(스코틀랜드·벨기에·체코 등 유럽대회로만 오는 팀) 일정에서 가장 많은 국내 리그
  //  (예전엔 ""라서 스쿼드를 all/teams/{id}/roster 로 요청 -> ESPN 400, 스쿼드·이적이 비었음)
  const NON_LEAGUE = /^(uefa|fifa|concacaf|conmebol|afc|caf|club)\.|cup|friendly|super|shield|\.fa$|copa|pokal|coppa|taca|trophy/i;
  function domesticSlug(events) {
    const known = {}, any = {};
    for (const e of events) { const sl = (e.league || {}).slug; if (!sl || NON_LEAGUE.test(sl)) continue;
      any[sl] = (any[sl] || 0) + 1; if (LG_OF_SLUG[sl]) known[sl] = (known[sl] || 0) + 1; }
    const top = o => Object.keys(o).sort((a, b) => o[b] - o[a])[0] || "";
    return top(known) || top(any);
  }
  async function teamDetail(teamId, fast) {
    const [sc, upcoming] = await Promise.all([teamSchedule(teamId), teamFixturesUpcoming(teamId)]);
    const tm = sc.team || {};
    const slug = domesticSlug([...(sc.events || []), ...upcoming]);
    const lg = leagueOfSlug(slug);
    const seen = new Set(), allEv = [...(sc.events || []), ...upcoming].filter(e => !seen.has(String(e.id)) && seen.add(String(e.id)));
    const fixtures = allEv.map(teamFixture).sort((a, b) => (a.dateUtc || "").localeCompare(b.dateUtc || ""));
    const done = fixtures.filter(f => f.status === "FT");
    const form = done.slice(-5).reverse().map(f => {
      const us = f.home.id === String(teamId) ? f.home : f.away, them = us === f.home ? f.away : f.home;
      const res = (+us.score > +them.score) ? "W" : (+us.score < +them.score) ? "L" : "D";
      return { res, score: `${f.home.score} - ${f.away.score}`, matchId: f.id, tournament: f.tournament, dateUtc: f.dateUtc, home: f.home, away: f.away };
    });
    const next = fixtures.find(f => f.status === "PRE" || f.status === "LIVE") || null;
    const homeVenue = allEv.map(e => (e.competitions || [])[0] || {}).find(c => ((c.competitors || []).find(x => x.homeAway === "home") || {}).id === String(teamId) && c.venue);
    const vv = homeVenue ? homeVenue.venue : null;
    const venue = vv && vv.fullName ? { name: vv.fullName, city: (vv.address || {}).city || "", surface: "", capacity: null, opened: null } : null;
    let rSlug = slug;
    if (!rSlug) {
      const cnt = {}; for (const e of allEv) { const sl = (e.league || {}).slug; if (sl) cnt[sl] = (cnt[sl] || 0) + 1; }
      rSlug = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0] || "";
      if (!rSlug) try { const tj = await esJson(`${ESPN}all/teams/${teamId}`, 24 * 3600); rSlug = (((tj.team || {}).defaultLeague) || {}).slug || ""; } catch (e) { log("team default league fail", teamId, e); }
    }
    const ro = await teamRoster(teamId, rSlug);
    const extP = teamSeasonExtra(teamId, slug, ro).catch(e => { log("team season extra fail", teamId, e); return { top: { goals: [], assists: [] }, season: null, year: null }; });
    const groups = {}, persons = [];
    for (const a of Object.values(ro)) {
      const pg = ((a.position || {}).abbreviation || "M")[0];
      const pid = `e${a.id}`;
      persons.push({ id: pid, display: a.displayName || "", full: a.fullName || a.displayName || "", first: a.firstName || "", last: a.lastName || "",
                     dob: parseDateAny((a.dateOfBirth || "").slice(0, 10)) });
      (groups[pg] || (groups[pg] = [])).push({ pid, fmId: String(a.id), name: a.displayName || "", short: a.lastName || (a.displayName || "").split(" ").pop(),
        first: a.firstName || "", last: a.lastName || "", num: String(a.jersey || ""), nation: a.citizenship || "", ccode: "", age: a.age ?? null,
        height: cmToIn(a.height), value: null, pos: ROSTER_POS[pg] || "", fmImg: ES_PLAYER_IMG(a.id), injury: "" });
    }
    const squad = ["G", "D", "M", "F"].filter(k => groups[k]).map(k => ({ title: SQUAD_GROUP_KO[k], members: groups[k] }));
    const pstate = { pending: false };
    let res = {};
    try { res = await resolveTeam({ id: "es" + teamId, names: [tm.displayName || "", tm.shortDisplayName || ""] }, lg ? lg.id : "", persons, new Set(persons.map(p => p.id)), fast, pstate); }
    catch (e) { log("team resolve fail", e); }
    for (const g of squad) for (const m of g.members) m.ea = res[m.pid] || null;
    // FutScout 추정 가치 (values.json). 빠른 첫 화면은 기다리지 않고, 전체 화면에서 채움
    try { const VV = (await transfersData(fast ? 0 : 3000)).val || {}; for (const g of squad) for (const m of g.members) m.value = VV[m.fmId] || null; }
    catch (e) { log("squad values fail", teamId, e); }
    const ext = await extP;
    // 최고의 선수들 사진: 스쿼드의 EA 사진 -> ESPN -> 위키백과 (이적 탭과 같은 순서)
    try {
      const byId = {}; for (const g of squad) for (const m of g.members) byId[m.fmId] = m;
      const tops = [...((ext.top || {}).goals || []), ...((ext.top || {}).assists || [])];
      for (const x of tops) { const m = byId[x.fmId]; if (m && m.ea) x.ea = { id: String(m.ea.id), img: m.ea.img || "" }; }
      if (!fast) await wikiPhotos(tops.filter(x => !x.ea && x.name));
    } catch (e) { log("top photos fail", teamId, e); }
    let tables = [];
    if (lg) { try { tables = (await standings(lg.id)).groups; } catch (e) {} }
    const logo = ((tm.logos || [])[0] || {}).href || tm.logo || ES_TEAM_IMG(teamId);
    // 감독/트로피/이적: 저장된 결과만 바로 쓰고, 모자라면 wdPending -> 화면이 /api/team_wd 로 따로 불러옴
    let wdPending = false, coach = null, trophies = [], transfers = { in: [], out: [], ext: [] };
    try {
      const w = await teamWikiCached(teamId, tm.displayName || "", slug);
      wdPending = w.pending; coach = w.coach; trophies = w.trophies; transfers = await enrichTeamTransfers(w.transfers, teamId);
    } catch (e) { wdPending = true; log("team extra cache fail", teamId, e); }
    return {
      team: { id: String(teamId), name: tm.displayName || "", short: tm.shortDisplayName || tm.displayName || "", country: "", logo,
              color: teamColor(ext.colors || tm), fontColor: "#fff", leagueId: lg ? lg.id : "", leagueName: lg ? lg.name : ((([...(sc.events || []), ...upcoming].find(e => (e.league || {}).slug === slug) || {}).league || {}).name || ""), national: false, slug },
      next, form, venue, top: ext.top, teamSeason: ext.season, seasonYear: ext.year, fixtures, tables, pastSeasons: [],
      coach, squad, transfers, trophies, pending: pstate.pending, wdPending,
    };
  }

  // ---- 선수 프로필 ----
  async function playerEa(aid, name, first, last, dob, teamId) {
    const pid = `e${aid}`, link = EA.links[pid], eaTid = teamId ? EA.teamMap[`es${teamId}`] : null;
    if (link && link.manual) return link.ea ? EA.findPlayer(link.ea) : null;
    const ix = await eaIndex(3000); const fromIx = ixGet(ix, aid); if (fromIx) return fromIx;
    if (ix && (ix.none || []).includes(String(aid)) && !link) return null;
    if (link) { if (link.ea) return EA.findPlayer(link.ea); if (link.none) return null; }
    const person = { id: pid, display: name, full: name, first, last, dob };
    try { const all = await eaAll(3000); if (all) { const m = matchEaAll(all, [person]); if (m[pid]) return m[pid]; } } catch (e) {}   // 나머지 EA 표
    if (eaTid) {
      const squad = (await EA.squad(eaTid, true)) || [];
      const m = assign([person], squad);
      if (m[pid]) return m[pid][0];
    }
    try { const g = await globalLookup(person, false); if (g && g !== "PENDING") return g; } catch (e) {}
    return null;
  }
  async function playerDetail(aid) {
    const d = await esJson(`${ESPN_WEB}athletes/${aid}`, 6 * 3600);
    const a = d.athlete || {}, tm = a.team || {};
    let birth = (a.dateOfBirth || "").slice(0, 10);
    const dm = String(a.displayDOB || "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);   // ESPN 표기: 일/월/년
    if (!birth && dm) birth = `${dm[3]}-${dm[2].padStart(2, "0")}-${dm[1].padStart(2, "0")}`;
    const hm = String(a.displayHeight || "").match(/(\d+)'\s*(\d+)?/);
    const info = { height: cmToIn(a.height) || (hm ? Math.round(+hm[1] * 30.48 + (+hm[2] || 0) * 2.54) : null), shirt: a.jersey || null, age: a.age ?? null,
                   foot: "", country: a.citizenship || (a.citizenshipCountry || {}).name || "", ccode: "", value: null, contractEnd: null, birth };
    const careerP = espnCareer(a.id || aid, info.country);   // 경력은 EA 찾기와 동시에
    careerP.catch(() => {});
    const trP = playerTransfers(a.id || aid, 4000).catch(e => { log("player transfers fail", aid, e); return []; });   // 이적 기록 (futscout-data)
    let ea = null;
    try { ea = await playerEa(a.id || aid, a.displayName || "", a.firstName || "", a.lastName || "", birth ? parseDateAny(birth) : null, tm.id); } catch (e) { log("player ea fail", e); }
    const pos = (a.position || {});
    // ESPN 시즌 통계 (현재 리그 우선) + 최근 경기 + 경력(동시에)
    let season = null, matches = [], career = [], next = null, ranks = null;

    try {
      const ov = await esJson(`${ESPN_WEB}athletes/${a.id || aid}/overview`, 3 * 3600), st = ov.statistics || {};
      // 다음 경기
      const ng = ov.nextGame || {}, nlg = ng.league || {}, ne = (nlg.events || [])[0];
      if (ne) {
        const nm = String(ne.name || "").split(/\s+at\s+/);
        const lgx = leagueOfSlug(nlg.slug);
        if (nlg.slug) EV_SLUG[String(ne.id)] = nlg.slug;
        next = { id: String(ne.id), leagueId: lgx ? lgx.id : "", leagueName: lgx ? lgx.name : (nlg.shortName || nlg.name || ""), dateUtc: esIso(ne.date),
                 home: nm.length === 2 ? nm[1] : "", away: nm.length === 2 ? nm[0] : "", name: ne.name || "", venue: ne.location || "" };
      }
      const names = st.names || [], splits = st.splits || [];
      const INTL = /^(uefa|fifa|concacaf|conmebol|afc|caf|club)\.|cup|charity|fa$|friendly/;
      const mine = x => String(x.teamId) === String(tm.id);
      const pref = splits.find(x => mine(x) && LG_OF_SLUG[x.leagueSlug] && !INTL.test(x.leagueSlug || "")) || splits.find(x => mine(x) && !INTL.test(x.leagueSlug || ""))
        || splits.find(mine) || splits[0];
      if (pref) {
        const v = k => { const i = names.indexOf(k); return i >= 0 ? pref.stats[i] : null; };
        const lg = leagueOfSlug(pref.leagueSlug);
        const stats = [["started", "선발", v("starts")], ["goals", "득점", v("totalGoals")], ["assists", "도움", v("goalAssists")],
          ["clean_sheet_title", "클린 시트", v("cleanSheet")], ["goals_conceded", "실점", v("goalsConceded")]]
          .filter(x => x[2] != null && !(pos.abbreviation !== "G" && /clean|conceded/.test(x[0]))).map(([key, title, value]) => ({ key, title, value }));
        season = { leagueId: lg ? lg.id : "", leagueName: lg ? lg.name : (pref.displayName || "").replace(/^\d{4}-\d{2}\s*/, ""), season: "", stats,
                   slug: pref.leagueSlug || "", raw: { starts: +v("starts") || 0, goals: +v("totalGoals") || 0, assists: +v("goalAssists") || 0, shots: +v("totalShots") || 0, sot: +v("shotsOnTarget") || 0 } };
      }
    } catch (e) { log("espn overview fail", aid, e); }
    try {
      const gl = await esJson(`${ESPN_WEB}athletes/${a.id || aid}/gamelog`, 3 * 3600), names = gl.names || [];
      const statOf = {};
      for (const st of gl.seasonTypes || []) for (const c of st.categories || []) for (const e of c.events || []) statOf[String(e.eventId)] = e.stats || [];
      matches = Object.values(gl.events || {}).map(e => {
        const sv = statOf[String(e.id)] || [], g = k => { const i = names.indexOf(k); return i >= 0 ? +sv[i] || 0 : 0; };
        const opp = e.opponent || {}, home = e.atVs !== "@";
        const slug = Object.keys(LG_OF_SLUG).find(sl => (EV_SLUG[String(e.id)] || "") === sl);
        return { id: String(e.id), leagueId: slug ? LG_OF_SLUG[slug].id : "", leagueName: e.leagueShortName || e.leagueName || "", dateUtc: esIso(e.gameDate),
          teamId: String((e.team || {}).id || ""), teamName: "", oppId: String(opp.id || ""), oppName: opp.displayName || "", oppLogo: opp.logo || ES_TEAM_IMG(opp.id),
          home, homeScore: e.homeTeamScore ?? null, awayScore: e.awayTeamScore ?? null, res: e.gameResult || "", min: "", goals: g("totalGoals"),
          assists: g("goalAssists"), yellow: g("yellowCards"), red: g("redCards"), rating: null, bench: false, played: true, potm: false };
      }).sort((x, y) => (y.dateUtc || "").localeCompare(x.dateUtc || "")).slice(0, 20);
    } catch (e) { log("espn gamelog fail", aid, e); }
    if (season && season.slug) {
      try { const L = await leagueLeaders(season.slug); if (L) ranks = { goals: rankIn(L.goals, a.id || aid), assists: rankIn(L.assists, a.id || aid), season: L.season }; }
      catch (e) { log("leaders fail", e); }
    }
    let careerErr = "";
    try { career = await careerP; }
    catch (e) { careerErr = e.message; log("espn career fail", aid, e); }
    const transfers = await trP;
    try { const T = await transfersData(0); const v = (T.val || {})[String(a.id || aid)]; if (v) info.estValue = v; } catch (e) {}
    // 최근 이적료: 임대·임대 복귀를 뺀 가장 최근 이적 (이적료 / 비공개 / 자유 이적)
    const lastMove = transfers.find(t => ["fee", "tr", "free"].includes(t.kind));
    if (lastMove) info.lastFee = { kind: lastMove.kind, fee: lastMove.fee, date: lastMove.date, label: lastMove.label, from: lastMove.from.name, to: lastMove.to.name };
    return {
      player: { fmId: String(a.id || aid), pid: `e${a.id || aid}`, name: a.displayName || "", img: ((a.headshot || {}).href) || ES_PLAYER_IMG(a.id || aid), isCoach: false,
        pos: { G: "GK", D: "DF", M: "MF", F: "FW" }[pos.abbreviation] || pos.abbreviation || "", posLong: pos.displayName || pos.name || "",
        team: { id: String(tm.id || ""), name: tm.displayName || "", logo: ((tm.logos || [])[0] || {}).href || ES_TEAM_IMG(tm.id), onLoan: false, color: teamColor(tm) },
        injury: "" },
      info, season, traits: null, matches, career, careerErr, transfers, ea, next, ranks,
    };
  }

  // ------------------------------------------------------------------
  // v3.0.32: 리그 페이지 (순위·플레이오프·경기·선수/팀 통계·이적·이번 주의 팀·시즌 + EA·전력·가치·남은 일정·스쿼드)
  // ------------------------------------------------------------------
  const LG_COLOR = { "eng.1": "#38003c", "esp.1": "#c8102e", "ita.1": "#0b2a6f", "ger.1": "#b5000d", "fra.1": "#091c3e", "uefa.champions": "#0a1b4d",
    "uefa.europa": "#1a1a1a", "uefa.europa.conf": "#0f5132", "eng.2": "#1a2c55", "ned.1": "#d4471e", "por.1": "#06254d", "usa.1": "#0b2341",
    "sco.1": "#2b1a5a", "bel.1": "#0e2b4a", "tur.1": "#c8102e", "aut.1": "#7a0019", "sui.1": "#b00020", "den.1": "#0a3161", "nor.1": "#0b3d91",
    "swe.1": "#004b87", "rou.1": "#002b7f", "irl.1": "#0b6b3a", "ksa.1": "#0f5132", "arg.1": "#163a6b", "mex.1": "#0b3b2e", "uefa.nations": "#0a1b4d",
    "fifa.friendly": "#1f2937", "fifa.world": "#7a1e2c", "uefa.euro": "#0a2a6b" };
  const LG_NATION = { eng: ["England"], esp: ["Spain"], ita: ["Italy"], ger: ["Germany"], fra: ["France"], ned: ["Netherlands"], por: ["Portugal"],
    usa: ["USA", "United States"], sco: ["Scotland"], bel: ["Belgium"], tur: ["Turkey", "Türkiye"], aut: ["Austria"], sui: ["Switzerland"], den: ["Denmark"],
    nor: ["Norway"], swe: ["Sweden"], rou: ["Romania"], irl: ["Ireland", "Republic of Ireland"], ksa: ["Saudi Arabia"], arg: ["Argentina"], mex: ["Mexico"] };
  const isCupSlug = s => /^(uefa|fifa|conmebol|concacaf|afc|caf)\./.test(s) && s !== "fifa.friendly";
  const LGM = {};   // 리그별 메모리 캐시 {키: [시각, 값]}
  const LGP = {};   // 받는 중인 것 (여러 탭이 동시에 같은 걸 요청해도 한 번만 받음)
  const lgMemo = async (key, ttl, fn) => {
    const h = LGM[key]; if (h && now() - h[0] < ttl) return h[1];
    if (LGP[key]) return LGP[key];
    LGP[key] = (async () => { try { const v = await fn(); LGM[key] = [now(), v]; return v; } finally { delete LGP[key]; } })();
    return LGP[key];
  };
  // 기기에 저장 (앱을 다시 켜도 빠르게). 오래됐어도 저장본을 바로 주고 뒤에서 새로 받음. 빈 결과는 저장 안 함
  const lgStore = (key, ttlSec, fn, empty) => async () => {
    const sv = Store.get(key, null);
    const fresh = async () => { const v = await fn(); if (!(empty && empty(v))) Store.set(key, { t: now(), v }); else if (!sv) throw new Error("ESPN에서 받지 못했어요"); return v; };
    if (sv && !(empty && empty(sv.v))) {
      if (now() - (sv.t || 0) >= ttlSec && !LGP["bg_" + key]) LGP["bg_" + key] = fresh().catch(e => log("league bg refresh fail", key, e)).finally(() => { delete LGP["bg_" + key]; });
      return sv.v;
    }
    return fresh();
  };
  const curYear = () => new Date().getUTCFullYear();

  async function leagueMeta(id) {
    const info = LEAGUE_BY_ID[id] || {}, slug = info.espn;
    if (!slug) throw new Error("ESPN에 없는 리그");
    let sb = {};
    try { sb = await esJson(`${ESPN}${slug}/scoreboard`, 6 * 3600); } catch (e) { log("league meta fail", slug, e); }   // 실패해도 기본 정보로 화면은 열림
    const L = (sb.leagues || [])[0] || {}, se = L.season || {};
    const logo = ((L.logos || [])[0] || {}).href; if (logo) LEAGUE_LOGO[slug] = logo;
    return { id: String(id), slug, name: info.name || L.name || "", country: info.country || "", national: !!info.national,
      cup: isCupSlug(slug), color: LG_COLOR[slug] || "#1f2937", logo: `https://images.fotmob.com/image_resources/logo/leaguelogo/${id}.png`, espnLogo: logo || "",
      season: { year: se.year || curYear(), label: se.displayName || "", start: (L.calendarStartDate || se.startDate || "").slice(0, 10), end: (L.calendarEndDate || se.endDate || "").slice(0, 10) } };
  }
  function evCompact(e, leagueId) {
    const c = (e.competitions || [])[0] || {}, cs = c.competitors || [];
    const [code, txt] = statusOf(c.status || e.status);
    const side = x => { const t = x.team || {}; let sc = x.score && typeof x.score === "object" ? x.score.displayValue : x.score;
      sc = code === "PRE" || sc === "" || sc == null ? null : +sc;
      return { id: String(t.id || ""), name: t.displayName || "", short: t.shortDisplayName || t.displayName || "", logo: t.logo || ES_TEAM_IMG(t.id), score: sc, winner: !!x.winner, so: x.shootoutScore ?? null }; };
    const h = cs.find(x => x.homeAway === "home") || cs[0] || {}, a = cs.find(x => x.homeAway === "away") || cs[1] || {};
    return { id: String(e.id), leagueId: String(leagueId), dateUtc: esIso(e.date), status: code, liveTime: txt, home: side(h), away: side(a),
      round: (e.season || {}).slug || "", series: (c.series || {}).title || "", leg: (c.leg || {}).value || 0, note: ((c.notes || [])[0] || {}).headline || "", att: +c.attendance || 0 };
  }
  // 이번 시즌 전체 경기 (월 단위로 받음: 지난 달 하루, 이번 달 10분, 다음 달 6시간)
  async function leagueEvents(id) {
    const M = await leagueMeta(id);
    return lgMemo("ev_" + id, 120, async () => {
      const today = new Date().toISOString().slice(0, 10);
      const s = M.season.start || `${M.season.year}-07-01`, e = M.season.end || `${+M.season.year + 1}-06-30`;
      const months = []; let y = +s.slice(0, 4), m = +s.slice(5, 7);
      while (`${y}-${String(m).padStart(2, "0")}` <= e.slice(0, 7) && months.length < 14) { months.push(`${y}${String(m).padStart(2, "0")}`); m++; if (m > 12) { m = 1; y++; } }
      const cur = today.slice(0, 7).replace("-", "");
      const res = await limitAll(months, 4, mm => esJson(`${ESPN}${M.slug}/scoreboard?dates=${mm}&limit=300`, mm < cur ? 24 * 3600 : mm === cur ? 600 : 6 * 3600));
      const seen = new Set(), out = [];
      for (const sb of res) for (const ev of (sb && sb.events) || []) { if (seen.has(ev.id)) continue; seen.add(ev.id); EV_SLUG[String(ev.id)] = M.slug; out.push(evCompact(ev, id)); }
      return out.sort((a, b) => (a.dateUtc || "").localeCompare(b.dateUtc || ""));
    });
  }
  // 순위표의 팀 (현재 시즌). 순위표가 없는 대회는 경기에 나온 팀
  async function leagueTeams(id) {
    const st = await standings(id, null);
    const rows = []; for (const g of st.groups || []) for (const r of g.rows) rows.push(r);
    if (rows.length) return rows;
    const evs = await leagueEvents(id), m = {};
    for (const f of evs) for (const t of [f.home, f.away]) if (t.id && !m[t.id]) m[t.id] = { id: t.id, name: t.name, short: t.short, logo: t.logo, rank: 0, pts: 0 };
    return Object.values(m);
  }
  const flatStats = cats => { const o = {}; for (const c of cats || []) for (const s of c.stats || []) o[s.name] = +s.value || 0; return o; };
  // 리그 모든 팀의 ESPN 명단 (시즌 기록·국적·나이·부상 포함) -> 선수 한 줄씩 (12시간 저장)
  async function leagueSquads(id) {
    const M = await leagueMeta(id);
    return lgMemo("sq_" + id, 600, lgStore("lg_sq_" + id, 12 * 3600, async () => {
      const teams = await leagueTeams(id);
      const one = async t => {
        const r = await esJson(`${ESPN}${M.slug}/teams/${t.id}/roster`, 12 * 3600);
        return (r.athletes || []).map(a => {
          const sp = ((a.statistics || {}).splits || {}), st = flatStats(sp.categories);
          const inj = (a.injuries || [])[0];
          return { id: String(a.id), name: a.displayName || "", short: a.shortName || "", teamId: t.id, team: t.short || t.name, teamLogo: t.logo,
            pos: ((a.position || {}).abbreviation || ""), age: a.age || null, dob: (a.dateOfBirth || "").slice(0, 10), nat: a.citizenship || "", flag: ((a.flag || {}).href) || "",
            app: st.appearances || 0, sub: st.subIns || 0, g: st.totalGoals || 0, a: st.goalAssists || 0, sh: st.totalShots || 0, sot: st.shotsOnTarget || 0,
            yc: st.yellowCards || 0, rc: st.redCards || 0, fc: st.foulsCommitted || 0, fs: st.foulsSuffered || 0, sv: st.saves || 0, gc: st.goalsConceded || 0, sf: st.shotsFaced || 0,
            inj: inj ? { status: inj.status || (inj.type || {}).description || "", date: (inj.date || "").slice(0, 10), detail: ((inj.details || {}).type) || "" } : null };
        });
      };
      const res = await limitAll(teams, 6, one);
      const miss = teams.filter((t, i) => !res[i]);   // 실패한 팀은 한 번 더
      if (miss.length) { const r2 = await limitAll(miss, 3, one); miss.forEach((t, i) => { res[teams.indexOf(t)] = r2[i]; }); }
      return res.filter(Boolean).flat();
    }, v => !v || !v.length));
  }
  // 팀 시즌 지표 (ESPN core: 점유율·xG·큰 기회·패스 정확도·클린 시트 등, 6시간 저장)
  async function leagueTeamStats(id) {
    const M = await leagueMeta(id);
    return lgMemo("ts_" + id, 600, lgStore("lg_ts_" + id, 6 * 3600, async () => {
      const teams = await leagueTeams(id), out = {};
      await limitAll(teams, 4, async t => {
        let d = null;
        for (const ty of [1, 2]) { try { d = await esJson(`${ESPN_CORE}${M.slug}/seasons/${M.season.year}/types/${ty}/teams/${t.id}/statistics`, 6 * 3600); if (d && d.splits) break; } catch (e) { d = null; } }
        if (d && d.splits) out[t.id] = flatStats((d.splits || {}).categories);
      });
      return out;
    }, v => !v || !Object.keys(v).length));
  }
  // ---- 화면용 묶음 ----
  async function leagueFull(id, tab, q) {
    const M = await leagueMeta(id);
    const base = { meta: M };
    if (tab === "table") return base;
    if (tab === "matches") return Object.assign(base, { matches: await leagueEvents(id) });
    if (tab === "bracket") {
      const cur = bracketOf(await leagueEvents(id));
      if (cur.length) return Object.assign(base, { bracket: cur });
      // 이번 시즌 토너먼트가 아직이면 지난 시즌 대진표 (클럽 대회: 그해 2~6월, 국가대표 대회: 6~7월)
      const y = +M.season.year, ms = M.national ? [`${y}06`, `${y}07`] : ["02", "03", "04", "05", "06"].map(m => `${y}${m}`);
      const res = await limitAll(ms, 3, mm => esJson(`${ESPN}${M.slug}/scoreboard?dates=${mm}&limit=300`, 24 * 3600));
      const evs = []; for (const sb of res) for (const ev of (sb && sb.events) || []) evs.push(evCompact(ev, id));
      return Object.assign(base, { bracket: bracketOf(evs), prev: evs.length ? (M.national ? String(y) : `${y - 1}/${String(y).slice(2)}`) : "" });
    }
    if (tab === "seasons") return Object.assign(base, { seasons: await leagueHistory(id, M) });
    if (tab === "transfers") return Object.assign(base, await leagueTransfers(id, M));
    if (tab === "totw") return Object.assign(base, await leagueTotw(id, q.week || ""));
    // 아래는 명단(+EA·가치)이 필요한 탭
    const [sq, ix, T, teams] = await Promise.all([leagueSquads(id), eaIndex(4000), transfersData(4000), leagueTeams(id)]);
    const val = T.val || {};
    const players = sq.map(p => { const ea = ix ? ixGet(ix, p.id) : null; return Object.assign({}, p, { ea: ea ? eaLite(ea) : null, value: val[p.id] || null }); });
    if (tab === "pstats") {
      let pass = [];
      try { const L = await esJson(`${ESPN_CORE}${M.slug}/seasons/${M.season.year}/types/1/leaders?limit=50`, 3 * 3600);
        const c = (L.categories || []).find(c => c.name === "accuratePasses"); const byId = {}; players.forEach(p => byId[p.id] = p);
        pass = ((c || {}).leaders || []).map(l => { const p = byId[refId(l.athlete)]; return p ? Object.assign({}, p, { pass: +l.value || 0 }) : null; }).filter(Boolean); } catch (e) {}
      return Object.assign(base, { players, pass });
    }
    const evs = await leagueEvents(id);
    const ts = tab === "tstats" ? await leagueTeamStats(id).catch(() => ({})) : null;
    return Object.assign(base, { players, teams, events: tab === "sched" || tab === "tstats" ? evs : null, teamStats: ts });
  }
  // 팀 능력치 리그 순위: EA 표(선수마다 EA 팀 번호)로 리그 모든 팀의 상위 11명 평균을 구함 (추가 다운로드 없음)
  async function teamOvrRank(lid, tid, mine) {
    const [st, ix] = await Promise.all([standings(lid, null), eaIndex(4000)]);
    if (!ix || !ix.players) return { rank: null };
    const by = {};
    for (const p of Object.values(ix.players)) if (p && p.teamId != null && p.ovr) (by[p.teamId] || (by[p.teamId] = [])).push(p.ovr);
    const top11 = a => { if (!a || a.length < 8) return null; const t = a.slice().sort((x, y) => y - x).slice(0, 11); return t.reduce((x, y) => x + y, 0) / t.length; };
    const vals = [];
    for (const g of st.groups || []) for (const r of g.rows || []) {
      const eaT = (ix.teamMap || {})["es" + r.id] ?? EA.teamMap["es" + r.id];
      const v = String(r.id) === String(tid) && mine ? +mine : top11(by[eaT]);
      if (v) vals.push({ id: String(r.id), v });
    }
    const me = vals.find(x => x.id === String(tid));
    if (!me) return { rank: null, n: vals.length };
    return { rank: 1 + vals.filter(x => x.v > me.v + 1e-9).length, n: vals.length };
  }
  const eaLite = e => ({ id: e.id, ovr: e.ovr, pos: e.pos, img: e.img, face: e.face, nationFlag: e.nationFlag, name: e.name, common: e.common, last: e.last, isGK: e.isGK, birth: e.birth });

  // ---- 시즌 기록: 시즌마다 우승·준우승 (지난 시즌은 한 번 받으면 계속 저장) ----
  async function leagueHistory(id, M) {
    const st = await esJson(`${ESPN_STAND}${M.slug}/standings`, 6 * 3600);
    const years = (st.seasons || []).map(s => +s.year).filter(Boolean).sort((a, b) => b - a).slice(0, 30);
    const key = "lg_hist2_" + id, H = Store.get(key, {}) || {};   // v2: 결승 스코어를 우승팀 기준으로
    const need = years.filter(y => !H[y] || (y >= +M.season.year - 1 && now() - (H[y].t || 0) > 6 * 3600) || (H[y].how === "none" && now() - (H[y].t || 0) > 7 * 24 * 3600));
    await limitAll(need.slice(0, 30), 3, async y => {
      try {
        const s = await esJson(`${ESPN_STAND}${M.slug}/standings?season=${y}`, 24 * 3600);
        const grp = s.children || [], rows = [];
        const sv = (en, k) => { const x = (en.stats || []).find(z => z.name === k); return x ? +(x.value ?? 0) : 0; };
        if (grp.length === 1) for (const en of (grp[0].standings || {}).entries || []) rows.push({ r: sv(en, "rank"), p: sv(en, "points"), t: en.team || {} });
        rows.sort((a, b) => a.r - b.r);
        const tm = t => t && t.id ? { id: String(t.id), name: t.displayName || "", logo: ((t.logos || [])[0] || {}).href || ES_TEAM_IMG(t.id) } : null;
        let w = rows[0] ? tm(rows[0].t) : null, r2 = rows[1] ? tm(rows[1].t) : null, how = "table";
        if (M.cup) {   // 대회: 결승 경기의 승자·패자
          const yy = M.national ? [y] : [y + 1], months = M.national ? ["06", "07"] : ["05", "06", "08"];
          let fin = null;
          for (const yr of yy) for (const mo of months) {
            if (fin) break;
            try { const sb = await esJson(`${ESPN}${M.slug}/scoreboard?dates=${yr}${mo}&limit=300`, 24 * 3600);
              fin = (sb.events || []).filter(e => /final/i.test(((e.season || {}).slug || "") + " " + ((((e.competitions || [])[0] || {}).series || {}).title || "")) && !/semi|quarter|third/i.test((e.season || {}).slug || "")).pop() || fin; } catch (e) {}
          }
          if (fin) { const f = evCompact(fin, id); if (f.status === "FT") { const hw = f.home.winner || (!f.away.winner && (f.home.score > f.away.score || (f.home.so ?? -1) > (f.away.so ?? -1)));
            w = { id: (hw ? f.home : f.away).id, name: (hw ? f.home : f.away).name, logo: (hw ? f.home : f.away).logo }; r2 = { id: (hw ? f.away : f.home).id, name: (hw ? f.away : f.home).name, logo: (hw ? f.away : f.home).logo };
            const W = hw ? f.home : f.away, Lz = hw ? f.away : f.home;
            how = "final"; H[y] = { t: now(), w, r: r2, how, ws: W.score, ls: Lz.score, wso: W.so, lso: Lz.so, finalId: f.id, done: true }; return; } }
          H[y] = { t: now(), w: null, r: null, how: "none", done: y < +M.season.year - 1 }; return;   // 결승을 못 찾으면 비워 둠 (리그 페이즈 1위는 우승팀이 아님)
        }
        H[y] = { t: now(), w, r: r2, how, pts: rows[0] ? [rows[0].p, rows[1] ? rows[1].p : null] : null, done: y < +M.season.year };
      } catch (e) { log("history fail", id, y, e); }
    });
    Store.set(key, H);
    return years.map(y => Object.assign({ year: y, label: seasonLabelOf(M, y), current: y === +M.season.year }, H[y] || {}));
  }
  const seasonLabelOf = (M, y) => /^(usa|nor|swe|irl|arg|mex)\./.test(M.slug) || M.national ? String(y) : `${y}/${String(y + 1).slice(2)}`;

  // ---- 플레이오프 대진표: 라운드(16강·8강…)별로 두 팀 묶기, 1·2차전 합산 ----
  function roundIdx(slug, title) {
    const s = (slug + " " + title).toLowerCase();
    if (/league|group|regular|qualif/.test(s) && !/playoff/.test(s)) return -1;
    if (/third/.test(s)) return -1;
    if (/semi/.test(s)) return 4; if (/quarter/.test(s)) return 3; if (/16/.test(s)) return 2; if (/32/.test(s)) return 1;
    if (/playoff|knockout/.test(s)) return 0; if (/final/.test(s)) return 5;
    return -1;
  }
  const ROUND_KO = ["플레이오프", "32강", "16강", "8강", "4강", "결승"];
  function bracketOf(evs) {
    const rounds = {};
    for (const f of evs) {
      const ri = roundIdx(f.round, f.series); if (ri < 0 || !f.home.id || !f.away.id) continue;
      const key = [f.home.id, f.away.id].sort().join("-");
      const R = rounds[ri] || (rounds[ri] = {}), tie = R[key] || (R[key] = { teams: [f.home.id, f.away.id].sort(), info: {}, legs: [], agg: {}, so: {} });
      tie.info[f.home.id] = { name: f.home.name, short: f.home.short, logo: f.home.logo }; tie.info[f.away.id] = { name: f.away.name, short: f.away.short, logo: f.away.logo };
      tie.legs.push(f);
    }
    const cols = [];
    for (const ri of Object.keys(rounds).map(Number).sort((a, b) => a - b)) {
      const ties = Object.values(rounds[ri]).map(t => {
        t.legs.sort((a, b) => (a.dateUtc || "").localeCompare(b.dateUtc || ""));
        let done = t.legs.length > 0;
        for (const id of t.teams) t.agg[id] = 0;
        for (const f of t.legs) { if (f.status !== "FT") { done = false; if (f.status === "PRE") continue; }
          for (const s of [f.home, f.away]) if (s.score != null) t.agg[s.id] += s.score;
          for (const s of [f.home, f.away]) if (s.so != null) t.so[s.id] = s.so; }
        const last = t.legs[t.legs.length - 1];
        if (done && last) {
          const [a, b] = t.teams;
          t.winner = t.agg[a] > t.agg[b] ? a : t.agg[b] > t.agg[a] ? b : (last.home.winner ? last.home.id : last.away.winner ? last.away.id : (t.so[a] ?? -1) > (t.so[b] ?? -1) ? a : b);
        }
        t.ended = done; t.first = (t.legs[0] || {}).dateUtc || "";
        return t;
      });
      cols.push({ ri, name: ROUND_KO[ri], ties });
    }
    // 다음 라운드 순서에 맞춰 앞 라운드 순서 정렬 (대진표처럼 위아래가 이어지게)
    for (let c = cols.length - 2; c >= 0; c--) {
      const next = cols[c + 1].ties, order = [];
      for (const nt of next) for (const id of nt.teams) { const t = cols[c].ties.find(x => x.teams.includes(id)); if (t && !order.includes(t)) order.push(t); }
      cols[c].ties = order.concat(cols[c].ties.filter(t => !order.includes(t)).sort((a, b) => a.first.localeCompare(b.first)));
    }
    if (cols.length) cols[cols.length - 1].ties.sort((a, b) => a.first.localeCompare(b.first));
    // 다음 라운드에 나온 팀이 진출 팀 (합산 동점·승부차기 정보가 없을 때도 맞게)
    for (let c = 0; c < cols.length - 1; c++) {
      const nextIds = new Set(cols[c + 1].ties.flatMap(t => t.teams));
      for (const t of cols[c].ties) { const up = t.teams.filter(id => nextIds.has(id)); if (up.length === 1) { t.winner = up[0]; t.ended = true; } }
    }
    return cols;
  }

  // ---- 리그 이적: 리그 팀이 보내거나 받은 이적 (이번 시즌 여름 창부터) ----
  async function leagueTransfers(id, M) {
    const [T, R, teams] = await Promise.all([transfersData(5000), remoteData(3000), leagueTeams(id)]);
    const tset = new Set(teams.map(t => String(t.id)));
    const esOf = k => { k = String(k || ""); if (k[0] === "e") return k.slice(1); if (/^\d+$/.test(k)) { const e = (R.teams || {})[k]; return e ? String(e) : ""; } return ""; };
    const from = `${+M.season.year - (/^(usa|nor|swe|irl|arg|mex)\./.test(M.slug) ? 1 : 0)}-05-15`;
    const rows = [];
    for (const [pid, list] of Object.entries(T.p || {})) for (const r of list) {
      if (r[0] < from || r[1] === "ret") continue;
      const fe = esOf(r[3]), te = esOf(r[4]);
      if (!tset.has(fe) && !tset.has(te)) continue;
      rows.push({ pid, date: r[0], kind: r[1], fee: r[2] || null, label: TR_LABEL[r[1]] || "", from: trClub(r[3], T, R), to: trClub(r[4], T, R), inLg: tset.has(te), outLg: tset.has(fe), value: (T.val || {})[pid] || null });
    }
    rows.sort((a, b) => b.date.localeCompare(a.date) || (b.fee || 0) - (a.fee || 0));
    // 선수 이름: 리그 명단 -> EA 표 -> ESPN (모르는 선수 60명까지)
    const sq = await leagueSquads(id).catch(() => []), ix = await eaIndex(3000), names = {};
    for (const p of sq) names[p.id] = p.name;
    const miss = [];
    for (const r of rows) { if (!names[r.pid]) { const e = ix ? ixGet(ix, r.pid) : null; if (e) names[r.pid] = e.name; else miss.push(r.pid); } }
    await limitAll([...new Set(miss)].slice(0, 60), 5, async pid => { try { const d = await esJson(`${ESPN_WEB}athletes/${pid}`, 7 * 24 * 3600); names[pid] = (d.athlete || {}).displayName || ""; } catch (e) {} });
    for (const r of rows) { r.name = names[r.pid] || ""; r.img = ES_PLAYER_IMG(r.pid); }
    return { transfers: rows.filter(r => r.name), since: from };
  }

  // ---- 이번 주의 팀 (FutScout 점수): 화~월(PT) 한 주의 끝난 경기 기록으로 포지션별 최고 선수 ----
  //  점수 = 6.0 + 골(공격수 1.0 / 미드필더 1.2 / 수비·GK 1.5) + 도움 0.8 + 유효 슈팅 0.2 + 선방 0.3 (GK)
  //         + 무실점(선발: GK 1.0 / 수비 0.8 / 미드 0.3) - 실점 0.25 (GK·수비) + 승리 0.3 / 패배 -0.2
  //         - 경고 0.3 / 퇴장 1.5 / 자책골 1.0 + (얻은 파울 - 한 파울) x 0.05, 교체 출전 -0.3, 3~10 사이
  const weekStartOf = iso => { const d = new Date(ptDateOf(iso) + "T12:00:00Z"); const back = (d.getUTCDay() + 5) % 7; d.setUTCDate(d.getUTCDate() - back); return d.toISOString().slice(0, 10); };   // 화요일 시작
  const posGroup = ab => { ab = String(ab || "").toUpperCase(); if (ab === "G" || ab === "GK") return "G"; if (/^(CD|CB|LB|RB|LWB|RWB|D|SW)/.test(ab)) return "D"; if (/^(F|ST|CF|LW|RW|RF|LF)/.test(ab)) return "F"; return "M"; };
  function fsScore(st, grp, starter, cs, won, lost) {
    const v = k => +(st[k] || 0);
    let s = 6.0 + v("totalGoals") * (grp === "F" ? 1.0 : grp === "M" ? 1.2 : 1.5) + v("goalAssists") * 0.8 + v("shotsOnTarget") * 0.2;
    if (grp === "G") s += v("saves") * 0.3;
    if (starter && cs) s += grp === "G" ? 1.0 : grp === "D" ? 0.8 : grp === "M" ? 0.3 : 0;
    if (grp === "G" || grp === "D") s -= v("goalsConceded") * 0.25;
    if (won) s += 0.3; if (lost) s -= 0.2;
    s -= v("yellowCards") * 0.3 + v("redCards") * 1.5 + v("ownGoals") * 1.0;
    s += (v("foulsSuffered") - v("foulsCommitted")) * 0.05;
    if (!starter) s -= 0.3;
    return Math.max(3, Math.min(10, Math.round(s * 10) / 10));
  }
  async function leagueTotw(id, week) {
    const evs = await leagueEvents(id);
    const weeks = [...new Set(evs.filter(f => f.status === "FT").map(f => weekStartOf(f.dateUtc)))].sort().reverse();
    if (!weeks.length) return { weeks: [], week: "", team: [], players: [] };
    const wk = weeks.includes(week) ? week : weeks[0];
    const games = evs.filter(f => f.status === "FT" && weekStartOf(f.dateUtc) === wk);
    const allDone = !evs.some(f => f.status !== "FT" && f.status !== "CANC" && weekStartOf(f.dateUtc || "9999") === wk);
    const key = `lg_totw_${id}_${wk}`, sv = Store.get(key, null);
    if (sv && sv.n === games.length && (sv.done || now() - sv.t < 1800)) return Object.assign({ weeks, week: wk }, sv.v);
    const [ix, sq] = await Promise.all([eaIndex(3000), leagueSquads(id).catch(() => [])]);
    const posOf = {}; for (const p of sq) posOf[p.id] = p.pos;
    const players = [];
    await limitAll(games, 4, async f => {
      const s = await esJson(`${ESPN}${(LEAGUE_BY_ID[id] || {}).espn}/summary?event=${f.id}`, 24 * 3600);
      const score = {}; for (const t of [f.home, f.away]) score[t.id] = t.score;
      for (const ro of s.rosters || []) {
        const tid = String((ro.team || {}).id || ""), opp = tid === f.home.id ? f.away : f.home, me = tid === f.home.id ? f.home : f.away;
        for (const p of ro.roster || []) {
          if (!p.starter && !p.subbedIn) continue;
          const st = {}; for (const x of p.stats || []) st[x.name] = x.value;
          const a = p.athlete || {}, pid = String(a.id || ""), ab = (p.position || {}).abbreviation || posOf[pid] || "";
          const ea = ix ? ixGet(ix, pid) : null;
          const grp = ea ? posGroup(ea.isGK ? "G" : ({ CB: "D", LB: "D", RB: "D", LWB: "D", RWB: "D", ST: "F", CF: "F", LW: "F", RW: "F" }[ea.pos] || "M")) : posGroup(ab);
          const sc = fsScore(st, grp, !!p.starter, opp.score === 0, me.score > opp.score, me.score < opp.score);
          players.push({ id: pid, name: a.displayName || "", short: a.shortName || "", grp, pos: ab, teamId: tid, team: me.short || me.name, teamLogo: me.logo, score: sc,
            g: +st.totalGoals || 0, a: +st.goalAssists || 0, sv: +st.saves || 0, cs: opp.score === 0 && !!p.starter, match: f.id, vs: opp.short || opp.name, ea: ea ? eaLite(ea) : null });
        }
      }
    });
    players.sort((a, b) => b.score - a.score || b.g - a.g);
    // 4-3-3: GK 1, 수비 4, 미드 3, 공격 3 (그 포지션 선수가 모자라면 남은 최고 점수 선수로)
    const need = { G: 1, D: 4, M: 3, F: 3 }, team = [], used = new Set();
    for (const g of ["G", "D", "M", "F"]) for (const p of players) { if (team.filter(x => x.slot === g).length >= need[g]) break; if (p.grp === g && !used.has(p.id)) { used.add(p.id); team.push(Object.assign({ slot: g }, p)); } }
    for (const g of ["D", "M", "F"]) while (team.filter(x => x.slot === g).length < need[g]) { const p = players.find(x => !used.has(x.id) && x.grp !== "G"); if (!p) break; used.add(p.id); team.push(Object.assign({ slot: g }, p)); }
    const v = { team, players: players.slice(0, 40), games: games.length };
    Store.set(key, { t: now(), n: games.length, done: allDone, v });
    return Object.assign({ weeks, week: wk }, v);
  }

  // ------------------------------------------------------------------
  // PC 서버와 같은 API 경로를 앱 안에서 처리
  // ------------------------------------------------------------------
  async function handle(path, opts) {
    const u = new URL(path, "http://app.local");
    const q = Object.fromEntries(u.searchParams.entries());
    const body = opts && opts.body ? JSON.parse(opts.body) : {};
    switch (u.pathname) {
      case "/api/matches_cached": { const lg = q.lg ? String(q.lg).split(",").filter(Boolean) : null; return cachedMatches(q.date, lg) || { leagues: null }; }
      case "/api/prefetch": return await prefetchSchedule(q.lg ? String(q.lg).split(",").filter(Boolean) : null);
      case "/api/matches": return { leagues: await matchesForDate(q.date, q.lg ? String(q.lg).split(",").filter(Boolean) : null),
        allLeagues: D.LEAGUES.map(l => ({ id: l.id, name: l.name, country: l.country, extra: !!l.extra })) };
      case "/api/player": return await playerDetail(q.id);
      case "/api/team": return await teamDetail(q.id, q.fast === "1");
      case "/api/team_wd": return await teamWiki(q.id, q.name || "", q.slug || "");
      case "/api/coach": return { coach: await coachPlus(await coachOf(q.id, q.name || ""), q.id) };
      case "/api/coach_page": return await coachPage(q.id);
      case "/api/pot": { const P = await potData(8000); return { p: P.p || {}, generated: P.generated || "" }; }   // FutScout 잠재력 전체
      case "/api/values": { const T = await transfersData(5000); return { v: T.val || {}, e: T.valEa || {}, model: T.valModel || null }; }   // 가치(FutScout 계산) 전체
      case "/api/remote": { const R = await remoteData(4000); return { base: DATA_BASE, photos: R.photos }; }
      case "/api/wp_photos": { const L = String(q.n || "").split("|").filter(Boolean).slice(0, 40).map(name => ({ name }));
        await wikiPhotos(L); const o = {}; for (const x of L) o[x.name] = x.wpImg || ""; return o; }
      case "/api/team_fx": return await teamFixturesSeason(q.id, q.season);
      case "/api/leaders": return await leadersFor(q.league || "");
      case "/api/league": return await leagueFull(q.id || "47", q.tab || "table", q);
      case "/api/team_ovr_rank": return await teamOvrRank(q.league || "", q.team || "", q.mine || "");
      case "/api/league_warm": { await leagueSquads(q.id || "47"); return { ok: true }; }
      case "/api/former": return await formerClubs(q.home || "", q.away || "", (q.hp || "").split(",").filter(Boolean), (q.ap || "").split(",").filter(Boolean));
      case "/api/standings": return await standings(q.league || "47", q.season || null);
      case "/api/match": return await matchDetail(q.id, q.fast === "1", q.league || "");
      case "/api/ea/search": return { players: ((await EA.search(q.q || "")) || []).filter(p => p.gender !== 1).slice(0, 30) };
      case "/api/link": {
        const pid = String(body.pid || "");
        if (!pid) throw new Error("pid required");
        if (body.reset) delete EA.links[pid];
        else if (body.eaId) EA.links[pid] = { ea: String(body.eaId), manual: true, t: now() };
        else EA.links[pid] = { manual: true, t: now() };
        EA.saveLinks();
        return { ok: true, ea: body.eaId ? EA.findPlayer(body.eaId) : null };
      }
      case "/api/heartbeat": return { ok: true };
      case "/api/logs": return { logs: LOGS };
      default: throw new Error("not found " + u.pathname);
    }
  }
  window.FSEngine = { handle, nameScore, seqRatio, assign, searchTerms, teamSimilarity, matchesForDate, matchDetail, EA, Store, log, LOGS };
  // 팀 목록 미리 받아두기
  setTimeout(() => EA.teamList().catch(() => {}), 1500);
})();
