// 신선체크 — 편의점 유통기한·폐기 시간 재고 관리 (매장 직원끼리 함께 쓰는 PWA)
// 로그인 없음. 같은 '매장 코드'를 넣은 기기끼리 같은 재고를 봐요 (Supabase 함수 cvs_pull / cvs_push).
// 데이터는 이 기기(localStorage)에 먼저 저장하고, 인터넷이 되면 매장 데이터와 맞춰요.
const CFG = window.MONEYBOOK_CONFIG || {};
const sb = (CFG.supabaseUrl && CFG.supabaseAnonKey && window.supabase) ? window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey) : null;

// ---------- 도우미 ----------
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const LS = {
  get(k, d){ try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v){ try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
};
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === "x" ? r : (r & 3 | 8)).toString(16); }));
const pad = n => String(n).padStart(2, "0");
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const dayStart = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const calDiff = (a, b) => Math.round((dayStart(b) - dayStart(a)) / 864e5);   // b - a (달력 날짜)
const won = n => n == null ? "" : Math.round(n).toLocaleString() + "원";
const hm = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const md = d => `${d.getMonth() + 1}/${d.getDate()}`;
const WD = "일월화수목금토";
let toastT;
function toast(msg, undo){
  const el = $("#toast");
  el.innerHTML = `<span>${esc(msg)}</span>${undo ? `<button data-act="undo">되돌리기</button>` : ""}`;
  el.classList.add("on"); S.undo = undo || null;
  clearTimeout(toastT); toastT = setTimeout(() => { el.classList.remove("on"); S.undo = null; }, undo ? 6000 : 2600);
}

// ---------- 분류·위치 ----------
// fresh: 폐기 '시각'까지 관리하는 신선식품 (도시락·김밥 등). d: 처음 등록할 때 제안하는 기본 유통기한(일)
const CATS = [
  { k: "dosirak", n: "도시락", e: "🍱", fresh: true, d: 1, w: 0 },
  { k: "gimbap", n: "김밥·주먹밥", e: "🍙", fresh: true, d: 1, w: 0 },
  { k: "sand", n: "샌드위치·버거", e: "🥪", fresh: true, d: 2, w: 0 },
  { k: "salad", n: "샐러드·과일", e: "🥗", fresh: true, d: 2, w: 0 },
  { k: "bread", n: "빵·디저트", e: "🥐", d: 4, w: 1 },
  { k: "dairy", n: "우유·유제품", e: "🥛", d: 10, w: 3 },
  { k: "chilled", n: "냉장 간편식", e: "🌭", d: 20, w: 3 },
  { k: "drink", n: "음료", e: "🥤", d: 180, w: 14 },
  { k: "snack", n: "과자·스낵", e: "🍪", d: 180, w: 14 },
  { k: "candy", n: "젤리·사탕·초콜릿", e: "🍬", d: 270, w: 14 },
  { k: "ramen", n: "라면·즉석밥", e: "🍜", d: 150, w: 14 },
  { k: "can", n: "통조림·소스", e: "🥫", d: 365, w: 30 },
  { k: "liquor", n: "주류", e: "🍺", d: 270, w: 14 },
  { k: "frozen", n: "냉동·아이스", e: "🧊", d: 365, w: 30 },
  { k: "etc", n: "기타", e: "📦", d: 30, w: 7 },
];
const CAT = Object.fromEntries(CATS.map(c => [c.k, c]));
const cat = k => CAT[k] || CAT.etc;
const warnDays = k => { const o = S.set.warn || {}; return k in o ? o[k] : cat(k).w; };   // 이 분류는 며칠 전부터 '곧 끝남'으로 볼지
const DEF_LOCS = ["진열대", "냉장 쇼케이스", "워크인", "냉동고", "창고", "카운터"];
const STATUS = { sold: ["판매", "✓"], waste: ["폐기", "🗑"], return: ["반품", "↩"] };

// ---------- 상태 ----------
const S = {
  store: LS.get("fc:store", null),                    // { code, id, name } — 함께 쓰는 매장
  me: LS.get("fc:me", ""),                            // 이 기기를 쓰는 직원 이름
  mode: LS.get("fc:mode", ""),                        // "" | "local" (매장 없이 이 기기에서만)
  db: LS.get("fc:db", { products: {}, items: {} }),
  ob: LS.get("fc:ob", {}),                            // 아직 서버에 못 올린 변경
  view: LS.get("fc:view", "today"),
  q: "", fCat: "", fLoc: "", fPer: 0, sort: "exp",
  statDays: 7, modal: null, form: null, undo: null, sync: "idle",
  set: LS.get("fc:set", { locs: DEF_LOCS, notify: true, leadMin: 60, warn: {} }),
};
S.set.locs = S.set.locs && S.set.locs.length ? S.set.locs : DEF_LOCS;
S.set.warn = S.set.warn || {};
const saveDB = () => LS.set("fc:db", S.db);
const saveOB = () => LS.set("fc:ob", S.ob);
const saveSet = () => LS.set("fc:set", S.set);
const items = () => Object.values(S.db.items).filter(x => !x.deleted);
const active = () => items().filter(x => x.status === "active");
const products = () => Object.values(S.db.products).filter(x => !x.deleted);
// 예시 데이터: 어느 기기에서 넣었든 알아볼 수 있게 표시를 남겨요. 예전 예시는 가짜 바코드(880123400xxxx)로 알아봐요.
const DEMO = "__demo__", DEMO_BC = /^880123400\d{4}$/;
function demoRows(){
  const ps = Object.values(S.db.products).filter(p => !p.deleted && (p.updated_by === DEMO || DEMO_BC.test(p.barcode || "")));
  const pid = new Set(ps.map(p => p.id));
  const its = Object.values(S.db.items).filter(x => !x.deleted && (x.created_by === DEMO || DEMO_BC.test(x.barcode || "") || (x.product_id && pid.has(x.product_id))));
  return { ps, its };
}
const who = n => n === DEMO ? "예시" : n;

// ---------- 저장·동기화 (매장 코드) ----------
const shared = () => !!(sb && S.store && S.store.code);
function put(kind, row){
  row.updated_at = new Date().toISOString();
  if (S.me) row.updated_by = S.me;
  S.db[kind][row.id] = row; saveDB();
  if (shared()) { S.ob[kind + ":" + row.id] = { kind, id: row.id }; saveOB(); flushSoon(); }
}
let flT, flushing = false;
const flushSoon = () => { clearTimeout(flT); flT = setTimeout(flush, 400); };
const errTxt = e => { const m = (e && e.message) || String(e); return /no_store/.test(m) ? "매장 코드를 찾을 수 없어요" : /Failed to fetch|NetworkError|Load failed/.test(m) ? "인터넷 연결 확인" : m; };
async function flush(){
  if (!shared() || !navigator.onLine) { paintSync(); return; }
  if (flushing) { flushSoon(); return; }
  const keys = Object.keys(S.ob); if (!keys.length) { S.sync = "ok"; paintSync(); return; }
  flushing = true; S.sync = "busy"; paintSync();
  try {
    for (let i = 0; i < keys.length; i += 300) {
      const part = keys.slice(i, i + 300), P = [], I = [];
      part.forEach(k => { const o = S.ob[k], r = S.db[o.kind][o.id]; if (r) (o.kind === "products" ? P : I).push(r); });
      const { error } = await sb.rpc("cvs_push", { p_code: S.store.code, p_products: P, p_items: I });
      if (error) throw error;
      part.forEach(k => delete S.ob[k]); saveOB();
    }
    S.sync = "ok"; ping();
  } catch (e) { S.sync = "err"; S.syncErr = errTxt(e); }
  flushing = false; paintSync();
}
function merge(kind, r){
  if (S.ob[kind + ":" + r.id]) return false;       // 내가 고친 게 아직 안 올라갔으면 내 것 유지
  const cur = S.db[kind][r.id];
  if (cur && cur.updated_at && r.updated_at && new Date(cur.updated_at) > new Date(r.updated_at)) return false;
  S.db[kind][r.id] = r; return true;
}
let pulling = false;
async function pull(){
  if (!shared() || pulling || !navigator.onLine) return;
  pulling = true;
  try {
    const { data, error } = await sb.rpc("cvs_pull", { p_code: S.store.code, p_since: LS.get("fc:since", null) });
    if (error) throw error;
    let n = 0;
    (data.products || []).forEach(r => { if (merge("products", r)) n++; });
    (data.items || []).forEach(r => { if (merge("items", r)) n++; });
    if (data.store && data.store.name !== S.store.name) { S.store.name = data.store.name; LS.set("fc:store", S.store); n++; }
    saveDB(); LS.set("fc:since", data.now);
    if (!Object.keys(S.ob).length) S.sync = "ok";
    if (n) softRender(); else paintSync();
  } catch (e) { S.sync = "err"; S.syncErr = errTxt(e); paintSync(); }
  pulling = false;
}
// 다른 직원이 바꾸면 '바뀌었어요' 신호만 받아서 바로 가져와요 (Supabase 방송 채널, 이름은 매장 코드의 해시)
let chan = null;
async function codeTopic(code){
  const norm = code.toUpperCase().replace(/[^A-Z0-9가-힣]/g, "");
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("freshcheck:" + norm));
  return "fc-" + [...new Uint8Array(h)].slice(0, 12).map(b => b.toString(16).padStart(2, "0")).join("");
}
async function subscribe(){
  if (!shared() || chan) return;
  try {
    chan = sb.channel(await codeTopic(S.store.code), { config: { broadcast: { self: false } } });
    chan.on("broadcast", { event: "changed" }, () => pull()).subscribe();
  } catch (e) { chan = null; }
}
function ping(){ if (chan) chan.send({ type: "broadcast", event: "changed", payload: { by: S.me || "" } }).catch(() => {}); }
function unsubscribe(){ if (chan) { sb.removeChannel(chan); chan = null; } }
function paintSync(){
  const el = $("#sync"); if (!el) return;
  const m = !shared() ? ["local", "이 기기에만 저장"] : !navigator.onLine ? ["off", "오프라인 · 연결되면 올려요"] : S.sync === "err" ? ["err", "동기화 오류"] : S.sync === "busy" ? ["busy", "맞추는 중…"] : ["ok", "매장과 맞춰짐"];
  el.className = "sync " + m[0]; el.title = m[1] + (S.sync === "err" && S.syncErr ? ` (${S.syncErr})` : "");
}

