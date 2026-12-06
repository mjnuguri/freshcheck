// 앱 파일만 캐시해요(데이터는 기기 저장소 + Supabase). 파일을 바꿔 배포할 때 VERSION과 index.html의 ?v= 를 올리세요.
const VERSION = "fc-v2";
const ASSETS = ["./", "./index.html", "./style.css", "./app.js", "./config.js", "./vendor/supabase.js", "./manifest.json", "./icons/icon-180.png", "./icons/icon-192.png", "./icons/favicon-32.png"];
self.addEventListener("install", e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith(fetch(e.request, { cache: "no-cache" }).then(r => { const copy = r.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); return r; }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match("./index.html"))));
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => { const c = list.find(w => w.url.startsWith(self.registration.scope)); return c ? c.focus() : self.clients.openWindow("./"); }));
});
