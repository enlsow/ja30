'use strict';
/*
 * 서비스워커 — 설치할 때 앱·콘텐츠·소리 파일을 모두 미리 받아 두어 오프라인에서도 끊김 없이 동작한다.
 *  - 앱 파일·콘텐츠·소리 목록은 "한 묶음": 같은 버전(CACHE)으로 설치한 저장본만 쓴다 (2026-12-19)
 *    → 배포 직후 "옛 앱(검사기) + 새 콘텐츠"가 섞여 콘텐츠 검사에서 떨어지는 일을 막는다.
 *    새 버전은 CACHE 번호가 바뀐 서비스워커가 전부 새로 받아 설치를 마친 뒤 한꺼번에 바뀐다.
 *    (설치 중 파일 하나라도 못 받으면 설치 실패 → 옛 묶음을 그대로 쓰고 다음에 다시 시도)
 *  - 소리 mp3·아이콘: 저장본을 먼저 쓰고 뒤에서 새 버전을 받아 둔다
 *  - 로컬 개발(localhost)에서는 고친 파일이 바로 보이도록 네트워크 우선
 * 앱 파일을 바꿔 배포할 때는 CACHE 번호를 올리면 옛 저장본이 지워진다.
 */
// 같은 github.io 안의 다른 사이트(테스트 사이트 등)와 저장본이 섞이지 않게 사이트 경로를 이름에 넣는다
const CACHE_BASE = 'ja-app@' + new URL(self.registration.scope).pathname + ':';
const CACHE = CACHE_BASE + 'v127';
// 예전 이름(ja-app-v11 등)의 저장본은 진짜 사이트 것이므로 테스트 사이트에서는 지우지 않는다
const OWNS_OLD = !/-test\/$/.test(new URL(self.registration.scope).pathname);
const SHELL = [
  './',
  'index.html',
  'style.css',
  'app.js',
  'validate.js',
  'manifest.webmanifest',
  'privacy.html', // v127: 오프라인에서도 처리방침이 열리게 (전엔 앱 첫 화면이 열림)
  'icons/icon-192.png',
  'icons/icon-512.png',
  'content/stages.json',
  'strokes/strokes.json',
  'fonts/nanum-brush.woff2',
  'fonts/yuji-boku.woff2',
  'fonts/shippori-800.woff2',
  'fonts/biz-udmincho-400.woff2',
  'fonts/biz-udmincho-700.woff2',
];

// 지금 쓰고 있는(지난 버전) 저장본 — 없으면 null
async function previousCache() {
  const keys = (await caches.keys()).filter((k) => k !== CACHE && k.startsWith(CACHE_BASE));
  return keys.length ? caches.open(keys[keys.length - 1]) : null;
}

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
        await cache.add(new Request(`content/${ref.file}`, { cache: 'reload' }));
        const course = await (await cache.match(`content/${ref.file}`)).json();
        await cache.addAll(course.days.map((d) => new Request(`content/${dir}${d.file}`, { cache: 'reload' })));
      }
      if (s.gate) await cache.add(new Request(`content/${s.gate}`, { cache: 'reload' }));
    }

    // 소리 파일 전부 (목록이 아직 없으면 건너뜀)
    try {
      const res = await fetch('audio/index.json', { cache: 'reload' });
      if (res.ok) {
        const index = await res.clone().json();
        await cache.put('audio/index.json', res);
        // 소리 목록(generatedAt)이 지난 버전과 같으면 소리 파일은 그대로이므로 지난 저장본에서 옮겨 담는다
        // (새 버전마다 5.9MB를 다시 받느라 설치가 늦어져 옛 화면이 오래 보이던 문제, 2026-12-20). 목록이 바뀌었으면 전부 새로 받는다
        const old = await previousCache();
        const oldIndex = old && await old.match('audio/index.json');
        const same = oldIndex && (await oldIndex.json()).generatedAt === index.generatedAt;
        const urls = Object.values(index.files || {});
        const need = [];
        for (const u of urls) {
          const hit = same && await old.match(u);
          if (hit) await cache.put(u, hit); else need.push(u);
        }
        await cache.addAll(need);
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
  if (url.pathname.endsWith('/sw.js')) return; // 새 버전 확인용 (app.js waitForNewVersion): 저장본 말고 늘 서버에서

  if (DEV) {
    e.respondWith(networkFirst(req));
  } else if (isBundled(url)) {
    e.respondWith(bundleFirst(req, url));
  } else {
    e.respondWith(staleWhileRevalidate(req, e));
  }
});

// 한 묶음(같은 버전) 파일: 앱 화면·코드·스타일·콘텐츠·획순·소리 목록
const DEV = ['localhost', '127.0.0.1', '[::1]'].includes(self.location.hostname);
function isBundled(url) {
  const p = url.pathname;
  return p.endsWith('/') || /\.(html|js|css|json|webmanifest)$/.test(p);
}

// 저장본(이 버전) 우선. 저장본에 없을 때만 서버에서 받아 이 버전에 넣어 둔다 (주소 뒤 ?r= 같은 값은 빼고 저장)
async function bundleFirst(req, url) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req, { ignoreSearch: true });
  if (hit) return hit;
  try {
    const res = await fetch(req, { cache: 'reload' });
    if (res.ok && req.mode !== 'navigate') await cache.put(url.origin + url.pathname, res.clone());
    return res;
  } catch (err) {
    if (req.mode === 'navigate') {
      const shell = await cache.match('./');
      if (shell) return shell;
    }
    return Response.error();
  }
}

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
