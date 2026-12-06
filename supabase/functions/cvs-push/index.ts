// 신선체크 폐기 알림 (웹 푸시) — 앱이 닫혀 있어도
// - pg_cron이 매분 x-cron-secret 헤더로 불러요 → 기기마다
//     · 곧 폐기: 시각이 있는 상품(도시락·김밥 등)이 설정한 분 안으로 들어오면
//     · 기한 지남: 시각이 있는 상품이 폐기 시각을 넘기면
//     · 하루 요약: 정한 시각에 기한 지남·오늘·내일·곧 끝남 개수
//   를 보내요. 기기마다 '알림 받는 시간'(근무 시간) 밖이면 보내지 않아요.
// - 앱이 { mode: "test", code, endpoint } 로 부르면 그 기기에 테스트 알림.
// 비밀값(Supabase Secrets, Inkday와 공용): VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, PUSH_CRON_SECRET
import webpush from "npm:web-push@3.6.7";
import { createClient } from "jsr:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
webpush.setVapidDetails("https://mjnuguri.github.io/freshcheck/", Deno.env.get("VAPID_PUBLIC_KEY")!, Deno.env.get("VAPID_PRIVATE_KEY")!);

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

// 앱(app.js)의 CATS와 같은 기본값: 며칠 전부터 '곧 끝남'
const WARN: Record<string, number> = { dosirak: 0, gimbap: 0, sand: 0, salad: 0, bread: 1, dairy: 3, chilled: 3, drink: 14, snack: 14, candy: 14, ramen: 14, can: 30, liquor: 14, frozen: 30, etc: 7 };
const EMO: Record<string, string> = { dosirak: "🍱", gimbap: "🍙", sand: "🥪", salad: "🥗", bread: "🥐", dairy: "🥛", chilled: "🌭", drink: "🥤", snack: "🍪", candy: "🍬", ramen: "🍜", can: "🥫", liquor: "🍺", frozen: "🧊", etc: "📦" };

type Sub = { id: string; store_id: string; endpoint: string; p256dh: string; auth: string; who: string | null; prefs: Prefs };
type Prefs = { lead?: number; from?: string; to?: string; daily?: boolean; daily_time?: string; warn?: Record<string, number>; hot?: boolean; over?: boolean };
type Item = { id: string; name: string; category: string; qty: number; location: string | null; expires_at: string; has_time: boolean };
type Msg = { title: string; body: string; url?: string; tag?: string };

// 서울 시간
function seoul(d = new Date()) {
  const p: Record<string, string> = {};
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d).forEach(x => p[x.type] = x.value);
  return { day: `${p.year}-${p.month}-${p.day}`, min: (Number(p.hour) % 24) * 60 + Number(p.minute) };
}
const hm = (s?: string) => { const m = String(s || "").match(/^(\d{1,2}):(\d{2})$/); return m ? Number(m[1]) * 60 + Number(m[2]) : -1; };
const hhmm = (iso: string) => { const p = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso)); return p.replace(/\s/g, ""); };
const dayDiff = (a: string, b: string) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 864e5);
// 근무 시간 안인지 (from > to 면 밤샘 근무: 22:00~06:00)
function inShift(P: Prefs, min: number) {
  const f = hm(P.from), t = hm(P.to);
  if (f < 0 || t < 0 || f === t) return true;
  return f < t ? min >= f && min < t : min >= f || min < t;
}
const left = (ms: number) => { const m = Math.max(1, Math.round(ms / 6e4)); return m < 60 ? `${m}분` : `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ""}`; };
const list = (a: string[], n = 3) => a.slice(0, n).join(", ") + (a.length > n ? ` 외 ${a.length - n}건` : "");

async function send(s: Sub, msg: Msg) {
  try {
    await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(msg), { TTL: 1800, urgency: "high" });
    await admin.from("cvs_push_subs").update({ last_ok: new Date().toISOString() }).eq("id", s.id);
    return true;
  } catch (e) {
    const code = (e as { statusCode?: number }).statusCode;
    if (code === 404 || code === 410) await admin.from("cvs_push_subs").delete().eq("id", s.id);   // 구독이 끝난 기기
    else console.error("push fail", code, String((e as Error).message || e).slice(0, 200));
    return false;
  }
}
// 이 기기에 처음 보내는 키만 남겨요 (이미 보낸 건 빼고)
async function fresh(sub: string, keys: string[]) {
  if (!keys.length) return new Set<string>();
  const { data } = await admin.from("cvs_push_log").select("key").eq("sub_id", sub).in("key", keys);
  const seen = new Set((data || []).map(r => r.key));
  return new Set(keys.filter(k => !seen.has(k)));
}
const mark = (sub: string, keys: string[]) => keys.length ? admin.from("cvs_push_log").upsert(keys.map(key => ({ sub_id: sub, key })), { onConflict: "sub_id,key", ignoreDuplicates: true }) : null;

