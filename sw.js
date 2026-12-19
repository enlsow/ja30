'use strict';
/*
 * 서비스워커 — 설치할 때 앱·콘텐츠·소리 파일을 모두 미리 받아 두어 오프라인에서도 끊김 없이 동작한다.
 *  - 콘텐츠(content/)와 소리 목록(audio/index.json): 네트워크 우선, 안 되면 저장본
 *  - 그 외(앱 파일, 소리 mp3): 저장본을 먼저 쓰고 뒤에서 새 버전을 받아 둔다
 * 앱 파일을 바꿔 배포할 때는 CACHE 번호를 올리면 옛 저장본이 지워진다.
 */
// 같은 github.io 안의 다른 사이트(테스트 사이트 등)와 저장본이 섞이지 않게 사이트 경로를 이름에 넣는다
const CACHE_BASE = 'ja-app@' + new URL(self.registration.scope).pathname + ':';
const CACHE = CACHE_BASE + 'v43';
// 예전 이름(ja-app-v11 등)의 저장본은 진짜 사이트 것이므로 테스트 사이트에서는 지우지 않는다
const OWNS_OLD = !/-test\/$/.test(new URL(self.registration.scope).pathname);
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
    // 브라우저에 남아 있는 옛 파일(Pages는 10분간 재사용 허용)이 아니라 서버의 최신 파일을 받아 둔다
    await cache.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })));

    // 단계마다: 코스 파일 + 일차 파일 전부, 통과 테스트 파일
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

    // 소리 파일 전부 (목록이 아직 없으면 건너뜀)
    try {
      const res = await fetch('audio/index.json', { cache: 'no-cache' });
      if (res.ok) {
        await cache.put('audio/index.json', res.clone());
        await cache.addAll(Object.values((await res.json()).files || {}));
      }
    } catch (err) {
      console.warn('[sw] 소리 파일 미리 받기 실패 — 온라인일 때 다시 받습니다', err);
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
  const update = fetch(req, { cache: 'no-cache' }) // 서버에 바뀌었는지 물어보고 받는다 (안 바뀌었으면 가볍게 끝남)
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