// ---------- 유통기한 계산 ----------
// lv: over(지남) · hot(곧, 설정한 분 안) · today · tmr · soon(분류별 기준 안) · week · ok
function info(x, now = new Date()){
  const e = new Date(x.expires_at), ms = e - now, dd = calDiff(now, e);
  let lv = ms < 0 ? "over" : ms <= S.set.leadMin * 6e4 ? "hot" : dd === 0 ? "today" : dd === 1 ? "tmr" : dd <= warnDays(x.category) ? "soon" : dd <= 7 ? "week" : "ok";
  return { e, ms, dd, lv };
}
function dur(ms){
  const m = Math.max(1, Math.round(Math.abs(ms) / 6e4));
  if (m < 60) return `${m}분`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}시간${m % 60 && h < 6 ? ` ${m % 60}분` : ""}`;
  return `${Math.floor(h / 24)}일`;
}
function expLabel(x, I = info(x)){
  const t = x.has_time ? ` ${hm(I.e)}` : "";
  if (I.lv === "over") return { big: `${dur(I.ms)} 지남`, small: `${md(I.e)}${t}` };
  if (I.dd === 0) return { big: x.has_time ? `${dur(I.ms)} 남음` : "오늘까지", small: x.has_time ? `오늘 ${hm(I.e)}` : `${md(I.e)} (${WD[I.e.getDay()]})` };
  if (I.dd === 1) return { big: x.has_time ? `내일 ${hm(I.e)}` : "내일까지", small: x.has_time ? `${dur(I.ms)} 남음` : `${md(I.e)} (${WD[I.e.getDay()]})` };
  return { big: `D-${I.dd}`, small: `${md(I.e)} (${WD[I.e.getDay()]})${t}` };
}
const byExp = (a, b) => a.expires_at < b.expires_at ? -1 : a.expires_at > b.expires_at ? 1 : 0;

// ---------- 화면 ----------
const NAV = [["today", "오늘", "◎"], ["list", "재고", "☰"], ["check", "점검", "✓"], ["stats", "기록", "▤"]];
function render(){
  const app = $("#app");
  if (sb && !S.store && S.mode !== "local") { app.innerHTML = setupHtml(); return; }
  const ae = document.activeElement, keep = ae && ae.id === "q" ? { id: "q", s: ae.selectionStart } : null;
  app.innerHTML = `
  <header class="top">
    <div class="brand"><span class="logo">신선<b>체크</b></span>${S.store ? `<span class="store">${esc(S.store.name)}</span>` : ""}${S.me ? `<span class="me">${esc(S.me)}</span>` : ""}</div>
    <div class="top-r"><span id="sync" class="sync"></span><span class="clock" id="clock">${hm(new Date())}</span><button class="ib" data-act="settings" aria-label="설정">⚙︎</button></div>
  </header>
  <nav class="tabs">${NAV.map(([k, t, i]) => `<button class="${S.view === k ? "on" : ""}" data-view="${k}"><i>${i}</i>${t}${k === "today" ? badge() : ""}</button>`).join("")}</nav>
  <main id="main">${({ today: todayHtml, list: listHtml, check: checkHtml, stats: statsHtml })[S.view]()}</main>
  <button class="fab" data-act="add" aria-label="상품 등록"><span>＋</span>등록</button>`;
  paintSync();
  if (keep) { const el = document.getElementById(keep.id); if (el) { el.focus(); el.setSelectionRange(keep.s, keep.s); } }
}
function softRender(){   // 입력 중이거나 창이 열려 있으면 화면을 갈아엎지 않아요
  if (S.modal) { if (S.modal === "item" && S.cur) openItem(S.cur); return; }
  const ae = document.activeElement; if (ae && ae.tagName === "INPUT" && ae.id !== "q") return;
  render();
}
function badge(){ const n = active().filter(x => ["over", "hot", "today"].includes(info(x).lv)).length; return n ? `<em class="bdg">${n}</em>` : ""; }

function card(x, opt = {}){
  const c = cat(x.category), I = info(x), L = expLabel(x, I);
  return `<button class="card lv-${I.lv}" data-item="${x.id}">
    <span class="ce">${c.e}</span>
    <span class="cm"><b>${esc(x.name)}</b><small>${esc(x.location || "위치 없음")} · ${x.qty}개${x.discount ? ` · <i class="tag dc">할인</i>` : ""}${opt.checked && x.checked_at && calDiff(new Date(x.checked_at), new Date()) === 0 ? ` · <i class="tag ok">확인 ${hm(new Date(x.checked_at))}${x.checked_by ? " " + esc(x.checked_by) : ""}</i>` : ""}</small></span>
    <span class="cx"><b>${L.big}</b><small>${L.small}</small></span>
  </button>`;
}

function todayHtml(){
  const A = active(), now = new Date();
  if (!A.length) return emptyHtml();
  const g = { over: [], hot: [], today: [], tmr: [], soon: [] };
  A.forEach(x => { const lv = info(x, now).lv; if (g[lv]) g[lv].push(x); });
  Object.values(g).forEach(a => a.sort(byExp));
  const next = A.filter(x => new Date(x.expires_at) > now).sort(byExp)[0];
  const tile = (k, t, n, sub) => `<button class="tile t-${k}" data-jump="${k}"><b>${n}</b><span>${t}</span>${sub ? `<small>${sub}</small>` : ""}</button>`;
  const qty = a => a.reduce((t, x) => t + (x.qty || 0), 0);
  const sec = (k, t, a, hint) => a.length ? `<section class="sec" id="sec-${k}"><h3><span class="dot d-${k}"></span>${t} <small>${a.length}건 · ${qty(a)}개</small>${hint ? `<span class="hint">${hint}</span>` : ""}</h3><div class="cards">${a.map(x => card(x)).join("")}</div></section>` : "";
  const hotAll = [...g.hot, ...g.today];
  return `
  <div class="hello"><div><small>${now.getMonth() + 1}월 ${now.getDate()}일 ${WD[now.getDay()]}요일</small><h2>${g.over.length ? `처리할 폐기가 <em>${g.over.length}건</em> 있어요` : hotAll.length ? `오늘 폐기 예정 <em>${hotAll.length}건</em>` : "오늘 폐기할 상품이 없어요 👍"}</h2></div></div>
  ${next ? `<div class="next lv-${info(next, now).lv}" data-item="${next.id}"><span>다음 폐기</span><b>${cat(next.category).e} ${esc(next.name)}</b><em>${expLabel(next).big}</em><small>${next.has_time ? hm(new Date(next.expires_at)) : md(new Date(next.expires_at))} · ${esc(next.location || "")} ${next.qty}개</small></div>` : ""}
  <div class="tiles">
    ${tile("over", "기한 지남", g.over.length, g.over.length ? "바로 빼 주세요" : "")}
    ${tile("today", "오늘", hotAll.length, g.hot.length ? `${S.set.leadMin < 60 ? S.set.leadMin + "분" : S.set.leadMin / 60 + "시간"} 안 ${g.hot.length}` : "")}
    ${tile("tmr", "내일", g.tmr.length, "")}
    ${tile("soon", "곧 끝남", g.soon.length, "분류별 기준")}
  </div>
  ${g.over.length ? `<div class="bulk"><span>기한 지난 ${g.over.length}건을 한 번에</span><button class="btn red sm" data-act="bulk-waste">모두 폐기 처리</button></div>` : ""}
  ${sec("over", "기한 지남 · 진열대에서 빼기", g.over)}
  ${sec("today", "오늘 폐기", hotAll, "할인 스티커는 카드 → 할인")}
  ${sec("tmr", "내일 폐기", g.tmr)}
  ${sec("soon", "곧 끝남", g.soon, "앞으로 당겨 진열 · 기준은 설정에서")}
  ${!g.over.length && !hotAll.length && !g.tmr.length && !g.soon.length ? `<p class="calm">곧 끝나는 상품이 없어요. 전체 재고는 <a href="#" data-view="list">재고</a> 탭에서 볼 수 있어요.</p>` : ""}`;
}
function emptyHtml(){
  return `<div class="empty"><div class="em-ic">🧾</div><h2>아직 등록된 상품이 없어요</h2>
  <p>검수할 때 바코드를 찍고 유통기한만 고르면<br>폐기 시간이 다가올 때 먼저 알려 드려요.</p>
  <button class="btn primary" data-act="add">＋ 첫 상품 등록</button>
  ${shared() ? `<p class="note small">매장 재고는 모든 직원 기기에 보여요. 둘러보기 예시는 '매장 없이 이 기기에서만 쓰기'에서 넣을 수 있어요.</p>` : `<button class="btn ghost" data-act="demo">예시 데이터로 둘러보기</button>`}</div>`;
}

function listHtml(){
  let A = active();
  const q = S.q.trim().toLowerCase();
  if (q) A = A.filter(x => (x.name || "").toLowerCase().includes(q) || (x.barcode || "").includes(q));
  if (S.fCat) A = A.filter(x => x.category === S.fCat);
  if (S.fLoc) A = A.filter(x => x.location === S.fLoc);
  if (S.fPer) A = A.filter(x => info(x).dd <= S.fPer);
  A.sort(S.sort === "name" ? (a, b) => a.name.localeCompare(b.name, "ko") || byExp(a, b) : S.sort === "new" ? (a, b) => (b.created_at || "").localeCompare(a.created_at || "") : byExp);
  const used = new Set(active().map(x => x.category));
  return `
  <div class="bar">
    <input id="q" type="search" placeholder="상품명·바코드 검색" value="${esc(S.q)}" autocomplete="off">
    <select id="f-loc"><option value="">모든 위치</option>${S.set.locs.map(l => `<option ${S.fLoc === l ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>
    <select id="f-sort"><option value="exp" ${S.sort === "exp" ? "selected" : ""}>기한 빠른 순</option><option value="name" ${S.sort === "name" ? "selected" : ""}>이름 순</option><option value="new" ${S.sort === "new" ? "selected" : ""}>최근 등록 순</option></select>
  </div>
  <div class="seg sm">${[[0, "전체"], [7, "7일 안"], [30, "30일 안"], [90, "90일 안"]].map(([d, t]) => `<button class="${S.fPer === d ? "on" : ""}" data-fper="${d}">${t}</button>`).join("")}</div>
  <div class="chips scroll"><button class="chip ${!S.fCat ? "on" : ""}" data-fcat="">전체 ${active().length}</button>${CATS.filter(c => used.has(c.k)).map(c => `<button class="chip ${S.fCat === c.k ? "on" : ""}" data-fcat="${c.k}">${c.e} ${c.n} ${active().filter(x => x.category === c.k).length}</button>`).join("")}</div>
  ${A.length ? `<div class="cards">${A.map(x => card(x)).join("")}</div>` : `<p class="calm">${active().length ? "조건에 맞는 상품이 없어요." : "등록된 재고가 없어요. 아래 ＋등록을 눌러 시작해요."}</p>`}`;
}

function checkHtml(){
  const A = active().sort(byExp), now = new Date();
  if (!A.length) return emptyHtml();
  const isT = x => x.checked_at && calDiff(new Date(x.checked_at), now) === 0;
  const done = A.filter(isT).length;
  const locs = [...S.set.locs, ...new Set(A.map(x => x.location).filter(l => l && !S.set.locs.includes(l)))];
  const grp = locs.map(l => [l, A.filter(x => x.location === l)]).concat([["위치 없음", A.filter(x => !x.location)]]).filter(([, a]) => a.length);
  return `
  <div class="chk-head"><div><h2>순회 점검</h2><p class="note">매장을 돌며 상품이 실제로 있는지, 앞으로 당겨 놨는지 확인해요. 체크는 오늘만 유지돼요.</p></div>
  <div class="prog"><b>${done}</b>/${A.length}<i style="--p:${A.length ? done / A.length : 0}"></i></div></div>
  ${grp.map(([l, a]) => `<section class="sec"><h3>${esc(l)} <small>${a.filter(isT).length}/${a.length}</small><button class="link" data-chkall="${esc(l)}">모두 확인</button></h3>
  <div class="cards">${a.map(x => `<div class="chk-row ${isT(x) ? "done" : ""}"><button class="chk" data-chk="${x.id}" aria-label="확인">${isT(x) ? "✓" : ""}</button>${card(x)}</div>`).join("")}</div></section>`).join("")}`;
}

function statsHtml(){
  const days = S.statDays, from = addDays(dayStart(new Date()), -(days - 1)), fromIso = from.toISOString();
  const closed = items().filter(x => x.status !== "active" && x.done_at && x.done_at >= fromIso);
  const W = closed.filter(x => x.status === "waste"), SD = closed.filter(x => x.status === "sold");
  const q = a => a.reduce((t, x) => t + (x.qty || 0), 0);
  const v = a => a.reduce((t, x) => t + (x.qty || 0) * (x.price || 0), 0);
  const wq = q(W), sq = q(SD), rate = wq + sq ? wq / (wq + sq) : 0;
  // 날짜별 폐기 막대
  const daysArr = Array.from({ length: days }, (_, i) => addDays(from, i));
  const per = daysArr.map(d => q(W.filter(x => calDiff(d, new Date(x.done_at)) === 0)));
  const mx = Math.max(1, ...per);
  // 분류별 · 상품별
  const byCat = CATS.map(c => [c, q(W.filter(x => x.category === c.k)), v(W.filter(x => x.category === c.k))]).filter(r => r[1]).sort((a, b) => b[1] - a[1]);
  const prod = {};
  closed.forEach(x => { const k = x.name; prod[k] = prod[k] || { n: k, c: x.category, w: 0, s: 0, v: 0 }; if (x.status === "waste") { prod[k].w += x.qty; prod[k].v += x.qty * (x.price || 0); } if (x.status === "sold") prod[k].s += x.qty; });
  const top = Object.values(prod).filter(p => p.w).sort((a, b) => b.w - a.w).slice(0, 8);
  const tips = Object.values(prod).filter(p => p.w >= 2 && p.w / (p.w + p.s) >= 0.3).sort((a, b) => b.w / (b.w + b.s) - a.w / (a.w + a.s)).slice(0, 4);
  const log = closed.slice().sort((a, b) => b.done_at.localeCompare(a.done_at)).slice(0, 40);
  return `
  <div class="seg">${[7, 30, 90].map(d => `<button class="${days === d ? "on" : ""}" data-sdays="${d}">${d}일</button>`).join("")}</div>
  <div class="kpis">
    <div class="kpi red"><span>폐기</span><b>${wq.toLocaleString()}<small>개</small></b><small>${v(W) ? won(v(W)) : "가격을 넣으면 금액도 보여요"}</small></div>
    <div class="kpi"><span>판매 처리</span><b>${sq.toLocaleString()}<small>개</small></b><small>${v(SD) ? won(v(SD)) : "&nbsp;"}</small></div>
    <div class="kpi blue"><span>폐기율</span><b>${Math.round(rate * 100)}<small>%</small></b><small>판매로 표시한 것 대비</small></div>
  </div>
  <section class="panel"><h3>날짜별 폐기 수량</h3>
    <div class="bars" style="--n:${days}">${per.map((n, i) => `<i style="--h:${n / mx}" title="${md(daysArr[i])} · ${n}개" class="${calDiff(daysArr[i], new Date()) === 0 ? "now" : ""}">${days <= 7 && n ? `<em>${n}</em>` : ""}</i>`).join("")}</div>
    <div class="bars-x">${days <= 7 ? daysArr.map(d => `<span>${WD[d.getDay()]}</span>`).join("") : `<span>${md(from)}</span><span>오늘</span>`}</div>
  </section>
  ${tips.length ? `<section class="panel tip"><h3>💡 발주를 줄여 볼 상품</h3><p class="note">최근 ${days}일 동안 들어온 것 중 30% 넘게 폐기됐어요.</p>${tips.map(p => `<div class="trow"><span>${cat(p.c).e} ${esc(p.n)}</span><b>${Math.round(p.w / (p.w + p.s) * 100)}%</b><small>폐기 ${p.w} · 판매 ${p.s}</small></div>`).join("")}</section>` : ""}
  <div class="two">
    <section class="panel"><h3>분류별 폐기</h3>${byCat.length ? byCat.map(([c, n, val]) => `<div class="hrow"><span>${c.e} ${c.n}</span><i style="--w:${n / byCat[0][1]}"></i><b>${n}개</b>${val ? `<small>${won(val)}</small>` : ""}</div>`).join("") : `<p class="note">이 기간에 폐기한 상품이 없어요.</p>`}</section>
    <section class="panel"><h3>많이 버린 상품</h3>${top.length ? top.map((p, i) => `<div class="trow"><span><em>${i + 1}</em> ${cat(p.c).e} ${esc(p.n)}</span><b>${p.w}개</b><small>${p.v ? won(p.v) : ""}</small></div>`).join("") : `<p class="note">아직 기록이 없어요.</p>`}</section>
  </div>
  <section class="panel"><h3>처리 기록 <small class="note">최근 40건 · 눌러서 되돌리기</small></h3>
    ${log.length ? log.map(x => `<button class="lrow" data-reopen="${x.id}"><span class="st st-${x.status}">${STATUS[x.status][1]} ${STATUS[x.status][0]}</span><span>${cat(x.category).e} ${esc(x.name)} <small>${x.qty}개</small></span><small>${md(new Date(x.done_at))} ${hm(new Date(x.done_at))}${x.done_by ? `<br>${esc(who(x.done_by))}` : x.created_by === DEMO ? "<br>예시" : ""}</small></button>`).join("") : `<p class="note">판매·폐기·반품 처리한 기록이 여기에 쌓여요.</p>`}
  </section>`;
}

function setupHtml(){
  const inv = new URLSearchParams(location.search).get("store") || "";
  const tab = S.setupTab || (inv ? "join" : "join");
  return `<div class="login"><div class="lg-card">
    <div class="logo big">신선<b>체크</b></div>
    <p class="note">편의점 유통기한·폐기 시간 관리<br>같은 <b>매장 코드</b>를 넣은 직원끼리 재고를 함께 봐요. 로그인은 없어요.</p>
    <div class="seg wide">${[["join", "매장 코드로 들어가기"], ["new", "새 매장 만들기"]].map(([k, t]) => `<button class="${tab === k ? "on" : ""}" data-setup="${k}">${t}</button>`).join("")}</div>
    ${tab === "join" ? `
    <form id="join-f">
      <label class="fl">매장 코드<input id="j-code" value="${esc(inv)}" placeholder="점장님·동료에게 받은 코드" autocapitalize="characters" autocomplete="off" required></label>
      <label class="fl">내 이름<input id="j-me" value="${esc(S.me)}" placeholder="예: 민준 (누가 등록·폐기했는지 보여요)" maxlength="12" required></label>
      <button class="btn primary wide" type="submit">들어가기</button>
    </form>` : `
    <form id="new-f">
      <label class="fl">매장 이름<input id="n-name" placeholder="예: ○○역점" maxlength="20" required></label>
      <label class="fl">매장 코드 <small>(다른 직원이 이 코드로 들어와요)</small><div class="ig"><input id="n-code" value="${S.newCode || (S.newCode = makeCode())}" autocapitalize="characters" autocomplete="off" required><button type="button" class="btn ghost" data-act="new-code">다시</button></div></label>
      <label class="fl">내 이름<input id="n-me" value="${esc(S.me)}" placeholder="예: 민준" maxlength="12" required></label>
      <button class="btn primary wide" type="submit">만들기</button>
      <p class="note small">코드를 아는 사람은 누구나 이 매장 재고를 보고 고칠 수 있어요. 짐작하기 어려운 코드로 두고, 함께 일하는 직원에게만 알려 주세요.</p>
    </form>`}
    <button class="btn ghost wide" data-act="local">매장 없이 이 기기에서만 쓰기</button>
  </div></div>`;
}
function makeCode(){   // 헷갈리는 글자(0/O, 1/I/L) 뺀 10자리
  const A = "ABCDEFGHJKMNPQRSTUVWXYZ23456789", r = crypto.getRandomValues(new Uint8Array(10));
  const c = [...r].map(b => A[b % A.length]).join("");
  return `${c.slice(0, 4)}-${c.slice(4, 7)}-${c.slice(7)}`;
}
async function enterStore(store, code, me){
  const D0 = demoRows(), dIds = new Set(D0.its.map(x => x.id));
  const localN = items().filter(x => !dIds.has(x.id) && !LS.get("fc:demo", []).includes("items:" + x.id)).length;
  D0.its.forEach(x => delete S.db.items[x.id]); D0.ps.forEach(p => delete S.db.products[p.id]);
  // 예시 데이터는 버리고, 이 기기에만 적어 둔 게 있으면 매장에 올릴지 물어봐요
  LS.get("fc:demo", []).forEach(k => { const [kind, id] = k.split(":"); delete S.db[kind][id]; }); LS.set("fc:demo", []);
  const upload = localN && confirm(`이 기기에만 적어 둔 기록 ${localN}건이 있어요. '${store.name}' 매장에 함께 올릴까요?\n(취소하면 이 기기 기록은 지워요)`);
  if (!upload) S.db = { products: {}, items: {} };
  S.store = { code, id: store.id, name: store.name }; S.me = me; S.mode = "";
  LS.set("fc:store", S.store); LS.set("fc:me", me); LS.set("fc:mode", ""); LS.set("fc:since", null);
  S.ob = {};
  if (upload) { Object.values(S.db.products).forEach(r => S.ob["products:" + r.id] = { kind: "products", id: r.id }); Object.values(S.db.items).forEach(r => S.ob["items:" + r.id] = { kind: "items", id: r.id }); }
  saveDB(); saveOB();
  if (location.search) history.replaceState(null, "", location.pathname);
  render(); await flush(); await pull(); subscribe(); render();
  toast(`${store.name}에 들어왔어요`);
}

// ---------- 창(모달) ----------
function openModal(html, kind){
  const m = $("#modal"), box = m.querySelector(".mbox");
  if (box && S.modal && S.modal === (kind || "x")) { const st = box.scrollTop; box.innerHTML = html; box.scrollTop = st; return; }   // 같은 창이면 내용만 바꿔요 (깜빡임·스크롤 튐 없이)
  S.modal = kind || "x";
  m.innerHTML = `<div class="mbg" data-act="close-bg"></div><div class="mbox ${kind || ""}" role="dialog">${html}</div>`;
  m.classList.add("on"); document.body.classList.add("lock");
}
function closeModal(){
  stopScan();
  S.modal = null; S.cur = null; S.form = null;
  const m = $("#modal"); m.classList.remove("on"); m.innerHTML = ""; document.body.classList.remove("lock");
  render();
}

// 상품 카드 → 처리
function openItem(id){
  const x = S.db.items[id]; if (!x) return closeModal();
  S.cur = id;
  const c = cat(x.category), I = info(x), L = expLabel(x, I);
  openModal(`
    <div class="ih lv-${I.lv}"><span class="ce big">${c.e}</span><div><h2>${esc(x.name)}</h2><small>${c.n}${x.barcode ? ` · ${esc(x.barcode)}` : ""}</small></div></div>
    <div class="ibox lv-${I.lv}"><div><span>유통기한</span><b>${L.big}</b><small>${I.e.getFullYear()}.${pad(I.e.getMonth() + 1)}.${pad(I.e.getDate())} (${WD[I.e.getDay()]})${x.has_time ? " " + hm(I.e) : ""}</small></div>
      <div><span>위치 · 수량</span><b>${x.qty}개</b><small>${esc(x.location || "위치 없음")}</small></div></div>
    ${x.status !== "active" ? `<p class="note">이미 <b>${STATUS[x.status][0]}</b> 처리됐어요 (${md(new Date(x.done_at))} ${hm(new Date(x.done_at))}).</p><div class="row wrap"><button class="btn ghost" data-act="reopen" data-id="${x.id}">↺ 다시 재고로</button><button class="btn ghost danger-t" data-act="del-log" data-id="${x.id}">기록 삭제</button><span class="sp"></span><button class="btn" data-act="close">닫기</button></div>` : `
    <div class="qty-pick"><span>처리할 수량</span><div class="stepper"><button data-q="-1">−</button><input id="dq" type="number" inputmode="numeric" min="1" max="${x.qty}" value="${x.qty}"><button data-q="1">＋</button></div><small>전체 ${x.qty}개 중</small></div>
    <div class="acts">
      <button class="act sold" data-done="sold"><i>✓</i>판매됨</button>
      <button class="act waste" data-done="waste"><i>🗑</i>폐기</button>
      <button class="act ret" data-done="return"><i>↩</i>반품</button>
    </div>
    <div class="row wrap">
      <button class="chip ${x.discount ? "on" : ""}" data-act="discount">🏷 마감 할인${x.discount ? " 붙임" : ""}</button>
      <button class="chip" data-act="edit">✎ 수정</button>
      <button class="chip" data-act="dup">＋ 같은 상품 더 등록</button>
      <span class="sp"></span>
      <button class="chip danger" data-act="del">삭제</button>
    </div>`}
    ${x.note ? `<p class="note">📝 ${esc(x.note)}</p>` : ""}
    <p class="note small who">${x.created_at ? `등록 ${md(new Date(x.created_at))} ${hm(new Date(x.created_at))}${x.created_by ? " · " + esc(who(x.created_by)) : ""}` : ""}${x.updated_by && x.updated_by !== x.created_by ? ` · 마지막 수정 ${esc(x.updated_by)}` : ""}${x.done_by ? ` · ${STATUS[x.status] ? STATUS[x.status][0] : "처리"} ${esc(x.done_by)}` : ""}</p>`, "item");
}
function doneItem(kind){
  const x = S.db.items[S.cur]; if (!x) return;
  const n = Math.max(1, Math.min(x.qty, parseInt($("#dq").value, 10) || x.qty));
  const now = new Date().toISOString(), before = { ...x };
  let closedId = x.id;
  if (n < x.qty) {   // 일부만 → 처리한 만큼 새 줄로 떼어 기록
    const part = { ...x, id: uid(), qty: n, status: kind, done_at: now, done_by: S.me || null, created_at: now };
    closedId = part.id; put("items", part);
    put("items", { ...x, qty: x.qty - n });
  } else put("items", { ...x, status: kind, done_at: now, done_by: S.me || null });
  closeModal();
  toast(`${x.name} ${n}개 ${STATUS[kind][0]} 처리`, () => {
    if (closedId !== before.id) put("items", { ...S.db.items[closedId], deleted: true });
    put("items", before); render();
  });
}

// 등록·수정 창
function blankForm(base){
  const c = base && base.category ? base.category : S.set.lastCat || "snack";
  return { id: null, barcode: "", name: "", category: c, qty: 1, location: S.set.lastLoc || S.set.locs[0], price: "", note: "", date: ymd(addDays(new Date(), cat(c).d)), time: "", has_time: !!cat(c).fresh, ...(base || {}) };
}
function openForm(f){
  S.form = f;
  const isEdit = !!f.id, prods = products().sort((a, b) => a.name.localeCompare(b.name, "ko"));
  const fresh = !!cat(f.category).fresh || cat(f.category).d <= 10;
  const dq = fresh ? [["d", 0, "오늘"], ["d", 1, "내일"], ["d", 2, "+2일"], ["d", 3, "+3일"], ["d", 7, "+7일"]] : [["d", 7, "+7일"], ["m", 1, "+1달"], ["m", 3, "+3달"], ["m", 6, "+6달"], ["m", 12, "+1년"]];
  const P = f.product_id && S.db.products[f.product_id];
  openModal(`
  <h2>${isEdit ? "재고 수정" : "상품 등록"}</h2>
  <form id="item-f" autocomplete="off">
    <label class="fl">바코드<div class="ig"><input id="f-bc" inputmode="numeric" placeholder="숫자 입력 또는 스캔" value="${esc(f.barcode)}"><button type="button" class="btn sky" data-act="scan">📷 스캔</button></div></label>
    <div id="scanbox"></div>
    <label class="fl">상품명<input id="f-name" list="prod-dl" placeholder="예: 김치볶음밥 도시락" value="${esc(f.name)}" required></label>
    <datalist id="prod-dl">${prods.map(p => `<option value="${esc(p.name)}">${p.barcode ? esc(p.barcode) : ""}</option>`).join("")}</datalist>
    <div id="f-known">${P ? knownHtml(P) : ""}</div>
    <div class="fl"><span>분류</span><div class="chips wrap" id="f-cats">${CATS.map(c => `<button type="button" class="chip ${f.category === c.k ? "on" : ""}" data-cat="${c.k}">${c.e} ${c.n}</button>`).join("")}</div></div>
    <div class="fl"><span>유통기한 ${f.has_time ? "· 폐기 시각" : ""}</span>
      <div class="chips" id="f-dq">${dq.map(([u, n, t]) => `<button type="button" class="chip ${f.date === quickDate(u, n) ? "on" : ""}" data-dq="${u}${n}">${t}</button>`).join("")}</div>
      <div class="ig dt"><input id="f-dnum" inputmode="numeric" maxlength="8" placeholder="숫자로: 270315" title="표시된 날짜를 6자리(YYMMDD)나 8자리로"><input id="f-date" type="date" value="${f.date}" required><input id="f-time" type="time" value="${f.time}" ${f.has_time ? "" : "hidden"}><label class="tgl"><input type="checkbox" id="f-ht" ${f.has_time ? "checked" : ""}> 시각까지</label></div>
      ${f.has_time ? `<div class="chips" id="f-tq">${["00:00", "06:00", "09:00", "12:00", "15:00", "18:00", "21:00", "23:59"].map(t => `<button type="button" class="chip sm ${f.time === t ? "on" : ""}" data-tq="${t}">${t}</button>`).join("")}</div>` : ""}
      <small class="note" id="f-explbl">${expPreview(f)}</small>
    </div>
    <div class="two-f">
      <div class="fl"><span>수량</span><div class="stepper"><button type="button" data-fq="-1">−</button><input id="f-qty" type="number" inputmode="numeric" min="1" value="${f.qty}"><button type="button" data-fq="1">＋</button></div></div>
      <label class="fl"><span>판매가 <small>(선택)</small></span><input id="f-price" type="number" inputmode="numeric" placeholder="원" value="${esc(f.price)}"></label>
    </div>
    <div class="fl"><span>위치</span><div class="chips wrap" id="f-locs">${S.set.locs.map(l => `<button type="button" class="chip ${f.location === l ? "on" : ""}" data-loc="${esc(l)}">${esc(l)}</button>`).join("")}</div></div>
    <label class="fl"><span>메모 <small>(선택)</small></span><input id="f-note" placeholder="예: 2층 선반 뒤쪽" value="${esc(f.note)}"></label>
    <div class="row end">${isEdit ? `<button type="button" class="btn ghost" data-act="close">취소</button><button class="btn primary" type="submit">저장</button>` : `<button type="button" class="btn ghost" data-act="save-more">저장하고 계속</button><button class="btn primary" type="submit">저장</button>`}</div>
  </form>`, "form");
}
function quickDate(u, n){ const d = new Date(); if (u === "m") { const day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + n); d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); } else d.setDate(d.getDate() + n); return ymd(d); }
function parseDnum(v){
  const s = v.replace(/\D/g, ""); let y, m, d;
  if (s.length === 6) { y = 2000 + +s.slice(0, 2); m = +s.slice(2, 4); d = +s.slice(4, 6); }
  else if (s.length === 8) { y = +s.slice(0, 4); m = +s.slice(4, 6); d = +s.slice(6, 8); }
  else return null;
  const x = new Date(y, m - 1, d);
  return x.getMonth() === m - 1 && x.getDate() === d ? ymd(x) : null;
}
function knownHtml(p){
  const L = [];
  if (p.shelf_days != null) L.push(`보통 <b>${p.shelf_days === 0 ? "당일" : p.shelf_days + "일"}</b>${p.shelf_hour != null ? ` ${pad(p.shelf_hour)}시` : ""}`);
  if (p.price) L.push(won(p.price));
  const last = items().filter(x => x.product_id === p.id && x.status === "waste").length;
  if (last) L.push(`지금까지 폐기 ${last}번`);
  return `<div class="known">📦 아는 상품이에요 · ${L.join(" · ") || cat(p.category).n}${p.shelf_days != null ? ` <button type="button" class="chip sm" data-act="same-shelf">지난번처럼</button>` : ""}</div>`;
}
function readForm(){
  const f = S.form; if (!f) return;
  const g = id => document.getElementById(id);
  if (g("f-bc")) f.barcode = g("f-bc").value.trim();
  if (g("f-name")) f.name = g("f-name").value.trim();
  if (g("f-date")) f.date = g("f-date").value;
  if (g("f-time")) f.time = g("f-time").value;
  if (g("f-qty")) f.qty = Math.max(1, parseInt(g("f-qty").value, 10) || 1);
  if (g("f-price")) f.price = g("f-price").value;
  if (g("f-note")) f.note = g("f-note").value;
  return f;
}
function expAt(f){
  if (!f.date) return null;
  const [y, m, d] = f.date.split("-").map(Number);
  const [hh, mm] = f.has_time && f.time ? f.time.split(":").map(Number) : [23, 59];
  return new Date(y, m - 1, d, hh, mm, f.has_time && f.time ? 0 : 59);
}
function expPreview(f){
  const e = expAt(f); if (!e) return "";
  const L = expLabel({ expires_at: e.toISOString(), has_time: f.has_time && !!f.time });
  return `→ ${L.big} · ${L.small}${f.has_time && !f.time ? " · 시각을 고르면 시간까지 알려 드려요" : ""}`;
}
function findProduct(f){
  const ps = products();
  return (f.barcode && ps.find(p => p.barcode === f.barcode)) || ps.find(p => p.name === f.name) || null;
}
function applyProduct(p){
  const f = S.form; if (!f || !p) return;
  f.product_id = p.id; f.name = p.name; f.category = p.category; if (p.barcode) f.barcode = p.barcode;
  if (p.price && !f.price) f.price = p.price;
  f.has_time = !!cat(p.category).fresh || p.shelf_hour != null;
  if (!f.id && p.shelf_days != null) { f.date = ymd(addDays(new Date(), p.shelf_days)); if (p.shelf_hour != null) f.time = pad(p.shelf_hour) + ":00"; }
  openForm(f);
}
function saveForm(more){
  const f = readForm();
  if (!f.name) { toast("상품명을 적어 주세요"); $("#f-name").focus(); return; }
  const e = expAt(f); if (!e) { toast("유통기한을 골라 주세요"); return; }
  const hasTime = f.has_time && !!f.time, price = f.price ? parseInt(f.price, 10) : null;
  // 상품 사전 갱신
  let p = findProduct(f);
  const shelf = calDiff(new Date(), e);
  p = { ...(p || { id: uid(), deleted: false }), name: f.name, barcode: f.barcode || (p && p.barcode) || null, category: f.category, price: price ?? (p && p.price) ?? null, shelf_days: f.id ? (p && p.shelf_days) ?? shelf : shelf, shelf_hour: hasTime ? e.getHours() : null };
  put("products", p);
  const now = new Date().toISOString();
  const base = f.id ? S.db.items[f.id] : { id: uid(), status: "active", discount: false, created_at: now, created_by: S.me || null, deleted: false };
  put("items", { ...base, product_id: p.id, barcode: f.barcode || null, name: f.name, category: f.category, price, qty: f.qty, location: f.location || null, expires_at: e.toISOString(), has_time: hasTime, note: f.note || null });
  S.set.lastLoc = f.location; S.set.lastCat = f.category; saveSet();
  if (more) {
    toast(`${f.name} ${f.qty}개 등록 · 다음 상품`);
    openForm(blankForm({ category: f.category, location: f.location, date: f.date, time: f.time, has_time: f.has_time }));
    setTimeout(() => { const b = $("#f-bc"); if (b) b.focus(); }, 50);
  } else { closeModal(); toast(f.id ? "수정했어요" : `${f.name} ${f.qty}개 등록했어요`); }
}