async function runCron() {
  const { data: subs } = await admin.from("cvs_push_subs").select("id,store_id,endpoint,p256dh,auth,who,prefs");
  if (!subs || !subs.length) return { devices: 0, sent: 0 };
  const now = Date.now(), { day, min } = seoul();
  const byStore = new Map<string, Sub[]>();
  (subs as Sub[]).forEach(s => { if (!byStore.has(s.store_id)) byStore.set(s.store_id, []); byStore.get(s.store_id)!.push(s); });
  let sent = 0;
  for (const [store, list_] of byStore) {
    // 재고 중인 것만 (지난 12시간 ~ 앞으로 120일)
    const { data: its } = await admin.from("cvs_items").select("id,name,category,qty,location,expires_at,has_time")
      .eq("store_id", store).eq("status", "active").eq("deleted", false)
      .gte("expires_at", new Date(now - 36 * 3600e3).toISOString()).lte("expires_at", new Date(now + 120 * 864e5).toISOString());
    const items = (its || []) as Item[];
    for (const s of list_) {
      const P = s.prefs || {};
      if (!inShift(P, min)) continue;
      const lead = Math.min(240, Math.max(10, Number(P.lead) || 60));
      // 곧 폐기 · 기한 지남 (시각 있는 상품)
      const timed = items.filter(x => x.has_time);
      const hot = P.hot === false ? [] : timed.filter(x => { const ms = Date.parse(x.expires_at) - now; return ms > 0 && ms <= lead * 6e4; });
      const over = P.over === false ? [] : timed.filter(x => { const ms = now - Date.parse(x.expires_at); return ms >= 0 && ms <= 12 * 3600e3; });
      const keys = [...hot.map(x => `h:${x.id}:${x.expires_at}`), ...over.map(x => `o:${x.id}:${x.expires_at}`)];
      const nw = await fresh(s.id, keys);
      const H = hot.filter(x => nw.has(`h:${x.id}:${x.expires_at}`)), O = over.filter(x => nw.has(`o:${x.id}:${x.expires_at}`));
      if (H.length || O.length) {
        const parts: string[] = [];
        if (O.length) parts.push(`지남: ${list(O.map(x => `${EMO[x.category] || "📦"}${x.name} ${x.qty}개`))}`);
        if (H.length) parts.push(`곧: ${list(H.sort((a, b) => a.expires_at < b.expires_at ? -1 : 1).map(x => `${EMO[x.category] || "📦"}${x.name} ${hhmm(x.expires_at)}(${left(Date.parse(x.expires_at) - now)} 남음)`))}`);
        const title = O.length ? `🗑 기한 지난 상품 ${O.length}건${H.length ? ` · 곧 폐기 ${H.length}건` : ""}` : `⏰ 곧 폐기 ${H.length}건`;
        if (await send(s, { title, body: parts.join("\n"), url: "./?from=push", tag: "fc-exp" })) { sent++; await mark(s.id, [...nw]); }
      }
      // 하루 요약
      const dt = hm(P.daily_time || "08:00");
      if (P.daily !== false && dt >= 0 && min >= dt && min < dt + 10) {
        const k = `d:${day}`;
        if ((await fresh(s.id, [k])).size) {
          const warn = { ...WARN, ...(P.warn || {}) };
          let ov = 0, td = 0, tm = 0, soon = 0;
          for (const x of items) {
            const e = Date.parse(x.expires_at), d = dayDiff(day, seoul(new Date(e)).day);
            if (e < now) ov++; else if (d === 0) td++; else if (d === 1) tm++; else if (d <= (warn[x.category] ?? 7)) soon++;
          }
          const body = [ov && `기한 지남 ${ov}`, td && `오늘 ${td}`, tm && `내일 ${tm}`, soon && `곧 끝남 ${soon}`].filter(Boolean).join(" · ");
          await mark(s.id, [k]);   // 보낼 게 없어도 오늘은 끝
          if (body && await send(s, { title: "🧾 오늘의 유통기한 점검", body, url: "./?from=push", tag: "fc-daily" })) sent++;
        }
      }
    }
  }
  // 오래된 기록 정리 (가끔)
  if (min % 60 === 7) await admin.from("cvs_push_log").delete().lt("sent_at", new Date(now - 7 * 864e5).toISOString());
  return { devices: subs.length, sent };
}

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const secret = Deno.env.get("PUSH_CRON_SECRET");
  if (secret && req.headers.get("x-cron-secret") === secret) {
    try { return json(await runCron()); } catch (e) { console.error(e); return json({ error: String(e) }, 500); }
  }
  let b: { mode?: string; code?: string; endpoint?: string } = {};
  try { b = await req.json(); } catch { /* 빈 몸 */ }
  if (b.mode === "test" && b.code && b.endpoint) {
    const { data: store } = await admin.rpc("cvs_store_join", { p_code: b.code });
    if (!store) return json({ error: "no_store" }, 404);
    const { data: s } = await admin.from("cvs_push_subs").select("id,store_id,endpoint,p256dh,auth,who,prefs").eq("endpoint", b.endpoint).eq("store_id", store.id).maybeSingle();
    if (!s) return json({ error: "not_subscribed" }, 404);
    const ok = await send(s as Sub, { title: "🔔 신선체크 알림 테스트", body: `${store.name} · 앱을 닫아 둬도 폐기 알림이 이렇게 와요`, url: "./?from=push", tag: "fc-test" });
    return json({ ok });
  }
  return json({ error: "bad request" }, 400);
});
