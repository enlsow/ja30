'use strict';
/*
 * ?쒕퉬?ㅼ썙而????ㅼ튂?????굿룹퐯?먯툩쨌?뚮━ ?뚯씪??紐⑤몢 誘몃━ 諛쏆븘 ?먯뼱 ?ㅽ봽?쇱씤?먯꽌???딄? ?놁씠 ?숈옉?쒕떎.
 *  - 肄섑뀗痢?content/)? ?뚮━ 紐⑸줉(audio/index.json): ?ㅽ듃?뚰겕 ?곗꽑, ???섎㈃ ??λ낯
 *  - 洹??????뚯씪, ?뚮━ mp3): ??λ낯??癒쇱? ?곌퀬 ?ㅼ뿉????踰꾩쟾??諛쏆븘 ?붾떎
 * ???뚯씪??諛붽퓭 諛고룷???뚮뒗 CACHE 踰덊샇瑜??щ━硫?????λ낯??吏?뚯쭊??
 */
// 媛숈? github.io ?덉쓽 ?ㅻⅨ ?ъ씠???뚯뒪???ъ씠????? ??λ낯???욎씠吏 ?딄쾶 ?ъ씠??寃쎈줈瑜??대쫫???ｋ뒗??const CACHE_BASE = 'ja-app@' + new URL(self.registration.scope).pathname + ':';
const CACHE = CACHE_BASE + 'v28';
// ?덉쟾 ?대쫫(ja-app-v11 ??????λ낯? 吏꾩쭨 ?ъ씠??寃껋씠誘濡??뚯뒪???ъ씠?몄뿉?쒕뒗 吏?곗? ?딅뒗??const OWNS_OLD = !/-test\/$/.test(new URL(self.registration.scope).pathname);
const SHELL = [
  './',
  'index.html',
  'style.css',
  'app.js',
  'validate.js',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'content/stages.json',
  'strokes/strokes.json',
];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // 釉뚮씪?곗????⑥븘 ?덈뒗 ???뚯씪(Pages??10遺꾧컙 ?ъ궗???덉슜)???꾨땲???쒕쾭??理쒖떊 ?뚯씪??諛쏆븘 ?붾떎
    await cache.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })));

    // ?④퀎留덈떎: 肄붿뒪 ?뚯씪 + ?쇱감 ?뚯씪 ?꾨?, ?듦낵 ?뚯뒪???뚯씪
    const stages = await (await cache.match('content/stages.json')).json();
    for (const s of stages.stages) {
      for (const ref of s.courses) {
        const dir = ref.file.includes('/') ? ref.file.slice(0, ref.file.lastIndexOf('/') + 1) : '';
        await cache.add(`content/${ref.file}`);
        const course = await (await cache.match(`content/${ref.file}`)).json();
        await cache.addAll(course.days.map((d) => `content/${dir}${d.file}`));
      }
      if (s.gate) await cache.add(`content/${s.gate}`);
    }

    // ?뚮━ ?뚯씪 ?꾨? (紐⑸줉???꾩쭅 ?놁쑝硫?嫄대꼫?)
    try {
      const res = await fetch('audio/index.json', { cache: 'no-cache' });
      if (res.ok) {
        await cache.put('audio/index.json', res.clone());
        await cache.addAll(Object.values((await res.json()).files || {}));
      }
    } catch (err) {
      console.warn('[sw] ?뚮━ ?뚯씪 誘몃━ 諛쏄린 ?ㅽ뙣 ???⑤씪?몄씪 ???ㅼ떆 諛쏆뒿?덈떎', err);
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && (k.startsWith(CACHE_BASE) || (OWNS_OLD && k.startsWith('ja-app-v')))).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;

  if (url.pathname.includes('/content/') || url.pathname.endsWith('/audio/index.json')) {
    e.respondWith(networkFirst(req));
  } else {
    e.respondWith(staleWhileRevalidate(req, e));
  }
});

async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    if (res.ok) await cache.put(req, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    throw err;
  }
}

async function staleWhileRevalidate(req, event) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req, { ignoreSearch: true });
  const update = fetch(req, { cache: 'no-cache' }) // ?쒕쾭??諛붾뚯뿀?붿? 臾쇱뼱蹂닿퀬 諛쏅뒗??(??諛붾뚯뿀?쇰㈃ 媛蹂띻쾶 ?앸궓)
    .then((res) => { if (res.ok) return cache.put(req, res.clone()).then(() => res); return res; })
    .catch(() => null);
  if (hit) {
    event.waitUntil(update);
    return hit;
  }
  const res = await update;
  if (res) return res;
  if (req.mode === 'navigate') {
    const shell = await cache.match('./');
    if (shell) return shell;
  }
  return Response.error();
}