// ---------- 바코드 스캔 ----------
let scan = null;
async function detector(){
  if ("BarcodeDetector" in window) { try { const fm = await BarcodeDetector.getSupportedFormats(); if (fm.includes("ean_13")) return new BarcodeDetector({ formats: ["ean_13", "ean_8", "upc_a", "upc_e", "code_128"] }); } catch (e) {} }
  if (!window.BarcodeDetectionAPI) await new Promise((ok, no) => { const s = document.createElement("script"); s.src = "vendor/zxing/barcode-detector.js"; s.onload = ok; s.onerror = no; document.head.appendChild(s); });
  const A = window.BarcodeDetectionAPI;
  A.prepareZXingModule({ overrides: { locateFile: (p, pre) => p.endsWith(".wasm") ? new URL("vendor/zxing/zxing_reader.wasm", location.href).href : pre + p } });
  return new A.BarcodeDetector({ formats: ["ean_13", "ean_8", "upc_a", "upc_e", "code_128"] });
}
async function startScan(){
  if (scan) return stopScan();
  const box = $("#scanbox"); if (!box) return;
  box.innerHTML = `<div class="scan"><video playsinline muted></video><i class="scan-line"></i><button type="button" class="ib close" data-act="scan">✕</button><small>바코드를 네모 안에 맞춰 주세요</small></div>`;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 } }, audio: false });
    const v = box.querySelector("video"); v.srcObject = stream; await v.play();
    scan = { stream, on: true };
    const det = await detector();
    const tick = async () => {
      if (!scan || !scan.on) return;
      try {
        const r = await det.detect(v);
        if (r && r.length) { onCode(r[0].rawValue); return; }
      } catch (e) {}
      setTimeout(tick, 180);
    };
    tick();
  } catch (e) {
    stopScan();
    toast(e && e.name === "NotAllowedError" ? "카메라 권한이 필요해요 (설정 → Safari → 카메라)" : "카메라를 열지 못했어요. 바코드 숫자를 직접 적어 주세요");
  }
}
function stopScan(){
  if (scan) { scan.on = false; scan.stream && scan.stream.getTracks().forEach(t => t.stop()); scan = null; }
  const box = $("#scanbox"); if (box) box.innerHTML = "";
}
function onCode(code){
  stopScan();
  if (navigator.vibrate) navigator.vibrate(60);
  readForm(); S.form.barcode = code;
  const p = products().find(x => x.barcode === code);
  if (p) { applyProduct(p); toast(`${p.name} — 유통기한만 확인해요`); }
  else { openForm(S.form); toast("처음 보는 상품이에요. 이름을 적어 주세요"); setTimeout(() => { const n = $("#f-name"); if (n) n.focus(); }, 60); }
}

// ---------- 설정 ----------
function settingsHtml(){
  const n = items().length;
  return `<h2>설정</h2>
  ${S.store ? `<div class="store-box"><div><small>매장</small><input id="s-store" value="${esc(S.store.name)}" maxlength="20"></div>
    <div><small>매장 코드</small><b class="code">${esc(S.store.code)}</b></div>
    <div class="row wrap"><button class="chip" data-act="invite">📤 초대 링크 보내기</button><button class="chip" data-act="copy-code">코드 복사</button><button class="chip" data-act="sync-now">↻ 지금 맞추기</button></div>
    <small class="note">${S.sync === "err" ? `⚠︎ ${esc(S.syncErr || "동기화 오류")}` : Object.keys(S.ob).length ? `올릴 변경 ${Object.keys(S.ob).length}건 대기 중` : "다른 직원 기기와 맞춰져 있어요"}</small></div>` : `<div class="store-box"><small class="note">지금은 이 기기에만 저장하고 있어요. 매장 코드를 만들거나 받으면 직원끼리 함께 볼 수 있어요.</small><div class="row"><button class="btn primary sm" data-act="to-setup">매장 코드 설정</button></div></div>`}
  <div class="srow"><span>내 이름<small class="note">등록·폐기·점검할 때 함께 기록돼요</small></span><input id="s-me" value="${esc(S.me)}" maxlength="12" placeholder="예: 민준"></div>
  <div class="srow"><span>'곧 폐기' 기준<small class="note">이 시간 안에 끝나는 상품을 빨갛게, 알림도 이때</small></span><select id="s-lead">${[30, 60, 120, 180].map(m => `<option value="${m}" ${S.set.leadMin === m ? "selected" : ""}>${m < 60 ? m + "분" : m / 60 + "시간"} 전</option>`).join("")}</select></div>
  <details class="srow col warn-set"><summary><span>'곧 끝남' 기준 (분류별)<small class="note">유통기한이 이 날짜 안으로 들어오면 오늘 화면에 모아 보여요</small></span></summary>
    <div class="warn-grid">${CATS.filter(c => !c.fresh).map(c => `<label><span>${c.e} ${c.n}</span><select data-warn="${c.k}">${[1, 2, 3, 5, 7, 14, 30, 60, 90].map(d => `<option value="${d}" ${warnDays(c.k) === d ? "selected" : ""}>${d}일 전</option>`).join("")}</select></label>`).join("")}</div>
    <small class="note">도시락·김밥·샌드위치·샐러드는 위의 '곧 폐기' 시간 기준을 따라요.</small></details>
  <div class="srow"><span>앱을 열어 둘 때 알림<small class="note">화면 안내·진동으로 곧 폐기·기한 지남을 알려 드려요</small></span><button class="chip ${S.set.notify ? "on" : ""}" data-act="notify">${S.set.notify ? "켜짐" : "꺼짐"}</button></div>
  ${pushHtml()}
  <div class="srow col"><span>진열 위치<small class="note">쉼표로 구분해요</small></span><input id="s-locs" value="${esc(S.set.locs.join(", "))}"></div>
  <div class="srow"><span>데이터<small class="note">재고 ${active().length}건 · 전체 기록 ${n}건</small></span><span><button class="chip" data-act="export">CSV 내보내기</button> <button class="chip" data-act="backup">백업(JSON)</button> <label class="chip">불러오기<input type="file" id="s-import" accept=".json,application/json" hidden></label></span></div>
  ${(() => { const D = demoRows(); return D.its.length || D.ps.length ? `<div class="srow"><span>예시 데이터<small class="note">둘러보기로 넣은 재고·기록 ${D.its.length}건${shared() ? " · 매장의 모든 기기에서 지워져요" : ""}</small></span><button class="chip danger" data-act="demo-clear">모두 지우기</button></div>` : ""; })()}
  ${S.store ? `<div class="srow"><span>이 기기에서 매장 나가기<small class="note">매장 데이터는 그대로 남아요. 코드로 다시 들어올 수 있어요</small></span><button class="chip danger" data-act="leave">나가기</button></div>` : ""}
  <p class="note small">유통기한 정보는 상품 표시를 기준으로 직접 확인해 주세요. 이 앱은 매장 시스템(POS)과 연결돼 있지 않은 개인 메모용이에요.</p>
  <div class="row end"><button class="btn primary" data-act="save-set">완료</button></div>`;
}
function saveSettings(){
  S.set.leadMin = +$("#s-lead").value;
  if ($("#p-hot")) Object.assign(S.set.push, { hot: $("#p-hot").checked, over: $("#p-over").checked, daily: $("#p-daily").checked, daily_time: $("#p-dtime").value || "08:00", from: $("#p-from").value, to: $("#p-to").value });
  document.querySelectorAll("[data-warn]").forEach(el => { S.set.warn[el.dataset.warn] = +el.value; });
  const me = $("#s-me").value.trim(); if (me) { S.me = me; LS.set("fc:me", me); }
  const sn = $("#s-store") && $("#s-store").value.trim();
  if (S.store && sn && sn !== S.store.name) { S.store.name = sn; LS.set("fc:store", S.store); sb.rpc("cvs_store_rename", { p_code: S.store.code, p_name: sn }).then(({ error }) => { if (!error) ping(); }); }
  const locs = $("#s-locs").value.split(",").map(s => s.trim()).filter(Boolean);
  S.set.locs = locs.length ? [...new Set(locs)] : DEF_LOCS;
  saveSet(); syncPushPrefs(); closeModal(); toast("저장했어요");
}
function download(name, text, type){
  const a = document.createElement("a"), url = URL.createObjectURL(new Blob([text], { type }));
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000);
}
function exportCsv(){
  const rows = [["상태", "상품명", "분류", "바코드", "수량", "위치", "유통기한", "가격", "처리일시", "메모"]];
  items().sort(byExp).forEach(x => rows.push([x.status === "active" ? "재고" : STATUS[x.status][0], x.name, cat(x.category).n, x.barcode || "", x.qty, x.location || "", (() => { const e = new Date(x.expires_at); return `${ymd(e)}${x.has_time ? " " + hm(e) : ""}`; })(), x.price || "", x.done_at ? `${ymd(new Date(x.done_at))} ${hm(new Date(x.done_at))}` : "", x.note || ""]));
  download(`신선체크-${ymd(new Date())}.csv`, "﻿" + rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n"), "text/csv");
}
async function importJson(file){
  if (!file) return;
  let J; try { J = JSON.parse(await file.text()); } catch (e) { toast("파일을 읽지 못했어요"); return; }
  if (!J || J.app !== "freshcheck") { toast("신선체크 백업 파일이 아니에요"); return; }
  if (!confirm(`상품 ${Object.keys(J.products || {}).length}개 · 재고 기록 ${Object.keys(J.items || {}).length}건을 합칠까요?\n지금 데이터는 지우지 않아요.`)) return;
  Object.values(J.products || {}).forEach(r => put("products", r));
  Object.values(J.items || {}).forEach(r => put("items", r));
  closeModal(); toast("불러왔어요");
}

// ---------- 예시 데이터 ----------
function demo(){
  const ids = [], P = (k, r) => { ids.push(k + ":" + r.id); if (k === "items") r.created_by = DEMO; put(k, r); if (k === "products") { r.updated_by = DEMO; saveDB(); } };
  const now = new Date(), at = (dd, h, m = 0) => { const d = addDays(now, dd); d.setHours(h, m, 0, 0); return d; };
  const eod = dd => at(dd, 23, 59);
  const list = [
    ["8801234000017", "김치제육 도시락", "dosirak", 4900, 2, "냉장 쇼케이스", at(0, now.getHours() + 1, 0), true],
    ["8801234000024", "참치마요 삼각김밥", "gimbap", 1300, 5, "냉장 쇼케이스", at(0, Math.min(23, now.getHours() + 5)), true],
    ["8801234000031", "햄치즈 샌드위치", "sand", 2900, 3, "냉장 쇼케이스", at(1, 9), true],
    ["8801234000048", "바나나맛 우유", "dairy", 1700, 8, "냉장 쇼케이스", eod(2), false],
    ["8801234000055", "플레인 요거트", "dairy", 1500, 4, "워크인", eod(5), false],
    ["8801234000062", "단팥빵", "bread", 1800, 3, "진열대", eod(1), false],
    ["8801234000079", "닭가슴살 샐러드", "salad", 4500, 2, "냉장 쇼케이스", at(-1, 22), true],
    ["8801234000086", "비엔나 소시지", "chilled", 3500, 6, "워크인", eod(12), false],
    ["8801234000093", "제로 콜라 500ml", "drink", 2100, 24, "창고", eod(90), false],
  ];
  list.forEach(([bc, name, c, price, qty, loc, e, ht]) => {
    const p = { id: uid(), barcode: bc, name, category: c, price, shelf_days: Math.max(0, calDiff(now, e)), shelf_hour: ht ? e.getHours() : null, deleted: false };
    P("products", p);
    P("items", { id: uid(), product_id: p.id, barcode: bc, name, category: c, price, qty, location: loc, expires_at: e.toISOString(), has_time: ht, status: "active", discount: false, created_at: now.toISOString(), deleted: false });
  });
  // 지난 기록 (통계 예시)
  const hist = [["김치제육 도시락", "dosirak", 4900], ["참치마요 삼각김밥", "gimbap", 1300], ["햄치즈 샌드위치", "sand", 2900], ["바나나맛 우유", "dairy", 1700], ["단팥빵", "bread", 1800]];
  for (let d = 1; d <= 6; d++) hist.forEach(([name, c, price], i) => {
    const done = at(-d, 8 + i * 2);
    const p = products().find(x => x.name === name);
    P("items", { id: uid(), product_id: p && p.id, name, category: c, price, qty: (d + i) % 3 === 0 ? 1 + (d % 2) : 3 + ((d + i) % 4), location: "냉장 쇼케이스", expires_at: done.toISOString(), has_time: true, status: (d + i) % 3 === 0 ? "waste" : "sold", done_at: done.toISOString(), discount: false, created_at: done.toISOString(), deleted: false });
  });
  LS.set("fc:demo", ids);
  render(); toast("예시 데이터를 넣었어요 · 설정에서 지울 수 있어요");
}

// ---------- 앱이 닫혀 있어도 알림 (웹 푸시) ----------
// 기기마다 구독 → 서버(cvs-push)가 매분 곧 폐기·기한 지남·하루 요약을 보내요. 아이폰은 홈 화면에 추가한 앱에서만.
const VAPID_PUB = "BNPzJQvyLIXhNSgXdgIXIO0ikxrmkNyQ8J6PI_kW4MDafpnfcq5pFqYE6g53VbsQED4siqOXeWdXE0Ya9jo1-KY";
const b64u = s => { const p = "=".repeat((4 - s.length % 4) % 4), b = atob((s + p).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(b, c => c.charCodeAt(0)); };
const pushOK = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const standalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
S.set.push = { on: false, from: "", to: "", daily: true, daily_time: "08:00", hot: true, over: true, ...(S.set.push || {}) };
function pushPrefs(){ const P = S.set.push; return { lead: S.set.leadMin, from: P.from, to: P.to, daily: P.daily, daily_time: P.daily_time, hot: P.hot, over: P.over, warn: S.set.warn }; }
async function pushSub(){ if (!pushOK()) return null; const reg = await navigator.serviceWorker.ready; return reg.pushManager.getSubscription(); }
async function savePushSub(sub){
  const j = sub.toJSON();
  const { error } = await sb.rpc("cvs_push_sub", { p_code: S.store.code, p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_who: S.me || null, p_prefs: pushPrefs() });
  if (error) throw error;
}
async function enablePush(){
  if (!shared()) { toast("매장 코드로 들어가야 알림을 받을 수 있어요"); return false; }
  if (!pushOK()) { toast(isIOS() && !standalone() ? "아이폰은 Safari → 공유 → '홈 화면에 추가'한 앱에서 켤 수 있어요" : "이 브라우저는 앱 밖 알림을 지원하지 않아요"); return false; }
  if (isIOS() && !standalone()) { toast("홈 화면에 추가한 신선체크 앱에서 켜 주세요"); return false; }
  const perm = await Notification.requestPermission();
  if (perm !== "granted") { toast("알림이 꺼져 있어요 · 설정 → 알림 → 신선체크에서 허용해 주세요"); return false; }
  try {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(VAPID_PUB) });
    await savePushSub(sub);
    S.set.push.on = true; S.set.notify = true; saveSet();
    toast("🔔 앱을 닫아도 폐기 알림이 와요");
    return true;
  } catch (e) { toast("알림을 켜지 못했어요: " + errTxt(e)); return false; }
}
async function disablePush(quiet){
  try { const sub = await pushSub(); if (sub) { if (shared()) await sb.rpc("cvs_push_unsub", { p_code: S.store.code, p_endpoint: sub.endpoint }); await sub.unsubscribe(); } } catch (e) {}
  S.set.push.on = false; saveSet(); if (!quiet) toast("앱 밖 알림을 껐어요");
}
async function syncPushPrefs(){ if (!S.set.push.on || !shared()) return; try { const sub = await pushSub(); if (sub) await savePushSub(sub); else { S.set.push.on = false; saveSet(); } } catch (e) {} }
async function testPush(){
  const sub = await pushSub(); if (!sub) { toast("먼저 알림을 켜 주세요"); return; }
  const { data, error } = await sb.functions.invoke("cvs-push", { body: { mode: "test", code: S.store.code, endpoint: sub.endpoint } });
  toast(error || !data || !data.ok ? "테스트 알림을 보내지 못했어요" : "테스트 알림을 보냈어요 · 잠깐 뒤 도착해요");
}
function pushHtml(){
  const P = S.set.push, on = P.on;
  const why = !shared() ? "매장 코드로 들어가면 켤 수 있어요" : isIOS() && !standalone() ? "아이폰은 Safari → 공유 → '홈 화면에 추가'한 앱에서만 받을 수 있어요" : !pushOK() ? "이 브라우저는 앱 밖 알림을 지원하지 않아요 (아이폰 홈 화면 앱·안드로이드 크롬은 돼요)" : on ? "곧 폐기·기한 지남·하루 요약이 이 기기로 와요" : "꺼져 있어요";
  return `<div class="push-box ${on ? "on" : ""}">
    <div class="srow"><span>📳 앱 닫혀 있어도 알림<small class="note">${why}</small></span><button class="chip ${on ? "on" : ""}" data-act="push">${on ? "켜짐" : "켜기"}</button></div>
    ${on ? `<div class="push-opts">
      <label class="tgl"><input type="checkbox" id="p-hot" ${P.hot ? "checked" : ""}> 곧 폐기 (도시락·김밥 등 '곧 폐기' 기준 시간 전)</label>
      <label class="tgl"><input type="checkbox" id="p-over" ${P.over ? "checked" : ""}> 폐기 시각이 지났을 때</label>
      <label class="tgl"><input type="checkbox" id="p-daily" ${P.daily ? "checked" : ""}> 하루 요약 <input type="time" id="p-dtime" value="${esc(P.daily_time)}"> (지남·오늘·내일·곧 끝남 개수)</label>
      <div class="shift"><span>알림 받는 시간</span><input type="time" id="p-from" value="${esc(P.from)}"> ~ <input type="time" id="p-to" value="${esc(P.to)}"><small class="note">근무 시간만 받으려면 적어요. 비우면 하루 종일 · 밤샘(22:00~06:00)도 돼요</small></div>
      <button class="chip" data-act="push-test">테스트 알림 보내기</button>
    </div>` : ""}
  </div>`;
}

// ---------- 알림 ----------
async function checkAlerts(){
  if (!S.set.notify) return;
  const sent = LS.get("fc:sent", {}), now = new Date(), out = [];
  active().forEach(x => {
    const I = info(x, now);
    const k = I.lv === "over" ? "o" : I.lv === "hot" ? "h" : null;
    if (!k || sent[x.id + k]) return;
    sent[x.id + k] = Date.now(); out.push([x, k]);
  });
  Object.keys(sent).forEach(k => { if (Date.now() - sent[k] > 3 * 864e5) delete sent[k]; });
  LS.set("fc:sent", sent);
  if (!out.length) return;
  const over = out.filter(o => o[1] === "o").map(o => o[0]), hot = out.filter(o => o[1] === "h").map(o => o[0]);
  const msg = [over.length ? `기한 지남: ${over.map(x => x.name).slice(0, 3).join(", ")}${over.length > 3 ? ` 외 ${over.length - 3}` : ""}` : "", hot.length ? `곧 폐기: ${hot.map(x => `${x.name}(${expLabel(x).big})`).slice(0, 3).join(", ")}${hot.length > 3 ? ` 외 ${hot.length - 3}` : ""}` : ""].filter(Boolean).join(" · ");
  if (S.undo) setTimeout(() => toast("⏰ " + msg), 6500); else toast("⏰ " + msg);   // 되돌리기 알림은 덮지 않아요
  if (navigator.vibrate) navigator.vibrate([80, 60, 80]);
  if (!S.set.push.on && "Notification" in window && Notification.permission === "granted") {
    try { const reg = await navigator.serviceWorker.getRegistration(); const opt = { body: msg, icon: "icons/icon-192.png", tag: "fc-exp", renotify: true }; reg ? reg.showNotification("신선체크 · 폐기 알림", opt) : new Notification("신선체크 · 폐기 알림", opt); } catch (e) {}
  }
}

// ---------- 이벤트 ----------
document.addEventListener("click", e => {
  const t = e.target.closest("button, a, [data-item], [data-jump]"); if (!t) return;
  const D = t.dataset;
  if (t.tagName === "A" && t.getAttribute("href") === "#") e.preventDefault();
  if (D.view) { S.view = D.view; LS.set("fc:view", S.view); window.scrollTo(0, 0); render(); return; }
  if (D.item) { openItem(D.item); return; }
  if (D.jump) { const el = document.getElementById("sec-" + D.jump); if (el) el.scrollIntoView({ behavior: "smooth", block: "start" }); return; }
  if (D.done) { doneItem(D.done); return; }
  if (D.q) { const i = $("#dq"), x = S.db.items[S.cur]; i.value = Math.max(1, Math.min(x.qty, (+i.value || 1) + +D.q)); return; }
  if (D.fq) { const i = $("#f-qty"); i.value = Math.max(1, (+i.value || 1) + +D.fq); return; }
  if (D.cat) { readForm(); S.form.category = D.cat; const c = cat(D.cat); S.form.has_time = !!c.fresh; if (!S.form.id && !S.form.product_id) S.form.date = ymd(addDays(new Date(), c.d)); openForm(S.form); return; }
  if (D.dq != null && S.form) { readForm(); S.form.date = quickDate(D.dq[0], +D.dq.slice(1)); openForm(S.form); return; }
  if (D.tq && S.form) { readForm(); S.form.time = D.tq; openForm(S.form); return; }
  if (D.loc && S.form) { readForm(); S.form.location = D.loc; document.querySelectorAll("#f-locs .chip").forEach(b => b.classList.toggle("on", b === t)); return; }
  if (D.fcat != null) { S.fCat = D.fcat; render(); return; }
  if (D.fper != null) { S.fPer = +D.fper; render(); return; }
  if (D.setup) { S.setupTab = D.setup; render(); return; }
  if (D.chk) { const x = S.db.items[D.chk], on = x.checked_at && calDiff(new Date(x.checked_at), new Date()) === 0; put("items", { ...x, checked_at: on ? null : new Date().toISOString(), checked_by: on ? null : S.me || null }); render(); return; }
  if (D.chkall) { const now = new Date().toISOString(); active().filter(x => (x.location || "위치 없음") === D.chkall).forEach(x => put("items", { ...x, checked_at: now, checked_by: S.me || null })); render(); return; }
  if (D.sdays) { S.statDays = +D.sdays; render(); return; }
  if (D.reopen) { openItem(D.reopen); return; }
  switch (D.act) {
    case "add": openForm(blankForm()); break;
    case "close": closeModal(); break;
    case "close-bg": if (S.modal !== "form") closeModal(); break;
    case "undo": if (S.undo) { const u = S.undo; S.undo = null; $("#toast").classList.remove("on"); u(); } break;
    case "save-more": saveForm(true); break;
    case "scan": readForm(); startScan(); break;
    case "same-shelf": { readForm(); const p = S.db.products[S.form.product_id]; if (p) { S.form.date = ymd(addDays(new Date(), p.shelf_days)); if (p.shelf_hour != null) { S.form.has_time = true; S.form.time = pad(p.shelf_hour) + ":00"; } openForm(S.form); } break; }
    case "discount": { const x = S.db.items[S.cur]; put("items", { ...x, discount: !x.discount }); openItem(x.id); toast(x.discount ? "할인 표시를 뗐어요" : "🏷 마감 할인 표시"); break; }
    case "edit": { const x = S.db.items[S.cur], e = new Date(x.expires_at); openForm({ id: x.id, product_id: x.product_id, barcode: x.barcode || "", name: x.name, category: x.category, qty: x.qty, location: x.location, price: x.price || "", note: x.note || "", date: ymd(e), time: x.has_time ? hm(e) : "", has_time: x.has_time }); break; }
    case "dup": { const x = S.db.items[S.cur], p = x.product_id && S.db.products[x.product_id]; openForm(blankForm({ product_id: x.product_id, barcode: x.barcode || "", name: x.name, category: x.category, location: x.location, price: x.price || "", has_time: x.has_time })); if (p) applyProduct(p); break; }
    case "del": { const x = S.db.items[S.cur]; if (!confirm(`'${x.name}' 재고를 지울까요? (판매·폐기 기록에도 남지 않아요)`)) return; put("items", { ...x, deleted: true }); closeModal(); toast("지웠어요", () => { put("items", { ...x, deleted: false }); render(); }); break; }
    case "reopen": { const x = S.db.items[D.id]; put("items", { ...x, status: "active", done_at: null }); closeModal(); toast("다시 재고로 돌렸어요"); break; }
    case "bulk-waste": {
      const over = active().filter(x => info(x).lv === "over"); if (!over.length) return;
      if (!confirm(`기한 지난 ${over.length}건(${over.reduce((t, x) => t + x.qty, 0)}개)을 모두 폐기 처리할까요?`)) return;
      const now = new Date().toISOString(), before = over.map(x => ({ ...x }));
      over.forEach(x => put("items", { ...x, status: "waste", done_at: now }));
      render(); toast(`${over.length}건 폐기 처리`, () => { before.forEach(x => put("items", x)); render(); });
      break;
    }
    case "settings": openModal(settingsHtml(), "set"); break;
    case "save-set": saveSettings(); break;
    case "notify": {
      S.set.notify = !S.set.notify; saveSet();
      if (S.set.notify && "Notification" in window && Notification.permission === "default") Notification.requestPermission();
      t.classList.toggle("on", S.set.notify); t.textContent = S.set.notify ? "켜짐" : "꺼짐"; break;
    }
    case "push": (S.set.push.on ? disablePush() : enablePush()).then(() => { if (S.modal === "set") openModal(settingsHtml(), "set"); }); break;
    case "push-test": testPush(); break;
    case "export": exportCsv(); break;
    case "backup": download(`신선체크-백업-${ymd(new Date())}.json`, JSON.stringify({ app: "freshcheck", v: 1, at: new Date().toISOString(), products: S.db.products, items: S.db.items }), "application/json"); break;
    case "demo": demo(); break;
    case "del-log": { const x = S.db.items[D.id]; if (!x || !confirm(`'${x.name}' ${x.qty}개 ${STATUS[x.status] ? STATUS[x.status][0] : ""} 기록을 지울까요? 기록 탭 통계에서도 빠져요.`)) return; put("items", { ...x, deleted: true }); closeModal(); toast("기록을 지웠어요", () => { put("items", { ...x, deleted: false }); render(); }); break; }
    case "demo-clear": {
      if (!confirm("예시로 넣은 상품과 기록을 모두 지울까요?")) return;
      const D = demoRows();
      D.its.forEach(r => put("items", { ...r, deleted: true })); D.ps.forEach(r => put("products", { ...r, deleted: true }));
      LS.get("fc:demo", []).forEach(k => { const [kind, id] = k.split(":"); const r = S.db[kind][id]; if (r && !r.deleted) put(kind, { ...r, deleted: true }); });
      LS.set("fc:demo", []); closeModal(); toast("예시 데이터를 지웠어요"); break;
    }
    case "local": S.mode = "local"; LS.set("fc:mode", "local"); render(); break;
    case "to-setup": S.mode = ""; LS.set("fc:mode", ""); closeModal(); break;
    case "new-code": S.newCode = makeCode(); $("#n-code").value = S.newCode; break;
    case "copy-code": navigator.clipboard && navigator.clipboard.writeText(S.store.code).then(() => toast("매장 코드를 복사했어요")); break;
    case "invite": {
      const url = `${location.origin}${location.pathname}?store=${encodeURIComponent(S.store.code)}`;
      const text = `신선체크 '${S.store.name}' 매장에 들어와 주세요\n매장 코드: ${S.store.code}\n${url}`;
      if (navigator.share) navigator.share({ title: "신선체크 초대", text }).catch(() => {});
      else if (navigator.clipboard) navigator.clipboard.writeText(text).then(() => toast("초대 문구를 복사했어요 · 카톡에 붙여 넣어요"));
      break;
    }
    case "sync-now": flush().then(pull).then(() => { if (S.modal === "set") openModal(settingsHtml(), "set"); toast(S.sync === "err" ? "맞추지 못했어요: " + S.syncErr : "매장과 맞췄어요"); }); break;
    case "leave": (async () => {
      if (Object.keys(S.ob).length && !confirm(`아직 못 올린 변경 ${Object.keys(S.ob).length}건이 있어요. 그래도 나갈까요?`)) return;
      if (!confirm(`'${S.store.name}' 매장에서 나갈까요? 이 기기의 기록은 지워지고, 매장 데이터는 남아요.`)) return;
      if (S.set.push.on) await disablePush(true);
      unsubscribe(); S.store = null; S.db = { products: {}, items: {} }; S.ob = {}; S.mode = "";
      ["fc:store", "fc:since"].forEach(k => localStorage.removeItem(k)); saveDB(); saveOB(); closeModal();
    })(); break;
  }
});
document.addEventListener("input", e => {
  const t = e.target;
  if (t.id === "q") { S.q = t.value; const m = $("#main"); if (m) { m.innerHTML = listHtml(); const q = $("#q"); q.focus(); q.setSelectionRange(q.value.length, q.value.length); } return; }
  if (t.id === "f-dnum" && S.form) { const d = parseDnum(t.value); t.classList.toggle("bad", t.value.length >= 6 && !d); if (d) { $("#f-date").value = d; t.classList.add("ok"); } else t.classList.remove("ok"); }
  if (S.form && ["f-date", "f-time", "f-dnum"].includes(t.id)) { readForm(); const l = $("#f-explbl"); if (l) l.innerHTML = expPreview(S.form); document.querySelectorAll("#f-dq .chip").forEach(b => b.classList.toggle("on", S.form.date === quickDate(b.dataset.dq[0], +b.dataset.dq.slice(1)))); }
});
document.addEventListener("change", e => {
  const t = e.target;
  if (t.id === "f-loc") { S.fLoc = t.value; render(); return; }
  if (t.id === "f-sort") { S.sort = t.value; render(); return; }
  if (t.id === "f-ht") { readForm(); S.form.has_time = t.checked; if (t.checked && !S.form.time) S.form.time = "23:59"; openForm(S.form); return; }
  if (t.id === "f-name" && S.form) { readForm(); const p = products().find(x => x.name === t.value.trim()); if (p && p.id !== S.form.product_id) applyProduct(p); return; }
  if (t.id === "f-bc" && S.form) { readForm(); const p = products().find(x => x.barcode === t.value.trim()); if (p) applyProduct(p); return; }
  if (t.id === "s-import") { importJson(t.files && t.files[0]); t.value = ""; return; }
});
document.addEventListener("submit", async e => {
  e.preventDefault();
  if (e.target.id === "item-f") { saveForm(false); return; }
  if (e.target.id === "join-f" || e.target.id === "new-f") {
    const isNew = e.target.id === "new-f", b = e.target.querySelector("button[type=submit]");
    const code = $(isNew ? "#n-code" : "#j-code").value.trim().toUpperCase(), me = $(isNew ? "#n-me" : "#j-me").value.trim();
    if (code.replace(/[^A-Z0-9가-힣]/g, "").length < 6) { toast("매장 코드는 글자·숫자 6자 이상이에요"); return; }
    b.disabled = true; const label = b.textContent; b.textContent = "확인 중…";
    const { data, error } = isNew ? await sb.rpc("cvs_store_create", { p_code: code, p_name: $("#n-name").value.trim() }) : await sb.rpc("cvs_store_join", { p_code: code });
    b.disabled = false; b.textContent = label;
    if (error) { toast(/code_taken/.test(error.message) ? "이미 쓰는 코드예요. '다시'를 눌러 바꿔 주세요" : "연결하지 못했어요: " + errTxt(error)); return; }
    if (!data) { toast("그런 매장 코드가 없어요. 다시 확인해 주세요"); return; }
    S.newCode = null; S.setupTab = null;
    enterStore(data, code, me);
  }
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && S.modal) closeModal();
  if (e.key === "Enter" && e.target.id === "f-bc") { e.preventDefault(); e.target.dispatchEvent(new Event("change", { bubbles: true })); }   // 블루투스 스캐너는 숫자 + Enter
});
addEventListener("online", flush);
if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", e => { if (e.data && e.data.type === "open-today" && !S.modal) { S.view = "today"; LS.set("fc:view", "today"); render(); } });
addEventListener("offline", paintSync);
document.addEventListener("visibilitychange", () => { if (!document.hidden) { flush(); pull(); softRender(); checkAlerts(); } });

// 시계·카운트다운 (30초마다)
setInterval(() => {
  const c = $("#clock"); if (c) c.textContent = hm(new Date());
  if (!document.hidden && (S.view === "today" || S.view === "check")) softRender();
  if (!document.hidden) { if (Object.keys(S.ob).length) flush(); pull(); }   // 방송을 놓쳐도 30초 안에는 맞춰져요
  checkAlerts();
}, 30000);

// ---------- 시작 ----------
async function boot(){
  if (new URLSearchParams(location.search).get("from") === "push") { S.view = "today"; history.replaceState(null, "", location.pathname); }
  render();
  syncPushPrefs();
  if (shared()) { flush().then(pull); subscribe(); }
  checkAlerts();
}
boot();
