'use strict';
/*
 * 30일 일본어 첫걸음 — 앱
 *
 * 화면: 홈(30일 진도판) → 수업 → 결과
 * 콘텐츠: content/course.json(목차) + content/days/dayNN.json  (validate.js로 검증 후 사용)
 * 소리:   audio/index.json(텍스트 → mp3) — 파일이 없거나 실패하면 "음성을 불러오지 못했어요"
 * 진행:   localStorage('ja30:progress') — 서버 없음, 새로고침해도 유지
 *
 * 해금 규칙 (course.json의 rules)
 *   - 앞 일차를 끝내면 다음 일차가 열린다.
 *   - 하루(새벽 dayStartsAt시 기준)에 새로 끝낼 수 있는 일차는 dailyNewDays개까지.
 *   - 하루 하나씩: 오늘 하나를 끝내면 다음 일차는 "하루만 더"를 골라야 열린다 (dayStatus의 rest, progress.moreToday).
 *   - 끝낸 일차는 언제든 다시 할 수 있고, 다시 해도 하루 제한에 세지 않는다.
 *   - 정답률이 낮아도 다음 일차를 막지 않는다. 대신 복습을 권한다.
 *
 * 틀린 문제 복습
 *   - 틀린 문제는 태그와 함께 복습 목록에 기록 → 1일·3일 뒤 수업 앞부분에 (날짜가 된 것만 최대 3문제) 다시 낸다.
 *   - 같은 문제를 두 번 연속 맞히면 목록에서 빼고, 7일 뒤 마지막 확인으로 한 번 더 낸다. (아래 "간격 반복 복습")
 *
 * 단계(Stage) — 코스 위에 얹는 상위 레이어 (content/stages.json, content/gates/*.json)
 *   - Stage 0 = 30일 코스. 첫 단계만 처음부터 열리고, 나머지는 앞 단계 통과 테스트에 합격하면 열린다.
 *   - 통과 테스트는 코스 문제를 영역(문자·단어·문장)별로 뽑아 낸다. 합격 기준은 stages.json의 설정값.
 *   - 단계 기록은 localStorage('ja:stages')에 따로 둔다. 30일 코스 기록('ja30:progress')의 형식은 그대로.
 *   - 화면: 홈(현재 단계의 진도판) ↔ 단계 목록 → 통과 테스트 안내 → 테스트 → 결과 → 영역 복습 → 재시험
 *
 * 관리자 모드 (내용 확인용)
 *   - 내 컴퓨터(localhost)에서 주소 끝에 ?admin 을 붙일 때만 켜진다. 배포한 주소에서는 ?admin 을 붙여도 무시된다.
 *   - 모든 일차가 열리고, 문제를 건너뛰거나 정답을 바로 볼 수 있다.
 *   - 빈 진행 기록으로 시작하며 아무것도 저장하지 않는다 (실제 학습 기록은 그대로).
 */

const PROGRESS_KEY = 'ja30:progress';   // 30일 코스 기록 (이름·형식 유지). 다른 코스는 'ja:progress:<코스 id>'
const LEGACY_COURSE_ID = 'ja-30days';
// 테스트 사이트(주소에 -test/가 있는 곳)는 같은 github.io 안의 진짜 사이트와 기록이 섞이지 않게 앞에 'test:'를 붙인다
const STORE_PREFIX = /-test\//.test(location.pathname) ? 'test:' : '';
const STAGES_KEY = STORE_PREFIX + 'ja:stages'; // 단계 기록 (상태, 통과 테스트 시도·점수·통과 일시)
const AUDIO_FAIL = '음성을 불러오지 못했어요';
const LOW_ACCURACY = 0.6;      // 이보다 낮으면 복습을 권한다
const WARMUP_MAX = 3;          // 수업 앞에 넣는 복습 문제 수 (날짜가 된 것만)
const PRACTICE_MAX = 10;       // '틀린 문제 다시 풀기' 한 번에 푸는 문제 수
const app = document.getElementById('app');

// 관리자 모드: 로컬 개발 주소 + ?admin 일 때만
const IS_LOCAL = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(location.hostname) || location.hostname.endsWith('.localhost');
// 관리자 모드: 내 컴퓨터(localhost)와 테스트 사이트에서만. 진짜 사이트에서는 ?admin을 붙여도 꺼져 있다
const ADMIN = (IS_LOCAL || STORE_PREFIX === 'test:') && new URLSearchParams(location.search).has('admin');
// 불러오기 문제 흉내 (테스트 사이트·로컬에서 주소에 ?p0 를 붙였을 때만. 진짜 사이트에서는 켜지지 않는다)
//  실패 흉내: &fail=day08 (그 파일만 계속 실패) / &fail=stages:1 (처음 1번만 실패) · 느린 응답 흉내: &slow=gates:5000 (ms)
const P0_PARAMS = new URLSearchParams(location.search);
const SIM = (IS_LOCAL || STORE_PREFIX === 'test:') && P0_PARAMS.has('p0');
const p0Rule = (name) => {
  const v = SIM ? P0_PARAMS.get(name) : null;
  if (!v) return null;
  const [key, num] = v.split(':');
  return { key, num: num === undefined ? Infinity : Number(num) };
};
const p0Fail = p0Rule('fail');
const p0Slow = p0Rule('slow');
let cacheBust = 0; // 재시도할 때 저장본(캐시)을 건너뛰고 서버에서 새로 받도록 주소에 붙이는 값

// 앱 버전 — sw.js의 CACHE 번호와 같아야 한다 (배포할 때 둘 다 올림, 검사기가 비교). 홈 맨 아래에 보여 줘서
// 휴대폰이 지금 어느 버전으로 돌고 있는지 확인할 수 있게 한다 (2026-12-20)
const APP_VERSION = 'v127';
// 맛보기 전용 페이지 (P1-1, 2026-12-20 확정, 30일 전체): 맛보기(taster)가 있는 일차는
//  수업 마지막 단계 → (완료 기록 저장) → 맛보기 페이지 → "결과 보기" → 완료 화면. 맛보기는 점수·복습·진행 숫자와 무관
const tasterPaged = (day) => !!day && !!day.taster;
// 전체 점검 후속 샘플 (2026-12-25, v107): 테스트 사이트·내 컴퓨터에서 주소에 붙였을 때만 켜진다 (진짜 사이트는 그대로)
//  ?wr 쓰기 판정 최소선 · ?sp 말하기 인식 결과 나란히 · ?kr 한국어 대조 설명 · ?ob 처음 온 사람 약속 줄 · ?wbx 단어장 검색·틀린 단어 · ?s107 전부
// v108: 주소의 샘플 표시는 이 탭(세션) 동안 기억한다 → 새로고침·화면 이동·새 버전 받기 뒤에도 유지. 탭을 닫거나 ?s107=off 면 꺼진다
const SAMPLE_KEYS = ['wr', 'sp', 'kr', 'ob', 'wbx', 'st', 'wk', 'my', 'fba'];
const SAMPLE_NAMES = { wr: '쓰기 판정', sp: '말하기 결과', kr: '대조 설명', ob: '온보딩 약속', wbx: '단어장 찾기', st: '학습 통계', wk: '약점 분석', my: '내 기록과 개인정보', fba: '의견 보내기' };
const SAMPLE_SS = STORE_PREFIX + 'ja:s107';
const samplesOn = (() => {
  if (!(IS_LOCAL || STORE_PREFIX === 'test:')) return [];
  if (P0_PARAMS.get('s107') === 'off') { sessionStorage.removeItem(SAMPLE_SS); return []; }
  let saved = [];
  try { saved = JSON.parse(sessionStorage.getItem(SAMPLE_SS)) || []; } catch (_) { saved = []; }
  const fromUrl = P0_PARAMS.has('s107') ? SAMPLE_KEYS : SAMPLE_KEYS.filter((k) => P0_PARAMS.has(k));
  const on = [...new Set([...saved, ...fromUrl])].filter((k) => SAMPLE_KEYS.includes(k));
  if (on.length) sessionStorage.setItem(SAMPLE_SS, JSON.stringify(on));
  return on;
})();
// 주소로 연 샘플은 그 화면을 바로 연다 (처음 열 때 한 번만)
const SAMPLE_SITE = IS_LOCAL || STORE_PREFIX === 'test:'; // 샘플 주소·샘플 모음은 테스트 사이트·내 컴퓨터에서만 (진짜 사이트에서는 주소에 붙여도 무시)
const SAMPLE_OPEN = !SAMPLE_SITE ? null : P0_PARAMS.has('s107') && P0_PARAMS.get('s107') !== 'off' ? 'hub' : SAMPLE_KEYS.find((k) => P0_PARAMS.has(k)) || null;
const S107 = (k) => samplesOn.includes(k);
// v109 (2026-12-25 승인): 다섯 가지 모두 기본 화면에 적용. 샘플 표시는 이제 '바로 가기'와 온보딩 미리 보기(진도가 있어도 보기)에만 쓴다
const WRJ = true, SPX = true, KRX = true, WBX = true;
const OB_PREVIEW = S107('ob');


// P1-5 (2026-12-19): 보기 3개짜리 문제에 콘텐츠의 extra(모양·소리가 비슷한 4번째 보기)가 있으면 4지선다로 보여 준다.
// 원래 문제(items·answer)는 그대로 두고 화면용 사본만 만든다. 통과 테스트는 원래 보기 그대로
function withExtra(step) {
  if (!step.extra || (session && session.kind === 'gate') || (step.type !== 'choice' && step.type !== 'listen') || step.items.length !== 3) return step;
  const at = Math.floor(Math.random() * 4);
  const items = step.items.slice();
  items.splice(at, 0, step.extra);
  return Object.assign({}, step, { items, answer: step.answer >= at ? step.answer + 1 : step.answer });
}
// 홈 제목 아래 30일 약속 문구 (P1-2 A안, 2026-12-19 확정): 실제 도달 범위만 적는다
const PROMISE = '30일이면 히라가나를 읽고, 기본 문장을 말할 수 있어요';

let course = null;             // course.json
let days = [];                 // 일차 객체 (index = n-1)
const stepIndex = new Map();   // step id → { step, n }
let progress = null;
let session = null;            // 진행 중인 수업
let stagesCfg = null;          // content/stages.json
let stageProg = null;          // 단계 기록
const courseCache = new Map(); // 코스 파일 → { course, days }
const gateCache = new Map();   // 통과 테스트 파일 → gate

// ───────── DOM 헬퍼 ─────────
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}

// 요소의 내용을 통째로 바꾼다. 브라우저 기본 replaceChildren은 null·undefined를 "null" 글자로 그려 버리므로
// (따라 말하기 화면에 "null"이 보였던 원인) 빈 값(null, undefined, false, '')은 건너뛴다. 내용 교체는 항상 이 함수로.
function setKids(el, ...kids) {
  el.replaceChildren(...kids.flat().filter((k) => k != null && k !== false && k !== ''));
}

let atHome = false;        // 지금 홈 화면인지 (새 버전을 바로 적용해도 되는 때)
let updateWaiting = false; // 수업 중에 새 버전이 들어왔으면 홈으로 올 때 적용
function render(...nodes) {
  atHome = false; // renderHome이 다시 true로
  document.body.classList.remove('home2'); // 홈 전용 배치는 홈에서만 (renderHome이 다시 붙인다)
  ensureHomeDefs(); // 붓 테두리·도장 번짐 필터 (모든 화면 공통)
  // 따라 말하기 화면을 벗어나면 녹음을 지우고 마이크를 끈다 (방금 만든 따라 말하기 화면을 처음 그릴 때는 제외)
  if (speakState && speakState.fresh) speakState.fresh = false;
  else cleanupSpeak();
  const band = ADMIN
    ? h('div', { class: 'admin-band', role: 'note' },
      h('span', {}, '🔧 관리자 모드 · 모든 일차 열림 · 기록 저장 안 됨'),
      h('a', { href: location.pathname }, '끄기'))
    : null;
  setKids(app, ...[band, ...nodes].filter(Boolean));
  window.scrollTo(0, 0);
}

const hasKana = (s) => /[぀-ヿ一-龯]/.test(s);
const norm = (s) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '').replace(/[.!?。！？、,]+$/u, '');
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

function shuffled(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function fmtDuration(secs) {
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return m ? `${m}분 ${s}초` : `${s}초`;
}

let toastTimer = null;
function toast(msg) {
  let el = document.getElementById('toast');
  if (!el) {
    el = h('div', { id: 'toast', class: 'toast', role: 'status', 'aria-live': 'polite' });
    document.body.append(el);
  }
  el.textContent = msg;
  // v91: 아래 고정 칸(홈 시작 버튼·수업 계속 버튼)이 보이면 그 위 12px에 띄운다 (겹치지 않게)
  const bars = [...document.querySelectorAll('.h2-dock, .footer')].map((b) => b.getBoundingClientRect()).filter((r) => r.height && r.bottom >= innerHeight - 2 && r.top < innerHeight);
  el.style.bottom = bars.length ? `${Math.round(innerHeight - Math.min(...bars.map((r) => r.top)) + 12)}px` : '';
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

// ───────── 소리 ─────────
// "tts:텍스트" → audio/index.json에 등록된 mp3. 기기 음성합성은 쓰지 않는다(기기마다 소리가 달라서).
let audioIndex = {};
const audioBlobs = new Map(); // 파일 경로 → 미리 받아 둔 blob URL
let currentAudio = null;

async function loadAudioIndex() {
  try {
    const res = await fetch('audio/index.json', { cache: 'no-cache' });
    if (res.ok) audioIndex = (await res.json()).files || {};
  } catch (_) { /* 목록이 없으면 모든 소리가 '불러오지 못함'으로 처리된다 */ }
}

function audioFileFor(src) {
  if (!src) return null;
  return src.startsWith('tts:') ? audioIndex[src.slice(4).trim()] || null : src;
}

// 수업에 필요한 소리를 시작할 때 모두 받아 둔다 (버튼을 누르는 순간 바로 재생 → 아이폰 재생 차단 방지)
function preloadAudio(steps) {
  for (const step of steps) {
    for (const t of stepAudioTexts(step)) {
      const file = audioFileFor(`tts:${t}`);
      if (!file || audioBlobs.has(file)) continue;
      audioBlobs.set(file, null);
      fetch(file)
        .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(r.status))))
        .then((b) => audioBlobs.set(file, URL.createObjectURL(b)))
        .catch(() => audioBlobs.delete(file));
    }
  }
}

const EACH_GAP_MS = 1000;      // 여러 소리를 차례로 읽을 때, 앞 소리의 목소리가 끝나고 다음 목소리가 시작될 때까지 쉬는 시간
let seqTimer = null;

// 소리 파일마다 앞뒤에 조용한 여백이 있다 (TTS 파일은 앞 약 0.2초, 뒤 약 1.5초).
// 파일을 한 번 풀어 목소리가 실제로 시작·끝나는 시각을 재 두고, 그 기준으로 다음 소리를 시작한다.
const voiceSpans = new Map(); // 파일 → Promise<{ lead, end, dur } | null> (초)
let decodeCtx = null;
function voiceSpan(file) {
  if (!voiceSpans.has(file)) {
    voiceSpans.set(file, (async () => {
      try {
        const AC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
        if (!AC) return null;
        decodeCtx = decodeCtx || new AC(1, 1, 44100);
        const buf = await (await fetch(audioBlobs.get(file) || file)).arrayBuffer();
        const ab = await new Promise((ok, no) => { const p = decodeCtx.decodeAudioData(buf, ok, no); if (p && p.catch) p.catch(no); });
        const d = ab.getChannelData(0);
        let peak = 0;
        for (let i = 0; i < d.length; i++) { const v = Math.abs(d[i]); if (v > peak) peak = v; }
        if (!peak) return null;
        const th = peak * 0.03;
        let s = 0; while (s < d.length && Math.abs(d[s]) < th) s++;
        let e = d.length - 1; while (e > s && Math.abs(d[e]) < th) e--;
        return { lead: s / ab.sampleRate, end: (e + 1) / ab.sampleRate, dur: ab.duration };
      } catch (err) { return null; }
    })());
  }
  return voiceSpans.get(file);
}

// src: "tts:텍스트" 하나, 또는 그런 것의 배열(한 글자씩 차례로 천천히 읽기)
function play(src, auto) {
  stopAudio();
  if (Array.isArray(src)) {
    const files = src.map(audioFileFor);
    files.forEach((f) => { if (f) voiceSpan(f); }); // 첫 소리는 바로 틀고, 그동안 나머지 길이를 잰다
    let i = 0;
    const next = () => {
      seqTimer = null;
      if (i >= src.length) return;
      const k = i++;
      let moved = false;
      const go = () => { if (moved) return; moved = true; if (seqTimer) { clearTimeout(seqTimer); seqTimer = null; } const cur = currentAudio; if (cur) cur.pause(); next(); };
      const a = playOne(src[k], auto && k === 0, go); // 길이를 못 재면 파일이 끝날 때 넘어간다
      if (!a || k + 1 >= src.length) return;
      // 목소리가 시작되면: 이 목소리 끝 + 1초 − 다음 파일의 앞 여백 뒤에 다음 소리를 시작
      a.addEventListener('playing', () => {
        Promise.all([voiceSpan(files[k]), voiceSpan(files[k + 1])]).then(([cur, nxt]) => {
          if (moved || currentAudio !== a || !cur) return;
          const r = a.playbackRate || 1; // 느리게면 파일 속 시간이 늘어난다 (쉬는 1초는 그대로)
          const wait = ((cur.end - a.currentTime) * 1000) / r + EACH_GAP_MS - (nxt ? (nxt.lead * 1000) / r : 0);
          seqTimer = setTimeout(go, Math.max(0, wait));
        });
      }, { once: true });
    };
    next();
    return;
  }
  playOne(src, auto);
}

function playOne(src, auto, onEnded) {
  const file = audioFileFor(src);
  if (!file) { toast(AUDIO_FAIL); return; }
  const a = new Audio(audioBlobs.get(file) || file);
  currentAudio = a;
  const rate = audioRate(); // 개선 7번: 느리게 (음 높이 유지)
  if (rate !== 1) { a.defaultPlaybackRate = rate; a.playbackRate = rate; a.preservesPitch = true; a.webkitPreservesPitch = true; }
  let failed = false;
  const fail = () => {
    if (failed || currentAudio !== a) return;
    failed = true;
    toast(AUDIO_FAIL);
  };
  a.addEventListener('error', fail);
  if (onEnded) a.addEventListener('ended', () => { if (currentAudio === a) onEnded(); });
  a.play().catch((e) => {
    // 자동 재생이 브라우저 정책으로 막힌 경우는 조용히 넘어간다 (🔊 버튼으로 들을 수 있음)
    if (auto && e && e.name === 'NotAllowedError') return;
    fail();
  });
  return a;
}

function stopAudio() {
  if (seqTimer) { clearTimeout(seqTimer); seqTimer = null; }
  if (currentAudio) {
    currentAudio.pause();
    currentAudio = null;
  }
}

// ───────── 듣기 속도 (개선 7번, 2026-12-24 샘플 승인 → v105 기본) ─────────
// 느리게 = 재생 속도 0.8배, 음 높이는 그대로 (preservesPitch). 고른 속도는 이 기기에 기억한다 (진도 기록과 따로)
// 내 녹음 다시 듣기는 바꾸지 않는다 (playOne을 거치는 원음만)
const SPD = true; // v105: 샘플 승인 → 기본
const SPEED_KEY = STORE_PREFIX + 'ja:speed';
const SLOW_RATE = 0.8;
let audioSpeed = 'normal';
try { if (localStorage.getItem(SPEED_KEY) === 'slow') audioSpeed = 'slow'; } catch (_) { /* 저장소를 못 씀 → 보통 */ }
const audioRate = () => (SPD && audioSpeed === 'slow' ? SLOW_RATE : 1);
function speedToggle(onChange) {
  if (!SPD) return null;
  const wrap = h('div', { class: 'spd', role: 'group', 'aria-label': '듣기 속도' });
  const btn = (v, label) => h('button', {
    'data-v': v, 'aria-pressed': String(audioSpeed === v),
    onclick: () => {
      audioSpeed = v;
      try { localStorage.setItem(SPEED_KEY, v); } catch (_) { /* 이번만 적용 */ }
      document.querySelectorAll('.spd button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === v)));
      if (onChange) onChange(v);
    },
  }, label);
  wrap.append(btn('normal', '보통'), btn('slow', '느리게'));
  return wrap;
}
// 단어장·가나표 위쪽에 놓는 한 줄: "소리 속도 [보통|느리게]"
const speedRow = () => (SPD ? h('div', { class: 'spd-row' }, h('span', {}, '소리 속도'), speedToggle()) : null);

// 문제의 소리: audioMode "each"면 "あ、い、う"를 한 글자씩 나눠 천천히 읽는다
function stepSound(step) {
  if (!step.audio) return null;
  if (step.audioMode === 'each') return step.audio.slice(4).split('、').map((t) => `tts:${t.trim()}`).filter((t) => t.length > 4);
  return step.audio;
}

// 스피커 아이콘: 이모지 대신 먹으로 그린 작은 그림 (기능 표시용 최소한, 앱 제작 규칙 2번)
function speakerIcon() {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('class', 'spk-ico');
  s.innerHTML = '<path d="M4 9h4l5-4v14l-5-4H4z" style="fill:currentColor"/><path d="M16 8.5c1.4 1 1.4 6 0 7M18.5 6c2.8 2.2 2.8 9.8 0 12" style="fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round"/>';
  return s;
}
// 붓선 진행 막대: 옅은 먹 바탕 위에 인주 붓선이 지금까지 온 만큼 그어진다
function brushStroke(pct) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 300 18'); s.setAttribute('preserveAspectRatio', 'none'); s.setAttribute('aria-hidden', 'true');
  const d = 'M3 9 C 50 6, 110 7, 160 7 S 260 6, 297 8 L 296 11 C 240 12, 160 11, 100 12 S 30 13, 4 12 Z';
  const id = `bs${Math.round(pct * 10)}`;
  s.innerHTML = `<path d="${d}" style="fill:var(--ink-12)"/><clipPath id="${id}"><rect x="0" y="0" width="${(300 * pct) / 100}" height="18"/></clipPath><path d="${d}" clip-path="url(#${id})" style="fill:var(--seal)" filter="url(#h2-ink3)"/>`;
  return s;
}
// 인주 동그라미 도장 (맞힌 칸·완료 표시). n으로 기울기·진하기·번짐을 정한다 (홈 진도판 도장과 같은 규칙)
function sealMark(n, px) {
  return h('span', {
    class: 'seal-mark', 'aria-hidden': 'true',
    style: `${px ? `width:${px}px;height:${px}px;` : ''}transform:translate(-50%,-50%) rotate(${[-9, 5, -3, 11, -6, 2, -12, 7][n % 8]}deg);opacity:${[.97, .8, .9, .74, .93, .85][n % 6]};filter:url(#h2-ink${(n % 3) + 1})`,
  });
}
// 틀린 칸에 붓으로 그은 사선
function slashMark() {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('class', 'slash-mark'); s.setAttribute('viewBox', '0 0 100 100'); s.setAttribute('preserveAspectRatio', 'none'); s.setAttribute('aria-hidden', 'true');
  s.innerHTML = '<path d="M8 90 C 30 66, 60 36, 92 10 L 95 14 C 64 42, 34 72, 12 94 Z" style="fill:var(--seal)" filter="url(#h2-ink2)"/>';
  return s;
}
const speakerBtn = (src, small) =>
  h('button', { class: small ? 'speaker small' : 'speaker', 'aria-label': '소리 듣기', onclick: () => play(src) }, speakerIcon());

// ───────── 날짜·규칙 ─────────
function rules() {
  return Object.assign({ dailyNewDays: 2, dayStartsAt: 4 }, course.rules || {});
}

// 학습 날짜: 새벽 dayStartsAt시 전은 전날로 친다
function studyDate(d) {
  const t = new Date((d ? new Date(d) : new Date()).getTime() - rules().dayStartsAt * 3600e3);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}

// ───────── 진행 상태 ─────────
function freshProgress() {
  return { v: 1, courseId: course.id, completed: {}, review: {}, recheck: {}, lastResult: null, lastVisit: null };
}

// 30일 코스는 처음부터 쓰던 키를 그대로 쓰고, 이후 코스는 코스 id별 키를 쓴다
const progressKey = (id) => STORE_PREFIX + (id === LEGACY_COURSE_ID ? PROGRESS_KEY : `ja:progress:${id}`);

function loadProgress() {
  if (ADMIN) return freshProgress(); // 관리자 모드는 저장된 기록을 읽지도 쓰지도 않는다
  let p = null;
  try { p = JSON.parse(localStorage.getItem(progressKey(course.id))); } catch (_) { /* 손상된 값 */ }
  if (!p || p.v !== 1 || p.courseId !== course.id) p = freshProgress();
  p.completed = p.completed || {};
  p.review = p.review || {};
  p.recheck = p.recheck || {};
  // 콘텐츠에서 사라진 문제는 복습 목록에서 정리
  for (const id of Object.keys(p.review)) if (!stepIndex.has(id)) delete p.review[id];
  for (const id of Object.keys(p.recheck)) if (!stepIndex.has(id)) delete p.recheck[id];
  // 예전 기록(다시 낼 날짜 due가 없음): 연속 정답 0개 → 틀린 날 +1일, 1개 → +3일
  for (const r of Object.values(p.review)) {
    if (!r.due) r.due = addDays(studyDate(r.wrongAt), r.streak >= 1 ? REVIEW_GAPS[1] : REVIEW_GAPS[0]);
  }
  return p;
}

function saveProgress(fromSync) {
  if (ADMIN) return;
  try { localStorage.setItem(progressKey(course.id), JSON.stringify(progress)); } catch (_) { /* 저장 불가(개인정보 보호 모드 등) */ }
  if (!fromSync) scheduleSync(); // 로그인했으면 잠시 뒤 계정에도 저장 (테스트 사이트만)
}

// ───────── 이벤트 기록 (기기 안에만) ─────────
// localStorage('ja:events') = { v:1, uid, startedCourses:{코스 id:true}, lastOpen, firstOpen, events:[{t, e, ...}] }
//  - uid는 무작위 익명 번호. 이름·이메일 같은 개인정보는 받지도 기록하지도 않는다.
//  - 어디로도 보내지 않는다. 주소 끝에 #log 를 붙이면 보고 내보낼 수 있다.
//  - 너무 쌓이면 오래된 것부터 지운다 (EVENT_MAX개까지).
const EVENTS_KEY = STORE_PREFIX + 'ja:events';
const EVENT_MAX = 5000;
let eventStore = null;

function newUid() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  const b = new Uint8Array(16);
  (window.crypto || { getRandomValues: (a) => a.map(() => Math.random() * 256) }).getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

function loadEvents() {
  let s = null;
  if (!ADMIN) { try { s = JSON.parse(localStorage.getItem(EVENTS_KEY)); } catch (_) { /* 손상된 값 */ } }
  if (!s || s.v !== 1 || !Array.isArray(s.events)) s = { v: 1, uid: newUid(), startedCourses: {}, events: [] };
  s.startedCourses = s.startedCourses || {};
  eventStore = s;
}

function saveEvents() {
  if (ADMIN) return; // 관리자 모드는 기록하지 않는다
  if (eventStore.events.length > EVENT_MAX) eventStore.events.splice(0, eventStore.events.length - EVENT_MAX);
  try { localStorage.setItem(EVENTS_KEY, JSON.stringify(eventStore)); } catch (_) {
    // 저장 공간이 꽉 찼으면 오래된 절반을 지우고 한 번 더
    eventStore.events.splice(0, Math.ceil(eventStore.events.length / 2));
    try { localStorage.setItem(EVENTS_KEY, JSON.stringify(eventStore)); } catch (__) { /* 저장 불가 */ }
  }
}

function logEvent(name, data) {
  if (!eventStore) loadEvents();
  // 값이 비어 있는(null·undefined·NaN) 칸은 남기지 않는다 — 기록 화면·CSV에 개발용 값이 보이지 않게
  const clean = Object.fromEntries(Object.entries(data || {}).filter(([, v]) => v != null && !(typeof v === 'number' && Number.isNaN(v))));
  // n: 기기 안 순번 (참가자 전송 때 어디까지 보냈는지 기억하는 데 쓴다), v: 앱 버전 (2026-12-20)
  eventStore.seq = (eventStore.seq || 0) + 1;
  eventStore.events.push(Object.assign({ t: new Date().toISOString(), e: name }, clean, { n: eventStore.seq, v: APP_VERSION }));
  saveEvents();
  if (TESTER_SEND_ON.has(name)) setTimeout(() => sendTesterEvents(), 500);
}

// 앱을 열 때: app_open, 그리고 다른 날 다시 왔으면 day_return(처음 연 날부터 며칠째인지, 며칠 만인지)
function logAppOpen() {
  loadEvents();
  const now = new Date().toISOString();
  const today = studyDate(now);
  if (!eventStore.firstOpen) eventStore.firstOpen = now;
  const last = eventStore.lastOpen;
  eventStore.lastOpen = now;
  logEvent('app_open', { courseId: course ? course.id : null });
  if (last && studyDate(last) !== today) {
    const dayNo = (a, b) => Math.round((new Date(b) - new Date(a)) / 864e5);
    logEvent('day_return', { dayNo: dayNo(studyDate(eventStore.firstOpen), today) + 1, gapDays: dayNo(studyDate(last), today) });
  }
}

// 수업·복습·테스트가 끝나기 전에 나가면 어느 문제에서 나갔는지 남긴다 (한 번만)
function logExit(how) {
  if (!session || session.finished || session.exitLogged) return;
  session.exitLogged = true;
  logEvent('lesson_exit', Object.assign(sessionInfo(), { at: session.i + 1, of: session.items.length, how }));
}

function sessionInfo() {
  const s = session;
  if (s.kind === 'day') return { kind: s.day.type === 'review' ? 'review_day' : 'day', day: s.day.n };
  if (s.kind === 'gate') return { kind: 'gate', stage: s.stage.id };
  return s.area ? { kind: 'practice', area: s.area.id } : { kind: 'practice' }; // 전체 복습이면 area 칸을 아예 두지 않는다 (기록 화면에 null이 보이지 않게)
}

window.addEventListener('pagehide', () => logExit('close'));

// ───────── 테스트 참가자 전송 (P2-1 학습 지표 샘플, 2026-12-20) ─────────
// 테스트 참가자 코드(?tester=T01)를 받고 본인이 동의했을 때만, 기기 안 기록(ja:events) 중 아직 안 보낸 것을
// 운영자의 구글 시트(Apps Script 웹 앱)로 보낸다. 일반 사용자에게서는 아무것도 보내지 않는다.
//  - 보내는 것: 기록의 이벤트 이름·시각·순번·앱 버전과 숫자·번호 칸 (정답 여부, 걸린 시간, 일차, 문제 번호 등)
//  - 보내지 않는 것: 이름·연락처(애초에 없음), 녹음, 쓴 글씨, 직접 입력한 글
//  - v124부터 진짜 사이트에서도 켤 수 있다 (TESTER_ON_REAL). ?tester=off 또는 [내 기록과 개인정보 → 테스트 참가 그만두기]로 끈다.
//  - 언제: 앱을 열 때, 수업·복습·테스트가 끝나거나 중간에 나갈 때, 앱을 내릴 때(화면이 숨겨질 때)
const TESTER_SHEET_URL = 'https://script.google.com/macros/s/AKfycbzFI-1PkbnBGc1wQ908OrvozUDu6zhPXQ32Jg-63yIW56jI6WbdX-YzZjaVOaMCokoetQ/exec'; // 구글 Apps Script 웹 앱 주소 (운영자가 시트를 만든 뒤 넣는다)
const TESTER_ENDPOINT = (IS_LOCAL && P0_PARAMS.get('endpoint')) || TESTER_SHEET_URL; // 로컬 시험에서만 ?endpoint= 로 바꿔 볼 수 있다
const TESTER_KEY = STORE_PREFIX + 'ja:tester';
// v123 샘플 → v124 진짜 사이트 반영 (2026-12-26 사용자 테스트 추천안: 진짜 사이트 + 참가 코드)
const TESTER_ON_REAL = true; // v124 (2026-12-26 승인): 진짜 사이트에서도 참가 코드를 받는다
const TESTER_ALLOWED = IS_LOCAL || STORE_PREFIX === 'test:' || TESTER_ON_REAL;
const TESTER_KEEP = '테스트가 끝나고 3개월 안에 지워요'; // 보관 기간 (처리방침 2-1과 같게)
const TESTER_RE = /^T\d{2,3}$/;
const TESTER_SEND_ON = new Set(['lesson_complete', 'lesson_exit', 'review_complete', 'gate_complete', 'course_complete']);
const TESTER_BATCH = 150; // 한 번에 보내는 개수 (앱을 내릴 때도 끝까지 가게 작게)
let tester = null; // { code, consent: true|false|null, at, sentN, sentAt, err }
let testerSending = false;

function loadTester() {
  try { tester = JSON.parse(localStorage.getItem(TESTER_KEY)); } catch (_) { tester = null; }
}
function saveTester() {
  try { if (tester) localStorage.setItem(TESTER_KEY, JSON.stringify(tester)); else localStorage.removeItem(TESTER_KEY); } catch (_) { /* 저장 불가 */ }
}
const testerOn = () => TESTER_ALLOWED && !ADMIN && !!tester && tester.consent === true;

// 앱을 열 때: 주소의 참가자 코드를 기억한다 (한 번 받으면 홈 화면 아이콘으로 열어도 이어서 보낸다)
function initTester() {
  if (!TESTER_ALLOWED || ADMIN) return;
  loadTester();
  const q = (P0_PARAMS.get('tester') || '').trim().toUpperCase();
  if (q === 'OFF') { tester = null; saveTester(); return; }
  if (TESTER_RE.test(q) && (!tester || tester.code !== q)) { tester = { code: q, consent: null, sentN: 0 }; saveTester(); }
}

// 처음 한 번: 무엇을 보내는지 보여 주고 동의를 받는다. 동의 전 기록은 보내지 않는다
async function askTesterConsent() {
  if (!tester || tester.consent !== null) return;
  const ok = await askConfirm(`사용자 테스트 참가 (${tester.code})\n\n`
    + '앱을 쓰는 동안 학습 기록을 운영자의 구글 시트로 보내요.\n'
    + '• 보내는 것: 앱을 연 날, 수업 시작·완료·중간에 나간 문제, 정답 여부와 걸린 시간, 복습·통과 테스트 결과\n'
    + '• 보내지 않는 것: 이름·연락처, 녹음한 목소리, 쓴 글씨\n'
    + `• 보낸 기록은 ${TESTER_KEEP}.\n`
    + '• 그만두려면 [내 기록과 개인정보]에서 [테스트 참가 그만두기]를 누르세요. 테스트가 끝나면 보내기를 꺼요.', '참여하고 보내기', '보내지 않기');
  if (!eventStore) loadEvents();
  tester.consent = ok;
  tester.at = new Date().toISOString();
  tester.sentN = eventStore.seq || 0; // 동의한 다음 기록부터 보낸다
  saveTester();
  renderHome();
}

// v123 샘플: 참가 그만두기 — 동의를 거둔다 (같은 코드 주소로 다시 열어도 다시 묻지 않게 코드는 남기고 consent=false)
async function testerStop() {
  if (!testerOn()) return;
  const ok = await askConfirm(`테스트 참가를 그만둘까요? (${tester.code})\n\n이 뒤의 기록은 운영자에게 보내지 않아요. 기기 안 진도는 그대로예요.`, '참가 그만두기', '계속 참가');
  if (!ok) return;
  tester.consent = false;
  tester.at = new Date().toISOString();
  saveTester();
  toast('테스트 참가를 그만뒀어요');
  renderMyData(true);
}

async function sendTesterEvents() {
  if (TESTER_ALLOWED && !ADMIN) loadTester(); // 다른 탭에서 끄거나 바꿨을 수 있으니 저장된 값으로 다시 확인
  if (!testerOn() || !TESTER_ENDPOINT || testerSending || !navigator.onLine) return;
  if (!eventStore) loadEvents();
  const pending = eventStore.events.filter((ev) => typeof ev.n === 'number' && ev.n > (tester.sentN || 0)).slice(0, TESTER_BATCH);
  if (!pending.length) return;
  testerSending = true;
  let more = false;
  try {
    // text/plain으로 보내야 브라우저가 사전 확인(CORS preflight) 없이 바로 보낸다
    const res = await fetch(TESTER_ENDPOINT, {
      method: 'POST', keepalive: true, headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ tester: tester.code, uid: eventStore.uid, v: APP_VERSION, events: pending }),
    });
    const r = await res.json();
    if (r && r.ok) {
      tester.sentN = Math.max(tester.sentN || 0, Number(r.last) || 0);
      tester.sentAt = new Date().toISOString();
      tester.err = null;
      more = eventStore.events.some((ev) => typeof ev.n === 'number' && ev.n > tester.sentN);
    } else tester.err = (r && r.err) || '응답 이상';
  } catch (e) {
    tester.err = '보내기 실패 (인터넷 연결 확인)';
  } finally {
    testerSending = false;
    saveTester();
  }
  if (more) setTimeout(() => sendTesterEvents(), 300);
}

document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') sendTesterEvents(); });

// ───────── 테스트 기록 보내기 버튼 (P2-1 수집 버튼 샘플, 2026-12-20, 받는 곳 ③ 구글 시트로 확정) ─────────
// 로컬·테스트 사이트에서 주소에 ?p21 을 붙였을 때만 홈과 수업 완료 화면에 버튼이 보인다.
// 누르면 아직 안 보낸 기록을 종류별로 먼저 보여 주고, 동의 체크를 해야 "보내기"가 눌린다.
// 보내기 = 의견 한 줄(선택)을 feedback 이벤트로 남기고, 쌓인 기록과 함께 참가자 시트로 바로 보낸다 (sendTesterEvents).
// 참가자 코드(?tester=T01)에 동의한 사람만 보낼 수 있다. 이름·연락처는 받지 않는다.
const P21 = (IS_LOCAL || STORE_PREFIX === 'test:') && P0_PARAMS.has('p21');
const FEEDBACK_MAX = 100;
const SEND_LABELS = [
  ['app_open', '앱을 연 횟수'], ['day_return', '다른 날 다시 온 기록'], ['lesson_start', '수업 시작'], ['lesson_complete', '수업 완료'],
  ['lesson_exit', '수업 중간에 나감'], ['step_answer', '문제 풀이 (정답 여부·걸린 시간)'], ['review_start', '복습 시작'], ['review_complete', '복습 완료'],
  ['gate_start', '통과 테스트 시작'], ['gate_complete', '통과 테스트 결과'], ['speak_attempt', '따라 말하기 녹음 횟수 (목소리는 없음)'], ['speak_selfcheck', '따라 말하기 스스로 확인'],
  ['write_check', '쓰기 판정 (글씨 그림은 없음)'], ['write_result', '쓰기 결과'], ['taster', '맛보기'], ['more_today', '하루 하나씩 선택'],
  ['feedback', '의견'], ['send_log', '보내기 버튼'],
];

function openSendLog(from) {
  if (!eventStore) loadEvents();
  if (TESTER_ALLOWED && !ADMIN) loadTester();
  const close = () => box.remove();
  const box = h('div', { class: 'modal-back', role: 'dialog', 'aria-modal': 'true', onclick: (e) => { if (e.target === box) close(); } });
  const card = h('div', { class: 'card modal send-log' }, h('h2', {}, '테스트 기록 보내기'));
  box.append(card);
  if (!testerOn()) {
    card.append(
      h('p', {}, '테스트 참가 코드가 없어서 보낼 수 없어요.'),
      h('p', { class: 'small muted' }, '운영자에게 받은 주소(끝에 ?tester=T01 같은 코드가 붙은 주소)로 열고 "참여하고 보내기"를 눌러 주세요.'),
      h('div', { class: 'stage-btns' }, h('button', { class: 'btn', onclick: close }, '닫기')));
    document.body.append(box);
    return;
  }
  const unsent = eventStore.events.filter((ev) => typeof ev.n === 'number' && ev.n > (tester.sentN || 0));
  const counts = new Map();
  for (const x of unsent) counts.set(x.e, (counts.get(x.e) || 0) + 1);
  const shown = SEND_LABELS.filter(([k]) => counts.get(k));
  const comment = h('input', { type: 'text', class: 'send-comment', maxlength: String(FEEDBACK_MAX), placeholder: '예: 7일차 듣기 문제가 어려웠어요 (안 써도 돼요)' });
  const agree = h('input', { type: 'checkbox' });
  const msg = h('p', { class: 'small', role: 'status' });
  const sendBtn = h('button', { class: 'btn', disabled: true }, '보내기');
  agree.onchange = () => { sendBtn.disabled = !agree.checked; };
  sendBtn.onclick = async () => {
    sendBtn.disabled = true; agree.disabled = true; comment.disabled = true;
    msg.textContent = '보내는 중…';
    const text = comment.value.trim().slice(0, FEEDBACK_MAX);
    if (text) logEvent('feedback', { from, text });
    logEvent('send_log', { from, unsent: unsent.length, comment: !!text });
    // 다른 전송이 진행 중이면 끝날 때까지 잠깐 기다렸다가 남은 것까지 보낸다
    for (let i = 0; i < 20; i++) {
      if (!testerSending) await sendTesterEvents();
      if (tester.err || !eventStore.events.some((ev) => typeof ev.n === 'number' && ev.n > (tester.sentN || 0))) break;
      await new Promise((r) => setTimeout(r, 400));
    }
    const left = eventStore.events.filter((ev) => typeof ev.n === 'number' && ev.n > (tester.sentN || 0)).length;
    if (!left) {
      msg.textContent = `보냈어요. 고마워요! (${tester.code} · ${tester.sentN}번까지)`;
      sendBtn.textContent = '보냄';
    } else {
      msg.textContent = `${tester.err || (TESTER_ENDPOINT ? '아직 못 보냈어요' : '받을 시트 주소가 없어요')}. 기록은 기기에 남아 있어서 다음에 앱을 열 때 다시 보내요.`;
      sendBtn.textContent = '다시 보내기'; sendBtn.disabled = false;
    }
  };
  card.append(
    h('p', { class: 'small' }, h('b', {}, tester.code), ` · 아직 안 보낸 기록 ${unsent.length}개`),
    shown.length
      ? h('div', { class: 'log-counts' }, shown.flatMap(([k, label]) => [h('span', {}, label), h('b', {}, String(counts.get(k)))]))
      : h('p', { class: 'small muted' }, '새 기록은 모두 보냈어요. 의견만 보낼 수 있어요.'),
    h('p', { class: 'small muted' }, '들어가지 않는 것: 이름·연락처, 녹음한 목소리, 쓴 글씨 그림, 직접 입력한 답'),
    h('label', { class: 'small' }, '의견 한 줄 (선택 · 이름이나 연락처는 쓰지 마세요)'),
    comment,
    h('label', { class: 'send-agree small' }, agree, ' 위 기록과 의견을 운영자 구글 시트로 보내는 데 동의해요'),
    msg,
    h('div', { class: 'stage-btns' },
      h('button', { class: 'btn secondary', onclick: close }, '닫기'),
      sendBtn));
  document.body.append(box);
}

// ───────── 연속 학습(스트릭)·알림 제안 (P2-2 샘플, 2026-12-20) ─────────
// 로컬·테스트 사이트에서 ?p22=a|b|c 일 때만 홈에 연속 일수가 보인다 (a: 한 줄, b: 이번 주 점, c: 카드).
// 규칙 (결정기록 P2 3번):
//  - 학습한 날 = 일차 수업 완료·복습 완료·통과 테스트 완료가 하나라도 있는 날. 날짜는 개방 규칙과 같은 studyDate(새벽 4시 기준).
//  - 하루에 여러 개 해도 1일.
//  - 오늘 아직 안 했으면 어제까지로 센다 (오늘 하면 +1).
//  - 하루를 빠지면 한 주(월~일)에 한 번은 "지켜 준 날"로 이어 준다. 이틀 연속 빠지면 새로 시작.
// 새 저장 칸은 만들지 않는다: 기기 기록(ja:events)과 progress.completed 의 날짜로 계산한다.
// 2026-12-20 B안(이번 주 점)·캘린더 알림 먼저·한 주 한 번 지켜 주기로 확정. v72부터 진짜 사이트에도 늘 켠다 (3안 비교 ?p22=a|c 는 로컬·테스트 사이트만).
const STREAK_ON = true;
const P22 = (IS_LOCAL || STORE_PREFIX === 'test:') && ['a', 'c'].includes((P0_PARAMS.get('p22') || '').toLowerCase()) ? P0_PARAMS.get('p22').toLowerCase() : 'b';
const REMIND_KEY = STORE_PREFIX + 'ja:remind';
const STUDY_EVENTS = new Set(['lesson_complete', 'review_complete', 'gate_complete']);
const WEEK_NAMES = ['월', '화', '수', '목', '금', '토', '일'];

function dateShift(ds, k) {
  const [y, m, d] = ds.split('-').map(Number);
  const t = new Date(y, m - 1, d + k);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}
function weekStart(ds) { // 그 주 월요일
  const [y, m, d] = ds.split('-').map(Number);
  return dateShift(ds, -((new Date(y, m - 1, d).getDay() + 6) % 7));
}
function studiedDates() {
  if (!eventStore) loadEvents();
  const set = new Set();
  for (const ev of eventStore.events) if (STUDY_EVENTS.has(ev.e)) set.add(studyDate(ev.t));
  for (const c of Object.values(progress.completed || {})) { if (c.firstAt) set.add(studyDate(c.firstAt)); if (c.at) set.add(studyDate(c.at)); }
  return set;
}
function streakInfo() {
  const done = studiedDates();
  const today = studyDate();
  const todayDone = done.has(today);
  const saved = new Set(); // 지켜 준 날
  const used = new Set(); // 지켜 준 날을 쓴 주
  let count = 0;
  let d = todayDone ? today : dateShift(today, -1);
  for (let g = 0; g < 1000; g++) {
    if (done.has(d)) count++;
    else if (!used.has(weekStart(d)) && done.has(dateShift(d, -1))) { used.add(weekStart(d)); saved.add(d); } // 하루만 빠졌고 그 앞날은 했음 → 이번 주 한 번 지켜 준다
    else break;
    d = dateShift(d, -1);
  }
  const mon = weekStart(today);
  const week = WEEK_NAMES.map((name, i) => {
    const ds = dateShift(mon, i);
    return { name, ds, done: done.has(ds), saved: saved.has(ds), today: ds === today, future: ds > today };
  });
  return { count, todayDone, week, weekDays: week.filter((w) => w.done).length, savedThisWeek: used.has(mon), savedN: saved.size }; // savedN: 이번 연속 안에 든 '쉬는 날 보호' 수 (v113, 학습 기록 표시용)
}

// 끊겼다고 벌주는 말은 쓰지 않는다: 0일이면 "오늘 시작", 오늘 아직이면 "오늘 하면 N일째"
function streakLine(s) {
  if (!s.count) return s.todayDone ? '오늘 첫날이에요!' : '오늘 수업 하나면 1일째가 돼요';
  return s.todayDone ? `${s.count}일 연속 공부했어요` : `${s.count}일 연속 · 오늘 하면 ${s.count + 1}일째`;
}
function weekDots(s) {
  return h('div', { class: 'streak-week', 'aria-label': `이번 주 ${s.weekDays}일 공부` }, s.week.map((w) =>
    h('span', { class: `streak-day${w.done ? ' done' : ''}${w.saved ? ' saved' : ''}${w.today ? ' today' : ''}${w.future ? ' future' : ''}` },
      h('i', {}, w.done ? '✓' : w.saved ? '🛡' : ''), h('small', {}, w.name))));
}
function streakBox() {
  if (!STREAK_ON) return null;
  const s = streakInfo();
  if (P22 === 'a') return h('p', { class: 'streak-line small' }, `🔥 ${streakLine(s)} · 이번 주 ${s.weekDays}일`);
  if (P22 === 'b') return h('section', { class: 'streak-b' }, h('p', { class: 'small' }, `🔥 ${streakLine(s)}`), weekDots(s));
  return h('section', { class: 'card streak-c' },
    h('div', { class: 'streak-num' }, h('b', {}, String(s.count)), h('span', {}, '일 연속')),
    h('div', {}, h('p', { class: 'small' }, s.todayDone ? '오늘 수업 완료 ✓' : s.count ? `오늘 하면 ${s.count + 1}일째` : '오늘 수업 하나면 1일째가 돼요'), weekDots(s),
      s.savedThisWeek ? h('p', { class: 'small muted' }, '🛡 이번 주는 하루 빠진 날을 지켜 줬어요') : h('p', { class: 'small muted' }, '하루 빠져도 한 주에 한 번은 이어져요')));
}

// 캘린더 알림 파일(.ics): 내일부터 매일 정한 시각, 10분짜리 일정 + 시작할 때 알림. 기기 시간대 그대로(떠 있는 시각).
function remindIcs(time) {
  const [hh, mm] = time.split(':');
  const t = new Date(); t.setDate(t.getDate() + 1);
  const ymd = `${t.getFullYear()}${String(t.getMonth() + 1).padStart(2, '0')}${String(t.getDate()).padStart(2, '0')}`;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const url = location.origin + location.pathname;
  if (!eventStore) loadEvents();
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//ja30//remind//KO', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:ja30-daily-${String(eventStore.uid).slice(0, 8)}@enlsow.github.io`,
    `DTSTAMP:${stamp}`,
    `DTSTART:${ymd}T${hh}${mm}00`,
    'DURATION:PT10M',
    'RRULE:FREQ=DAILY',
    'SUMMARY:일본어 수업 하나 🇯🇵',
    `DESCRIPTION:30일 일본어 첫걸음 — 오늘 수업 하나 해요\\n${url}`,
    `URL:${url}`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:PT0M', 'DESCRIPTION:오늘 일본어 수업 하나 해요', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');
}
function addRemindToCalendar(time) {
  const blob = new Blob([remindIcs(time)], { type: 'text/calendar;charset=utf-8' });
  const href = URL.createObjectURL(blob);
  const a = h('a', { href, download: 'ja30-매일-알림.ics' });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 60000);
}

// ── 알림 제안 (수업 완료 화면에서만, 첫 화면에서 권한을 묻지 않는다) ──
// remind = { state: 'yes' | 'later' | 'never', at, time:'HH:MM' }
// 'later'(괜찮아요)는 3일 뒤 다시 한 번, 'never'(다시 묻지 않기)는 다시 묻지 않는다. 'yes'는 캘린더 파일을 연 뒤에만 저장한다 (웹 알림은 계정 단계 뒤).
function loadRemind() { try { return JSON.parse(localStorage.getItem(REMIND_KEY)) || null; } catch (_) { return null; } }
function saveRemind(r) { localStorage.setItem(REMIND_KEY, JSON.stringify(r)); }
function remindEnv() {
  const ua = navigator.userAgent || '';
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const inApp = /KAKAOTALK|NAVER|Instagram|FBAN|FBAV|Line\//i.test(ua);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  return { ios, inApp, standalone, android: /Android/.test(ua), push: 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window };
}
function remindCard() {
  if (!STREAK_ON || ADMIN) return null;
  const r = loadRemind();
  if (r && (r.state === 'never' || r.state === 'yes')) return null;
  if (r && r.state === 'later' && Date.now() - new Date(r.at).getTime() < 3 * 864e5) return null;
  const now = new Date();
  const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const label = now.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
  const card = h('section', { class: 'remind' });
  const answer = (state) => {
    if (state !== 'yes') saveRemind({ state, at: new Date().toISOString(), time });
    logEvent('remind_offer', { choice: state });
    // 거절하면 카드를 닫는다 (나중에: 3일 뒤 다시, 다시 묻지 않기: 다시 안 나옴)
    if (state !== 'yes') { card.remove(); toast(state === 'never' ? '알겠어요. 다시 묻지 않을게요' : '알겠어요. 며칠 뒤에 다시 여쭤볼게요'); return; }
    const env = remindEnv();
    const timeInput = h('input', { type: 'time', value: time });
    const msg = h('p', { class: 'small', role: 'status' });
    card.replaceChildren(...[
      h('h2', {}, '매일 이 시간에 알려 드릴게요'),
      h('p', { class: 'small' }, '휴대폰 캘린더에 매일 반복 일정을 넣어요. 앱 권한은 필요 없고, 끄려면 캘린더에서 그 일정을 지우면 돼요.'),
      h('label', { class: 'small remind-time' }, '알림 시각 ', timeInput),
      h('button', { class: 'btn', onclick: () => {
        const tm = timeInput.value || time;
        addRemindToCalendar(tm);
        saveRemind({ state: 'yes', at: new Date().toISOString(), time: tm });
        logEvent('remind_calendar', { time: tm });
        msg.textContent = '캘린더 파일을 열었어요. 캘린더 앱에서 "추가"를 눌러 주세요. 안 열리면 다운로드한 파일(ja30-매일-알림.ics)을 눌러 주세요.';
      } }, '캘린더에 매일 알림 넣기'),
      msg,
      env.inApp ? h('p', { class: 'small muted' }, '카카오톡 등 앱 안에서 열었다면, 크롬·사파리로 열어야 캘린더가 열려요.') : null,
      env.ios && !env.standalone ? h('p', { class: 'small muted' }, '아이폰은 공유 버튼 → "홈 화면에 추가"를 하면 앱처럼 열 수 있어요.') : null].filter(Boolean));
  };
  card.append(
    h('h2', {}, h('i', { class: 'm-dot ring', 'aria-hidden': 'true' }), '내일 이 시간에 알려 줄까요?'),
    h('p', { class: 'small muted' }, `매일 ${label}쯤 "오늘 수업 하나 해요" 알림이 와요. 언제든 끌 수 있어요.`),
    h('div', { class: 'stage-btns' },
      h('button', { class: 'btn secondary', onclick: () => answer('later') }, '괜찮아요'),
      h('button', { class: 'btn', onclick: () => answer('yes') }, '좋아요')),
    h('button', { class: 'link-btn small', onclick: () => answer('never') }, '다시 묻지 않기'));
  return card;
}

// ───────── 계정·동기화 (P2-3 샘플, 2026-12-20, ③ 카카오 + 구글 로그인 · Supabase로 확정) ─────────
// 로컬·테스트 사이트에서 ?p23 일 때만 홈에 "☁️ 진도 지키기" 링크가 보인다.
// 샘플 범위: 로그인 화면 + 진도 옮기기 확인 화면만. 실제 로그인·서버 저장은 하지 않는다 (기기 진도도 바꾸지 않는다).
//  ?p23=merge (기본) — 계정에 다른 기기 진도가 있는 경우 (가짜 계정 진도로 합치기 미리 보기)
//  ?p23=empty — 계정이 비어 있는 경우 (이 기기 진도를 그대로 올림)
// 합치기 규칙 (결정기록 4번): 항목별로 합친다. 어느 쪽 진도도 지우지 않는다.
const P23 = (IS_LOCAL || STORE_PREFIX === 'test:') && P0_PARAMS.has('p23') ? (P0_PARAMS.get('p23') === 'empty' ? 'empty' : 'merge') : '';

const laterAt = (x, y) => (!x ? y : !y ? x : String(x.at || '') >= String(y.at || '') ? x : y);
// 두 기기 진도 합치기: 끝낸 일차는 합집합(최고 점수 큰 쪽·처음 끝낸 날 이른 쪽·마지막 날 늦은 쪽),
// 문제 통계·따라 말하기 기록은 늦게 기록된 쪽, 복습 목록은 양쪽을 합치되 다른 쪽에서 더 늦게 맞혀서 뺀 문제는 뺀다.
function mergeProgress(a, b) {
  const m = JSON.parse(JSON.stringify(a));
  m.completed = Object.assign({}, a.completed);
  for (const [n, rb] of Object.entries(b.completed || {})) {
    const ra = m.completed[n];
    if (!ra) { m.completed[n] = rb; continue; }
    m.completed[n] = Object.assign({}, laterAt(ra, rb), {
      firstAt: [ra.firstAt, rb.firstAt].filter(Boolean).sort()[0],
      best: Math.max(ra.best || 0, rb.best || 0),
      plays: Math.max(ra.plays || 0, rb.plays || 0),
    });
  }
  for (const key of ['stats', 'speaks', 'says']) {
    m[key] = Object.assign({}, a[key]);
    for (const [k, v] of Object.entries(b[key] || {})) m[key][k] = laterAt(m[key][k], v);
  }
  const stats = m.stats || {};
  const solvedAfter = (id, wrongAt) => stats[id] && stats[id].last && String(stats[id].at || '') > String(wrongAt || '');
  m.review = {};
  for (const [src, other] of [[a, b], [b, a]]) {
    for (const [id, r] of Object.entries(src.review || {})) {
      if (!(other.review || {})[id] && solvedAfter(id, r.wrongAt)) continue; // 다른 기기에서 나중에 맞혀서 뺀 문제
      const cur = m.review[id];
      m.review[id] = !cur || String(r.wrongAt || '') > String(cur.wrongAt || '') ? r : cur;
    }
  }
  m.recheck = Object.assign({}, b.recheck, a.recheck);
  for (const id of Object.keys(m.recheck)) if (m.review[id]) delete m.recheck[id];
  m.lastVisit = [a.lastVisit, b.lastVisit].filter(Boolean).sort().pop() || null;
  return m;
}
function progressSummary(p) {
  const done = Object.keys(p.completed || {}).map(Number).filter((n) => days.some((d) => d.n === n));
  // v103: 복습은 날짜와 상관없이 남은 문제 전체(복습 목록 + 마지막 확인), 지금 코스에 있는 문제만. 홈의 "오늘 복습"과 다른 대상이라 이름을 "남은 복습"으로
  const live = (o) => Object.keys(o || {}).filter((id) => stepIndex.has(id)).length;
  return { done: done.length, last: done.length ? Math.max(...done) : 0, review: live(p.review) + live(p.recheck) };
}
// ── 실제 로그인·동기화 (테스트 사이트·로컬만, 2026-12-20) ──
// Supabase(카카오·구글). 주소·공개 키는 공개용이라 코드에 둔다 (비밀 키·DB 비밀번호는 절대 넣지 않는다).
// 계정에는 진도(끝낸 일차·복습 목록·점수)만 저장한다. 녹음·쓴 글씨·학습 기록(이벤트)은 올리지 않는다.
const SB_URL = 'https://dktdwjxrnoqkuhjkmtkg.supabase.co';
const SB_KEY = 'sb_publishable_JyV4kHmjI8-KslDFX5mgUA_W0i6lU4e';
const ACCOUNT_ON = !ADMIN; // v74(2026-12-21)부터 진짜 사이트에도 켬. 로그인은 선택
const AUTH_KEY = STORE_PREFIX + 'ja:auth';
let auth = null; // { access_token, refresh_token, expires_at(초), provider, name, syncedAt }
let authJustReturned = null; // 로그인하고 막 돌아왔을 때 { ok } 또는 { error }
try { auth = JSON.parse(localStorage.getItem(AUTH_KEY)); } catch (_) { auth = null; }
if (!ACCOUNT_ON || !auth || !auth.refresh_token) auth = null;
const saveAuth = () => { try { auth ? localStorage.setItem(AUTH_KEY, JSON.stringify(auth)) : localStorage.removeItem(AUTH_KEY); } catch (_) { /* 저장 불가 */ } };
const providerName = (p) => (p === 'kakao' ? '카카오' : p === 'google' ? '구글' : '계정');
const remoteKey = () => progressKey(course.id).slice(STORE_PREFIX.length); // 계정 안에서는 'ja30:progress'

// 로그인 뒤 돌아온 주소(#access_token=… 또는 ?error=…)를 읽고 주소에서 지운다. boot 맨 앞에서 부른다.
function takeAuthFromUrl() {
  if (!ACCOUNT_ON) return;
  const hp = new URLSearchParams(location.hash.slice(1));
  const err = hp.get('error_description') || hp.get('error') || P0_PARAMS.get('error_description') || P0_PARAMS.get('error');
  if (!hp.get('access_token') && !err) return;
  if (hp.get('access_token')) {
    auth = {
      access_token: hp.get('access_token'),
      refresh_token: hp.get('refresh_token'),
      expires_at: Number(hp.get('expires_at')) || Math.floor(Date.now() / 1000) + Number(hp.get('expires_in') || 3600),
      provider: sessionStorage.getItem('ja:authProvider') || '',
      name: '',
      syncedAt: null,
    };
    saveAuth();
    authJustReturned = { ok: true };
  } else authJustReturned = { error: err };
  sessionStorage.removeItem('ja:authProvider');
  history.replaceState(null, '', location.pathname);
}

function startLogin(provider) {
  logEvent('account', { what: 'login_start', provider });
  sessionStorage.setItem('ja:authProvider', provider);
  const back = location.origin + location.pathname; // Supabase에 등록한 돌아올 주소와 같아야 한다
  location.href = `${SB_URL}/auth/v1/authorize?provider=${provider}&redirect_to=${encodeURIComponent(back)}`;
}

// 토큰이 곧 끝나면 새로 받는다. 실패하면(로그아웃됨 등) 로그인을 풀고 null.
async function authToken() {
  if (!auth) return null;
  if (auth.expires_at - 60 > Date.now() / 1000) return auth.access_token;
  const res = await fetch(`${SB_URL}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST', headers: { apikey: SB_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: auth.refresh_token }),
  });
  if (!res.ok) {
    if (res.status >= 400 && res.status < 500) { auth = null; saveAuth(); }
    throw new Error(`token HTTP ${res.status}`);
  }
  const j = await res.json();
  Object.assign(auth, { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: j.expires_at || Math.floor(Date.now() / 1000) + (j.expires_in || 3600) });
  saveAuth();
  return auth.access_token;
}

async function sb(path, opt = {}) {
  const token = await authToken();
  if (!token) throw new Error('로그인 안 됨');
  const res = await fetch(SB_URL + path, Object.assign({}, opt, {
    headers: Object.assign({ apikey: SB_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, opt.headers || {}),
  }));
  if (!res.ok) throw new Error(`${path.split('?')[0]} HTTP ${res.status}`);
  return res.status === 204 ? null : res.json().catch(() => null);
}

async function loadAccountName() {
  const u = await sb('/auth/v1/user');
  const md = (u && u.user_metadata) || {};
  auth.name = md.nickname || md.name || md.full_name || md.preferred_username || '';
  if (!auth.provider) auth.provider = (u && u.app_metadata && u.app_metadata.provider) || '';
  saveAuth();
}
async function pullRemote() {
  const rows = await sb('/rest/v1/progress?select=data');
  const data = (rows && rows[0] && rows[0].data) || {};
  const p = data[remoteKey()];
  return p && p.v === 1 && p.courseId === course.id ? p : null;
}
async function pushRemote(p) {
  const rows = await sb('/rest/v1/progress?select=data');
  const data = Object.assign({}, rows && rows[0] && rows[0].data, { [remoteKey()]: p });
  await sb('/rest/v1/progress', {
    method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ data, updated_at: new Date().toISOString() }),
  });
}
// 동기화: 계정 진도를 받아 이 기기와 합치고, 합친 것을 이 기기와 계정 양쪽에 저장한다 (어느 쪽도 지우지 않음).
async function syncNow() {
  const remote = await pullRemote();
  const merged = remote ? mergeProgress(progress, remote) : progress;
  progress = merged;
  saveProgress(true);
  await pushRemote(merged);
  auth.syncedAt = new Date().toISOString();
  saveAuth();
}
let syncTimer = null;
function scheduleSync() {
  if (!auth || ADMIN) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncNow().catch((e) => console.warn('[동기화 실패]', e)), 3000);
}

function renderAccount() {
  session = null;
  if (auth) return renderAccountIn();
  // 만 14세 미만은 로그인할 수 없다 (보호자 동의 절차를 두지 않음). 체크해야 버튼이 눌린다
  const age = h('input', { type: 'checkbox' });
  const kakaoBtn = h('button', { class: 'btn big', disabled: true, onclick: () => startLogin('kakao') }, '카카오로 계속하기');
  const googleBtn = h('button', { class: 'btn big secondary', disabled: true, onclick: () => startLogin('google') }, '구글로 계속하기');
  age.onchange = () => { kakaoBtn.disabled = googleBtn.disabled = !age.checked; };
  render(
    h('header', { class: 'topbar' }, h('button', { class: 'link-btn', onclick: () => renderHome() }, '‹ 홈')),
    h('section', { class: 'card account' },
      h('h2', {}, '진도 지키기'),
      h('p', {}, '로그인하면 진도가 계정에 저장돼요. 휴대폰을 바꾸거나 다른 기기에서도 이어서 할 수 있어요.'),
      h('p', { class: 'small muted' }, '로그인은 선택이에요. 안 해도 지금처럼 이 기기에서 계속 쓸 수 있어요.'),
      h('label', { class: 'send-agree' }, age, ' 만 14세 이상이에요'),
      h('div', { class: 'account-btns' }, kakaoBtn, googleBtn),
      h('button', { class: 'link-btn small', onclick: () => renderHome() }, '나중에 할게요'),
      h('p', { class: 'small muted' }, '저장하는 것: 진도(끝낸 일차·점수·복습 목록). 녹음·쓴 글씨·학습 기록은 올리지 않아요. 카카오·구글이 보내 주는 닉네임·이메일·프로필 사진 주소는 로그인 기록에 함께 남지만, 앱은 쓰지 않아요.'),
      h('p', { class: 'small muted' }, '만 14세 미만은 로그인할 수 없어요. ',
        h('a', { href: 'privacy.html', target: '_blank', rel: 'noopener' }, '개인정보처리방침'))));
}

// 로그인하고 막 돌아왔을 때: 계정 진도를 받아 와서 옮기기 확인 화면
async function accountReturned() {
  if (authJustReturned.error) {
    logEvent('account', { what: 'login_fail', error: String(authJustReturned.error).slice(0, 80) });
    renderAccount();
    return toast(`로그인하지 못했어요: ${authJustReturned.error}`);
  }
  render(h('p', { class: 'muted center' }, '계정 진도를 불러오는 중…'));
  let remote;
  try {
    await loadAccountName();
    remote = await pullRemote();
  } catch (e) {
    console.warn('[계정 불러오기 실패]', e);
    renderHome();
    return toast('계정 진도를 불러오지 못했어요. 인터넷 연결을 확인하고 홈 맨 아래 로그인 줄에서 다시 해 주세요');
  }
  logEvent('account', { what: 'login', provider: auth.provider, remote: remote ? progressSummary(remote).done : 0 });
  renderMoveConfirm(remote);
}

function renderMoveConfirm(remote) {
  const mine = progressSummary(progress);
  const theirs = remote ? progressSummary(remote) : { done: 0, review: 0 };
  const merged = progressSummary(remote ? mergeProgress(progress, remote) : progress);
  const row = (label, s, strong) => h('div', { class: `move-row${strong ? ' strong' : ''}` },
    h('span', {}, label), h('b', {}, `${s.done}일 완료`), h('span', { class: 'small muted' }, `남은 복습 ${s.review}문제`));
  const empty = !theirs.done && !theirs.review;
  const cancel = () => { logEvent('account', { what: 'cancel' }); auth = null; saveAuth(); toast('로그인을 취소했어요. 이 기기 진도는 그대로예요'); renderHome(); };
  render(
    h('header', { class: 'topbar' }, h('button', { class: 'link-btn', onclick: cancel }, '‹ 취소')),
    h('section', { class: 'card account' },
      h('h2', {}, empty ? '이 기기 진도를 계정에 올릴게요' : '두 곳의 진도를 합칠게요'),
      h('p', { class: 'small muted' }, `${providerName(auth.provider)} 계정${auth.name ? ` (${auth.name})` : ''}으로 로그인했어요.`),
      h('div', { class: 'move-table' },
        row('이 기기', mine),
        empty ? h('div', { class: 'move-row' }, h('span', {}, '계정'), h('b', {}, '비어 있음'), h('span', {})) : row('계정 (다른 기기)', theirs),
        row('합친 뒤', merged, true)),
      empty ? h('p', { class: 'small' }, '이 기기의 진도를 그대로 계정에 저장해요.')
        : h('p', { class: 'small' }, '어느 쪽에서든 끝낸 일차는 끝낸 걸로, 점수는 높은 쪽으로 맞춰요. 어느 쪽 진도도 지우지 않아요.'),
      h('div', { class: 'stage-btns' },
        h('button', { class: 'btn secondary', onclick: cancel }, '취소'),
        h('button', { class: 'btn', onclick: async (ev) => {
          ev.target.disabled = true;
          try { await syncNow(); } catch (e) {
            console.warn('[동기화 실패]', e);
            ev.target.disabled = false;
            return toast('저장하지 못했어요. 인터넷 연결을 확인하고 다시 눌러 주세요');
          }
          logEvent('account', { what: empty ? 'upload' : 'merge', provider: auth.provider });
          toast('계정에 저장했어요. 이제 다른 기기에서도 이어서 할 수 있어요');
          renderHome();
        } }, empty ? '올리고 이어 하기' : '합쳐서 이어 하기'))));
}

// 로그인된 상태의 계정 화면: 지금 동기화 / 로그아웃 / 계정 진도 지우기
function renderAccountIn() {
  const s = progressSummary(progress);
  const when = auth.syncedAt ? new Date(auth.syncedAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '아직 안 함';
  const busy = async (ev, fn) => { ev.target.disabled = true; try { await fn(); } finally { ev.target.disabled = false; } };
  render(
    h('header', { class: 'topbar' }, h('button', { class: 'link-btn', onclick: () => renderHome() }, '‹ 홈')),
    h('section', { class: 'card account' },
      h('h2', {}, '진도 지키는 중'),
      h('p', {}, `${providerName(auth.provider)} 계정${auth.name ? ` (${auth.name})` : ''}으로 로그인했어요.`),
      h('p', { class: 'small muted' }, `이 기기 진도: ${s.done}일 완료 · 남은 복습 ${s.review}문제 · 마지막 저장 ${when}`),
      h('p', { class: 'small muted' }, '수업을 끝낼 때마다 계정에 자동으로 저장돼요.'),
      h('div', { class: 'account-btns' },
        h('button', { class: 'btn', onclick: (ev) => busy(ev, async () => {
          try { await syncNow(); logEvent('account', { what: 'sync' }); toast('계정과 맞췄어요'); renderAccountIn(); } catch (e) {
            console.warn('[동기화 실패]', e);
            if (!auth) { toast('로그인이 끝났어요. 다시 로그인해 주세요'); return renderAccount(); }
            toast('맞추지 못했어요. 인터넷 연결을 확인해 주세요');
          }
        }) }, '지금 계정과 맞추기'),
        h('button', { class: 'btn secondary', onclick: () => {
          logEvent('account', { what: 'logout' });
          fetch(`${SB_URL}/auth/v1/logout`, { method: 'POST', headers: { apikey: SB_KEY, Authorization: `Bearer ${auth.access_token}` } }).catch(() => {});
          auth = null; saveAuth();
          toast('로그아웃했어요. 이 기기 진도는 그대로예요');
          renderHome();
        } }, '로그아웃')),
      h('button', { class: 'link-btn small', onclick: (ev) => busy(ev, async () => {
        if (!confirm('계정을 지울까요?\n로그인 기록과 계정에 저장한 진도가 모두 지워지고 되돌릴 수 없어요.\n이 기기의 진도는 그대로 남아요.')) return;
        try {
          // 탈퇴: Supabase의 delete_my_account 함수(tools/account-setup/delete-account.sql)가 본인 계정을 지운다. 진도 표도 함께 지워진다
          await sb('/rest/v1/rpc/delete_my_account', { method: 'POST', body: '{}' });
          logEvent('account', { what: 'delete' });
          auth = null; saveAuth();
          toast('계정을 지웠어요. 이 기기 진도는 그대로예요');
          renderHome();
        } catch (e) { console.warn('[지우기 실패]', e); toast('지우지 못했어요. 인터넷 연결을 확인해 주세요'); }
      }) }, '계정 지우기 (탈퇴)'),
      h('p', { class: 'small muted' }, h('a', { href: 'privacy.html', target: '_blank', rel: 'noopener' }, '개인정보처리방침'))));
}

// ───────── 단계 기록 ─────────
const stageById = (id) => stagesCfg.stages.find((s) => s.id === id);
const stageRec = (id) => stageProg.stages[id];

function loadStageProgress() {
  let p = null;
  if (!ADMIN) {
    try { p = JSON.parse(localStorage.getItem(STAGES_KEY)); } catch (_) { /* 손상된 값 */ }
  }
  if (!p || p.v !== 1 || typeof p.stages !== 'object' || !p.stages) p = { v: 1, current: null, stages: {} };
  // 새로 생긴 단계는 기본값으로 채운다 (이전 기록이 있어도 깨지지 않게)
  for (const s of stagesCfg.stages) {
    p.stages[s.id] = Object.assign({ status: 'locked', attempts: 0, best: null, last: null, passedAt: null }, p.stages[s.id]);
  }
  stageProg = p;
  syncStageStatus();
  // 처음이거나 기록된 단계를 쓸 수 없으면 첫 단계
  const cur = stageById(p.current);
  if (!cur || stageState(cur.id) === 'locked' || !cur.courses.length) p.current = stagesCfg.stages[0].id;
}

// passed: 통과 / open: 진행 중(열림) / locked: 앞 단계 통과 테스트가 필요
function stageState(id) {
  const s = stageById(id);
  if (stageRec(id).passedAt) return 'passed';
  if (ADMIN || s.unlock.type === 'start') return 'open';
  return stageState(s.unlock.stage) === 'passed' ? 'open' : 'locked';
}

function syncStageStatus() {
  for (const s of stagesCfg.stages) stageRec(s.id).status = { passed: 'passed', open: 'in_progress', locked: 'locked' }[stageState(s.id)];
}

function saveStageProgress() {
  syncStageStatus();
  if (ADMIN) return;
  try { localStorage.setItem(STAGES_KEY, JSON.stringify(stageProg)); } catch (_) { /* 저장 불가 */ }
}

const passRateOf = (stage, gate) => (gate && gate.passRate) || stage.passRate || stagesCfg.gateDefaults.passRate;
const pctText = (x) => `${Math.round(x * 100)}%`;
const stageName = (s) => `Stage ${s.order} · ${s.title}`;

const isDone = (n) => !!progress.completed[n];

function newDaysToday() {
  const today = studyDate();
  return Object.values(progress.completed).filter((r) => r.firstAt && studyDate(r.firstAt) === today).length;
}

// done: 끝냄 / open: 오늘 할 수 있음 / rest: 오늘 하나 끝내서 쉬는 중(눌러서 "하루만 더"를 고르면 열림)
// tomorrow: 열릴 차례지만 오늘 최대 개수(dailyNewDays)를 채움 / locked: 앞 일차가 남음
// 하루 하나씩 (2026-12-19): 오늘 새 일차를 하나 끝내면 다음 일차는 바로 열지 않고 고르게 한다.
//   "하루만 더 해볼까?"(결과 화면) 또는 "다시 시작해볼까?"(진도판에서 누름)를 고르면
//   progress.moreToday = { date: 학습 날짜, after: 그때까지 오늘 끝낸 수 } 를 남기고 다음 일차 하나가 열린다.
//   최대 개수(2개)는 그대로라서, 2개를 끝내면 내일까지 '내일 열림'.
// 파일을 못 받은 일차는 "준비 중"(unavailable). 단, 잠긴 일차는 그대로 🔒
function dayStatus(n) {
  const st = baseDayStatus(n);
  return st !== 'locked' && days[n - 1] && days[n - 1].unavailable ? 'unavailable' : st;
}
function baseDayStatus(n) {
  if (isDone(n)) return 'done';
  if (ADMIN) return 'open';
  if (n === 1 || isDone(n - 1)) {
    const today = newDaysToday();
    if (today >= rules().dailyNewDays) return 'tomorrow';
    if (today === 0) return 'open';
    const m = progress.moreToday;
    return m && m.date === studyDate() && m.after === today ? 'open' : 'rest';
  }
  return 'locked';
}

// "하루만 더" 고름 → 다음 일차 하나를 연다
function openOneMore(from) {
  progress.moreToday = { date: studyDate(), after: newDaysToday() };
  saveProgress();
  logEvent('more_today', { choice: 'more', from });
}

function nextDayN() {
  const d = days.find((x) => !isDone(x.n));
  return d ? d.n : null;
}

// ───────── 간격 반복 복습 ─────────
// 복습 목록 progress.review[문제 id] = { tags, streak, wrongAt, due, priority?, hinted? }
//   - 틀리면: 연속 정답 0, 다시 낼 날짜(due) = 오늘 +1일
//   - 날짜가 된 뒤 맞히면: 연속 +1 → 1번째면 +3일 뒤, 2번째면 목록에서 빼고 '마지막 확인'으로 옮긴다
//   - 날짜가 되기 전에 맞히면('틀린 문제 다시 풀기' 등): 연습으로만 치고 연속 횟수는 그대로
//   - '조금 더 연습할래요'로 올린 문제(priority)는 날짜와 상관없이 바로 다음 수업에 나오고, 맞히면 연속으로 친다
// 마지막 확인 progress.recheck[문제 id] = { tags, due } — 목록에서 빠진 뒤 +7일에 한 번 더. 맞히면 끝, 틀리면 다시 목록(+1일)
// 날짜는 학습 날짜(새벽 dayStartsAt시 기준) 'YYYY-MM-DD'로 비교한다.
const REVIEW_GAPS = [1, 3];   // 틀린 뒤 1일, 한 번 맞힌 뒤 3일
const RECHECK_GAP = 7;        // 두 번 연속 맞힌 뒤 마지막 확인까지
const WEAK_MIN = 1;           // 진도판: 오늘 복습할 문제가 이만큼 이상인 일차에 표시 (v100: 2→1, 합계 = 홈 복습 숫자)

// ── 복습 이유 표시 (개선 4번, 2026-12-23 샘플 승인 → v99 기본) ──
// 복습 문제마다 왜 오늘 나왔는지, 끝나면 다음에 언제 나오는지, 홈에 가장 오래된 복습을 보여 준다. 규칙(REVIEW_GAPS·RECHECK_GAP)은 그대로.
const RVS = true; // v99: 샘플 승인 → 기본
const RV_RULE = `틀리면 ${REVIEW_GAPS[0] === 1 ? '내일' : `${REVIEW_GAPS[0]}일 뒤`} → 맞히면 ${REVIEW_GAPS[1]}일 뒤 → 또 맞히면 ${RECHECK_GAP}일 뒤 마지막 확인 → 맞히면 끝`;
const daysBetween = (a, b) => Math.round((ymdDate(b) - ymdDate(a)) / 864e5);
// 지난 날: '오늘' '어제' '3일 전에'
function agoWhen(iso) {
  const d = daysBetween(studyDate(iso), studyDate());
  return d <= 0 ? '오늘' : d === 1 ? '어제' : `${d}일 전에`;
}
// 앞으로: '내일' '3일 뒤에' (오늘 이전이면 다음 수업)
function aheadWhen(ds) {
  const d = daysBetween(studyDate(), ds);
  return d <= 0 ? null : d === 1 ? '내일' : `${d}일 뒤에`;
}
// 이 문제가 지금 나온 이유 (세션을 시작할 때 정해 둔다: 답하면 기록이 바뀌므로)
function reviewWhy(item, s) {
  const id = item.step.id;
  const rec = progress.review[id];
  const re = progress.recheck[id];
  if (s.early) return '미리 풀기 · 일정은 그대로'; // v101: 날짜 안 된 문제 미리 풀기 (맞혀도 일정이 안 바뀜)
  if (item.recheck && re) return '두 번 연속 맞힌 문제예요 · 마지막 확인';
  if (rec) {
    if (rec.priority) return '\'조금 더 연습할래요\'로 고른 문제예요';
    const when = agoWhen(rec.wrongAt);
    if (rec.hinted) return `${when} 힌트를 보고 맞혔어요`;
    if (rec.streak >= 1) return `${when} 틀린 뒤 한 번 맞혔어요`;
    return `${when} 틀렸어요`;
  }
  if (s.kind === 'day' && s.day.type === 'review' && !item.step.generated) {
    const c = progress.completed[item.n];
    return c && c.firstAt ? `${agoWhen(c.firstAt)} 배운 문제예요` : '앞에서 배운 문제예요';
  }
  return null;
}
// 끝난 뒤 이 문제가 다음에 나오는 때 → { d: 며칠 뒤 (0 = 오늘·다음 수업 앞, 999 = 빠짐), text: 묶음 이름 }
// v100: 완료 화면에서 같은 때끼리 묶어 "내일 · 2문제"의 숫자와 아래 목록 수가 늘 같게
function reviewNext(id) {
  const r = progress.review[id];
  const c = progress.recheck[id];
  const ahead = (ds) => Math.max(0, daysBetween(studyDate(), ds));
  if (r) { const d = r.priority ? 0 : ahead(r.due); return { d, text: d ? `${aheadWhen(r.due)} 다시` : '오늘 다시 (다음 수업 앞)' }; }
  if (c) { const d = ahead(c.due); return { d: d + 0.5, text: d ? `${aheadWhen(c.due)} 마지막 확인` : '오늘 마지막 확인' }; }
  return { d: 999, text: '복습 목록에서 빠짐' };
}

// ── 복습 개수 기준 (v100, 2026-12-24 버그 수정) ──
// 홈 숫자·복습 버튼·복습 세션·진도판 일차별 표시는 모두 '오늘 복습할 문제' = 날짜가 된 복습 목록 + 날짜가 된 마지막 확인 (dueEntries)
// 예전에는 홈이 날짜 안 된 문제까지 센 복습 목록 전체였고, 세션은 그중 10개, 날짜 전에 맞힌 문제는 목록에 그대로 남아
// "홈 11개 · 세션 10개 · 다 풀어도 11개"가 됐다. 이제 푼 문제는 맞히든 틀리든 다음 날짜로 넘어가 오늘 숫자에서 바로 빠진다.
const todayReview = () => dueEntries(null);
// 날짜가 아직 안 된 복습 목록 문제 (미리 풀기용. 맞혀도 날짜는 그대로 = 연습)
const earlyReview = () => reviewEntries(null).filter((e) => !isDue(progress.review[e.step.id]));
// v106: 오늘 풀 복습이 없을 때 문구는 이것 하나 (홈·완료 화면이 같은 상태에서 같은 말). 기다리는 문제가 있으면 다음 날짜를 붙인다
function noReviewText() {
  const next = [...Object.values(progress.review), ...Object.values(progress.recheck)].map((r) => r.due).filter(Boolean).sort()[0];
  const when = next && aheadWhen(next);
  return `오늘 복습할 문제 없어요${when ? ` · 다음은 ${when.replace(/에$/, '')}` : ''}`;
}

function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(y, m - 1, d + n);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}
const isDue = (r) => !!r.priority || !r.due || r.due <= studyDate();
// 점수·복습 목록에 들어가는 문제인지 (설명 화면과 따라 말하기는 채점하지 않는다)
const isScored = (step) => step.type !== 'info' && step.type !== 'speak';

// 답할 때마다 복습 목록 갱신 (위 규칙)
// hinted: 힌트를 보고 답했는지. 힌트 사용은 progress.hints[문제 id] = { count, at }에 남긴다.
// 직접 입력 문제(mode)는 힌트를 보고 맞혀도 점수는 정답, 복습 목록에는 올려 한 번 더 나오게 한다.
function recordAnswer(step, correct, hinted, hintLevel = 0) {
  if (!isScored(step) || step.generated) return;
  const now = new Date().toISOString();
  // 문제별 성적 (통과 테스트 안내의 영역별 달성도에 쓴다): n 푼 횟수, ok 맞힌 횟수, last 마지막에 맞혔는지
  progress.stats = progress.stats || {};
  const sr = progress.stats[step.id] || { n: 0, ok: 0 };
  progress.stats[step.id] = { n: sr.n + 1, ok: sr.ok + (correct ? 1 : 0), last: !!correct, at: now };
  if (hinted) {
    progress.hints = progress.hints || {};
    const hr = progress.hints[step.id] || { count: 0 };
    progress.hints[step.id] = Object.assign({ count: hr.count + 1, at: now }, hintLevel ? { level: hintLevel } : {}); // level: 마지막에 본 힌트 단계 (P1-5)
  }
  const rec = progress.review[step.id];
  const re = progress.recheck[step.id];
  const today = studyDate(now);
  if (!correct || (hinted && step.mode) || hintLevel >= 3) {
    progress.review[step.id] = Object.assign({ tags: step.tags || [], streak: 0, wrongAt: now, due: addDays(today, REVIEW_GAPS[0]) }, correct ? { hinted: true } : {}); // 정답을 보고 맞힌 문제도 한 번 더 (P1-5)
    delete progress.recheck[step.id];
  } else if (rec) {
    if (isDue(rec)) {
      delete rec.priority; // 한 번 다시 풀었으면 맨 앞 자리는 내려놓는다
      rec.streak += 1;
      if (rec.streak >= 2) {
        delete progress.review[step.id];
        progress.recheck[step.id] = { tags: rec.tags, due: addDays(today, RECHECK_GAP) };
      } else rec.due = addDays(today, REVIEW_GAPS[1]);
    }
  } else if (re && re.due <= today) {
    delete progress.recheck[step.id]; // 마지막 확인도 맞힘 → 끝
  }
  saveProgress();
}

// 오늘 수업 앞에 낼 복습 문제: 날짜가 된 복습 목록 문제(priority 먼저, 오래된 것부터) → 날짜가 된 마지막 확인 문제
function dueEntries(excludeN) {
  const ok = (id) => stepIndex.has(id) && stepIndex.get(id).n !== excludeN;
  const today = studyDate();
  const rv = Object.entries(progress.review).filter(([id, r]) => ok(id) && isDue(r))
    .sort((a, b) => (!!b[1].priority - !!a[1].priority) || (a[1].wrongAt < b[1].wrongAt ? -1 : 1))
    .map(([id]) => stepIndex.get(id));
  const rc = Object.entries(progress.recheck).filter(([id, r]) => ok(id) && r.due <= today)
    .sort((a, b) => (a[1].due < b[1].due ? -1 : 1))
    .map(([id]) => Object.assign({ recheck: true }, stepIndex.get(id)));
  return [...rv, ...rc];
}

// 진도판 복습 표시: 일차별 '오늘 복습할 문제' 수 (v100: 홈 숫자와 같은 기준이라 합계가 홈 숫자와 같다)
function weakByDay() {
  const m = new Map();
  for (const e of todayReview()) m.set(e.n, (m.get(e.n) || 0) + 1);
  return m;
}

// 복습 목록에서 오래된 것부터 (특정 일차의 문제는 빼고)
function reviewEntries(excludeN) {
  return Object.entries(progress.review)
    .filter(([id]) => stepIndex.has(id) && stepIndex.get(id).n !== excludeN)
    // '조금 더 연습할래요'로 올린 문제(priority)가 먼저, 그다음 날짜가 된 것, 그다음 오래된 것부터
    .sort((a, b) => (!!b[1].priority - !!a[1].priority) || (isDue(b[1]) - isDue(a[1])) || (a[1].wrongAt < b[1].wrongAt ? -1 : 1))
    .map(([id]) => stepIndex.get(id));
}

function suggestReview() {
  const r = progress.lastResult;
  // 복습을 한 번 하고 나면 같은 수업에 대해서는 다시 권하지 않는다
  return !!r && !r.reviewedAt && r.total > 0 && r.correct / r.total < LOW_ACCURACY && Object.keys(progress.review).length > 0;
}

// 하루 규칙을 늘 보이게 (2026-12-19): "하루 새 일차 N개까지 · 오늘 M개 더 열 수 있어요". 숫자는 course.json rules에서.
function dailyRuleText() {
  if (ADMIN) return null;
  const max = rules().dailyNewDays;
  const left = Math.max(0, max - newDaysToday());
  return h('p', { class: 'small muted daily-rule' },
    newDaysToday() === 0
      ? `하루에 하나씩! 하나 끝내면 하루 더 할지 고를 수 있어요 (하루 최대 ${max}개 · 끝낸 일차 다시 하기는 제한 없음)`
      : `하루 최대 ${max}개 · 오늘 ${left}개 더 할 수 있어요 (끝낸 일차 다시 하기는 제한 없음)`);
}

// 진도판에서 쉬는 중(rest)인 다음 일차를 누름 → "다시 시작해볼까?" / "아냐 오늘은 쉴래"
async function askOneMore(n) {
  const ok = await askConfirm(`오늘 하루도 성공했어요.\n${n}일차를 지금 열 수 있어요 (하루 최대 ${rules().dailyNewDays}개).\n쉬면 내일 새벽 ${rules().dayStartsAt}시에 열려요.`,
    '다시 시작해볼까?', '아냐 오늘은 쉴래');
  if (!ok) { logEvent('more_today', { choice: 'rest', from: 'board' }); return; }
  openOneMore('board');
  startDay(n);
}

// ───────── 홈: 원고지 + 도장 디자인 (2026-12-21 승인. 앱 제작 규칙 2번 · CLAUDE.md 확정 모티프) ─────────
// 화면 모양만 바꿨다. 일차 상태(dayStatus)·다음 일차(nextDayN)·하루 개방 규칙·스트릭(streakInfo)·복습 목록은 기존 함수 그대로 쓴다.
const JA_WEEK = '日月火水木金土';
const KO_WEEK = '일월화수목금토';
function kanjiNum(n) {
  const d = '〇一二三四五六七八九';
  if (n < 10) return d[n];
  const t = Math.floor(n / 10), o = n % 10;
  return (t > 1 ? d[t] : '') + '十' + (o ? d[o] : '');
}
const ymdDate = (ds) => { const [y, m, d] = ds.split('-').map(Number); return new Date(y, m - 1, d); };

// 오늘의 한마디: 날짜(새벽 4시 기준)마다 차례로 바뀐다. 배우는 사람이 읽을 수 있게 한자 없이 가나로만.
const HOME_PHRASES = [
  ['きょうも いっぽずつ', '오늘도 한 걸음씩', '쿄-모 잇포즈츠'],
  ['ゆっくりで だいじょうぶ', '천천히 해도 괜찮아요', '윳쿠리데 다이죠-부'],
  ['まいにち すこしずつ', '매일 조금씩', '마이니치 스코시즈츠'],
  ['よく できました', '참 잘했어요', '요쿠 데키마시타'],
  ['いっしょに がんばろう', '같이 힘내요', '잇쇼니 감바로-'],
  ['たのしく まなぼう', '즐겁게 배워요', '타노시쿠 마나보-'],
  ['あせらず いこう', '서두르지 말고 가요', '아세라즈 이코-'],
  ['きょうも おつかれさま', '오늘도 수고했어요', '쿄-모 오츠카레사마'],
];
function todayPhrase() {
  const t = ymdDate(studyDate());
  const idx = Math.floor(Date.UTC(t.getFullYear(), t.getMonth(), t.getDate()) / 864e5) % HOME_PHRASES.length;
  return HOME_PHRASES[idx];
}

// 붓 테두리·도장 번짐 필터 (한 번만 body에 붙인다. #app 바깥이라 화면이 바뀌어도 남는다)
function ensureHomeDefs() {
  if (document.getElementById('h2-defs')) return;
  const tmp = document.createElement('div');
  tmp.innerHTML = `<svg id="h2-defs" width="0" height="0" style="position:absolute" aria-hidden="true">
  <filter id="h2-edge" x="-3%" y="-10%" width="106%" height="120%"><feTurbulence type="fractalNoise" baseFrequency=".03 .25" numOctaves="1" seed="3" result="t"/><feDisplacementMap in="SourceGraphic" in2="t" scale="1.1" xChannelSelector="R" yChannelSelector="G"/></filter>
  <filter id="h2-ink1" x="-15%" y="-15%" width="130%" height="130%"><feTurbulence type="fractalNoise" baseFrequency=".75" numOctaves="2" seed="2" result="t"/><feDisplacementMap in="SourceGraphic" in2="t" scale="3" xChannelSelector="R" yChannelSelector="G" result="d"/><feTurbulence type="fractalNoise" baseFrequency="1.3" seed="5" result="s"/><feColorMatrix in="s" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 -.9 1.15" result="m"/><feComposite in="d" in2="m" operator="in" result="c"/><feGaussianBlur in="c" stdDeviation=".35"/></filter>
  <filter id="h2-ink2" x="-15%" y="-15%" width="130%" height="130%"><feTurbulence type="fractalNoise" baseFrequency=".6" numOctaves="2" seed="8" result="t"/><feDisplacementMap in="SourceGraphic" in2="t" scale="4" xChannelSelector="G" yChannelSelector="R" result="d"/><feTurbulence type="fractalNoise" baseFrequency=".9 1.8" seed="13" result="s"/><feColorMatrix in="s" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 -1.3 1.25" result="m"/><feComposite in="d" in2="m" operator="in" result="c"/><feGaussianBlur in="c" stdDeviation=".6"/></filter>
  <filter id="h2-inkc" x="-10%" y="-10%" width="120%" height="120%"><feTurbulence type="fractalNoise" baseFrequency=".8" numOctaves="2" seed="4" result="t"/><feDisplacementMap in="SourceGraphic" in2="t" scale="1.6" xChannelSelector="R" yChannelSelector="G"/></filter>
  <filter id="h2-ink3" x="-15%" y="-15%" width="130%" height="130%"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="3" seed="21" result="t"/><feDisplacementMap in="SourceGraphic" in2="t" scale="2.4" xChannelSelector="R" yChannelSelector="B" result="d"/><feTurbulence type="fractalNoise" baseFrequency="2.2" seed="17" result="s"/><feColorMatrix in="s" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 -.6 1.05" result="m"/><feComposite in="d" in2="m" operator="in" result="c"/><feGaussianBlur in="c" stdDeviation=".25"/></filter>
</svg>`;
  document.body.append(tmp.firstChild);
}

// 학습 글자 한 자 (v80, 2026-12-23): 정석 명조 BIZ UD明朝(LearnKana)로 칸 가운데에. 붓 획으로 그리던 것(획이 뭉쳐 초보자가 읽기 힘듦)을 바꿨다.
// fill = 칸 크기에 대한 글자(잉크) 크기 비율. 칸(부모)은 CSS에서 container-type: size 로 크기를 알려 준다
const NS_SVG = 'http://www.w3.org/2000/svg';
function glyphEl(ch, { fill = .8, color } = {}) {
  const len = [...String(ch)].length;
  return h('span', { class: len > 1 ? 'kana-glyph multi' : 'kana-glyph', 'aria-hidden': 'true', style: `--fill:${fill};--len:${len}${color ? `;color:${color}` : ''}` }, ch);
}

// 오늘 수업의 글자: 글자 일차는 그날 글자들, 낱말 일차는 첫 낱말을 세로로
function dayFocus(day) {
  const words = dayWords(day);
  const letters = words.filter((w) => w.length === 2);
  if (letters.length) {
    return { label: '오늘 배울 글자', big: [...letters[0][0]][0], read: letters[0][1], strip: letters.slice(0, 10).map((w) => w[0]) };
  }
  const v = words.find((w) => w[0] && [...w[0]].length <= 8 && hasKana(w[0])) || words.find((w) => w[0]);
  if (!v) return null;
  const chars = [...v[0]].filter((c) => c.trim());
  const first = chars.find((c) => /[぀-ヿ]/.test(c)) || chars[0];
  return { label: '오늘의 낱말', big: first, read: `${v[0]} · ${v[2] || v[1] || ''}`, strip: chars.slice(0, 10), word: true };
}

// 도장 하나: 날짜(일)만. n으로 기울기·위치·진하기·번짐을 정해 칸마다 다르게 (같은 칸은 늘 같은 모양)
function sealEl(ds, n, extraClass, label) { // label: 글자를 바꿀 때 (진도판에서 달이 바뀌는 첫 도장 "12·20")
  const tilt = [-9, 5, -3, 11, -6, 2, -12, 7][n % 8];
  const ink = [.97, .8, .9, .74, .93, .85][n % 6];
  const d = ymdDate(ds);
  return h('span', {
    class: `h2-seal${extraClass ? ` ${extraClass}` : ''}`, 'aria-hidden': 'true',
    style: `--t:translate(-50%,-50%) translate(${(n * 7) % 5 - 2}px,${(n * 3) % 5 - 2}px) rotate(${tilt}deg);--op:${ink};transform:var(--t);opacity:${ink};filter:url(#h2-ink${(n % 3) + 1})`,
  }, label || d.getDate());
}

function renderHome() {
  if (updateWaiting) { location.reload(); return; }
  session = null;
  stopAudio();
  progress.lastVisit = new Date().toISOString();
  saveProgress();
  ensureHomeDefs();

  const doneCount = days.filter((d) => isDone(d.n)).length;
  const nextN = nextDayN();
  const status = nextN ? dayStatus(nextN) : null;
  // v100: 홈 숫자 = 오늘 복습할 문제 (복습 세션·진도판 표시와 같은 목록). 세션 상한을 넘으면 "11개 중 10개"
  const reviewCount = todayReview().length;
  const reviewLabel = reviewCount > PRACTICE_MAX ? `${reviewCount}개 중 ${PRACTICE_MAX}개` : `${reviewCount}개`;
  const earlyN = reviewCount ? 0 : Math.min(earlyReview().length, PRACTICE_MAX);
  const stage = stageById(stageProg.current);
  const todayDs = studyDate();
  const today = ymdDate(todayDs);

  // ── 맨 위 (한 화면에 들어오게 압축, 2026-12-21): 제목 한 줄 · 단계 + 단계 보기 · 한마디 한 줄. 세로 날짜는 카드 왼쪽, 약속 문구는 카드 아래 ──
  const [pja, pko] = todayPhrase();
  // 모바일 B안 (2026-12-23 사용자 선택): 맨 위는 제목 한 줄 + 단계 버튼, 그 밑에 스트릭·복습 한 줄(보기만).
  // 한마디·단계 이름은 오늘 수업 칸 아래로. 복습·시작 버튼은 아래 고정 칸에 나란히
  const stageLabel = `${stageName(stage)}${stageState(stage.id) === 'passed' ? ' · 통과' : ''}`;
  const head = h('header', { class: 'h2-head m-top' },
    h('div', { class: 'h2-head-main' },
      h('h1', { class: 'h2-title', 'aria-label': course.title }, titleSpans(course.title)),
      h('svg', {})),
    h('button', { class: 'h2-box', 'aria-label': `${stageLabel} · 단계 보기`, onclick: () => renderStages() }, '단계 ›'));
  // 개선 7번 샘플(?spd): 한마디 줄을 누르면 문장 소리 (소리 파일이 있을 때만 버튼)
  const phraseSound = SPD && audioFileFor(`tts:${pja}`);
  const phrase = phraseSound
    ? h('button', { class: 'h2-phrase h2-phrase-btn', 'aria-label': `한마디 ${pja}, ${pko}. 눌러서 듣기`, onclick: () => play(`tts:${pja}`) },
      h('span', { class: 'k' }, '한마디'), h('span', { class: 'ja', lang: 'ja' }, pja), h('span', { class: 'ko' }, pko), speakerIcon())
    : h('p', { class: 'h2-phrase' }, h('span', { class: 'k' }, '한마디'), h('span', { class: 'ja', lang: 'ja' }, pja), h('span', { class: 'ko' }, pko));
  // 제목 붓 밑줄 (h()는 SVG를 못 만들어서 따로)
  const line = document.createElementNS(NS_SVG, 'svg');
  line.setAttribute('class', 'h2-brush-line'); line.setAttribute('viewBox', '0 0 300 14'); line.setAttribute('preserveAspectRatio', 'none'); line.setAttribute('aria-hidden', 'true');
  line.innerHTML = '<path d="M4 9 C 60 4, 140 6, 210 5 S 285 4, 296 6 L 294 9 C 230 10, 150 9, 80 11 S 20 12, 6 12 Z" style="fill:var(--seal)" filter="url(#h2-ink3)"/>';
  head.querySelector('svg').replaceWith(line);

  // ── 오늘 수업: 가로형 원고지 카드(큰 글자 칸 + 오른쪽 수업 정보, 아래 가로 글자 띠). 시작 버튼은 맨 아래 고정 줄(dock) ──
  let hero;
  let mainBtn = null;
  let mainIsPractice = false; // 다 끝낸 뒤 시작 버튼이 곧 복습이면 복습 버튼을 따로 두지 않는다
  let laterBtn = null; // 오늘 완료일 때 다음 일차 버튼 (rest: 지금 열기 / tomorrow: 내일 열려요, 비활성)
  if (!nextN) {
    // 다 끝냄: 큰 칸에 마지막 일차를 끝낸 날짜 도장
    const lastDs = studyDate(progress.completed[days.length].firstAt || progress.completed[days.length].at);
    const gateOn = stage.gate && stageState(stage.id) !== 'passed';
    hero = h('section', {},
      h('div', { class: 'h2-card' }, jdateEl(),
        h('div', { class: 'h2-big', role: 'img', 'aria-label': `${ymdDate(lastDs).getMonth() + 1}월 ${ymdDate(lastDs).getDate()}일에 다 끝냄` }, sealEl(lastDs, 30)),
        h('div', { class: 'h2-info' },
          h('div', { class: 'h2-label' }, `${days.length}일 완주`),
          h('p', { class: 'h2-lesson' }, `${days.length}일을 다 끝냈어요`),
          h('p', { class: 'h2-goal' }, '끝낸 일차는 진도판에서 언제든 다시 할 수 있어요.'))));
    if (gateOn) mainBtn = h('button', { class: 'h2-box solid h2-start', onclick: () => renderGateIntro(stage.id) }, `${stage.title} 통과 테스트`, h('small', {}, '›'));
    else if (reviewCount || earlyN) { mainIsPractice = true; mainBtn = h('button', { class: 'h2-box solid h2-start', onclick: startPractice }, reviewCount ? `복습 ${reviewLabel} 풀기` : `미리 복습 ${earlyN}개`, h('small', {}, '›')); }
  } else {
    const day = days[nextN - 1];
    if (status === 'unavailable') {
      hero = h('section', {},
        h('div', { class: 'h2-card' }, jdateEl(),
          h('div', { class: 'h2-info wide' },
            h('div', { class: 'h2-label' }, `${nextN}일차`),
            h('p', { class: 'h2-lesson' }, '잠시 문제가 생겼어요'),
            h('p', { class: 'h2-goal' }, '이 일차를 불러오지 못했어요. 다시 시도해 주세요.'))));
      mainBtn = h('button', { class: 'h2-box solid h2-start', onclick: () => retryDay(nextN) }, '다시 불러오기', h('small', {}, '›'));
    } else {
      // 홈 샘플 2차 (2026-12-23 사용자 승인): 일차·주제·약 N분이 주인공, 큰 글자는 작은 원고지 칸
      if (status === 'open') {
        hero = lessonCard(day);
        mainBtn = h('button', { class: 'h2-box solid h2-start', onclick: () => startDay(nextN) }, `${nextN}일차 시작하기`, h('small', {}, `약 ${day.estMinutes}분 ›`));
      } else {
        // 오늘 완료 (rest: 하루 더 열 수 있음 / tomorrow: 오늘 최대 개수를 채움): '오늘 끝' 도장이 주인공, 내일 예고는 아래 작게
        hero = doneTodayCard(day);
        if (status === 'rest') { laterBtn = h('button', { class: 'h2-box h2-later', onclick: () => askOneMore(nextN) }, `${nextN}일차`, h('small', {}, '지금 열기 ›')); }
        else laterBtn = h('button', { class: 'h2-box h2-later wait', disabled: true }, `${nextN}일차`, h('small', {}, '내일 열려요'));
      }
    }
  }

  // ── 이번 주 (스트릭) ──
  let weekSec = null;
  const s = STREAK_ON ? streakInfo() : null;
  if (s) {
    const mon = ymdDate(s.week[0].ds), sun = ymdDate(s.week[6].ds);
    weekSec = h('section', {},
      h('div', { class: 'h2-sec' }, h('h2', {}, '이번 주'), h('span', {}, `${mon.getMonth() + 1}월 ${mon.getDate()}일 ~ ${sun.getMonth() + 1}월 ${sun.getDate()}일`)),
      h('div', { class: 'h2-streak', role: 'group', 'aria-label': `연속 공부한 날 ${s.count}일, 이번 주 ${s.weekDays}일 공부` },
        h('div', { class: 'cnt' }, h('span', { class: 'h2-num' }, String(s.count)), h('span', { class: 'h2-num-cap' }, s.count ? '일 연속 공부' : '오늘 시작')),
        s.week.map((w, i) => {
          const d = ymdDate(w.ds);
          return h('div', { class: `h2-day${w.today ? ' now' : ''}${w.future ? ' future' : ''}` },
            h('p', {}, h('b', {}, String(d.getDate())), ` ${w.name}`),
            w.done ? h('i', { class: 'h2-dot', style: `filter:url(#h2-ink${(i % 3) + 1});opacity:${[.95, .82, .9][i % 3]};transform:rotate(${i * 37}deg)` })
              : w.saved ? h('i', { class: 'h2-dot saved', title: '쉬는 날 보호' }) : null,
            w.today && !w.done ? h('span', { class: 'later' }, '오늘') : null);
        })),
      s.savedThisWeek ? h('p', { class: 'h2-note' }, '빈 동그라미는 쉬는 날 보호예요. 공부한 날로 세지 않고, 연속만 이어 줘요.') : null);
  }

  // ── 스트릭·복습 한 줄 (위, 보기만) + 복습 버튼 (아래 고정 칸, 시작 버튼 옆) ──
  const suggest = !!(nextN && reviewCount && suggestReview());
  // 가장 오래된 '오늘 복습할 문제' (틀린 날 기준. 마지막 확인 문제는 틀린 날이 없어 뺀다)
  const oldestAt = todayReview().map((e) => progress.review[e.step.id] && progress.review[e.step.id].wrongAt).filter(Boolean).sort()[0];
  const statusText = suggest ? `복습 먼저 해볼까요? ${reviewCount}개`
    : reviewCount ? `오늘 복습 ${reviewCount}개${reviewCount > PRACTICE_MAX ? ` · 한 번에 ${PRACTICE_MAX}개씩` : ''}`
      : noReviewText();
  const statusLine = h('div', { class: 'h2-status', role: 'group', 'aria-label': `${s ? (s.count ? `${s.count}일째 이어서, ` : '오늘 시작, ') : ''}${statusText}` },
    s ? h('i', { class: `fire${s.count ? '' : ' off'}`, 'aria-hidden': 'true' }) : null,
    s ? h('span', { 'aria-hidden': 'true' }, s.count ? [h('b', {}, String(s.count)), '일째 이어서'] : '오늘 시작해요') : null,
    s ? h('i', { class: 'sep', 'aria-hidden': 'true' }) : null,
    h('span', { 'aria-hidden': 'true' }, suggest ? ['복습 먼저 해볼까요? ', h('b', {}, String(reviewCount)), '개']
      : reviewCount ? ['오늘 복습 ', h('b', {}, String(reviewCount)), '개', reviewCount > PRACTICE_MAX ? h('small', {}, ` · 한 번에 ${PRACTICE_MAX}개씩`) : null] : statusText),
    // 복습 이유: 가장 오래된 복습 문제 기준
    RVS && reviewCount && oldestAt ? h('span', { class: 'rv-old', 'aria-hidden': 'true' }, `가장 오래된 건 ${agoWhen(oldestAt)} 틀린 문제예요`) : null,
    // v101: 미리 복습 버튼이 보일 때 한 줄 설명 (풀어도 개수·일정이 그대로라 같은 문제가 다시 나온다)
    !reviewCount && earlyN ? h('span', { class: 'rv-old' }, '미리 복습은 날짜가 안 된 문제를 먼저 풀어 보는 거예요. 맞혀도 개수와 복습 일정은 그대로예요.') : null);
  // 정답률이 낮아 복습을 권할 때는 복습 버튼을 먹색으로 채워 눈에 띄게 (시작 버튼은 인주 빨강 그대로)
  // 오늘 완료면 복습이 주 행동(먹색 채움, 넓게), 아니면 시작 버튼 옆에 작게
  // v100: 버튼 숫자 = 실제로 풀 문제 수. 오늘 복습이 상한보다 많으면 "11개 중 10개", 오늘 복습이 없으면 날짜 안 된 문제 '미리 복습'
  const reviewBtn = (reviewCount || earlyN) && !mainIsPractice
    ? (reviewCount
      ? (laterBtn
        ? h('button', { class: 'h2-box solid h2-rv-main', onclick: startPractice }, `복습 ${reviewLabel} 풀기`, h('small', {}, '›'))
        : h('button', { class: `h2-box h2-rv${suggest ? ' solid' : ''}`, 'aria-label': `복습 ${reviewLabel} 풀기`, onclick: startPractice }, '복습', h('small', {}, reviewLabel)))
      : laterBtn
        ? h('button', { class: 'h2-box h2-rv-main', onclick: startPractice }, `미리 복습 ${earlyN}개`, h('small', {}, '›'))
        : h('button', { class: 'h2-box h2-rv', 'aria-label': `날짜가 안 된 복습 ${earlyN}개 미리 풀기`, onclick: startPractice }, '미리 복습', h('small', {}, `${earlyN}개`))) : null;
  const dockKids = laterBtn ? [laterBtn, reviewBtn] : [reviewBtn, mainBtn];

  // ── 30일 진도판 ──
  const weak = weakByDay();
  // 도장 글자는 날짜(일)만 (달은 되풀이하지 않는다). 전체 날짜는 칸의 음성 안내 이름과 끝낸 일차 칸을 눌렀을 때 나온다
  const cells = days.map((d) => {
    const st = dayStatus(d.n);
    // 하루 하나씩이면 내일 열릴 칸 (오늘 칸 바로 다음): 잠긴 칸과 구분해 점선으로. 누르면 잠긴 칸과 같이 동작
    const nextUp = st === 'locked' && status === 'open' && d.n === nextN + 1;
    const wk = (weak.get(d.n) || 0) >= WEAK_MIN ? weak.get(d.n) : 0;
    const rec = progress.completed[d.n];
    const label = { done: '완료', open: '오늘 가능', rest: '쉬는 중 (누르면 하루 더)', tomorrow: '내일 열림', locked: '잠김', unavailable: '준비 중 (눌러서 다시 불러오기)' }[st];
    const doneDs = st === 'done' && rec ? studyDate(rec.firstAt || rec.at) : null; // 그 일차를 처음 끝낸 날
    const tag = nextUp ? '내일' : { open: '오늘', rest: '내일', tomorrow: '내일', unavailable: '다시' }[st] || null;
    return h('button', {
      class: `h2-c ${st}${nextUp ? ' next-up' : ''}${d.type === 'review' ? ' review' : ''}${cellPanelFor === d.n ? ' sel' : ''}`,
      'aria-label': `${d.n}일차 ${d.title} · ${nextUp ? '내일 열림 (오늘 수업을 끝내면)' : label}${doneDs ? ` · ${ymdDate(doneDs).getMonth() + 1}월 ${ymdDate(doneDs).getDate()}일` : ''}${st === 'done' && rec.self ? (rec.self === 'can' ? ' · 해낼 수 있어요' : ' · 조금 더 연습') : ''}${wk ? ` · 오늘 복습할 문제 ${wk}개` : ''}`,
      onclick: () => onCellClick(d.n, st),
    },
    h('span', { class: 'n' }, d.n),
    doneDs ? sealEl(doneDs, d.n) : null,
    tag ? h('span', { class: 'tg', 'aria-hidden': 'true' }, tag) : null,
    h('span', { class: 'tp', 'aria-hidden': 'true' }, d.topic || d.title),
    wk ? h('span', { class: 'weak', 'aria-hidden': 'true' }, `•${wk}`) : null,
    st === 'done' && rec.self === 'can' ? h('span', { class: 'self', 'aria-hidden': 'true' }, '✓') : null,
    st === 'done' && rec.self === 'more' ? h('span', { class: 'self more', 'aria-hidden': 'true' }) : null);
  });

  // 온보딩 (v107 샘플 → v109 기본): 처음 온 사람(끝낸 일차 0)에게는 스트릭·복습 줄 대신 약속 한 줄 + 하루 분량 한 줄
  let promise = null;
  if (doneCount === 0 || OB_PREVIEW) { // 샘플 주소(?ob)로 열면 진도가 있어도 미리 보기
    const mins = days.filter((d) => d.type === 'lesson' && d.estMinutes).map((d) => d.estMinutes);
    const lo = Math.min(...mins), hi = Math.max(...mins);
    promise = h('div', { class: 'h2-promise' },
      h('p', { class: 'pm-main' }, '30일이면 히라가나를 읽고, 기본 문장을 말할 수 있어요'),
      h('p', { class: 'pm-sub' }, `하루 한 일차, 약 ${lo === hi ? lo : `${lo}~${hi}`}분이면 돼요`));
  }
  render(
    head,
    sampleBar(),
    promise || statusLine,
    hero,
    phrase,
    h('div', { class: 'h2-rule' }),
    weekSec,
    h('div', { class: 'h2-board-head' }, h('h2', {}, `${days.length}일 진도판`), h('span', { class: 'h2-count', 'aria-label': `${days.length}일 중 ${doneCount}일 완료` }, h('b', {}, String(doneCount)), ` / ${days.length}`)),
    h('div', { class: 'h2-board' }, cells),
    donePanel(),
    // 진도판 보는 법: 긴 설명문 대신 작은 견본 + 짧은 이름표 (14px 먹색)
    h('p', { class: 'h2-key' },
      h('span', {}, h('i', { class: 'k-done' }), '끝낸 날 도장 (숫자는 날짜)'),
      h('span', {}, h('i', { class: 'k-open' }), '오늘'),
      h('span', {}, h('i', { class: 'k-tmr' }), '내일'),
      h('span', {}, h('i', { class: 'k-lock' }), '아직'),
      [...weak.values()].some((c) => c >= WEAK_MIN) ? h('span', {}, h('b', { class: 'k-weak' }, '•숫자'), ' 오늘 복습할 문제 수') : null),
    // 가나표 (v99 기본) · 단어장 샘플 (?wb): 단어장이 있으면 두 버튼을 나란히
    WBS ? h('div', { class: 'h2-tools' },
      h('button', { class: 'h2-box h2-kana-go', onclick: () => renderKana() }, '가나표 ›'),
      h('button', { class: 'h2-box h2-kana-go', onclick: () => renderWordbook() }, '단어장 ›'))
      : KNS ? h('button', { class: 'h2-box h2-kana-go', onclick: () => renderKana() }, '가나표 · 배운 글자 한눈에 ›') : null,
    // v111 기본(v110 샘플): 학습 기록 (통계 + 약점). 첫 화면 아래, 가나표·단어장 바로 밑
    STW ? h('button', { class: 'h2-box h2-kana-go h2-stats-go', onclick: () => renderStats() }, '학습 기록 · 약점 분석 ›') : null,
    // 개선 8번 샘플(?share): 도장판 이미지 (끝낸 일차가 하나라도 있을 때)
    SHR && doneCount ? h('button', { class: 'h2-box h2-kana-go h2-share-go', onclick: () => renderShare() }, doneCount === days.length ? '완주 도장판 이미지로 남기기 ›' : '도장판 이미지로 남기기 ›') : null,
    ACCOUNT_ON ? h('div', { class: 'h2-login' },
      h('i', { class: 'h2-dot', style: 'filter:url(#h2-ink2);opacity:.9' }),
      auth ? h('p', {}, '진도를 계정에 저장하는 중', h('small', {}, '휴대폰을 바꿔도 이어서 할 수 있어요'))
        : h('p', {}, '로그인 없이도 공부할 수 있어요', h('small', {}, '로그인하면 휴대폰을 바꿔도 진도가 이어져요')),
      h('button', { class: 'h2-box', onclick: () => renderAccount() }, auth ? '계정 보기 ›' : '로그인 ›')) : null,
    P21 || testerOn() ? h('div', { class: 'h2-extra' }, h('button', { class: 'h2-box', onclick: () => openSendLog('home') }, '테스트 기록 보내기')) : null,
    // v115 기본(v114 샘플): 내 기록과 개인정보 (홈 맨 아래, 출처 바로 위)
    MYD ? h('button', { class: 'h2-box h2-kana-go h2-my-go', onclick: () => renderMyData() }, '내 기록과 개인정보 ›') : null,
    // v121 기본 (2026-12-26 A안 승인): 의견 보내기 — 홈 맨 아래 (내 기록 버튼 밑)
    FBS && fbShown() ? feedbackBox('fb-home') : null, // v126: 진짜 사이트는 2027-01-02부터
    // 획순 데이터 출처 (CC BY-SA 3.0 표기 의무)
    // 출처: 한 줄에 하나씩, 줄 높이 44px (작은 링크도 누르기 쉽게, 위아래 링크 누르는 영역이 겹치지 않게)
    h('p', { class: 'h2-credit' },
      h('span', { class: 'cr' }, '획순: ',
        h('a', { href: 'https://kanjivg.tagaini.net', target: '_blank', rel: 'noopener' }, 'KanjiVG'),
        ' (Ulrich Apel, ',
        h('a', { href: 'https://creativecommons.org/licenses/by-sa/3.0/', target: '_blank', rel: 'noopener' }, 'CC BY-SA 3.0'),
        ')'),
      h('span', { class: 'cr' }, '학습 글자 서체: BIZ UD明朝 (Morisawa, ',
        h('a', { href: 'https://openfontlicense.org', target: '_blank', rel: 'noopener' }, 'SIL OFL 1.1'),
        ')'),
      h('span', { class: 'cr' }, `앱 버전 ${APP_VERSION}${testerOn() ? ` · 테스트 참가 ${tester.code}` : ''}`)),
    // 시작 버튼: 화면 맨 아래 고정 (수업 화면의 계속 버튼과 같은 방식). 스크롤해도 늘 눌린다
    dockKids.some(Boolean) ? h('div', { class: 'h2-dock' }, h('div', { class: `h2-dock-row${dockKids.filter(Boolean).length > 1 ? ' two' : ''}` }, dockKids)) : null);
  document.body.classList.add('home2');
  atHome = true;
}

// 제목 한 줄: 숫자("30")는 붓글씨 글꼴에서 작고 낮게 나와서 따로 키워 다른 글자와 높이를 맞춘다
function titleSpans(t) {
  return t.split(/(\d+)/).filter(Boolean).map((p) => (/^\d+$/.test(p) ? h('span', { class: 'num', 'aria-hidden': 'true' }, p) : h('span', { 'aria-hidden': 'true' }, p)));
}

// 세로 일본어 날짜 띠 (오늘, 새벽 4시 기준): 카드 왼쪽 칸에 넣는다
function jdateEl() {
  const t = ymdDate(studyDate());
  return h('div', { class: 'h2-jdate', 'aria-label': `오늘 ${t.getMonth() + 1}월 ${t.getDate()}일 ${KO_WEEK[t.getDay()]}요일` },
    `${kanjiNum(t.getMonth() + 1)}月${kanjiNum(t.getDate())}日`, h('b', {}, `（${JA_WEEK[t.getDay()]}）`));
}

// 가로형 원고지 카드: 왼쪽 큰 글자 칸(십자 중심선) + 오른쪽 수업 정보, 아래에 오늘 글자 가로 띠
// 홈 오늘 수업 카드 (홈 샘플 2차, 2026-12-23 승인): 일차·약 N분 → 주제(가장 큼) → 작은 원고지 칸 + 목표 → 오늘 글자 띠(48px, 보기만)
function lessonCard(day) {
  const f = dayFocus(day);
  const strip = f && f.strip.length >= 2 ? f.strip : null;
  return h('section', { class: 'h2-lc', 'aria-label': `${day.n}일차 ${day.title}, 약 ${day.estMinutes}분` },
    h('div', { class: 'meta' }, h('span', { class: 'day' }, h('span', { class: 'num' }, String(day.n)), '일차'), h('span', { class: 'min' }, `약 ${day.estMinutes}분`)),
    h('h2', { class: 'topic' }, day.title),
    h('div', { class: `row${f ? '' : ' no-cell'}` },
      f ? h('div', { class: 'cell', role: 'img', 'aria-label': `${f.big} (${f.read})` }, h('span', { lang: 'ja' }, f.big)) : null,
      h('p', { class: 'goal' }, day.goal, f ? h('span', { class: 'rd', lang: 'ja' }, f.read) : null)),
    strip ? h('div', { class: 'strip', 'aria-label': `오늘 글자: ${strip.join(' ')}` },
      strip.map((ch) => h('span', { lang: 'ja', class: [...ch].length > 1 ? 'word' : null }, ch))) : null);
}

// 오늘 완료 카드: 오늘 끝낸 일차와 '오늘 끝' 도장이 주인공, 다음 일차 예고는 아래 작게.
// 오늘 2개를 끝냈으면 마지막 것을 보여 주고 "오늘 2개 끝"으로 적는다
function doneTodayCard(next) {
  const today = studyDate();
  const doneToday = days.filter((d) => { const r = progress.completed[d.n]; return r && r.firstAt && studyDate(r.firstAt) === today; });
  const last = doneToday[doneToday.length - 1];
  if (!last) return lessonCard(next);
  const t = ymdDate(today);
  return h('section', { class: 'h2-lc today-done', 'aria-label': `오늘 ${last.n}일차 ${last.title}을 끝냈어요. 다음 ${next.n}일차 ${next.title}` },
    h('div', { class: 'done-row' },
      h('div', { class: 'done-seal', 'aria-hidden': 'true' }, sealEl(today, last.n)),
      h('div', {},
        h('p', { class: 'kicker' }, doneToday.length > 1 ? `오늘 ${doneToday.length}개 끝` : '오늘 끝'),
        h('h2', { class: 'topic' }, h('span', { class: 'num' }, String(last.n)), '일차 ', last.title),
        h('p', { class: 'when' }, `${t.getMonth() + 1}월 ${t.getDate()}일 도장`))),
    h('p', { class: 'next' }, h('b', {}, `다음 ${next.n}일차`), ` ${next.title} · 내일 새벽 ${rules().dayStartsAt}시에 열려요`));
}

function letterCard(day, f, info, { dim } = {}) {
  if (!f) return h('div', { class: 'h2-card' }, jdateEl(), info && (info.classList.add('wide'), info));
  const strip = f.strip.length >= 2 ? f.strip : null;
  return h('div', { class: 'h2-card' }, jdateEl(),
    h('div', { class: `h2-big${dim ? ' dim' : ''}`, role: 'img', 'aria-label': `${f.big} (${f.read})` },
      glyphEl(f.big, { fill: .68 }), h('span', { class: 'read' }, f.read)),
    info,
    strip ? h('div', { class: 'h2-strip', style: `grid-template-columns:repeat(${strip.length},1fr)`, 'aria-label': `오늘 글자: ${strip.join(' ')}` },
      strip.map((ch, i) => h('span', {}, [...ch].length > 1
        ? h('span', { class: 'kana-glyph word', style: `font-size:${strip.length > 8 ? 14 : 17}px${i === 0 ? ';color:var(--paper)' : ''}` }, ch)
        : glyphEl(ch, { color: i === 0 ? 'var(--paper)' : null })))) : null);
}

// 하루 규칙 안내 (dailyRuleText와 같은 내용, 홈 디자인용 글자 모양)
function dailyRuleNote() {
  const el = dailyRuleText();
  if (el) el.className = 'h2-note';
  return el;
}


function onCellClick(n, st) {
  if (st === 'unavailable') return retryDay(n);
  if (st === 'locked') return toast('앞 일차를 끝내면 열려요');
  if (st === 'tomorrow') return toast(`오늘은 최대 ${rules().dailyNewDays}개를 다 했어요! 내일 이어서 해요`);
  if (st === 'rest') return askOneMore(n);
  if (st === 'done') {
    // 끝낸 일차: 바로 시작하지 않고 '다시 시작 / 복습하기'를 펼친다 (한 번 더 누르면 닫힘)
    cellPanelFor = cellPanelFor === n ? null : n;
    const y = window.scrollY;
    renderHome();
    window.scrollTo(0, y);
    const panel = document.querySelector('.done-panel');
    if (panel) panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    return;
  }
  startDay(n);
}

// ───────── 끝낸 일차: 다시 시작 / 복습하기(단어장) ─────────
let cellPanelFor = null; // 진도판에서 펼친 일차 번호

// 일차의 단어장: words가 있으면 그것, 짝 맞추기 복습일은 pairs에 앞 일차 단어장의 읽기를 찾아 붙인다
function dayWords(day) {
  if (Array.isArray(day.words)) return day.words;
  if (day.type === 'review' && day.review && Array.isArray(day.review.pairs)) {
    const reading = new Map();
    for (let n = day.review.from; n <= day.review.to; n++) {
      for (const w of (days[n - 1] && days[n - 1].words) || []) if (!reading.has(w[0])) reading.set(w[0], w[1]);
    }
    return day.review.pairs.map(([w, m]) => [w, reading.get(w) || '', m]);
  }
  return [];
}

function donePanel() {
  const n = cellPanelFor;
  if (!n || dayStatus(n) !== 'done') return null;
  const day = days[n - 1];
  const hasWords = dayWords(day).length > 0;
  return h('section', { class: 'card done-panel' },
    h('div', { class: 'stage-head' },
      h('b', {}, `${n}일차 · ${day.title}`, (() => { const r = progress.completed[n]; const dd = r && ymdDate(studyDate(r.firstAt || r.at)); return dd ? h('small', { class: 'done-date' }, ` · ${dd.getMonth() + 1}월 ${dd.getDate()}일 도장`) : null; })()),
      h('button', { class: 'link-btn small', onclick: () => onCellClick(n, 'done') }, '닫기')),
    h('div', { class: 'stage-btns' },
      h('button', { class: 'btn secondary', onclick: () => { cellPanelFor = null; startDay(n); } }, '다시 시작'),
      hasWords
        ? h('button', { class: 'btn', onclick: () => renderWords(n) }, '복습하기')
        : h('button', { class: 'btn', disabled: true }, '단어장 준비 중')),
    hasNote(n)
      ? h('button', { class: 'btn secondary note-btn', onclick: () => renderNote(n) }, '쓰기 노트')
      : null,
    hasSayNote(n)
      ? h('button', { class: 'btn secondary note-btn', onclick: () => renderSayNote(n) }, '말하기 노트')
      : null);
}

function renderWords(n, fromPop) {
  session = null;
  stopAudio();
  if (!fromPop) pushScreen({ screen: 'words', n });
  const day = days[n - 1];
  const words = dayWords(day);
  // 지금 복습 목록에 있는(틀렸던) 문제의 단어 → '틀렸던 단어' 표시
  const missed = new Set();
  for (const id of Object.keys(progress.review)) {
    const e = stepIndex.get(id);
    if (!e) continue;
    if (e.step.write) missed.add(e.step.write);
    if (e.step.type === 'match') e.step.items.forEach(([w]) => missed.add(w));
  }
  const say = (w) => (audioIndex[w] ? () => play(`tts:${w}`) : null);
  const letters = words.filter((w) => w.length === 2); // 뜻 없이 [글자, 읽기]만 있는 것 → 글자 칸
  const vocab = words.filter((w) => !letters.includes(w));

  const letterGrid = letters.length
    ? h('section', {},
      h('h2', {}, '글자'),
      h('div', { class: 'word-letters' }, letters.map(([w, r]) =>
        h('button', { class: `word-letter${missed.has(w) ? ' missed' : ''}`, 'aria-label': `${w} ${r} 소리 듣기`, onclick: say(w) },
          h('span', { class: 'jp' }, w), h('span', { class: 'small muted' }, r)))))
    : null;
  const vocabList = vocab.length
    ? h('section', {},
      h('h2', {}, letters.length ? '단어' : '단어·표현'),
      h('ul', { class: 'word-list' }, vocab.map(([w, r, m]) =>
        h('li', { class: missed.has(w) ? 'missed' : null },
          h('div', { class: 'word-main' },
            h('span', { class: 'jp word-jp' }, w),
            r ? h('span', { class: 'small muted' }, r) : null,
            missed.has(w) ? h('span', { class: 'tag' }, '틀렸던 단어') : null),
          h('div', { class: 'word-mean' }, m || ''),
          audioIndex[w] ? speakerBtn(`tts:${w}`, true) : null))))
    : null;

  render(
    h('div', { class: 'topbar' },
      h('button', { class: 'close', 'aria-label': '뒤로', onclick: () => history.back() }, '‹'),
      h('b', { class: 'screen-title' }, `${n}일차 단어장`)),
    h('p', { class: 'small muted' }, `${day.title} · 누르면 소리가 나와요.`),
    letterGrid,
    vocabList,
    h('div', { class: 'footer' },
      h('button', { class: 'btn', onclick: () => { cellPanelFor = null; startDay(n, true); } }, `${n}일차 다시 시작`)));
}

// ───────── 쓰기 노트: 그날 배운 글자·단어를 원하는 만큼 반복해서 써 본다 ─────────
// 기록: progress.writes[글자·단어] = { count, at } (맞게 썼다고 스스로 확인한 횟수). 예전 기록에는 없다.
const NOTE_TRIAL_MAX = 30; // 쓰기 노트를 여는 마지막 일차 (1~2일차 시범 뒤 전체로)
const NOTE_MAX_LEN = 6;    // 수업 끝 따라 쓰기와 같은 길이까지 (4~6자는 두 줄로). 더 긴 문장은 빼기

function noteItems(day) {
  return dayWords(day).map((w) => w[0])
    .filter((w, i, all) => all.indexOf(w) === i)
    .filter((w) => /^[ぁ-んァ-ヶー]+$/.test(w) && [...w].length <= NOTE_MAX_LEN && [...w].every((ch) => strokeData[ch]));
}
const hasNote = (n) => n <= NOTE_TRIAL_MAX && noteItems(days[n - 1]).length > 0;
const writeCount = (w) => (progress.writes && progress.writes[w] ? progress.writes[w].count : 0);

function renderNote(n, fromPop) {
  session = null;
  stopAudio();
  if (padResize) { window.removeEventListener('resize', padResize); padResize = null; }
  if (!fromPop) pushScreen({ screen: 'note', n });
  const day = days[n - 1];
  const items = noteItems(day);
  const card = (w, i) => h('button', {
    class: `word-letter note-card${[...w].length > 3 ? ' wider' : [...w].length > 1 ? ' wide' : ''}`,
    'aria-label': `${w} 쓰기${writeCount(w) ? ` · ${writeCount(w)}번 씀` : ''}`,
    onclick: () => openNoteWrite(n, i),
  },
  h('span', { class: 'jp' }, w),
  h('span', { class: 'small muted' }, writeCount(w) ? `${writeCount(w)}번 씀` : '아직 안 씀'));
  const letters = items.filter((w) => [...w].length === 1);
  const words = items.filter((w) => [...w].length > 1);
  render(
    h('div', { class: 'topbar' },
      h('button', { class: 'close', 'aria-label': '뒤로', onclick: () => history.back() }, '‹'),
      h('b', { class: 'screen-title' }, `${n}일차 쓰기 노트`)),
    h('p', { class: 'small muted' }, `${day.title} · 쓰고 싶은 글자를 누르세요. 획순 보기 → 따라 쓰기 → 혼자 쓰기 순서로 써요.`),
    letters.length ? h('section', {}, h('h2', {}, '글자'), h('div', { class: 'word-letters' }, letters.map((w) => card(w, items.indexOf(w))))) : null,
    words.length ? h('section', {}, h('h2', {}, '단어'), h('div', { class: 'word-letters' }, words.map((w) => card(w, items.indexOf(w))))) : null,
    h('div', { class: 'footer' },
      h('button', { class: 'btn', onclick: () => openNoteWrite(n, 0) }, '처음부터 차례로 쓰기')));
}

// 노트의 i번째 카드 쓰기. 노트 → 쓰기는 기록을 하나 쌓고(뒤로 = 노트), 다음 글자로 넘어갈 때는 바꿔 끼운다
function openNoteWrite(n, i, fromPop, replace) {
  const items = noteItems(days[n - 1]);
  const word = items[i];
  if (!word) return renderNote(n, true);
  if (!fromPop) {
    if (replace) replaceScreen({ screen: 'noteWrite', n, i });
    else pushScreen({ screen: 'noteWrite', n, i });
  }
  session = null;
  renderWriting({
    word,
    title: `${n}일차 쓰기 노트 · ${i + 1}/${items.length}`,
    onWritten: () => {
      progress.writes = progress.writes || {};
      progress.writes[word] = { count: writeCount(word) + 1, at: new Date().toISOString() };
      saveProgress();
      return progress.writes[word].count;
    },
    next: i + 1 < items.length ? () => openNoteWrite(n, i + 1, false, true) : null,
  });
}

// ───────── 수업 만들기 ─────────
function startDay(n, replace) {
  const day = days[n - 1];
  let items;
  if (day.type === 'review') {
    items = buildReviewDay(day);
  } else {
    const warmup = dueEntries(n).slice(0, WARMUP_MAX).map((e) => ({ step: e.step, n: e.n, warmup: true, recheck: !!e.recheck }));
    items = [...warmup, ...day.steps.map((s) => ({ step: s, n }))];
  }
  beginSession({ kind: 'day', day, items, writeStep: day.type === 'lesson' && hasNote(n) ? { words: [todayLetter(day)], i: 0, done: 0, today: true, inLesson: true } : null }, replace);
}

// 복습일 (pairs가 있으면): 히라가나 단어 ↔ 뜻 짝 맞추기. per쌍씩 한 문제, repeat번 섞어서 반복.
// 앞에는 수업일처럼 틀린 문제를 1~2개 다시 낸다.
const PAIR_PER = 4;
function buildPairReview(day) {
  const { pairs, per = PAIR_PER, repeat = 2 } = day.review;
  const warmup = dueEntries(day.n).slice(0, WARMUP_MAX).map((e) => ({ step: e.step, n: e.n, warmup: true, recheck: !!e.recheck }));
  const rounds = [];
  for (let k = 0; k < repeat; k++) {
    const sh = shuffled(pairs);
    for (let i = 0; i < sh.length; i += per) rounds.push(sh.slice(i, i + per));
  }
  // 마지막 묶음이 1쌍뿐이면 앞 묶음에 붙인다 (짝 맞추기는 2쌍 이상이어야 의미가 있음)
  for (let i = rounds.length - 1; i > 0; i--) if (rounds[i].length < 2) { rounds[i - 1].push(...rounds[i]); rounds.splice(i, 1); }
  const steps = rounds.map((items, i) => ({
    id: `d${String(day.n).padStart(2, '0')}-p${i + 1}`,
    type: 'match',
    generated: true, // 앱이 만든 문제: 복습 목록에 넣지 않는다
    prompt: pairs.some(([w]) => /[ァ-ヶ]/.test(w)) ? '일본어 단어와 뜻을 연결하세요' : '히라가나 단어와 뜻을 연결하세요',
    items,
    tags: ['복습', '단어'],
  }));
  return [...warmup, ...steps.map((s) => ({ step: s, n: day.n }))];
}

// 복습일: 범위 안의 문제에서 count개. 틀렸던 문제를 먼저 넣고 나머지는 무작위
function buildReviewDay(day) {
  if (Array.isArray(day.review.pairs)) return buildPairReview(day);
  const { from, to, count } = day.review;
  const pool = [];
  for (let n = from; n <= to; n++) {
    const d = days[n - 1];
    if (d && d.type === 'lesson') d.steps.filter(isScored).forEach((s) => pool.push({ step: s, n }));
  }
  // 틀린 문제를 먼저 넣고, 남은 자리는 범위 안의 일차를 돌아가며 한 문제씩 채운다 (특정 일차에 몰리지 않게)
  const wrongIds = new Set(Object.keys(progress.review));
  const picked = shuffled(pool.filter((x) => wrongIds.has(x.step.id))).slice(0, count);
  const byDay = new Map();
  for (const x of shuffled(pool.filter((x) => !wrongIds.has(x.step.id)))) {
    if (!byDay.has(x.n)) byDay.set(x.n, []);
    byDay.get(x.n).push(x);
  }
  const queues = shuffled([...byDay.values()]);
  while (picked.length < count && queues.some((q) => q.length)) {
    for (const q of queues) if (q.length && picked.length < count) picked.push(q.shift());
  }
  return shuffled(picked);
}

// v100: 오늘 복습할 문제(홈 숫자와 같은 목록)를 앞에서부터 PRACTICE_MAX개. 오늘 복습이 없으면 날짜 안 된 문제를 미리 풀기(연습)
function startPractice(replace) {
  let items = todayReview().slice(0, PRACTICE_MAX).map((e) => ({ step: e.step, n: e.n, recheck: !!e.recheck }));
  let early = false;
  if (!items.length) { items = earlyReview().slice(0, PRACTICE_MAX).map((e) => ({ step: e.step, n: e.n })); early = true; }
  if (!items.length) return toast('다시 풀 문제가 없어요');
  beginSession({ kind: 'practice', day: null, items, early }, replace === true);
}

// v100: 새 화면(수업·복습)을 시작하면 앞 화면의 안내(토스트)를 바로 내린다 (완료 토스트가 다음 수업 첫 화면에 남던 문제)
function hideToast() {
  const el = document.getElementById('toast');
  if (el) el.classList.remove('show');
  clearTimeout(toastTimer);
}

function beginSession(s, replace) {
  hideToast();
  if (session) logExit('restart'); // 결과 화면의 '다시 하기'가 아니라 푸는 도중 새로 시작한 경우
  session = Object.assign(s, { i: 0, results: [], startedAt: Date.now() });
  if (RVS && (s.kind === 'day' || s.kind === 'practice')) for (const it of s.items) { const w = reviewWhy(it, s); if (w) it.why = w; } // 복습 이유 샘플
  const info = sessionInfo();
  if (s.kind === 'day') {
    if (!eventStore.startedCourses[course.id]) {
      eventStore.startedCourses[course.id] = true;
      // 기록을 만들기 전부터 쓰던 사람(이미 끝낸 일차가 있음)은 '처음 시작'이 아니므로 남기지 않는다
      if (!Object.keys(progress.completed).length) logEvent('course_start', { courseId: course.id });
      else saveEvents();
    }
    logEvent('lesson_start', Object.assign(info, { steps: s.items.length, warmup: s.items.filter((x) => x.warmup).length }));
  } else if (s.kind === 'gate') logEvent('gate_start', info);
  else logEvent('review_start', Object.assign(info, { steps: s.items.length }));
  preloadAudio(s.items.map((x) => x.step));
  // 휴대폰 '뒤로' 버튼이 앱을 닫지 않고 홈으로 오도록 기록을 하나 쌓는다
  if (replace) replaceScreen({ lesson: true });
  else pushScreen({ lesson: true });
  renderStep();
}

// 뒤로 가기: 기록에 남긴 화면으로 돌아간다 (홈 / 단계 목록 / 통과 테스트 안내)
window.addEventListener('popstate', (e) => {
  const st = e.state || {};
  logExit('back');
  if (st.screen === 'stages') return renderStages(true);
  if (st.screen === 'kana') return renderKana(true);
  if (st.screen === 'wordbook') return renderWordbook(true);
  if (st.screen === 'share') return renderShare(true);
  if (st.screen === 'samples') return renderSamples(true);
  if (st.screen === 'stats') return renderStats(true);
  if (st.screen === 'mydata') return renderMyData(true);
  if (st.screen === 'gate') return renderGateIntro(st.stage, true);
  if (st.screen === 'words') return renderWords(st.n, true);
  if (st.screen === 'note') return renderNote(st.n, true);
  if (st.screen === 'noteWrite') return openNoteWrite(st.n, st.i, true);
  if (st.screen === 'sayNote') return renderSayNote(st.n, true);
  if (st.screen === 'sayNoteItem') return openSayNote(st.n, st.i, true);
  if (padResize) { window.removeEventListener('resize', padResize); padResize = null; }
  renderHome();
});

// 🏠 홈: 앱이 그린 확인 창(브라우저 confirm 창은 일부 앱 안 브라우저·미리보기에서 뜨지 않고 '취소'로 처리돼 버튼이 안 먹었다)
// → 확인하면 몇 화면 깊이에 있든 홈 화면까지 한 번에 돌아간다 (통과 테스트에서 눌러도 테스트 안내가 아니라 홈).
async function quitLesson() {
  const gate = session.kind === 'gate';
  const ok = await askConfirm(gate
    ? '테스트를 그만둘까요?\n점수는 기록되지 않아요. 틀린 문제는 복습 목록에 남아요.'
    : '홈으로 갈까요?\n이번 수업은 처음부터 다시 하게 돼요. 지금까지 틀린 문제는 복습 목록에 남아요.',
  gate ? '그만두고 홈으로' : '홈으로', '계속 풀기');
  if (!ok || !session) return;
  logExit('home');
  goHome();
}

// 앱 안 확인 창. 돌려주는 값: Promise<true(확인) | false(취소)>
function askConfirm(msg, okText, cancelText) {
  return new Promise((resolve) => {
    const prev = document.activeElement;
    const close = (v) => { box.remove(); document.removeEventListener('keydown', onKey); window.removeEventListener('popstate', onPop); if (prev && prev.focus) prev.focus({ preventScroll: true }); resolve(v); };
    const onPop = () => close(false); // 휴대폰 뒤로 버튼으로 화면이 바뀌면 창도 닫는다
    const onKey = (e) => { if (e.key === 'Escape') close(false); };
    const okBtn = h('button', { class: 'btn', onclick: () => close(true) }, okText || '확인');
    const box = h('div', { class: 'modal-back', role: 'dialog', 'aria-modal': 'true', onclick: (e) => { if (e.target === box) close(false); } },
      h('div', { class: 'card modal' },
        h('p', { class: 'modal-msg' }, msg),
        h('div', { class: 'stage-btns' },
          h('button', { class: 'btn secondary', onclick: () => close(false) }, cancelText || '취소'),
          okBtn)));
    document.body.appendChild(box);
    document.addEventListener('keydown', onKey);
    window.addEventListener('popstate', onPop);
    okBtn.focus({ preventScroll: true });
  });
}

// 화면 기록 깊이: 화면을 쌓을 때(pushState)마다 state.d를 1씩 늘린다. 홈은 0.
// 홈으로 갈 때는 그만큼 한 번에 뒤로 가서, 휴대폰 '뒤로' 버튼 기록도 홈에서 끝나게 한다.
const navDepth = () => (history.state && history.state.d) || 0;
function pushScreen(state) { history.pushState(Object.assign({}, state, { d: navDepth() + 1 }), ''); }
function replaceScreen(state) { history.replaceState(Object.assign({}, state, { d: navDepth() }), ''); }
function goHome() {
  const d = navDepth();
  if (d > 0) history.go(-d); // popstate → 홈 상태 → renderHome
  else { history.replaceState({ home: true, d: 0 }, ''); session = null; renderHome(); }
}

// ───────── 문제 화면 ─────────
function hintLevelFor(item) {
  if (session.kind === 'day' && session.day) return session.day.hint;
  if (session.kind === 'gate') return session.gate.hint || 'hide'; // 테스트는 실력 확인용이라 힌트를 숨긴다
  const d = days[item.n - 1];
  return d ? d.hint : 'show';
}

// 한글 발음 힌트: 초반은 보이기, 중반은 흐리게(눌러서 보기), 후반은 숨기기
function readingEl(item) {
  const { reading } = item.step;
  if (item.step.mode) return null; // 직접 입력 문제는 발음이 곧 정답이라 숨긴다 (힌트 보기로만)
  if (!reading) return null;
  const level = hintLevelFor(item);
  if (level === 'hide' && !ADMIN) return null; // 관리자 모드는 검수용으로 숨긴 힌트도 흐리게 보여 준다
  if (level === 'dim' || level === 'hide') {
    const el = h('button', {
      class: 'reading dim',
      'aria-label': '발음 힌트 보기',
      onclick: () => { el.classList.remove('dim'); el.removeAttribute('aria-label'); },
    }, reading);
    return el;
  }
  return h('p', { class: 'reading' }, reading);
}

function renderStep() {
  stopAudio();
  const item = session.items[session.i];
  const { step } = item;
  const isLast = session.i === stepTotal() - 1;

  const action = h('button', { class: 'btn' }, isLast ? '결과 보기' : '계속');
  // v91: 보기 문제(고르기·듣고 고르기)는 채점 설명을 보기 위 빈자리(힌트 자리)에 띄운다 → 아래 고정 칸이 커지지 않아 보기가 움직이지 않는다
  const fbInStep = step.type === 'choice' || step.type === 'listen';
  const feedbackSlot = h('div', fbInStep ? { class: 'fb-in' } : {});
  let hintEl = null;
  let hinted = false; // 이 문제에서 힌트를 봤는지
  let hintLevel = 0; // P1-5: 몇 단계 힌트까지 봤는지 (0-3)
  const hintShown = []; // v125: 실제로 보여 준 힌트 단계를 모두 (예: [1, 3] = 1단계를 보고 정답 보기). 완료 화면에서 단계별 '몇 번'을 센다
  let answered = false;
  const shownAt = Date.now(); // 문제를 보여 준 때 (걸린 시간 기록용)

  const next = () => {
    session.i++;
    if (session.i >= session.items.length) afterSteps();
    else renderStep();
  };
  action.onclick = next;

  const api = {
    action,
    done(correct, correctText, note, missed, picked) {
      if (answered) return;
      answered = true;
      session.results.push({ step, correct, correctText, note, missed, hinted, hintLevel, hintShown: hintShown.slice() });
      recordAnswer(step, correct, hinted, hintLevel);
      logEvent('step_answer', Object.assign(sessionInfo(), {
        step: step.id, type: step.type, mode: step.mode || null, correct: !!correct, hinted, hintLevel, options: shown.items ? shown.items.length : null,
        warmup: !!item.warmup, recheck: !!item.recheck, ms: Date.now() - shownAt, tags: step.tags || [],
      }));
      if (hintEl && !(staged && hintLevel)) hintEl.remove();
      else if (hintEl) hintEl.querySelectorAll('.hint-btn').forEach((b) => b.remove()); // 본 힌트는 남겨 둔다

      setKids(feedbackSlot,
        h('div', { class: `feedback ${correct ? 'ok' : 'bad'}`, role: 'status' },
          // 맞힘은 인주 동그라미 도장, 틀림은 "다시 보기" 각인 (원고지 + 도장 모티프)
          h('span', { class: 'fb-mark', 'aria-hidden': 'true' }, correct ? sealMark(session.i, 44) : h('span', { class: 'again-box' }, '다시', h('br'), '보기')),
          h('div', {},
            h('h3', {}, correct ? pick(['정답이에요!', '좋아요!', '잘했어요!']) : '아쉬워요'),
            !correct && correctText ? h('p', {}, '정답: ', h('b', { class: 'jp' }, correctText)) : null,
            note ? h('p', {}, note) : null,
            step.explanation ? h('p', {}, step.explanation) : null,
            // v107 샘플(?kr): 틀렸을 때 왜 헷갈리는지 한 줄 (비슷한 글자·장음·촉음·ん 등, 모르면 없음). 문제 설명이 고른 글자를 이미 다루면 되풀이하지 않는다
            KRX && !correct ? (() => { const why = confuseLine(correctText, picked); const pk = readToKana && (readToKana.get(picked) || picked); return why && !(step.explanation && pk && step.explanation.includes(pk)) ? h('p', { class: 'why-line' }, h('b', {}, '왜 헷갈릴까 '), why) : null; })() : null,
            !correct ? null // "다음에 한 번 더 나와요"는 결과 화면에서 알린다 (v90: 아래 설명 칸을 짧게)
              : hintLevel >= 3 ? h('p', { class: 'small muted' }, '정답을 보고 맞혔어요. 다음 수업에서 한 번 더 나와요.')
              : hinted && step.mode ? h('p', { class: 'small muted' }, '힌트를 보고 맞혔어요. 다음 수업에서 한 번 더 나와요.') : null),
          step.audio && step.type !== 'listen' ? speakerBtn(stepSound(step), true) : null));

      // 듣기 문제가 아니면 답한 뒤에 소리를 들려준다 (미리 들려주면 정답이 노출됨)
      if (step.audio && step.type !== 'listen') play(stepSound(step), true);

      action.hidden = false;
      action.disabled = false;
      action.textContent = isLast ? '결과 보기' : '계속';
      action.onclick = next;
      action.focus({ preventScroll: true });
    },
  };

  // 관리자 도구: 앞뒤 이동, 정답 보기
  let adminBar = null;
  if (ADMIN) {
    const go = (to) => {
      if (to < 0) return;
      session.i = to;
      if (to >= session.items.length) afterSteps();
      else renderStep();
    };
    const ans = answerText(step);
    const ansBox = h('p', { class: 'admin-answer', hidden: true }, '정답: ', h('b', { class: 'jp' }, ans || '-'));
    adminBar = h('div', { class: 'admin-bar small' },
      h('span', { class: 'muted' }, `${session.i + 1}/${session.items.length} · ${step.id} · ${step.type}`),
      h('button', { onclick: () => go(session.i - 1), disabled: session.i === 0 }, '◀ 이전'),
      h('button', { onclick: () => go(session.i + 1) }, isLast ? '결과 ▶' : '다음 ▶'),
      ans ? h('button', { onclick: () => { ansBox.hidden = !ansBox.hidden; } }, '정답 보기') : null,
      ansBox);
  }

  const renderers = { info: renderInfo, choice: renderChoice, listen: renderListen, order: renderOrder, match: renderMatch, fill: renderFill, speak: renderSpeak };
  const shown = withExtra(step);
  const content = renderers[step.type](shown, api);

  // P1-5: 힌트 3단계 (① 모양·소리 단서 ② 일부 보여 주기 ③ 정답 보기). 통과 테스트에서는 쓰지 않는다
  const staged = session.kind !== 'gate' && ['choice', 'listen', 'fill', 'order'].includes(step.type);
  if (staged) {
    const ans = answerText(shown) || '';
    const optBtns = () => [...content.querySelectorAll('button.opt')];
    // 틀린 보기 하나를 흐리게 (눌리지 않게) 한다
    const dropWrong = () => {
      const wrong = optBtns().filter((b) => b.textContent !== ans && !b.disabled);
      if (wrong.length < 2) return false;
      const b = wrong[Math.floor(Math.random() * wrong.length)];
      b.disabled = true;
      b.classList.add('dropped');
      return true;
    };
    const isChoice = step.type === 'choice' || step.type === 'listen';
    const stage = [
      // ① 모양·소리 단서. 써 둔 힌트가 없으면(보기 문제) 틀린 보기 하나 지우기
      () => step.hint ? `힌트: ${step.hint}` : isChoice && dropWrong() ? '힌트: 틀린 보기 하나를 지웠어요' : null,
      // ② 일부 보여 주기: 보기 문제는 틀린 보기 하나 더 지우기, 입력·순서 문제는 첫 글자(첫 낱말)
      () => isChoice ? (dropWrong() ? (content.querySelectorAll('.dropped').length > 1 ? '힌트: 틀린 보기를 하나 더 지웠어요' : '힌트: 틀린 보기 하나를 지웠어요') : null)
        : step.type === 'order' ? `힌트: 첫 낱말: ${shown.answer.map((i) => shown.items[i])[0]}`
          : [...ans.split(' / ')[0]].length > 1 ? `힌트: 첫 글자: ${[...ans.split(' / ')[0]][0]} …` : null, // 한 글자 답은 건너뛴다 (정답이 그대로 보이므로)
      // ③ 정답 보기
      () => `정답: ${ans}`,
    ];
    const box = h('div', { class: 'hint-steps' });
    const more = h('button', { class: 'hint-btn' });
    // 남은 단서가 없으면 버튼을 바로 "정답 보기"로. 보기 문제는 지울 틀린 보기가 1개 이하로 남았을 때
    const answerNext = () => isChoice
      ? hintLevel >= 1 && optBtns().filter((b) => b.textContent !== ans && !b.disabled).length < 2
      : stage.slice(hintLevel, 2).every((f) => f() === null);
    const label = () => { more.textContent = hintLevel >= 2 || answerNext() ? '정답 보기' : hintLevel === 0 ? '힌트 보기' : '힌트 더 보기'; };
    more.onclick = () => {
      while (hintLevel < 3) {
        const text = stage[hintLevel]();
        hintLevel++;
        hinted = true;
        if (text) { hintShown.push(hintLevel); box.append(h('p', { class: `hint${hintLevel === 3 ? ' answer' : ''}` }, text)); break; }
      }
      if (hintLevel >= 3) more.remove(); else label();
    };
    label();
    hintEl = h('div', { class: 'hint-wrap' }, box, more);
  } else if (step.hint) {
    hintEl = h('button', {
      class: 'hint-btn',
      onclick: () => {
        hinted = true;
        hintShown.push(1);
        const box = h('p', { class: 'hint' }, '힌트: ', step.hint);
        hintEl.replaceWith(box);
        hintEl = box;
      },
    }, '힌트 보기');
  }

  const title = session.kind === 'gate' ? session.gate.title
    : session.kind === 'practice' ? (session.area ? `${session.area.title} 영역 복습` : session.early ? '미리 복습' : '틀린 문제 복습')
      : `${session.day.n}일차 · ${session.day.title}`;
  // 2차 테스트 반영 (2026-12-20): 막대도 숫자와 같은 기준(지금 몇 번째 단계 / 전체) — 마지막 단계에서 가득 찬다
  const pct = ((session.i + 1) / stepTotal()) * 100;
  render(
    h('div', { class: 'topbar' },
      h('button', { class: 'close home-btn', 'aria-label': session.kind === 'gate' ? '테스트 그만두고 홈으로' : '수업 그만두고 홈으로', onclick: quitLesson }, '‹ 홈'),
      h('div', { class: 'bar', role: 'progressbar', 'aria-label': '진행도', 'aria-valuemin': 0, 'aria-valuemax': stepTotal(), 'aria-valuenow': session.i + 1 },
        brushStroke(pct)),
      // 진행 숫자. 전체 수 = 시작할 때 정해진 문제 수 (틀려도 늘지 않음 — 틀린 문제는 다음 복습으로)
      h('span', { class: 'count strong', 'aria-label': `${session.i + 1}번째 문제, 전체 ${stepTotal()}개` }, h('b', {}, String(session.i + 1)), h('small', {}, ` / ${stepTotal()}`))),
    adminBar,
    h('div', { class: 'step' },
      h('div', { class: 'step-meta small muted' },
        item.why ? null : title, // v99: 복습 이유가 있으면 일차 이름 대신 '복습 · N일차' + 이유를 한 줄에 (작은 폰 한 화면)
        item.warmup || (item.why && session.kind === 'practice') ? h('span', { class: 'badge' }, `복습 · ${item.n}일차`) : null,
        session.kind === 'day' && session.day.type === 'review' && !step.generated && !item.warmup ? h('span', { class: 'badge' }, `${item.n}일차 문제`) : null,
        item.why ? h('span', { class: 'rv-why' }, item.why) : null), // 복습 이유 (v99 기본)
      h('p', { class: 'prompt' }, step.prompt),
      readingEl(item),
      content,
      hintEl,
      fbInStep ? feedbackSlot : null),
    h('div', { class: 'footer' }, fbInStep ? h('div') : feedbackSlot, action));

  if (step.type === 'listen' || step.type === 'info' || step.type === 'speak' || step.mode === 'dictation') {
    if (step.audio) setTimeout(() => { if (session && session.items[session.i] === item) play(stepSound(step), true); }, 250);
  }
}

// 관리자 모드에서 보여 줄 정답 글
function answerText(step) {
  switch (step.type) {
    case 'choice': case 'listen': return step.items[step.answer];
    case 'order': return step.answer.map((i) => step.items[i]).join(' ');
    case 'fill': return step.mode || step.romaji ? inputAnswerText(step) : step.answer.join(' / ');
    case 'match': return step.items.map((p) => `${p[0]}=${p[1]}`).join(', ');
    default: return null;
  }
}

// ── 유형별 화면 ──
function renderInfo(step) {
  const main = renderInfo0(step);
  const kr = lessonContrast(step); // v109: 그 화면에서 짝이 완성되는 글자·소리 규칙
  return kr ? h('div', { class: 'info-wrap' }, main, kr) : main;
}
function renderInfo0(step) {
  if (!step.audio) return null;
  const src = stepSound(step);
  // 글자 소개: 글자를 하나씩 읽어 주는 화면이면 원고지 칸에 글자를 크게 (누르면 그 글자 소리). 그 밖은 스피커 하나
  const chars = Array.isArray(src) ? src.map((s) => s.slice(4)) : [];
  if (!chars.length || chars.length > 6 || chars.some((c) => [...c].length > 2)) return speakerBtn(src);
  const words = (session && session.day && session.day.words) || [];
  const readOf = (c) => (words.find((w) => w[0] === c) || [])[1] || '';
  const cells = chars.map((c, i) => h('button', { class: 'info-cell', 'aria-label': `${c} ${readOf(c)} 소리 듣기`, onclick: () => play(src[i]) },
    h('span', { class: 'ic-g' }, glyphEl(c, { fill: .64 })),
    readOf(c) ? h('span', { class: 'ic-r' }, readOf(c)) : null));
  return h('div', { class: 'info-q' },
    h('div', { class: 'info-cells', style: `grid-template-columns:repeat(${chars.length},minmax(0,1fr))` }, cells),
    h('button', { class: 'btn secondary info-all', onclick: () => play(src) }, speakerIcon(), '모두 듣기'),
    h('p', { class: 'note' }, '글자를 누르면 그 글자 소리만 들려요'));
}


// ── 따라 말하기 (speak) ──
// ① 원음 듣기 → ② 녹음(원음 길이 + 2초 뒤 자동 종료) → ③ 내 목소리 / 원음 번갈아 듣기 → ④ 비슷해요 / 다시 해볼래요
//  - 채점·음성 인식 없음. 녹음은 이 화면의 메모리(blob URL)에만 있고 저장·전송하지 않는다.
//  - 다른 화면으로 가면(render 호출) cleanupSpeak()가 녹음을 지우고 마이크를 끈다. 앱을 닫거나 숨길 때도.
//  - 녹음을 쓸 수 없으면(권한 거부·마이크 없음·지원 안 함) 안내만 하고 수업은 그대로 진행한다.
//  - 결과는 점수·복습·해금과 무관. progress.speaks[문제 id] = { tries, similar, retry, skip, last, at }
//  - 이벤트: speak_attempt(녹음 한 번), speak_selfcheck(result: similar | retry | skip, mic 상태)
const SPEAK_EXTRA_MS = 2000;   // 원음 길이에 더해 주는 녹음 시간
const SPEAK_MIN_MS = 3000;
const SPEAK_MAX_MS = 10000;
const SPEAK_FAIL = '이 기기에서는 녹음을 쓸 수 없어요. 듣기만 계속해요';
const SPEAK_NOTICE = '내 목소리는 이 기기 안에서만 쓰이고 저장되거나 전송되지 않아요.';
let speakState = null; // { stream, rec, timer, url, tick, sr }

// ── 말하기 검증 (v97, 2026-12-23 샘플 승인 → 30일 전체 수업의 따라 말하기) ──
// - 글자 확인(브라우저 음성 인식)은 동의한 사람만. 브라우저 인식은 소리를 브라우저 회사(Google·Apple 등) 서버로 보내 글자로 바꾸므로
//   켜기 전에 안내 창으로 묻는다. 동의하지 않으면 지금처럼 어디로도 보내지 않고 녹음 비교만 한다.
// - 인식 결과는 참고용: 점수·복습과 무관하고, '비슷해요 / 다시 해볼래요'는 그대로 내가 고른다 (한자로 적힐 수도 있어서)
// - 설정: ja:asr = { on: true | false, hide: 안내 창 다시 보지 않기, at }. 이 기기 안에만 둔다
const ASR_KEY = STORE_PREFIX + 'ja:asr';
const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
const asrSupported = () => !!SpeechRec;
const asrPref = () => { try { return JSON.parse(localStorage.getItem(ASR_KEY)) || {}; } catch (_) { return {}; } };
const setAsrPref = (p) => localStorage.setItem(ASR_KEY, JSON.stringify(Object.assign(asrPref(), p, { at: new Date().toISOString() })));
const asrOn = () => asrSupported() && asrPref().on === true;
const SPEAK_NOTICE_LOCAL = '녹음은 이 화면에서만 들을 수 있고, 저장되거나 어디로도 보내지지 않아요.';
const SPEAK_NOTICE_ASR = '녹음 파일은 저장하지 않아요. 글자 확인이 켜져 있어서, 말하는 동안 소리가 글자로 바꾸기 위해 브라우저 회사(Google·Apple 등) 서버로 보내져요.';
// 비교용: 문장부호·띄어쓰기를 빼고 가타카나는 히라가나로
const kanaNorm = (s) => String(s || '').replace(/[\s、。，,.!！?？・ー〜~]/g, '').replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

// 글자 확인 안내 창. 동의 → on, '끄고 계속' → off. '다시 보지 않기'를 고르면 수업에서 다시 띄우지 않는다 (말하기 화면의 '글자 확인 켜기'로는 언제든 다시 열 수 있다)
function asrPopup(onDone) {
  const prev = document.activeElement;
  const hide = h('input', { type: 'checkbox', id: 'asr-hide' });
  const close = (on) => {
    box.remove(); window.removeEventListener('popstate', onPop);
    setAsrPref({ on, hide: hide.checked || on });
    logEvent('asr_choice', { on, hide: hide.checked });
    if (prev && prev.focus) prev.focus({ preventScroll: true });
    if (onDone) onDone(on);
  };
  const onPop = () => close(false);
  const okBtn = h('button', { class: 'btn secondary', onclick: () => close(true) }, '켜기 — 서버로 보내는 것에 동의해요');
  // v107: 기본 포커스는 '끄고 계속'. 켜기는 직접 눌러야만 켜진다 (Enter·스페이스로 실수로 켜지지 않게)
  const offBtn = h('button', { class: 'btn', onclick: () => close(false) }, '끄고 계속');
  const box = h('div', { class: 'modal-back', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'asr-t' },
    h('div', { class: 'card modal asr-modal' },
      h('p', { class: 'modal-msg', id: 'asr-t' }, '말한 것을 글자로 확인해 볼까요?\n켜면 녹음하는 동안 내 목소리가 글자로 바꾸기 위해 브라우저 회사(Google·Apple 등) 서버로 보내져요. 앱은 녹음 파일을 저장하지 않아요.\n끄면 소리는 어디로도 보내지 않고, 원음과 내 목소리를 비교만 해요.'),
      h('label', { class: 'asr-hide', for: 'asr-hide' }, hide, '다시 보지 않기'),
      h('div', { class: 'stage-btns' },
        offBtn,
        okBtn)));
  document.body.appendChild(box);
  window.addEventListener('popstate', onPop);
  offBtn.focus({ preventScroll: true });
}

function cleanupSpeak() {
  const s = speakState;
  if (!s) return;
  speakState = null;
  clearTimeout(s.timer);
  clearInterval(s.tick);
  try { if (s.rec && s.rec.state !== 'inactive') { s.rec.onstop = null; s.rec.stop(); } } catch (_) { /* 이미 멈춤 */ }
  try { if (s.sr) { s.sr.onresult = s.sr.onerror = s.sr.onend = null; s.sr.abort(); } } catch (_) { /* 이미 멈춤 */ }
  if (s.stream) s.stream.getTracks().forEach((t) => t.stop());
  if (s.url) URL.revokeObjectURL(s.url);
  if (currentAudio && currentAudio.dataset && currentAudio.dataset.mine) stopAudio();
}
window.addEventListener('pagehide', cleanupSpeak);
// 앱이 뒤로 숨으면 녹음 중이던 것은 멈춘다 (마이크를 계속 쥐고 있지 않게)
document.addEventListener('visibilitychange', () => {
  if (document.hidden && speakState && speakState.rec && speakState.rec.state === 'recording') speakState.rec.stop();
});

const canRecord = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);

function speakRecord(step) {
  progress.speaks = progress.speaks || {};
  const r = progress.speaks[step.id] || { tries: 0, similar: 0, retry: 0, skip: 0 };
  progress.speaks[step.id] = r;
  return r;
}

// 녹음 → 번갈아 듣기 → 스스로 확인 화면 조각. 수업의 따라 말하기(renderSpeak)와 말하기 노트가 같이 쓴다.
// opts: { audio, say, onAttempt(n, ms), onCheck(result, tries, mic, err), onUnavailable(), again(=비슷해요 뒤 '한 번 더 녹음' 버튼) }
function speakPanel(opts) {
  cleanupSpeak();
  speakState = { url: null, fresh: true };
  const my = speakState;
  let mic = canRecord() ? 'ok' : 'unsupported';
  let micErr = '';
  let tries = 0;

  const len = [...opts.say].length;
  const say = h('div', { class: `big-kana jp${len > 9 ? ' longer' : len > 4 ? ' long' : ''}` }, opts.say);
  const status = h('p', { class: 'small muted center' });
  const controls = h('div', { class: 'speak-controls' });
  // 말하기 검증: 글자 확인 결과 줄 + 늘 보이는 저장·전송 안내 (켜기·끄기 링크 포함)
  const heardEl = h('p', { class: 'speak-heard', role: 'status' });
  const noticeEl = h('p', { class: 'speak-privacy small muted' });
  const drawNotice = () => {
    if (!opts.asr) return;
    setKids(noticeEl, asrOn() ? SPEAK_NOTICE_ASR : SPEAK_NOTICE_LOCAL,
      asrSupported() ? h('button', { class: 'link-btn small', onclick: () => {
        if (asrOn()) { setAsrPref({ on: false }); logEvent('asr_choice', { on: false, from: 'link' }); drawNotice(); }
        else asrPopup(drawNotice);
      } }, asrOn() ? '글자 확인 끄기' : '글자 확인 켜기') : null);
  };
  drawNotice();
  noticeEl.addEventListener('redraw', drawNotice); // 안내 창에서 고른 뒤 다시 그린다
  const box = h('div', { class: 'speak' }, say, opts.asr ? heardEl : null, controls, status, opts.asr ? noticeEl : null);
  // 인식 결과 보여 주기. list: 인식 후보들(최대 5개), err: 오류 이름
  const showHeard = (list, err) => {
    if (!opts.asr) return;
    if (err || !list || !list.length) {
      heardEl.className = 'speak-heard';
      // v127: 인터넷이 끊겨 실패하면 그 이유를 말해 준다 (발음 탓으로 오해하지 않게)
      heardEl.textContent = err === 'not-allowed' || err === 'service-not-allowed' ? '글자 확인을 쓸 수 없는 환경이에요. 두 소리를 들어 보고 골라 보세요.'
        : err === 'network' || !navigator.onLine ? '인터넷이 없어서 글자 확인을 못 했어요. 두 소리를 들어 보고 골라 보세요.'
          : '글자로 바꾸지 못했어요. 두 소리를 들어 보고 골라 보세요.';
      if (opts.onHeard) opts.onHeard('none', '', err);
      return;
    }
    const target = kanaNorm(opts.say);
    const hit = list.find((t) => kanaNorm(t) === target);
    const shown = hit || list[0];
    if (SPX) {
      // v107 샘플(?sp): 목표 글자와 들린 글자를 나란히. 다른 글자만 밑줄 (점수·숫자는 없음)
      const tg = [...opts.say], hd = [...shown];
      const kanji = !hit && /[\u4e00-\u9fff]/.test(shown);
      const marked = hd.map((c, i) => (!hit && !kanji && kanaNorm(c) !== kanaNorm(tg[i] || '') ? h('u', {}, c) : c));
      heardEl.className = `speak-heard pair ${hit ? 'ok' : 'diff'}`;
      setKids(heardEl,
        h('span', { class: 'hp-row' }, h('small', {}, '목표'), h('b', { class: 'jp', lang: 'ja' }, opts.say)),
        h('span', { class: 'hp-row' }, h('small', {}, '들린 글자'), h('b', { class: 'jp', lang: 'ja' }, ...marked)),
        h('span', { class: 'hp-msg' }, hit ? '같게 들렸어요' : kanji ? '한자로 적혔어요. 두 소리를 들어 보고 골라요' : '밑줄 친 곳이 다르게 들렸어요. 다시 말해 봐요'));
      if (opts.onHeard) opts.onHeard(hit ? 'match' : 'diff', shown);
      return;
    }
    if (hit) {
      heardEl.className = 'speak-heard ok';
      setKids(heardEl, h('b', { class: 'jp', lang: 'ja' }, `「${shown}」`), ' 그대로 들렸어요');
    } else {
      heardEl.className = 'speak-heard diff';
      const kanji = /[\u4e00-\u9fff]/.test(shown);
      setKids(heardEl, h('b', { class: 'jp', lang: 'ja' }, `「${shown}」`), kanji ? '로 들렸어요. 한자로 적혔을 수도 있어요 — 두 소리를 들어 보고 골라 보세요' : '로 들렸어요. 원음을 한 번 더 듣고 다시 말해 볼까요?');
    }
    if (opts.onHeard) opts.onHeard(hit ? 'match' : 'diff', shown);
  };
  const listenBtn = () => h('button', { class: 'btn secondary', onclick: () => play(opts.audio) }, '원음 듣기');

  // 왜 안 되는지 한 줄 (확인·문의용). 권한 거부·마이크 없음 등은 고친 뒤 '다시 시도'할 수 있게
  const failMsg = () => {
    status.textContent = '';
    const why = {
      unsupported: '이 브라우저는 녹음 기능을 지원하지 않아요. (카카오톡 등 앱 안 브라우저라면 Chrome이나 Safari로 열어 보세요)',
      denied: '마이크 사용이 허용되지 않았어요. 주소창 왼쪽 아이콘 → 마이크 → 허용으로 바꾼 뒤 다시 시도해 주세요.',
      none: '연결된 마이크를 찾지 못했어요.',
      error: '마이크를 켜지 못했어요. 다른 프로그램이 마이크를 쓰는 중일 수 있어요.', // 오류 이름(micErr)은 화면에 보이지 않고 기록에만 남긴다
    }[mic] || '';
    setKids(controls, 
      h('p', { class: 'feedback bad' }, SPEAK_FAIL),
      why ? h('p', { class: 'small muted' }, why) : null,
      h('div', { class: 'speak-row' },
        listenBtn(),
        mic !== 'unsupported' ? h('button', { class: 'btn secondary', onclick: () => { mic = 'ok'; tryRecord(); } }, '다시 시도') : null));
    if (opts.onUnavailable) opts.onUnavailable(mic);
  };

  const playMine = () => {
    if (!my.url) return;
    stopAudio();
    const a = new Audio(my.url);
    a.dataset.mine = '1';
    currentAudio = a;
    a.play().catch(() => toast('내 목소리를 재생하지 못했어요'));
  };
  const compareRow = () => h('div', { class: 'speak-row' },
    h('button', { class: 'btn secondary', onclick: playMine }, '▶ 내 목소리 듣기'),
    listenBtn());

  // 녹음이 끝난 뒤: 번갈아 듣기 + 스스로 확인
  const showCompare = () => {
    status.textContent = '두 소리를 번갈아 들어 보고 골라 보세요.';
    setKids(controls, 
      compareRow(),
      h('div', { class: 'speak-row' },
        h('button', { class: 'btn', onclick: () => {
          stopAudio();
          opts.onCheck('similar', tries, mic, micErr);
          status.textContent = '잘했어요!';
          setKids(controls, compareRow(),
            opts.again ? h('button', { class: 'btn secondary', onclick: () => showStart('한 번 더 녹음해 볼까요?') }, '한 번 더 녹음') : null);
        } }, '비슷해요'),
        h('button', { class: 'btn secondary', onclick: () => {
          stopAudio();
          opts.onCheck('retry', tries, mic, micErr);
          showStart('원음을 한 번 더 듣고 다시 녹음해 보세요.');
        } }, '다시 해볼래요')));
  };

  const startRec = async () => {
    stopAudio();
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      mic = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError') ? 'denied'
        : e && (e.name === 'NotFoundError' || e.name === 'OverconstrainedError') ? 'none' : 'error';
      micErr = (e && e.name) || String(e);
      return failMsg();
    }
    if (speakState !== my) { stream.getTracks().forEach((t) => t.stop()); return; } // 그사이 화면을 떠남
    my.stream = stream;
    const type = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find((t) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t));
    let rec;
    try { rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined); } catch (_) {
      stream.getTracks().forEach((t) => t.stop());
      mic = 'unsupported';
      return failMsg();
    }
    my.rec = rec;
    const chunks = [];
    rec.ondataavailable = (ev) => { if (ev.data && ev.data.size) chunks.push(ev.data); };
    const startedAt = Date.now();
    rec.onstop = () => {
      clearTimeout(my.timer);
      clearInterval(my.tick);
      stream.getTracks().forEach((t) => t.stop()); // 녹음이 끝나면 바로 마이크를 끈다
      my.stream = null;
      if (speakState !== my) return;
      if (my.url) URL.revokeObjectURL(my.url);
      my.url = chunks.length ? URL.createObjectURL(new Blob(chunks, { type: rec.mimeType || type || 'audio/webm' })) : null;
      if (my.sr && !my.srDone) { try { my.sr.stop(); } catch (_) { /* 이미 멈춤 */ } } // 인식은 끝나면 onend에서 결과를 보여 준다
      if (!my.url) { heardEl.textContent = ''; heardEl.className = 'speak-heard'; return showStart('녹음된 소리가 없어요. 다시 해 볼까요?'); }
      if (my.sr && my.srDone) showHeard(my.heard, my.heard ? null : my.heardErr || 'no-speech');
      tries += 1;
      opts.onAttempt(tries, Date.now() - startedAt);
      showCompare();
      playMine();
    };
    // 녹음 길이: 원음 목소리 길이 + 2초 (길이를 못 재면 4초)
    const span = await voiceSpan(audioFileFor(opts.audio) || '');
    const limit = Math.min(SPEAK_MAX_MS, Math.max(SPEAK_MIN_MS, span ? (span.end * 1000) / audioRate() + SPEAK_EXTRA_MS : 4000)); // v106: 느리게 들었으면 녹음 시간도 그만큼 길게
    if (speakState !== my) return;
    rec.start();
    // 글자 확인(동의한 경우만): 녹음과 함께 듣고, 녹음이 끝나면 멈춘다. 안 되면 조용히 녹음 비교만
    heardEl.textContent = ''; heardEl.className = 'speak-heard';
    my.heard = undefined;
    if (opts.asr && asrOn()) {
      try {
        const sr = new SpeechRec();
        sr.lang = 'ja-JP'; sr.interimResults = false; sr.maxAlternatives = 5; sr.continuous = false;
        sr.onresult = (ev) => { const r = ev.results[0]; my.heard = r ? [...r].map((a) => a.transcript) : []; };
        sr.onerror = (ev) => { my.heardErr = ev.error; };
        sr.onend = () => { my.srDone = true; if (speakState === my && my.url) showHeard(my.heard, my.heard ? null : my.heardErr || 'no-speech'); };
        my.sr = sr; my.srDone = false; my.heardErr = null;
        sr.start();
        heardEl.textContent = '글자 확인 중…';
      } catch (_) { my.sr = null; }
    }
    my.timer = setTimeout(() => { if (rec.state === 'recording') rec.stop(); }, limit);
    const left = () => Math.max(0, Math.ceil((limit - (Date.now() - startedAt)) / 1000));
    const stopBtn = h('button', { class: 'btn', onclick: () => { if (rec.state === 'recording') rec.stop(); } }, `⏹ 녹음 멈추기 (${left()}초)`);
    my.tick = setInterval(() => { stopBtn.textContent = `⏹ 녹음 멈추기 (${left()}초)`; }, 250);
    status.textContent = '녹음 중… 따라 말해 보세요';
    setKids(controls, stopBtn);
  };

  // 처음 마이크를 쓰기 전에 한 번만 안내한다 (progress.micNoticeAt)
  const tryRecord = () => {
    if (!canRecord()) { mic = 'unsupported'; return failMsg(); }
    if (progress.micNoticeAt || ADMIN || opts.asr) return startRec(); // 샘플은 안내가 화면에 늘 보인다
    setKids(controls, 
      h('div', { class: 'card speak-notice' },
        h('p', {}, SPEAK_NOTICE),
        h('button', { class: 'btn', onclick: () => { progress.micNoticeAt = new Date().toISOString(); saveProgress(); startRec(); } }, '알겠어요, 녹음할게요')));
  };

  const showStart = (msg) => {
    status.textContent = msg || '원음을 듣고, 녹음 버튼을 눌러 따라 말해 보세요.';
    setKids(controls, h('div', { class: 'speak-row' },
      listenBtn(),
      h('button', { class: 'btn', onclick: tryRecord }, '녹음')));
  };

  if (!canRecord()) failMsg(); else showStart();
  return box;
}

// 수업 안의 따라 말하기 단계: 아래 버튼은 처음엔 '건너뛰기', 비슷해요(또는 녹음 불가) 뒤엔 '계속'
function renderSpeak(step, api) {
  let decided = false;
  const isLast = () => session.i === session.items.length - 1;
  api.action.textContent = '건너뛰기';
  api.action.classList.add('secondary');
  const goNext = api.action.onclick;
  const toContinue = () => {
    api.action.textContent = isLast() ? '결과 보기' : '계속';
    api.action.classList.remove('secondary');
  };
  const save = (result, extra) => {
    const rec = speakRecord(step);
    rec[result] += 1;
    if (result !== 'retry') { rec.last = result; rec.at = new Date().toISOString(); }
    saveProgress();
    logEvent('speak_selfcheck', Object.assign(sessionInfo(), { step: step.id, result }, extra));
  };
  let micState = { tries: 0, mic: 'ok' };
  let said = false; // '비슷해요'를 눌렀는지
  let heard = null; // 말하기 검증: 마지막 글자 확인 결과 'match' | 'diff' | 'none'
  let heardText = null; // v107 샘플(?sp): 마지막으로 들린 글자 (결과 화면에 나란히 보여 줌, 기기 안에만)
  // 말하기 노트와 같은 기록(progress.says)에 더한다: 녹음하면 tries, '비슷해요'면 count. 'あ、い、う'처럼 나열이면 글자마다
  const sayParts = String(step.say || '').split(/[、,\s]+/).filter(Boolean);
  const credit = (field) => { for (const w of sayParts) { const r = sayRecord(w); r[field] += 1; r.at = new Date().toISOString(); } };
  const asr = session.kind === 'day'; // 일차 수업의 따라 말하기 전체 (복습 풀기는 제외)
  api.action.onclick = () => {
    if (!decided) { decided = true; save('skip', micState); }
    // said: 녹음하고 '비슷해요' · recorded: 녹음만 하고 넘어감 · nomic: 마이크를 못 써서 넘어감 · skipped: 녹음 없이 건너뜀
    const status = said ? 'said' : micState.tries > 0 ? 'recorded' : micState.mic !== 'ok' ? 'nomic' : 'skipped';
    (session.speakLog = session.speakLog || []).push({ step: step.id, status, say: step.say, heard: micState.tries > 0 ? heard : null, heardText: micState.tries > 0 ? heardText : null });
    goNext();
  };
  // 글자 확인을 고르지 않은 사람에게는 말하기 문제가 나올 때 안내 창 (다시 보지 않기를 고르면 그만)
  // v100: 한 수업(세션) 안에서는 한 번만 묻는다 ('끄고 계속'을 눌렀으면 같은 수업의 다음 말하기에서 다시 묻지 않음)
  if (asr && asrSupported() && asrPref().on !== true && !asrPref().hide && !session.asrAsked) setTimeout(() => { if (session && !session.asrAsked && session.items[session.i] && session.items[session.i].step === step && document.querySelector('.speak')) { session.asrAsked = true; asrPopup(() => { const p = document.querySelector('.speak-privacy'); if (p) p.dispatchEvent(new Event('redraw')); }); } }, 400);
  return speakPanel({
    audio: step.audio,
    say: step.say,
    asr,
    onHeard: (r, text, err) => { heard = r; heardText = text || null; logEvent('speak_heard', Object.assign(sessionInfo(), { step: step.id, result: r, err: err || undefined })); },
    onAttempt: (n, ms) => {
      micState.tries = n;
      speakRecord(step).tries += 1;
      credit('tries');
      saveProgress();
      logEvent('speak_attempt', Object.assign(sessionInfo(), { step: step.id, attempt: n, ms })); // 몇 번째 녹음 = attempt (n은 기록 순번 칸)
    },
    onCheck: (result, tries, mic, err) => {
      micState = { tries, mic, err: err || undefined };
      if (result === 'retry') return save('retry', micState);
      if (decided) return;
      decided = true;
      said = true;
      credit('count');
      save('similar', micState);
      toContinue();
      api.action.focus({ preventScroll: true });
    },
    onUnavailable: (mic) => { micState.mic = mic; toContinue(); },
  });
}

// ───────── 말하기 노트: 그날 나온 글자·단어를 듣고 따라 말해 녹음해 본다 ─────────
// 쓰기 노트와 같은 모양: 카드 목록 → 한 단어 연습(원음·한글 발음·뜻 + 녹음·비교) → 한 번 더 / 다음 단어
// 기록: progress.says[글자·단어] = { count('비슷해요' 횟수), tries(녹음 횟수), at }. 녹음 자체는 저장하지 않는다.
// 이벤트: speak_attempt / speak_selfcheck 에 source: 'note', word 를 붙여 수업의 따라 말하기와 구분한다.
function sayItems(day) {
  const seen = new Set();
  return dayWords(day).filter(([w]) => w && audioIndex[w] && !seen.has(w) && seen.add(w));
}
const hasSayNote = (n) => sayItems(days[n - 1]).length > 0;
const sayCount = (w) => (progress.says && progress.says[w] ? progress.says[w].count : 0);
// 녹음 횟수 (수업의 따라 말하기에서 녹음한 것도 더해진다) — '비슷해요'는 안 눌렀어도 '녹음함'으로 보인다
const sayTries = (w) => (progress.says && progress.says[w] ? progress.says[w].tries || 0 : 0);
function sayRecord(w) {
  progress.says = progress.says || {};
  const r = progress.says[w] || { count: 0, tries: 0 };
  progress.says[w] = r;
  return r;
}

function renderSayNote(n, fromPop) {
  session = null;
  stopAudio();
  if (!fromPop) pushScreen({ screen: 'sayNote', n });
  const day = days[n - 1];
  const items = sayItems(day);
  const card = ([w, r], i) => h('button', {
    class: `word-letter note-card${[...w].length > 6 ? ' full' : [...w].length > 3 ? ' wider' : [...w].length > 1 ? ' wide' : ''}`,
    'aria-label': `${w} 말하기${sayCount(w) ? ` · ${sayCount(w)}번 말함` : sayTries(w) ? ' · 녹음함' : ''}`,
    onclick: () => openSayNote(n, i),
  },
  h('span', { class: 'jp' }, w),
  h('span', { class: 'small muted' }, r || ''),
  h('span', { class: 'small muted' }, sayCount(w) ? `${sayCount(w)}번 말함` : sayTries(w) ? '녹음함' : '아직 안 함'));
  const letters = items.filter((x) => x.length === 2);  // [글자, 읽기]
  const words = items.filter((x) => x.length !== 2);    // [단어, 읽기, 뜻]
  render(
    h('div', { class: 'topbar' },
      h('button', { class: 'close', 'aria-label': '뒤로', onclick: () => history.back() }, '‹'),
      h('b', { class: 'screen-title' }, `${n}일차 말하기 노트`)),
    h('p', { class: 'small muted' }, `${day.title} · 말해 보고 싶은 글자·단어를 누르세요. 원음을 듣고 녹음해서 비교해 봐요. 녹음은 저장되지 않아요.`),
    letters.length ? h('section', {}, h('h2', {}, '글자'), h('div', { class: 'word-letters' }, letters.map((x) => card(x, items.indexOf(x))))) : null,
    words.length ? h('section', {}, h('h2', {}, letters.length ? '단어' : '단어·표현'), h('div', { class: 'word-letters' }, words.map((x) => card(x, items.indexOf(x))))) : null,
    h('div', { class: 'footer' },
      h('button', { class: 'btn', onclick: () => openSayNote(n, 0) }, '처음부터 차례로 말하기')));
}

// 노트의 i번째 글자·단어 말하기. 노트 → 연습은 기록을 하나 쌓고(뒤로 = 노트), 다음으로 넘어갈 때는 바꿔 끼운다
function openSayNote(n, i, fromPop, replace) {
  const items = sayItems(days[n - 1]);
  const item = items[i];
  if (!item) return renderSayNote(n, true);
  if (!fromPop) {
    if (replace) replaceScreen({ screen: 'sayNoteItem', n, i });
    else pushScreen({ screen: 'sayNoteItem', n, i });
  }
  session = null;
  stopAudio();
  const [w, reading, meaning] = item;
  const info = { source: 'note', day: n, word: w };
  const next = i + 1 < items.length;
  const panel = speakPanel({
    audio: `tts:${w}`,
    say: w,
    again: true,
    onAttempt: (k, ms) => {
      const r = sayRecord(w);
      r.tries += 1;
      saveProgress();
      logEvent('speak_attempt', Object.assign({ attempt: k, ms }, info));
    },
    onCheck: (result, tries, mic, err) => {
      if (result === 'similar') {
        const r = sayRecord(w);
        r.count += 1;
        r.at = new Date().toISOString();
        saveProgress();
      }
      logEvent('speak_selfcheck', Object.assign({ result, tries, mic, err: err || undefined }, info));
    },
  });
  render(
    h('div', { class: 'topbar' },
      h('button', { class: 'close', 'aria-label': '노트로', onclick: () => history.back() }, '‹'),
      h('b', { class: 'screen-title' }, `${n}일차 말하기 노트 · ${i + 1}/${items.length}`)),
    h('div', { class: 'step' },
      h('p', { class: 'prompt' }, meaning ? `「${w}」 — ${meaning}` : `「${w}」를 듣고 따라 말해 보세요.`),
      reading ? h('p', { class: 'reading' }, reading) : null,
      panel),
    h('div', { class: 'footer' },
      h('button', { class: `btn${next ? '' : ' secondary'}`, onclick: () => (next ? openSayNote(n, i + 1, false, true) : history.back()) }, next ? '다음 ›' : '노트로')));
  setTimeout(() => { if (speakState && document.body.contains(panel)) play(`tts:${w}`, true); }, 250);
}


function renderChoice(step, api) {
  api.action.hidden = true;
  const buttons = step.items.map((item, idx) =>
    h('button', {
      class: `opt${hasKana(item) ? ' jp kana' : ''}`,
      onclick: () => {
        buttons.forEach((b) => { b.disabled = true; });
        buttons[step.answer].classList.add('ok');
        buttons[step.answer].append(sealMark(step.answer + 3)); // 정답 칸: 인주 동그라미 도장
        if (idx !== step.answer) { buttons[idx].classList.add('bad', 'shake'); buttons[idx].append(slashMark(), h('span', { class: 'again-tag', 'aria-hidden': 'true' }, '다시 보기')); }
        api.done(idx === step.answer, step.items[step.answer], null, null, step.items[idx]);
      },
    }, item));
  // 보기가 짧으면(4개 이하, 4글자 이하) 아래쪽 원고지 칸 격자로(2칸, 3개면 3칸), 길면 한 줄씩 쌓는다 (v90 B안: 칸 사이 8px)
  const grid = step.items.length <= 4 && step.items.every((t) => [...t].length <= 4);
  return h('div', { class: `options${grid ? ' grid' : ''}`, style: grid ? `grid-template-columns:repeat(${step.items.length === 3 ? 3 : 2},minmax(0,1fr))` : null }, buttons);
}

function renderListen(step, api) {
  const spk = speakerBtn(step.audio);
  // 개선 7번 샘플: 스피커 옆에 속도. 바꾸면 그 속도로 바로 다시 들려준다
  return h('div', { class: 'listen-q' }, SPD ? h('div', { class: 'listen-top' }, spk, speedToggle(() => play(step.audio))) : spk, renderChoice(step, api));
}

function renderOrder(step, api) {
  const picked = [];
  let locked = false;
  const slots = h('div', { class: 'tiles slots', 'aria-label': '내 답' });
  const poolBtns = step.items.map((item, idx) =>
    h('button', {
      class: `tile${hasKana(item) ? ' jp' : ''}`,
      onclick: () => { picked.push(idx); poolBtns[idx].disabled = true; draw(); },
    }, item));

  function draw() {
    setKids(slots, ...picked.map((idx, pos) =>
      h('button', {
        class: `tile${hasKana(step.items[idx]) ? ' jp' : ''}`,
        'aria-label': `${step.items[idx]} 빼기`,
        onclick: () => {
          if (locked) return;
          picked.splice(pos, 1);
          poolBtns[idx].disabled = false;
          draw();
        },
      }, step.items[idx])));
    api.action.disabled = picked.length !== step.items.length;
  }

  api.action.textContent = '확인';
  api.action.onclick = () => {
    locked = true;
    poolBtns.forEach((b) => { b.disabled = true; });
    slots.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    // 같은 글자가 두 번 나와도 맞게 보이도록 번호가 아닌 글자로 비교
    const mine = picked.map((i) => step.items[i]).join('\u0000');
    const right = step.answer.map((i) => step.items[i]);
    const ok = mine === right.join('\u0000');
    slots.classList.add(ok ? 'ok' : 'bad');
    if (!ok) slots.classList.add('shake');
    api.done(ok, right.join(' '));
  };
  draw();
  // v91: 타일은 같은 너비 칸 격자로. 가장 긴 타일 글자 수로 칸 수를 정한다 (4글자 이하 3칸, 7글자 이하 2칸, 그 이상 1칸). 남는 칸은 빈칸
  const longest = Math.max(...step.items.map((t) => [...t].length));
  const cols = longest <= 4 ? 3 : longest <= 7 ? 2 : 1;
  return h('div', { class: 'step' }, slots, h('div', { class: `tiles pool c${cols}` }, poolBtns));
}

function renderMatch(step, api) {
  api.action.hidden = true;
  const pairs = step.items;
  // 왼쪽(일본어)·오른쪽(뜻) 모두 무작위로. 같은 줄에 정답 짝이 나란히 놓이지 않게 섞는다
  const left = shuffled(pairs.map((_, i) => i));
  let order = shuffled(left);
  for (let t = 0; pairs.length > 1 && t < 30 && order.some((v, i) => v === left[i]); t++) order = shuffled(left);
  if (pairs.length > 1 && order.some((v, i) => v === left[i])) order = left.slice(1).concat(left[0]); // 한 칸씩 밀기

  let selected = null;
  let mistakes = 0;
  let matched = 0;
  const missed = []; // 잘못 짝지은 왼쪽(일본어) 단어 → 수업 끝 따라 쓰기에 쓴다

  function choose(side, idx, btn) {
    if (selected && selected.btn === btn) {
      btn.classList.remove('sel');
      selected = null;
      return;
    }
    if (!selected || selected.side === side) {
      if (selected) selected.btn.classList.remove('sel');
      selected = { side, idx, btn };
      btn.classList.add('sel');
      return;
    }
    const a = selected;
    selected = null;
    a.btn.classList.remove('sel');
    if (a.idx === idx) {
      // 맞힌 짝: 두 칸 모두 옅게 칠하고 작은 도장 (2026-12-23, 남은 짝과 구분)
      [a.btn, btn].forEach((b) => { b.classList.add('ok'); b.disabled = true; b.append(sealMark(b.textContent.length + 3, 26)); });
      if (hasKana(pairs[idx][0])) play(`tts:${pairs[idx][0]}`, true);
      matched++;
      if (matched === pairs.length) api.done(mistakes === 0, null, mistakes ? `${mistakes}번 틀렸어요. 다음엔 한 번에!` : null, missed);
    } else {
      mistakes++;
      const word = pairs[a.side === 'L' ? a.idx : idx][0];
      if (!missed.includes(word)) missed.push(word);
      [a.btn, btn].forEach((b) => {
        b.classList.add('bad', 'shake');
        setTimeout(() => b.classList.remove('bad', 'shake'), 600);
      });
    }
  }

  const mk = (side, idx, text) => {
    const b = h('button', { class: `opt${hasKana(text) ? ' jp kana' : ''}${[...text].length > 4 ? ' long' : ''}` }, text);
    b.onclick = () => choose(side, idx, b);
    return b;
  };
  return h('div', { class: 'match' },
    h('div', { class: 'col' }, left.map((i) => mk('L', i, pairs[i][0]))),
    h('div', { class: 'col' }, order.map((i) => mk('R', i, pairs[i][1]))));
}

// ───────── 직접 입력 채점 ─────────
// 로마자: 헵번식·훈령식 등 표기 차이를 한 가지 모양으로 맞춘 뒤 비교한다 (shi/si, chi/ti, tsu/tu, fu/hu, ji/zi, wo/o, ō/ou/oo …)
const MACRON = { ā: 'aa', ī: 'ii', ū: 'uu', ē: 'ee', ō: 'ou', â: 'aa', î: 'ii', û: 'uu', ê: 'ee', ô: 'ou' };
const ROMAJI_RULES = [
  [/shi/g, 'si'], [/sh([aueo])/g, 'sy$1'],
  [/chi/g, 'ti'], [/ch([aueo])/g, 'ty$1'],
  [/tsu/g, 'tu'], [/fu/g, 'hu'],
  [/jy([aueo])/g, 'zy$1'], [/ji/g, 'zi'], [/j([aueo])/g, 'zy$1'],
  [/dzu/g, 'zu'], [/du/g, 'zu'], [/di/g, 'zi'],
  [/wo/g, 'o'], [/m(?=[bpm])/g, 'n'],
  [/oo/g, 'ou'], [/oh(?=[^aiueo]|$)/g, 'ou'],
];
function romajiKey(s) {
  let t = s.normalize('NFKC').toLowerCase().replace(/[āīūēōâîûêô]/g, (c) => MACRON[c]).replace(/[\s'’\-.,!?]/g, '');
  for (const [re, to] of ROMAJI_RULES) t = t.replace(re, to);
  return t;
}
const isRomaji = (s) => /^[a-zāīūēōâîûêô\s'’\-.,!?]+$/i.test(s.trim());
const toHiragana = (s) => s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
const toKatakana = (s) => s.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
// 받아쓰기 정답이 가타카나인지 (22·24일차 카타카나 받아쓰기). 글자판·안내 문구·채점 안내가 이것에 따라 바뀐다
const isKataDictation = (step) => step.answer.some((a) => /[ァ-ヶ]/.test(a));
const scriptName = (step) => (isKataDictation(step) ? '가타카나' : '히라가나');

// 정답이면 { ok: true }, 아니면 { ok: false, note }
function gradeInput(step, raw) {
  const v = raw.normalize('NFKC').trim();
  if (!v) return { ok: false };
  if (step.mode === 'dictation') {
    const want = step.answer.map((a) => a.replace(/\s+/g, ''));
    const got = v.replace(/\s+/g, '');
    if (want.includes(got)) return { ok: true };
    if (/[ァ-ヶ]/.test(got) && want.includes(toHiragana(got))) return { ok: false, note: '가타카나로 입력했어요. 히라가나로 써 보세요.' };
    if (/[ぁ-ゖ]/.test(got) && want.includes(toKatakana(got))) return { ok: false, note: '히라가나로 입력했어요. 가타카나로 써 보세요.' };
    return { ok: false };
  }
  if (step.answer.some((a) => norm(a) === norm(v))) return { ok: true };
  if (Array.isArray(step.romaji) && isRomaji(v) && step.romaji.some((r) => romajiKey(r) === romajiKey(v))) return { ok: true };
  return { ok: false };
}

// 받아쓰기 가나 패드: 이 일차까지 배운 글자 (단어장 words의 글자 칸). pad를 적으면 그것
// 배운 글자가 PAD_MAX개를 넘으면 휴대폰 화면을 넘치므로 그 일차에 배운 글자만 (+ 정답 글자)
const PAD_MAX = 20;
function padLetters(step) {
  if (Array.isArray(step.pad) && step.pad.length) return step.pad;
  const n = stepIndex.has(step.id) ? stepIndex.get(step.id).n : days.length;
  const lettersOf = (i) => ((days[i - 1] && days[i - 1].words) || [])
    .filter((w) => w.length === 2 && (isKataDictation(step) ? /^[ァ-ヶ]$/ : /^[ぁ-ん]$/).test(w[0])).map((w) => w[0]); // 카타카나 받아쓰기는 배운 카타카나 글자로
  let out = [];
  for (let i = 1; i <= n; i++) for (const ch of lettersOf(i)) if (!out.includes(ch)) out.push(ch);
  if (out.length > PAD_MAX) out = [...new Set(lettersOf(n))];
  for (const a of step.answer) for (const ch of a) if (/[ぁ-んァ-ヶー]/.test(ch) && !out.includes(ch)) out.push(ch); // 정답 글자(장음 ー 포함)는 반드시
  return out;
}

// 입력칸이 휴대폰 키보드에 가려지지 않게: 키보드가 올라오면(화면 높이 변화) 입력칸을 가운데로
function keepVisible(input) {
  const show = () => { if (document.activeElement === input) input.scrollIntoView({ block: 'center', behavior: 'smooth' }); };
  input.addEventListener('focus', () => setTimeout(show, 300));
  if (window.visualViewport) {
    const vv = window.visualViewport;
    vv.addEventListener('resize', show);
    input.addEventListener('blur', () => vv.removeEventListener('resize', show), { once: true });
  }
}

function renderFill(step, api) {
  if (step.mode === 'dictation') return renderDictation(step, api);
  if (step.mode === 'read' || Array.isArray(step.romaji)) return renderReadInput(step, api);
  const input = h('input', {
    class: 'fill', type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
    enterkeyhint: 'done', placeholder: '여기에 입력', 'aria-label': '답 입력',
  });
  input.addEventListener('input', () => { api.action.disabled = input.value.trim() === ''; });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && !api.action.disabled) {
      e.preventDefault();
      api.action.click();
    }
  });
  api.action.textContent = '확인';
  api.action.disabled = true;
  api.action.onclick = () => {
    input.disabled = true;
    const ok = step.answer.some((a) => norm(a) === norm(input.value));
    input.classList.add(ok ? 'ok' : 'bad');
    if (!ok) input.classList.add('shake');
    api.done(ok, step.answer[0], null, null, input.value);
  };
  setTimeout(() => input.focus(), 50);
  return input;
}

// 정답 보여 주기: 한글 대표 표기 (+ 로마자)
const inputAnswerText = (step) => (step.mode === 'dictation' ? step.answer[0]
  : [step.answer[0], Array.isArray(step.romaji) && step.romaji[0]].filter(Boolean).join(' / '));

// 글자 보고 읽기 입력: 한글 또는 로마자
function renderReadInput(step, api) {
  const input = h('input', {
    class: 'fill', type: 'text', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false',
    enterkeyhint: 'done', placeholder: '한글 또는 로마자 (예: 아 / a)', 'aria-label': '읽는 법 입력',
  });
  keepVisible(input);
  input.addEventListener('input', () => { api.action.disabled = input.value.trim() === ''; });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && !api.action.disabled) { e.preventDefault(); api.action.click(); }
  });
  api.action.textContent = '확인';
  api.action.disabled = true;
  api.action.onclick = () => {
    input.disabled = true;
    const g = gradeInput(step, input.value);
    input.classList.add(g.ok ? 'ok' : 'bad');
    if (!g.ok) input.classList.add('shake');
    api.done(g.ok, inputAnswerText(step), g.note, null, input.value);
  };
  return h('div', { class: 'input-q' },
    step.mode === 'read' && step.write ? h('div', { class: 'big-kana jp', lang: 'ja' }, step.write) : null,
    input);
}

// 듣고 받아쓰기: 가나 패드(기본) 또는 휴대폰 키보드
function renderDictation(step, api) {
  let value = '';
  let useKeyboard = false;
  const shown = h('div', { class: 'kana-answer jp', lang: 'ja', 'aria-live': 'polite' });
  const kbd = h('input', {
    class: 'fill jp', type: 'text', lang: 'ja', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false',
    enterkeyhint: 'done', placeholder: `${scriptName(step)}로 입력`, 'aria-label': `${scriptName(step)} 입력`, hidden: true,
  });
  keepVisible(kbd);
  const setValue = (v) => {
    value = v;
    shown.textContent = value || '　';
    shown.classList.toggle('empty', !value);
    api.action.disabled = value.trim() === '';
  };
  const letters = padLetters(step);
  const pad = h('div', { class: 'kana-pad', role: 'group', 'aria-label': `${scriptName(step)} 글자판` },
    letters.map((ch) => h('button', { class: 'tile jp', lang: 'ja', onclick: () => setValue(value + ch) }, ch)),
    h('button', { class: 'tile erase', 'aria-label': '한 글자 지우기', onclick: () => setValue([...value].slice(0, -1).join('')) }, '⌫'));
  kbd.addEventListener('input', () => setValue(kbd.value));
  kbd.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && !api.action.disabled) { e.preventDefault(); api.action.click(); }
  });
  const toggle = h('button', { class: 'link-btn small', onclick: () => {
    useKeyboard = !useKeyboard;
    pad.hidden = useKeyboard; shown.hidden = useKeyboard; kbd.hidden = !useKeyboard;
    toggle.textContent = useKeyboard ? '글자판으로 입력' : '일본어 키보드로 입력';
    if (useKeyboard) { kbd.value = value; kbd.focus(); } else setValue(kbd.value);
  } }, '일본어 키보드로 입력');
  api.action.textContent = '확인';
  setValue('');
  api.action.onclick = () => {
    const g = gradeInput(step, value);
    [pad, kbd, toggle].forEach((el) => { el.querySelectorAll ? el.querySelectorAll('button').forEach((b) => { b.disabled = true; }) : null; });
    kbd.disabled = true; toggle.disabled = true;
    (useKeyboard ? kbd : shown).classList.add(g.ok ? 'ok' : 'bad');
    api.done(g.ok, inputAnswerText(step), g.note, null, value);
  };
  return h('div', { class: 'input-q' },
    // v106: 쓰기형 듣기에도 속도 (바꾸면 그 속도로 바로 다시)
    h('div', { class: 'options listen-top' }, speakerBtn(step.audio), speedToggle(() => play(step.audio))),
    shown, kbd, pad, toggle);
}

// ───────── 따라 쓰기: 수업 끝에 그날 틀린 단어를 손으로 써 본다 ─────────
// 획순 데이터: KanjiVG (CC BY-SA 3.0) → strokes/strokes.json  { chars: { 'あ': ['M..', ...] } }  109×109 칸
const WRITE_MAX = 3;              // 한 수업에 쓰는 단어 수 (5분 수업을 넘기지 않도록)
const CELL = 109;
// 획은 먹, 획 번호는 인주 동그라미 (3색 규칙, v79). 획 구분은 번호와 그려지는 순서로 한다
const STROKE_COLORS = ['#1b1713'];
const STROKE_MARK = '#f8f4ec'; // 획 번호 동그라미: 종이색 바탕 + 먹 테두리·먹 숫자 (빨강은 도장·오늘·시작 버튼에만, 2026-12-23)
const SVG_NS = 'http://www.w3.org/2000/svg';
let strokeData = {};

async function loadStrokes() {
  try {
    const res = await fetch('strokes/strokes.json', { cache: 'no-cache' });
    if (res.ok) strokeData = (await res.json()).chars || {};
  } catch (_) { /* 획순 데이터가 없으면 따라 쓰기를 건너뛴다 */ }
}

// 일차 완료 기록 (한 수업에 한 번). 따라 쓰기 도중 '뒤로'를 눌러도 완료는 남도록 문제를 다 푼 순간 기록한다.
// 돌려주는 값: 이번 기록 전의 완료 기록 (처음이면 undefined)
function recordDayCompletion() {
  if (session.recorded) return session.prevRecord;
  const { day, results } = session;
  const correct = results.filter((r) => r.correct).length;
  const total = results.length;
  const now = new Date().toISOString();
  const prev = progress.completed[day.n];
  progress.completed[day.n] = {
    firstAt: prev ? prev.firstAt : now,
    at: now,
    correct,
    total,
    best: Math.max(correct, prev ? prev.best : 0),
    plays: (prev ? prev.plays : 0) + 1,
  };
  // 스스로 확인(해낼 수 있어요 / 더 연습)은 이번에 다시 고르기 전까지 지난 선택을 유지한다
  if (prev && prev.self) Object.assign(progress.completed[day.n], { self: prev.self, selfAt: prev.selfAt });
  // v107 샘플(?sp): 이번 수업의 따라 말하기 수행 기록을 새 칸(speak)에 남긴다 — 직접 말함 / 건너뜀 / 마이크 못 씀. 완료 조건은 그대로
  if (SPX && session.speakLog && session.speakLog.length) {
    const sl = session.speakLog, c = (f) => sl.filter(f).length;
    progress.completed[day.n].speak = { total: sl.length, did: c((x) => x.status === 'said' || x.status === 'recorded'), skipped: c((x) => x.status === 'skipped'), nomic: c((x) => x.status === 'nomic') };
  }
  progress.lastResult = { n: day.n, correct, total, at: now };
  saveProgress();
  session.recorded = true;
  session.prevRecord = prev;
  logEvent('lesson_complete', Object.assign(sessionInfo(), { correct, total, secs: Math.round((Date.now() - session.startedAt) / 1000), first: !prev }));
  if (!prev && days.every((d) => isDone(d.n))) logEvent('course_complete', { courseId: course.id });
  return prev;
}

// 일차 수업이 끝나면: 틀린 문제 중 쓸 단어가 있으면 따라 쓰기 → 결과, 없으면 바로 결과
function finishSession() {
  session.finished = true;
  if (session.kind === 'practice' && !session.logged) {
    session.logged = true;
    const rs = session.results;
    logEvent('review_complete', Object.assign(sessionInfo(), { correct: rs.filter((r) => r.correct).length, total: rs.length, secs: Math.round((Date.now() - session.startedAt) / 1000) }));
  }
  if (session.kind === 'gate') return renderGateResult();
  if (session.kind === 'day' && !nothingDone()) recordDayCompletion();
  if (session.kind === 'day' && !session.writing) {
    const words = [];
    // 짝 맞추기는 실제로 잘못 짝지은 단어를, 나머지는 문제의 write 단어를 쓴다
    const writable = (w) => w && /^[ぁ-んァ-ヶー]{1,6}$/.test(w) && [...w].every((ch) => strokeData[ch]);
    for (const r of session.results) {
      if (r.correct) continue;
      const cands = r.missed && r.missed.length ? r.missed : [r.step.write];
      for (const w of cands) if (writable(w) && !words.includes(w) && words.length < WRITE_MAX) words.push(w);
      if (words.length >= WRITE_MAX) break;
    }
    // v93 (샘플 1 승인): 쓸 틀린 단어가 없으면 오늘 글자 중 가장 적게 써 본 것 1개 (같으면 앞 글자)
    // (수업 안 쓰기 단계가 있는 수업은 이미 오늘 글자를 썼으므로 넣지 않는다)
    let today = false;
    if (!words.length && !session.writeStep && session.day.type === 'lesson' && hasNote(session.day.n)) {
      words.push(todayLetter(session.day));
      today = true;
    }
    if (words.length) {
      session.writing = { words, i: 0, done: 0, today };
      return renderWriting();
    }
  }
  renderResult();
}

// 한 글자면 '글자', 여러 글자면 '단어'
const unitOf = (w) => ([...w].length > 1 ? '단어' : '글자');
// 결과 화면 노트 버튼에 보일 글자 5개: 써 본 글자를 먼저 넣고 나머지를 채운 뒤, 원래 순서대로
// 노트 버튼 이름: 보이는 것이 모두 한 글자면 '글자', 모두 단어면 '단어', 섞이면 '글자·단어'
const noteUnit = (shown) => (shown.every((w) => [...w].length === 1) ? '글자' : shown.every((w) => [...w].length > 1) ? '단어' : '글자·단어');
function noteShown(day) {
  const items = noteItems(day);
  const order = [...items.filter((w) => writeCount(w)), ...items.filter((w) => !writeCount(w))];
  let pick = order.slice(0, 5);
  if (pick.some((w) => [...w].length > 1)) pick = order.slice(0, 3); // 단어가 섞이면 3개까지 (버튼이 넘치지 않게)
  return items.filter((w) => pick.includes(w));
}
// 오늘 글자 1개: 그날 글자(한 글자) 중 가장 적게 써 본 것, 같으면 앞 글자. 한 글자가 없는 날은 짧은 단어 중에서
function todayLetter(day) {
  const items = noteItems(day);
  const singles = items.filter((w) => [...w].length === 1);
  const pool = singles.length ? singles : items;
  return pool.reduce((a, w) => (writeCount(w) < writeCount(a) ? w : a), pool[0]);
}

// ───────── 수업 안 쓰기 단계 (v95, 2026-12-23 샘플 승인 → 30일 수업일 전체, 복습일 제외) ─────────
// 수업 마지막 문제 뒤·맛보기 앞에 오늘 글자 1개 쓰기 (획순 보기 → 따라 쓰기 → 혼자 쓰기, 쓰기 노트와 같은 화면)
// 점수·복습 목록에는 넣지 않는다. 진행 숫자에는 한 단계로 센다. 건너뛰면 '건너뜀'으로만 센다
const stepTotal = () => session.items.length + (session.writeStep ? 1 : 0);
function afterSteps() {
  const ws = session.writeStep;
  if (ws && !ws.shown) { ws.shown = true; session.writing = ws; return renderWriting(); }
  finishSession();
}

function svgEl(tag, attrs) {
  const e = document.createElementNS(SVG_NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  return e;
}

// 글자 배치: 3자까지 한 줄, 4~6자는 두 줄 (휴대폰에서 한 칸이 손가락으로 쓰기에 너무 작아지지 않게)
function writeLayout(word) {
  const n = [...word].length;
  const perRow = n <= 3 ? n : Math.ceil(n / 2);
  const rows = Math.ceil(n / perRow);
  return { n, perRow, rows, maxWidth: Math.min(420, perRow * (rows > 1 ? 150 : 220)) };
}

// 단어를 획마다 색·번호를 붙여 그린다. 돌려주는 값: 그린 path들 (쓰는 순서)
function drawStrokes(svg, word, { width, faint, grid }) {
  const { perRow, rows } = writeLayout(word);
  svg.setAttribute('viewBox', `0 0 ${perRow * CELL} ${rows * CELL}`);
  setKids(svg);
  const paths = [];
  [...word].forEach((ch, ci) => {
    const g = svgEl('g', { transform: `translate(${(ci % perRow) * CELL},${Math.floor(ci / perRow) * CELL})` });
    if (grid) {
      const dash = { stroke: 'var(--line)', 'stroke-width': 1, 'stroke-dasharray': '3 4' };
      g.append(svgEl('line', Object.assign({ x1: CELL / 2, y1: 4, x2: CELL / 2, y2: CELL - 4 }, dash)));
      g.append(svgEl('line', Object.assign({ x1: 4, y1: CELL / 2, x2: CELL - 4, y2: CELL / 2 }, dash)));
      g.append(svgEl('rect', { x: 0, y: 0, width: CELL, height: CELL, fill: 'none', stroke: 'var(--line)', 'stroke-width': 1.5 }));
    }
    const strokes = strokeData[ch] || [];
    const marks = [];
    strokes.forEach((d, si) => {
      const color = STROKE_COLORS[si % STROKE_COLORS.length];
      const p = svgEl('path', { d, fill: 'none', stroke: color, 'stroke-width': width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity: faint ? 0.28 : 1 });
      g.append(p);
      paths.push(p);
      // 획이 시작하는 곳에 번호
      const m = d.match(/^M\s*(-?[\d.]+)[ ,]*(-?[\d.]+)/);
      if (m) {
        marks.push(svgEl('circle', { cx: +m[1], cy: +m[2], r: 6.5, fill: STROKE_MARK, stroke: '#1b1713', 'stroke-width': 1.4, opacity: faint ? 0.6 : 1 }));
        const t = svgEl('text', { x: +m[1], y: +m[2] + 3.5, 'text-anchor': 'middle', 'font-size': 9.5, 'font-weight': 700, fill: '#1b1713', 'font-family': 'system-ui, sans-serif' });
        t.textContent = si + 1;
        marks.push(t);
      }
    });
    g.append(...marks); // 번호가 획 위에 오도록 마지막에
    svg.append(g);
  });
  return paths;
}

// 단어의 읽기·뜻 (코스 단어장·맛보기에서 찾음). 없으면 null
function wordInfo(word) {
  for (const d of days) {
    for (const w of [...(d.words || []), ...((d.taster && d.taster.words) || [])]) {
      if (w[0] === word) return { reading: w[1], meaning: w[2] || null };
    }
  }
  return null;
}

// ───────── 샘플 모음 (v108, 테스트 사이트·로컬에서 샘플 주소로 열었을 때만) ─────────
// v109: 다섯 기능은 기본 화면에 적용됐다. 샘플 주소는 그 화면으로 가는 바로 가기 + 온보딩 미리 보기(?ob)만 남는다
// 홈 맨 위 한 줄: [샘플 모음] [끄기]. 샘플 주소로 열지 않았으면 아무것도 그리지 않는다
function sampleBar() {
  if (!samplesOn.length) return null;
  return h('div', { class: 'sample-bar', role: 'note' },
    h('span', {}, h('b', {}, '샘플 바로 가기 켜짐'), OB_PREVIEW ? ' · 온보딩 미리 보기' : ''),
    h('button', { class: 'link-btn small', onclick: () => renderSamples() }, '샘플 모음 ›'),
    h('button', { class: 'link-btn small', onclick: () => { sessionStorage.removeItem(SAMPLE_SS); location.href = location.pathname; } }, '끄기'));
}
// 말하기 샘플: 끝낸(없으면 1) 일차 수업을 따라 말하기 단계부터 시작한다. 수업을 끝까지 하면 결과 화면에 말하기 기록이 보인다
function openSpeakSample() {
  const lesson = days.filter((d) => d.type === 'lesson' && d.steps.some((s) => s.type === 'speak'));
  const day = lesson.find((d) => isDone(d.n)) || lesson[0];
  startDay(day.n);
  const at = session.items.findIndex((it) => !it.warmup && it.step.type === 'speak');
  if (at > 0) { session.i = at; renderStep(); }
}
function openSample(k) {
  if (k === 'wr') return openNoteWrite(1, 0);
  if (k === 'kr') { renderKana(); const s = document.querySelector('.kr-sec'); if (s) s.scrollIntoView({ block: 'start' }); return; }
  if (k === 'wbx') return renderWordbook();
  if (k === 'sp') return openSpeakSample();
  if (k === 'ob') return renderHome();
  if (k === 'st') return renderStats();
  if (k === 'wk') return renderStats(false, 'weak');
  if (k === 'my') return renderMyData();
  if (k === 'fba') { renderHome(); const b = document.querySelector('.fb-home'); if (b) b.scrollIntoView({ block: 'center' }); return; }
  return renderSamples();
}
function renderSamples(fromPop) {
  session = null;
  stopAudio();
  if (!fromPop) pushScreen({ screen: 'samples' });
  const item = (k, how) => h('li', { class: 'sm-item' },
    h('button', { class: 'h2-box sm-go', onclick: () => openSample(k) }, SAMPLE_NAMES[k], h('small', {}, '열기 ›')),
    h('p', { class: 'small' }, how));
  render(
    h('div', { class: 'topbar' },
      h('button', { class: 'close', 'aria-label': '뒤로', onclick: () => history.back() }, '‹'),
      h('b', { class: 'screen-title' }, '샘플 모음 (테스트 사이트)')),
    h('p', { class: 'small' }, '다섯 기능은 이제 기본 화면에 들어가 있어요. 여기는 그 화면으로 바로 가는 곳이에요. 온보딩 약속은 처음 온 사람에게만 보이는데, 이 탭에서는 미리 보기로 보여요. 홈 맨 위 [끄기]를 누르면 미리 보기와 이 줄이 사라져요.'),
    h('ul', { class: 'sm-list' },
      item('wr', '1일차 쓰기 노트 あ가 열려요. 대충 그으면 통과하지 않아요. 히라가나·탁음 71자 중 65자를 판정해요 (き す つ へ り ぷ는 스스로 확인).'),
      item('kr', '가나표 아래 "헷갈리기 쉬운 것" (글자 짝·소리 규칙). 짝이 있는 글자 칸을 누르면 짝 설명. 수업의 글자 소개 화면에도 그날 생기는 짝이 보이고, 비슷한 글자를 틀리면 "왜 헷갈릴까" 한 줄.'),
      item('ob', '홈 맨 위 약속 두 줄 (실제로는 끝낸 일차가 0인 사람에게만).'),
      item('wbx', '단어장 찾기 칸과 [틀린 단어만]. 틀린 적 있는 단어에 "틀렸던 / 복습 중" 표시.'),
      item('sp', '끝낸 일차 수업이 따라 말하기 단계부터 열려요. 글자 확인을 켜고 녹음하면 목표·들린 글자가 나란히, 수업을 끝까지 하면 결과 화면에 "직접 말함 / 건너뜀".'),
      item('st', '기본 적용(v111): 배운 글자·모은 단어·끝낸 일차·연속 공부·전체 정확도와 최근 7일 정확도. 홈 가나표·단어장 버튼 아래 [학습 기록]에서도 들어가요.'),
      item('wk', '기본 적용(v111): 같은 화면 아래쪽. 최근 기록으로 약한 영역 한 줄 + 근거 숫자 + 그 영역 복습. 기록이 적으면 "기록이 쌓이면 알려드릴게요".'),
      item('fba', '기본 적용(v121): [의견 보내기] 홈 맨 아래(내 기록 버튼 밑). 누르면 구글 폼이 새 창으로 열려요.'),
      item('my', '기본 적용(v115, v126 다섯 줄): 홈 맨 아래 [내 기록과 개인정보]. 무엇이 어디 저장되는지 다섯 줄(이 기기·내 계정·브라우저 회사·구글 폼·운영자 구글 시트), 진도 파일 저장, 이 기기 기록 지우기(확인 창), 개인정보처리방침. 가져오기는 없음.')));
}

// ───────── 학습 기록: 통계 + 약점 분석 (v110 샘플 → v111 기본) ─────────
// 새로 저장하는 것은 없다. 기기 안에 이미 있는 진도(progress)와 학습 기록(ja:events)에서 그때그때 계산한다.
// 이름·계정 같은 개인정보는 쓰지 않는다. 숫자는 기존 화면과 같은 함수로 센다 (가나표·단어장·진도판·이번 주).
const STW = true; // v111 (2026-12-25 승인): 학습 기록(통계 + 약점) 기본. 샘플 주소 ?st ?wk는 바로 가기로만 남는다
const AREA_NAMES = { kana: '글자 읽기', listen: '듣기', word: '단어', write: '쓰기', speak: '말하기' };
const KANA_TAGS = ['히라가나', '카타카나', '탁음', '요음', '촉음', '장음'];
// 문제 → 영역: 듣기(듣고 고르기·받아쓰기) · 글자 읽기(글자 태그가 있고 단어 문제가 아닌 것, 1~10일차 기본) · 그 밖은 단어(문장 포함)
function areaOf(step, n) {
  const t = step.tags || [];
  if (step.type === 'listen' || step.mode === 'dictation' || t.includes('듣기')) return 'listen';
  if (!t.includes('단어') && (t.some((x) => KANA_TAGS.includes(x)) || n <= 10)) return 'kana';
  return 'word';
}
// 진단 기준 (제안값): 최근 기록 창, 진단에 필요한 최소 기록, 약하다고 보는 비율과 최소 개수
const WEAK_RULE = {
  quiz: { win: 20, min: 10, rate: 0.25, minBad: 3 },   // 글자 읽기·듣기·단어: 최근 20문제, 10문제부터, 25% 이상·3개 이상 틀림
  write: { win: 20, min: 5, rate: 0.4, minBad: 2 },    // 쓰기: 판정 기록 최근 20번, 5번부터, 40% 이상 다시 쓰기
  speak: { win: 10, min: 5, rate: 0.5, minBad: 3 },    // 말하기: 따라 말하기 최근 10번, 5번부터, 절반 이상 건너뜀 (발음 채점은 하지 않는다)
  start: 20,                                           // 문제를 20개 이상 풀어야 진단을 시작한다
};
function learnEvents() { if (!eventStore) loadEvents(); return eventStore.events || []; }
// 영역별 최근 기록: { n 본 기록 수, bad 틀림(다시 쓰기·건너뜀) 수, min 진단 최소, ok 진단 가능, weak 약함, ratio 기준 대비 }
function weakAreas() {
  const ev = learnEvents();
  const rec = { kana: [], listen: [], word: [], write: [], speak: [] };
  for (let i = ev.length - 1; i >= 0; i--) {
    const e = ev[i];
    if (e.e === 'step_answer' && stepIndex.has(e.step)) { const x = stepIndex.get(e.step); rec[areaOf(x.step, x.n)].push(!e.correct); }
    else if (e.e === 'write_check' && e.judge) rec.write.push(e.judge !== 'pass');
    else if (e.e === 'speak_selfcheck' && e.result && (e.mic || 'ok') === 'ok') rec.speak.push(e.result === 'skip' && !(e.tries > 0)); // 마이크를 못 쓴 경우는 빼고, 녹음해 본 뒤 넘어간 것은 건너뜀으로 치지 않는다
  }
  const quizTotal = rec.kana.length + rec.listen.length + rec.word.length;
  const out = {};
  for (const [k, list] of Object.entries(rec)) {
    const r = WEAK_RULE[k === 'write' || k === 'speak' ? k : 'quiz'];
    const recent = list.slice(0, r.win);
    const bad = recent.filter(Boolean).length;
    const ok = recent.length >= r.min;
    out[k] = { n: recent.length, bad, min: r.min, win: r.win, ok, weak: ok && bad >= r.minBad && bad / recent.length >= r.rate, ratio: ok ? bad / recent.length / r.rate : 0 };
  }
  // 말하기(건너뜀)는 다른 영역에 약한 곳이 없을 때만 한 줄로 고른다 (공공장소 등 사정으로 건너뛰는 경우가 많아서)
  const weak = Object.entries(out).filter(([, v]) => v.weak).sort((a, b) => ((a[0] === 'speak') - (b[0] === 'speak')) || b[1].ratio - a[1].ratio)[0];
  return { areas: out, quizTotal, ready: quizTotal >= WEAK_RULE.start, top: weak ? weak[0] : null };
}
const weakHead = { kana: '글자 읽기에서 자주 헷갈려요', listen: '듣기에서 자주 헷갈려요', word: '단어에서 자주 틀려요', write: '쓰기에서 다시 쓰는 일이 많아요', speak: '따라 말하기를 자주 건너뛰었어요' };
const weakBasis = (k, a) => k === 'write' ? `최근 쓰기 판정 ${a.n}번 중 ${a.bad}번 다시 쓰기`
  : k === 'speak' ? `최근 따라 말하기 ${a.n}번 중 ${a.bad}번 건너뜀`
    : `최근 ${AREA_NAMES[k]} ${a.n}문제 중 ${a.bad}개 틀림`;
// 약점 복습: 복습 목록(아직 다 못 맞힌 문제) 중 그 영역 문제만, 기존 복습과 같은 순서로 최대 10개.
// 답하면 기존 규칙(recordAnswer) 그대로 → 날짜가 된 문제만 단계가 오르고, 날짜 전 문제는 미리 풀기라 일정이 바뀌지 않는다
function weakReviewItems(k) {
  return reviewEntries(null).filter((e) => areaOf(e.step, e.n) === k).slice(0, PRACTICE_MAX);
}
function startWeakReview(k) {
  const items = weakReviewItems(k).map((e) => ({ step: e.step, n: e.n }));
  if (!items.length) return toast('복습할 문제가 없어요');
  beginSession({ kind: 'practice', day: null, items, early: !items.some((x) => isDue(progress.review[x.step.id])) }, false);
}
// 쓰기 약점: 판정에서 가장 자주 다시 쓴 글자를 쓰기 노트로 연다. 말하기: 끝낸 일차 중 마지막 날의 말하기 노트
function weakWriteChar() {
  const cnt = new Map();
  for (const e of learnEvents().slice(-400)) if (e.e === 'write_check' && e.judge && e.judge !== 'pass' && e.word) cnt.set(e.word, (cnt.get(e.word) || 0) + 1);
  for (const [w] of [...cnt].sort((a, b) => b[1] - a[1])) {
    for (const d of days) { if (!isDone(d.n) || !hasNote(d.n)) continue; const i = noteItems(d).indexOf(w); if (i >= 0) return { n: d.n, i, w }; }
  }
  return null;
}
function weakAction(k) {
  if (k === 'write') { const c = weakWriteChar(); return c ? h('button', { class: 'btn', onclick: () => openNoteWrite(c.n, c.i) }, `「${c.w}」 다시 써 보기`) : null; }
  if (k === 'speak') { const d = days.filter((x) => isDone(x.n) && x.type === 'lesson').pop(); return d ? h('button', { class: 'btn', onclick: () => renderSayNote(d.n) }, `${d.n}일차 따라 말하기 다시 해 보기`) : null; }
  const n = weakReviewItems(k).length;
  return n ? h('button', { class: 'btn', onclick: () => startWeakReview(k) }, `${AREA_NAMES[k]} 복습 ${n}문제 풀기`)
    : h('p', { class: 'small muted' }, `${AREA_NAMES[k]}에서 틀린 문제는 모두 다시 맞혔어요.`);
}
// 통계 숫자 (기존 화면과 같은 함수): 가나표 배운 글자 · 단어장 모은 단어 · 진도판 완료 · 이번 주 연속
function statNumbers() {
  const stats = progress.stats || {};
  let n = 0, ok = 0;
  for (const [id, s] of Object.entries(stats)) if (stepIndex.has(id)) { n += s.n; ok += s.ok; }
  return {
    kana: kanaLearnedCount(), kanaTotal: kanaTotalCount(),
    words: wordbookDays().reduce((s, g) => s + g.items.length, 0),
    done: days.filter((d) => isDone(d.n)).length, total: days.length,
    streak: streakInfo().count, streakSaved: streakInfo().savedN,
    acc: n ? ok / n : null, answered: n,
  };
}
// 최근 7일 정확도: 학습 기록의 문제 풀이를 공부한 날짜별로 (기기 안 기록만. 다른 기기에서 푼 날은 비어 보인다)
function weekAccuracy() {
  const today = studyDate();
  const daysArr = Array.from({ length: 7 }, (_, i) => ({ ds: dateShift(today, i - 6), n: 0, ok: 0 }));
  const idx = new Map(daysArr.map((d, i) => [d.ds, i]));
  for (const e of learnEvents()) {
    if (e.e !== 'step_answer' || !stepIndex.has(e.step)) continue; // 지금 코스에 있는 문제만 (전체 정확도·약점과 같은 대상)
    const i = idx.get(studyDate(e.t));
    if (i == null) continue;
    daysArr[i].n++; if (e.correct) daysArr[i].ok++;
  }
  return daysArr;
}
// 원고지 칸 7개 위에 먹색 선 하나 (새 색 없음). 푼 문제가 없는 날은 점을 찍지 않고 선을 끊는다
function accChart(week) {
  const W = 7 * 44, H = 132, top = 10, bot = 108;
  const y = (r) => bot - (bot - top) * r;
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'st-chart', role: 'img',
    'aria-label': `최근 7일 정확도: ${week.map((d) => `${Number(d.ds.slice(8))}일 ${d.n ? pctText(d.ok / d.n) : '기록 없음'}`).join(', ')}` });
  week.forEach((d, i) => svg.append(svgEl('rect', { x: i * 44 + 0.5, y: top, width: 43, height: bot - top, fill: 'none', stroke: 'var(--line)', 'stroke-width': 1 })));
  svg.append(svgEl('line', { x1: 0, x2: W, y1: y(0.5), y2: y(0.5), stroke: 'var(--line)', 'stroke-dasharray': '3 4' }));
  let seg = [];
  const flush = () => { if (seg.length > 1) svg.append(svgEl('polyline', { points: seg.join(' '), fill: 'none', stroke: 'var(--ink)', 'stroke-width': 2.5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' })); seg = []; };
  week.forEach((d, i) => {
    const cx = i * 44 + 22;
    if (!d.n) { flush(); return; }
    const cy = y(d.ok / d.n);
    seg.push(`${cx},${cy}`);
    svg.append(svgEl('circle', { cx, cy, r: 3.5, fill: 'var(--ink)' }));
  });
  flush();
  week.forEach((d, i) => {
    const t = svgEl('text', { x: i * 44 + 22, y: H - 8, 'text-anchor': 'middle', 'font-size': 11, fill: 'var(--ink)' });
    t.textContent = `${Number(d.ds.slice(8))}일`;
    svg.append(t);
  });
  return svg;
}
function renderStats(fromPop, focus) {
  session = null;
  stopAudio();
  if (!fromPop) pushScreen({ screen: 'stats' });
  const s = statNumbers();
  const week = weekAccuracy();
  const wk = weakAreas();
  const num = (big, unit, label, sub) => h('div', { class: 'st-num' }, h('b', {}, big), h('span', { class: 'st-unit' }, unit), h('span', { class: 'st-label' }, label), sub ? h('small', {}, sub) : null);
  const weekN = week.reduce((t, d) => t + d.n, 0), weekOk = week.reduce((t, d) => t + d.ok, 0);
  const statSec = h('section', { class: 'st-sec' },
    h('h2', {}, '지금까지'),
    h('div', { class: 'st-grid' },
      num(String(s.kana), `/ ${s.kanaTotal}`, '배운 글자'),
      num(String(s.words), '개', '모은 단어'),
      num(String(s.done), `/ ${s.total}`, '끝낸 일차'),
      // v116: 숫자는 '공부한 날'만 센다. 쉬는 날 보호는 연속만 이어 주고 날 수에는 넣지 않는다 → 달력 날짜 수와 함께 적는다
      num(String(s.streak), '일', '연속 공부한 날', s.streakSaved ? `달력 ${s.streak + s.streakSaved}일 중 공부 ${s.streak}일 · 쉬는 날 보호 ${s.streakSaved}일` : null),
      num(s.acc == null ? '–' : String(Math.round(s.acc * 100)), s.acc == null ? '' : '%', '전체 정확도', s.answered ? `푼 ${s.answered}문제 기준 (복습 포함)` : '아직 푼 문제가 없어요')),
    h('h2', {}, '최근 7일 정확도'),
    weekN ? accChart(week) : h('p', { class: 'small muted' }, '최근 7일 동안 이 기기에서 푼 문제가 없어요.'),
    weekN ? h('p', { class: 'small muted' }, `7일 동안 ${weekN}문제 중 ${weekOk}개 맞힘 · 가운데 점선이 50%`) : null);
  const rows = Object.keys(AREA_NAMES).map((k) => {
    const a = wk.areas[k];
    return h('li', { class: `st-area${k === wk.top ? ' top' : ''}` },
      h('b', {}, AREA_NAMES[k]),
      h('span', {}, a.ok ? (k === 'write' ? `판정 ${a.n}번 중 ${a.bad}번 다시 쓰기` : k === 'speak' ? `${a.n}번 중 ${a.bad}번 건너뜀` : `${a.n}문제 중 ${a.bad}개 틀림`) : `기록 ${a.n} / ${a.min}${k === 'write' ? '번' : k === 'speak' ? '번' : '문제'} 모이면 봐요`));
  });
  const weakSec = h('section', { class: 'st-sec st-weak', id: 'st-weak' },
    h('h2', {}, '약점 분석'),
    !wk.ready ? h('div', { class: 'st-verdict' }, h('p', { class: 'st-head' }, '기록이 쌓이면 알려드릴게요'), h('p', { class: 'small' }, `문제를 ${WEAK_RULE.start}개 이상 풀면 영역별로 봐 드려요. 지금 ${wk.quizTotal}개 풀었어요.`))
      : wk.top ? h('div', { class: 'st-verdict' }, h('p', { class: 'st-head' }, weakHead[wk.top]), h('p', { class: 'st-basis' }, weakBasis(wk.top, wk.areas[wk.top])), weakAction(wk.top))
        : h('div', { class: 'st-verdict' }, h('p', { class: 'st-head' }, '지금은 눈에 띄게 약한 곳이 없어요'), h('p', { class: 'small' }, '틀린 문제는 홈의 복습에서 그대로 다시 나와요.')),
    h('p', { class: 'st-win small' }, `영역별 숫자는 최근 기록 기준이에요 — 글자 읽기·듣기·단어 최근 ${WEAK_RULE.quiz.win}문제, 쓰기 최근 ${WEAK_RULE.write.win}번, 말하기 최근 ${WEAK_RULE.speak.win}번`),
    // v116: 고르는 순서 (weakAreas의 정렬과 같다: 기준을 넘은 영역 중 '틀린 비율 ÷ 기준'이 큰 순, 말하기는 맨 뒤)
    h('p', { class: 'st-win small' }, `먼저 보여 주는 곳: 틀린 비율이 기준(문제 ${Math.round(WEAK_RULE.quiz.rate * 100)}%, 쓰기 ${Math.round(WEAK_RULE.write.rate * 100)}%)을 가장 많이 넘은 영역이에요. 말하기 건너뜀은 발음 점수가 아니라서, 다른 영역이 모두 괜찮을 때만 골라요.`),
    h('ul', { class: 'st-areas' }, rows),
    h('p', { class: 'small muted' }, '이 기기 안의 기록으로만 계산해요. 어디로도 보내지 않아요.'));
  render(
    h('div', { class: 'topbar' },
      h('button', { class: 'close', 'aria-label': '뒤로', onclick: () => history.back() }, '‹'),
      h('b', { class: 'screen-title' }, '학습 기록')),
    statSec, weakSec);
  if (focus === 'weak') requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById('st-weak').scrollIntoView({ block: 'start' })));
}

// ───────── 내 기록과 개인정보 (v114 샘플 → v115 기본) ─────────
// 무엇이 어디 저장되는지 + 진도 파일 저장 + 이 기기 기록 지우기. 가져오기(파일로 되살리기)는 만들지 않는다 (계정 동기화와 겹침, 2026-12-25).
// 새로 저장하는 값은 없다. 지우기는 이 앱이 쓰는 저장 칸(ja로 시작, 테스트 사이트는 test:ja…)만 지운다.
const MYD = true; // v115 (2026-12-25 승인): 기본. 샘플 주소 ?my는 바로 가기로만
const myKeys = () => Object.keys(localStorage).filter((k) => k.startsWith(STORE_PREFIX + 'ja'));
function myExport() {
  const out = { app: '30일 일본어 첫걸음', version: APP_VERSION, savedAt: new Date().toISOString(), data: {} };
  for (const k of myKeys()) {
    if (k === AUTH_KEY) continue; // 로그인 열쇠(토큰)는 파일에 넣지 않는다
    const raw = localStorage.getItem(k);
    try { out.data[k.slice(STORE_PREFIX.length)] = JSON.parse(raw); } catch (_) { out.data[k.slice(STORE_PREFIX.length)] = raw; }
  }
  downloadText(`ja30-내기록-${studyDate().replace(/-/g, '')}.json`, JSON.stringify(out, null, 1), 'application/json');
}
async function myWipe() {
  const done = days.filter((d) => isDone(d.n)).length;
  const msg = `이 기기의 기록을 모두 지울까요?\n끝낸 ${done}일, 복습할 문제, 학습 기록, 설정이 지워지고 1일차부터 다시 시작해요. 지운 기록은 되돌릴 수 없어요.`
    + (auth ? '\n로그아웃도 돼요. 계정에 저장한 진도는 남아 있어서 다시 로그인하면 돌아와요.' : '\n지우기 전에 위의 [진도 파일 저장]으로 보관해 둘 수 있어요.');
  if (!(await askConfirm(msg, '모두 지우기', '그만두기'))) return;
  for (const k of myKeys()) localStorage.removeItem(k);
  location.replace(location.pathname); // 새로 연 것처럼 홈에서 다시 시작 (샘플 주소는 떼고, 샘플 켜짐은 탭 안에서 유지)
}
function renderMyData(fromPop) {
  session = null;
  stopAudio();
  if (!fromPop) pushScreen({ screen: 'mydata' });
  const asr = asrSupported() && asrOn();
  const row = (name, state, text) => h('li', { class: 'my-row' },
    h('p', { class: 'my-where' }, h('b', {}, name), h('span', {}, state)),
    h('p', { class: 'small' }, text));
  render(
    h('div', { class: 'topbar' },
      h('button', { class: 'close', 'aria-label': '뒤로', onclick: () => history.back() }, '‹'),
      h('b', { class: 'screen-title' }, '내 기록과 개인정보')),
    h('section', { class: 'st-sec' },
      h('h2', {}, '어디에 저장되나요'),
      h('ul', { class: 'my-list' },
        row('이 기기', '항상', '진도, 복습할 문제, 학습 기록, 설정. 앱을 지우거나 브라우저 데이터를 지우면 함께 지워져요.'),
        row('내 계정', auth ? `${providerName(auth.provider)}로 로그인함` : '로그인 안 함', '로그인했을 때만: 끝낸 일차와 점수, 복습할 문제, 문제별 맞힘 기록. 휴대폰을 바꿔도 이어서 하려고 저장해요.'),
        row('브라우저 회사', asr ? '글자 확인 켜짐' : '글자 확인 꺼짐', '따라 말하기에서 글자 확인을 켰을 때만: 말하는 동안 소리를 글자로 바꾸려고 Google·Apple 같은 브라우저 회사 서버로 보내요.'),
        // v126 기본 (v125 샘플 ?myx 승인): 의견 폼과 사용자 테스트를 누구에게나 한 줄씩 (방침을 열지 않아도 전체 범위가 보이게)
        row('구글 폼', fbShown() ? '보낼 때만' : `${Number(FB_OPEN_DATE.slice(5, 7))}월 ${Number(FB_OPEN_DATE.slice(8))}일부터`, '홈의 [의견 보내기]로 직접 적어 보낸 답만 구글 폼으로 가요. 앱의 진도·기록은 붙이지 않고, 이름 없이 받아요.'),
        row('운영자 구글 시트', testerOn() ? `테스트 참가 ${tester.code}` : '참가 안 함', `사용자 테스트에 참가하고 동의한 사람만: 수업·문제 기록(정답 여부·걸린 시간)과 무작위 번호를 보내요. 이름·연락처·목소리·글씨는 보내지 않아요. ${TESTER_KEEP}.`)),
      h('p', { class: 'my-note' }, '녹음한 목소리와 손으로 쓴 글씨는 어디에도 저장하지 않아요. 광고나 이용 분석 도구도 쓰지 않아요.')),
    h('section', { class: 'st-sec' },
      h('h2', {}, '진도 파일로 저장'),
      h('p', { class: 'small' }, '지금까지의 진도와 학습 기록을 파일 하나로 휴대폰에 저장해요. 로그인 정보는 넣지 않아요.'),
      h('p', { class: 'small muted' }, '보관용이에요. 이 파일로 진도를 되살리는 기능은 아직 없어요.'),
      h('button', { class: 'btn secondary', onclick: myExport }, '진도 파일 저장')),
    h('section', { class: 'st-sec' },
      h('h2', {}, '이 기기 기록 지우기'),
      h('p', { class: 'small' }, auth ? '이 기기의 기록만 지워요. 계정에 저장한 진도는 남아요. 계정까지 지우려면 [계정 보기]의 계정 지우기를 쓰세요.' : '진도와 학습 기록을 모두 지우고 처음부터 시작해요. 되돌릴 수 없어요.'),
      h('button', { class: 'btn secondary my-wipe', onclick: myWipe }, '이 기기 기록 모두 지우기')),
    // v123 샘플: 테스트 참가 그만두기 (참가 중인 사람에게만). 이후 기록은 보내지 않고, 이미 보낸 기록은 운영자에게 지워 달라고 할 수 있다
    testerOn() ? h('section', { class: 'st-sec' },
      h('h2', {}, '테스트 참가 그만두기'),
      h('p', { class: 'small' }, `지금 ${tester.code}로 참가 중이에요. 그만두면 이 뒤의 기록은 보내지 않아요. 이미 보낸 기록을 바로 지우고 싶으면 처리방침의 이메일로 참가 코드를 알려 주세요.`),
      h('button', { class: 'btn secondary tester-stop', onclick: testerStop }, '테스트 참가 그만두기')) : null,
    h('p', { class: 'small' }, h('a', { href: 'privacy.html', target: '_blank', rel: 'noopener' }, '개인정보처리방침 전문 보기')));
}

// ───────── 의견 보내기 (v117 샘플 → v118 기본 홈 맨 아래, 2026-12-26 수집 방식 B: 구글 폼) ─────────
// 앱은 폼을 새 창으로 열기만 한다. 앱의 기록·진도는 폼에 넣지 않고, 이벤트 기록도 남기지 않는다.
// ▶ 폼 주소 넣는 곳: 아래 FEEDBACK_FORM_URL 따옴표 안에 구글 폼의 '보내기 → 링크' 주소를 붙인다.
//   docs.google.com/forms/… 또는 forms.gle/… 로 시작하는 https 주소만 받는다 (다른 주소면 '준비 중'으로 보인다).
const FEEDBACK_FORM_URL = 'https://forms.gle/hHdjDeZc8suKmfpq9';
const FBS = true; // v121 (2026-12-26 승인): A안 홈 하단만 기본. ?fba는 바로 가기로만 (B안 내 기록 화면 자리는 쓰지 않기로)
// v126 (2026-12-26 승인, 1번 A안): 처리방침의 구글 폼 줄이 시행되는 날(2027-01-02)부터 진짜 사이트에 버튼을 보인다.
//  기기 날짜 기준. 테스트 사이트·내 컴퓨터는 늘 보이고, ?fbdate=2026-12-30 처럼 날짜를 넣으면 그날인 것처럼 본다
const FB_OPEN_DATE = '2027-01-02';
const localYmd = () => { const t = new Date(); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; };
const fbShown = () => {
  const sim = SAMPLE_SITE && /^\d{4}-\d{2}-\d{2}$/.test(P0_PARAMS.get('fbdate') || '') ? P0_PARAMS.get('fbdate') : null;
  if (sim) return sim >= FB_OPEN_DATE;
  return SAMPLE_SITE || localYmd() >= FB_OPEN_DATE;
};
const feedbackUrl = () => (/^https:\/\/(docs\.google\.com\/forms\/|forms\.gle\/)/.test(FEEDBACK_FORM_URL) ? FEEDBACK_FORM_URL : '');
function feedbackBox(cls) {
  const url = feedbackUrl();
  return h('div', { class: `fb-box ${cls}` },
    url ? h('a', { class: 'h2-box h2-kana-go fb-go', href: url, target: '_blank', rel: 'noopener noreferrer' }, '의견 보내기 ›', h('small', {}, '구글 폼, 새 창'))
      : h('button', { class: 'h2-box h2-kana-go fb-go', onclick: () => toast('의견 폼을 준비하고 있어요') }, '의견 보내기 ›', h('small', {}, '준비 중')),
    h('p', { class: 'fb-note' }, '의견은 익명으로 보내요. 개인정보는 적지 마세요.'));
}

// ───────── 쓰기 판정 최소선 (v107 샘플 → v109 히라가나·탁음 65자 기본 적용) ─────────
// 손글씨 인식이 아니라 "대충 그은 선"을 거르는 최소 기준. 초보가 막히지 않게 순서·방향은 통과 조건에 넣지 않고 조언만 한다.
//  ① 획 수: 본보기와 ±1 안 (붙여 쓰거나 한 획을 나눠 써도 봐준다)
//  ② 자리: 내 글씨가 글자 칸의 본보기 자리를 덮는다 — 가로·세로 폭이 둘 다 본보기의 45%보다 작으면 '작아요', 점의 70% 이상이 본보기 둘레 안
//  ③ 모양: 본보기 획마다 내 획 중 가장 가까운 것을 찾아(순서·방향 무관) 평균 거리가 칸의 15% 안(가장 먼 점도 28% 안)이면 맞은 획. 4획 이하는 모든 획, 5획 이상은 75% 이상 맞아야 통과
//  ④ 남는 선: 획 수가 하나 많을 때 그 선이 본보기 획 길 위에 있으면(나눠 쓴 것) 봐주고, 아니면 '글자에 없는 선'
//  통과했어도 순서가 다르거나 거꾸로 그은 획이 있으면 한 줄 조언 (기록은 '본보기와 비슷')
let judgeChars = null;
function JUDGE_CHARS() {
  if (!judgeChars) judgeChars = new Set([...KANA_ROWS.concat(KANA_DAKU).map((r) => r[1]).join('')].filter((c) => c !== '_' && !JUDGE_SKIP.includes(c)));
  return judgeChars;
}
// v109: 히라가나 46 + 탁음·반탁음 25 = 71자 전체 테스트(review/judge-test.js) 뒤 기준을 조였다 — 맞게 쓴 2,556건 모두 통과, 낙서 5,538건 중 6건만 통과(조이기 전 40건)
//  tol: 획 모양 평균 허용 거리(칸의 15%) · max: 한 점이라도 칸의 28%보다 멀면 다른 획 · allUpTo: 4획 이하 글자는 모든 획이 맞아야 통과 · stray: 남는 선 허용 거리
const JUDGE_OPT = { tol: 0.15, max: 0.28, allUpTo: 4, stray: 0.1 };
// 고정 테스트에서 낙서가 한 번이라도 통과한 글자는 판정하지 않고 예전처럼 스스로 확인 (직선 위주라 아무 선이나 겹치기 쉬운 글자)
const JUDGE_SKIP = 'きすつへりぷ';
function writeJudge(model, mine, o = JUDGE_OPT) {
  const TOL = o.tol;
  const box = (ss) => { const p = ss.flat(); const xs = p.map((q) => q.x), ys = p.map((q) => q.y); return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }; };
  const need = model.length;
  if (!mine.length) return { pass: false, why: 'empty' };
  if (Math.abs(mine.length - need) > 1) return { pass: false, why: 'count' };
  const mb = box(model), yb = box(mine);
  const PAD = 0.12;
  const inside = mine.flat().filter((q) => q.x > mb.x0 - PAD && q.x < mb.x1 + PAD && q.y > mb.y0 - PAD && q.y < mb.y1 + PAD).length / mine.flat().length;
  const wOk = (mb.x1 - mb.x0) < 0.2 || (yb.x1 - yb.x0) >= (mb.x1 - mb.x0) * 0.45;
  const hOk = (mb.y1 - mb.y0) < 0.2 || (yb.y1 - yb.y0) >= (mb.y1 - mb.y0) * 0.45;
  if (!wOk && !hOk) return { pass: false, why: 'small' }; // 한쪽만 모자라면 모양 판정으로 (가로선만 두 줄 등)
  if (inside < 0.7) return { pass: false, why: 'place' };
  const dist = (a, b) => a.reduce((s, p, k) => s + Math.hypot(p.x - b[k].x, p.y - b[k].y), 0) / a.length;
  const maxd = (a, b) => Math.max(...a.map((p, k) => Math.hypot(p.x - b[k].x, p.y - b[k].y)));
  const used = new Set();
  let matched = 0, firstBad = 0, reversed = 0, outOfOrder = 0;
  model.forEach((ms, i) => {
    let best = null;
    mine.forEach((s, j) => {
      if (used.has(j)) return;
      const f = dist(ms, s), r = dist(ms, s.slice().reverse());
      const d = Math.min(f, r);
      if (!best || d < best.d) best = { j, d, rev: r < f, mx: maxd(ms, r < f ? s.slice().reverse() : s) };
    });
    if (best && best.d < TOL && best.mx < o.max) { used.add(best.j); matched++; if (best.rev) reversed = reversed || i + 1; if (best.j !== i) outOfOrder = outOfOrder || i + 1; }
    else {
      // 한 획을 두 번에 나눠 쓴 경우: 이어진 두 내 획을 붙여서 한 획으로 다시 비교
      const rs = (pts, N) => { const d = [0]; for (let k = 1; k < pts.length; k++) d.push(d[k - 1] + Math.hypot(pts[k].x - pts[k - 1].x, pts[k].y - pts[k - 1].y)); const L = d[d.length - 1] || 1; const o = []; let q = 0; for (let k = 0; k < N; k++) { const t = (L * k) / (N - 1); while (q < d.length - 2 && d[q + 1] < t) q++; const f = Math.min(1, Math.max(0, (t - d[q]) / ((d[q + 1] - d[q]) || 1))); const a = pts[q], b = pts[Math.min(q + 1, pts.length - 1)]; o.push({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f }); } return o; };
      let joined = null;
      for (let j = 0; j + 1 < mine.length && !joined; j++) {
        if (used.has(j) || used.has(j + 1)) continue;
        const e = mine[j][mine[j].length - 1], s0 = mine[j + 1][0];
        if (Math.hypot(e.x - s0.x, e.y - s0.y) > 0.25) continue; // 나눠 쓴 획은 앞 획이 끝난 곳 가까이에서 다시 시작한다
        const both = rs([...mine[j], ...mine[j + 1]], ms.length);
        if (Math.min(dist(ms, both), dist(ms, both.slice().reverse())) < TOL) joined = j;
      }
      if (joined !== null) { used.add(joined); used.add(joined + 1); matched++; }
      else if (!firstBad) firstBad = i + 1;
    }
  });
  // 남는 선(본보기 획과 짝이 안 된 내 획)은 한 획을 나눠 쓴 것일 때만 봐준다: 선 위 점들이 본보기 획 길 위(칸의 10% 안)에 있어야 한다
  const modelPts = model.flat();
  const stray = mine.some((s, j) => !used.has(j) && s.reduce((sum, p) => sum + Math.min(...modelPts.map((q) => Math.hypot(p.x - q.x, p.y - q.y))), 0) / s.length > o.stray);
  const enough = matched >= (need <= o.allUpTo ? need : Math.ceil(need * 0.75));
  const pass = enough && !stray;
  return { pass, why: pass ? null : stray && enough ? 'stray' : 'shape', matched, firstBad, reversed, outOfOrder };
}
// 판정 결과 → 한 줄 안내 (실패는 무엇을 고치면 되는지, 통과는 조언 한 줄)
function judgeMsg(j, need, strokes) {
  if (j.pass) {
    return {
      head: '본보기와 비슷하게 썼어요',
      note: j.reversed ? `잘 썼어요. ${j.reversed}번 획은 반대쪽에서 시작해 보세요 (번호가 있는 쪽이 시작이에요)`
        : j.outOfOrder ? `잘 썼어요. 쓰는 순서는 번호대로 해 보세요 (${j.outOfOrder}번 획 순서가 달라요)` : '흐린 색이 본보기, 진한 색이 내 글씨예요',
    };
  }
  return {
    empty: { head: '아직 글씨가 없어요', note: '흐린 글자를 떠올리며 한 획씩 써 보세요' },
    count: { head: `획 수가 많이 달라요 (${strokes}획 / 본보기 ${need}획)`, note: '한 획을 쓰고 손가락을 뗀 뒤 다음 획을 써요. [획순]에서 몇 번 떼는지 볼 수 있어요' },
    small: { head: '글씨가 너무 작아요', note: '칸 안의 흐린 글자 크기만큼 크게 써 보세요' },
    place: { head: '글씨가 칸 한쪽으로 몰렸어요', note: '칸 가운데, 흐린 글자가 있던 자리에 써 보세요' },
    stray: { head: '글자에 없는 선이 있어요', note: '본보기에 없는 선은 지우고, 번호가 있는 획만 써 보세요' },
    shape: { head: j.firstBad ? `${j.firstBad}번 획이 본보기와 많이 달라요` : '모양이 본보기와 많이 달라요', note: '흐린 본보기와 겹쳐 보고, [획순]을 한 번 더 본 뒤 써 보세요' },
  }[j.why];
}

let padResize = null;

// note가 있으면 쓰기 노트에서 연 것: { word, title, onWritten() → 쓴 횟수, next: 다음 카드 열기 함수 | null }
function renderWriting(note) {
  stopAudio();
  const wr = note ? null : session.writing;
  const word = note ? note.word : wr.words[wr.i];
  const { perRow, rows, maxWidth } = writeLayout(word);

  // ① 획순 화면: 따라 쓸 단어 (획마다 색·번호)
  const model = document.createElementNS(SVG_NS, 'svg');
  model.setAttribute('class', 'write-model-svg');
  const modelPaths = drawStrokes(model, word, { width: 5, faint: false, grid: false });
  let playing = false;
  const playOrder = async () => {
    if (playing) return;
    playing = true;
    modelPaths.forEach((p) => { const L = p.getTotalLength(); p.style.transition = 'none'; p.style.strokeDasharray = L; p.style.strokeDashoffset = L; });
    for (const p of modelPaths) {
      await new Promise((r) => requestAnimationFrame(r));
      p.style.transition = 'stroke-dashoffset .6s ease-in-out';
      p.style.strokeDashoffset = 0;
      await new Promise((r) => setTimeout(r, 700));
    }
    playing = false;
  };
  const legend = h('div', { class: 'write-legend small muted' }, [...word].map((ch) =>
    h('span', {}, h('b', { class: 'jp' }, ch), ` ${(strokeData[ch] || []).length}획`)));
  const audioFile = audioIndex[word] ? `tts:${word}` : null;
  const modelBox = h('section', { class: 'write-model big', 'aria-label': `따라 쓸 단어 ${word}와 획순` },
    model, legend,
    h('div', { class: 'write-model-btns' },
      h('button', { class: 'chip-btn', onclick: playOrder }, '▶ 획순 다시 보기'),
      audioFile ? speakerBtn(audioFile, true) : null));

  // ②·③ 쓰는 화면: 쓰는 칸 (흐린 안내 + 캔버스). 화면 높이에 맞춰 스크롤 없이 보이게 한다
  const guide = document.createElementNS(SVG_NS, 'svg');
  guide.setAttribute('class', 'write-guide');
  guide.setAttribute('aria-hidden', 'true');
  const guidePaths = drawStrokes(guide, word, { width: 7, faint: true, grid: true });
  const canvas = h('canvas', { class: 'write-canvas', 'aria-label': '글씨 쓰는 칸. 손가락이나 마우스로 쓰세요' });
  const fitWidth = Math.round(Math.max(160, window.innerHeight - 300) * perRow / rows);
  const pad = h('div', { class: 'write-pad', style: `aspect-ratio:${perRow} / ${rows};max-width:${Math.min(Math.round(maxWidth * 1.25), fitWidth)}px` }, guide, canvas);
  // 쓰는 동안 화면이 같이 움직이지 않게 (휴대폰 브라우저의 끌어서 스크롤·당겨서 새로고침 막기)
  const noScroll = (e) => { if (e.cancelable) e.preventDefault(); };
  canvas.addEventListener('touchstart', noScroll, { passive: false });
  canvas.addEventListener('touchmove', noScroll, { passive: false });

  // 손가락·마우스·펜을 같은 방식으로 (Pointer Events)
  const ctx = canvas.getContext('2d');
  let lines = [];      // 0~1 비율 좌표로 저장 → 화면 크기가 바뀌어도 다시 그린다
  let cur = null;
  let writable = true;
  const redraw = () => {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.lineWidth = (canvas.height / rows) * 0.06;
    ctx.strokeStyle = getComputedStyle(document.body).getPropertyValue('--fg').trim() || '#26211d';
    for (const s of lines) {
      ctx.beginPath();
      s.forEach((pt, i) => { const x = pt.x * canvas.width, y = pt.y * canvas.height; if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
      if (s.length === 1) ctx.lineTo(s[0].x * canvas.width + 0.5, s[0].y * canvas.height);
      ctx.stroke();
    }
  };
  const resize = () => {
    if (!canvas.isConnected) return;
    const r = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(r.width * dpr));
    canvas.height = Math.max(1, Math.round(r.height * dpr));
    redraw();
  };
  const pos = (e) => { const r = canvas.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }; };
  canvas.addEventListener('pointerdown', (e) => {
    if (!writable) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    cur = [pos(e)];
    lines.push(cur);
    redraw();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!cur) return;
    e.preventDefault();
    for (const ev of (e.getCoalescedEvents ? e.getCoalescedEvents() : [e])) cur.push(pos(ev));
    redraw();
  });
  const endLine = () => { cur = null; updateGate(); };
  canvas.addEventListener('pointerup', endLine);
  canvas.addEventListener('pointercancel', endLine);
  const clear = () => { lines = []; redraw(); updateGate(); };

  // P1-3 (2026-12-19): 최소 획수 (본보기 획수의 절반 이상, 너무 짧은 점은 획으로 치지 않음)
  const needStrokes = [...word].reduce((s, ch) => s + (strokeData[ch] || []).length, 0);
  const minStrokes = Math.max(1, Math.ceil(needStrokes / 2));
  const realLines = () => lines.filter((s) => s.length > 1 && s.some((p) => Math.hypot((p.x - s[0].x) * perRow, (p.y - s[0].y) * rows) > 0.06));
  let gateBtn = null;
  let gateMsg = null;
  const updateGate = () => {
    if (!gateBtn) return;
    const ok = realLines().length >= minStrokes;
    gateBtn.disabled = !ok;
    if (gateMsg) gateMsg.textContent = ok ? '' : `본보기는 ${needStrokes}획이에요. ${minStrokes}획 이상 쓰면 다음이 열려요`;
  };
  const gated = (b) => { gateBtn = b; updateGate(); requestAnimationFrame(updateGate); return b; };
  let lastCheck = null; // 마지막 '다 썼어요'의 대략 비교 결과 (2차 테스트 반영: 실제로 쓴 것과 스스로 확인만 한 것 구분)

  // P1-3 (2026-12-19): 본보기와 대략 비교 — 쓰는 순서대로 획끼리 맞대어(각 획을 같은 수의 점으로 나눠) 평균 거리를 잰다.
  // 획 수가 다르면 "획 수가 달라요". 획 모양·방향·순서가 크게 다르면 그 획은 안 맞는 것으로 친다. 손글씨 인식이 아니라 대략적인 참고
  const resample = (pts, N) => {
    const d = [0];
    for (let i = 1; i < pts.length; i++) d.push(d[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
    const L = d[d.length - 1] || 1;
    const out = [];
    let j = 0;
    for (let k = 0; k < N; k++) {
      const t = (L * k) / (N - 1);
      while (j < d.length - 2 && d[j + 1] < t) j++;
      const seg = d[j + 1] - d[j] || 1;
      const f = Math.min(1, Math.max(0, (t - d[j]) / seg));
      const a = pts[j], b = pts[Math.min(j + 1, pts.length - 1)];
      out.push({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f });
    }
    return out;
  };
  const roughCheck = () => {
    const N = 16;
    const model = guidePaths.map((p) => {
      const m = /translate\(([\d.]+),([\d.]+)\)/.exec(p.parentNode.getAttribute('transform') || '');
      const ox = m ? +m[1] : 0, oy = m ? +m[2] : 0;
      const L = p.getTotalLength();
      const pts = [];
      for (let k = 0; k < N; k++) { const q = p.getPointAtLength((L * k) / (N - 1)); pts.push({ x: (q.x + ox) / CELL, y: (q.y + oy) / CELL }); }
      return pts;
    });
    const mine = realLines().map((s) => resample(s.map((p) => ({ x: p.x * perRow, y: p.y * rows })), N));
    const strokes = mine.length;
    const TOL = 0.16; // 칸 크기의 16%
    let good = 0;
    if (strokes === model.length) {
      model.forEach((ms, i) => {
        const avg = ms.reduce((s, a, k) => s + Math.hypot(a.x - mine[i][k].x, a.y - mine[i][k].y), 0) / N;
        if (avg < TOL) good++;
      });
    }
    const ok = strokes === model.length && good >= Math.ceil(model.length * 0.75);
    if (judged) return Object.assign({ strokes, good, ok }, writeJudge(model, mine));
    return { strokes, good, ok };
  };
  // v109: 판정하는 글자(JUDGE_CHARS)로만 된 단어에 판정 최소선을 적용 (대충 그은 선은 '씀'으로 남기지 않는다)
  const judged = WRJ && [...word].every((ch) => JUDGE_CHARS().has(ch));
  let fails = 0;
  // P1-3 (2026-12-19): 혼자 쓰기 단서 (소리 + 뜻)
  const info = wordInfo(word);

  if (padResize) window.removeEventListener('resize', padResize);
  padResize = resize;
  window.addEventListener('resize', padResize);

  // 한 단어를 세 화면으로: ① 획순 보기 → ② 흐린 글자 위에 따라 쓰기 → ③ 혼자 써 보고 겹쳐서 스스로 확인
  const pageEl = h('p', { class: 'write-pages small muted' });
  const phaseEl = h('p', { class: 'write-phase' });
  const noteEl = h('p', { class: 'small muted write-note' });
  const btns = h('div', { class: 'write-btns' });
  const btn = (text, cls, onclick) => h('button', { class: `btn${cls ? ' ' + cls : ''}`, onclick }, text);
  const setGuide = (mode) => guide.setAttribute('class', `write-guide${mode ? ' ' + mode : ''}`);
  const showPage = (n, phase, note) => {
    setKids(pageEl, ...['획순 보기', '따라 쓰기', '혼자 쓰기'].map((t, i) =>
      h('span', { class: i + 1 === n ? 'on' : null }, `${i + 1} ${t}`)));
    phaseEl.textContent = phase;
    noteEl.textContent = note;
    modelBox.hidden = n !== 1;
    pad.hidden = n === 1;
    if (n !== 1) requestAnimationFrame(resize);
    window.scrollTo(0, 0);
  };

  const nextWord = () => {
    // match: 본보기와 비슷하게 씀 · self: 썼지만 본보기와 달라 스스로 맞다고 함 · empty: 획이 모자람(잠금이 있어 보통은 없음)
    const status = realLines().length < minStrokes ? 'empty' : lastCheck && lastCheck.ok ? 'match' : 'self';
    (wr.log = wr.log || []).push({ word, status });
    logEvent('write_result', { word, status });
    if (status !== 'empty') wr.done++;
    // 수업에서 쓴 글자(오늘 글자·틀린 단어)도 쓰기 노트와 같은 기록(progress.writes)에 더한다 → 노트에 'N번 씀'
    if (status !== 'empty') { progress.writes = progress.writes || {}; progress.writes[word] = { count: writeCount(word) + 1, at: new Date().toISOString() }; saveProgress(); }
    wr.i++;
    if (wr.i < wr.words.length) renderWriting();
    else leave();
  };
  const page1 = () => {
    gateBtn = null; if (gateMsg) gateMsg.textContent = '';
    showPage(1, '① 획순을 먼저 보세요', '번호 순서대로 한 획씩 그려져요.');
    setKids(btns, btn('따라 쓰러 가기', '', page2));
    setTimeout(playOrder, 300);
  };
  const page2 = () => {
    writable = true; clear(); setGuide('');
    showPage(2, '② 흐린 글자 위에 따라 쓰세요', '번호 순서대로 써요. 휴대폰은 손가락, 컴퓨터는 마우스를 누른 채 움직이면 써져요.');
    setKids(btns, btn('획순', 'secondary', page1), btn('지우기', 'secondary', clear), gated(btn('다음', '', page3)));
  };
  const page3 = () => {
    writable = true; clear(); setGuide('off');
    showPage(3, '③ 이번엔 혼자 써 보세요', info ? [info.meaning && `뜻: ${info.meaning}`, info.reading && `읽기: ${info.reading}`].filter(Boolean).join(' · ') : '');
    if (audioFile) noteEl.append(' ', speakerBtn(audioFile, true));
    setKids(btns, btn('지우기', 'secondary', clear), btn('살짝 보기', 'secondary', () => setGuide(guide.classList.contains('off') ? '' : 'off')), gated(btn('다 썼어요', '', check)));
  };
  const check = () => {
    gateBtn = null; if (gateMsg) gateMsg.textContent = '';
    writable = false; setGuide('compare');
    phaseEl.textContent = '본보기와 겹쳐 봤어요. 맞게 썼나요?';
    noteEl.textContent = '흐린 색이 본보기, 진한 색이 내가 쓴 글씨예요.';
    {
      const r = roughCheck();
      lastCheck = r;
      if (r) {
        phaseEl.textContent = r.ok ? '본보기와 비슷하게 썼어요' : r.strokes !== needStrokes ? `획 수가 달라요 (${r.strokes}획 / 본보기 ${needStrokes}획)` : '본보기와 조금 달라요. 겹쳐 보고 확인해 보세요';
        noteEl.textContent = r.strokes === needStrokes ? `본보기와 비슷한 획 ${r.good}/${needStrokes} · 흐린 색이 본보기, 진한 색이 내 글씨예요` : '번호 순서대로 한 획씩 써 보세요. 흐린 색이 본보기, 진한 색이 내 글씨예요';
        logEvent('write_check', { word, strokes: r.strokes, need: needStrokes, good: r.good, ok: r.ok });
      }
    }
    if (judged) {
      // v107 샘플: 판정 통과 → '본보기와 비슷'으로 기록. 실패 → '맞게 썼어요' 없이 다시 쓰기. 두 번 실패하면 '이번엔 넘어갈게요'(쓴 횟수에 안 셈)
      const r = lastCheck;
      const m = judgeMsg(r, needStrokes, r.strokes);
      r.ok = r.pass;
      phaseEl.textContent = m.head;
      noteEl.textContent = m.note;
      logEvent('write_check', { word, judge: r.pass ? 'pass' : r.why, fails });
      if (!r.pass) {
        fails++;
        setKids(btns, btn('획순', 'secondary', page1), btn('다시 쓰기', '', page3),
          fails >= 2 ? btn('이번엔 넘어갈게요', 'secondary', note ? () => history.back() : skipOne) : null);
        if (fails >= 2) noteEl.textContent = `${m.note}. 넘어가면 쓰기 노트에 '씀'으로 남지 않아요`;
        return;
      }
      fails = 0;
    }
    setKids(btns,btn('다시 쓸래요', 'secondary', page3), note
      ? btn('맞게 썼어요', '', written)
      : btn(wr.i + 1 < wr.words.length ? '맞게 썼어요 · 다음 단어' : '맞게 썼어요', '', nextWord));
  };
  // 쓰기 노트: 맞게 썼으면 횟수를 남기고 '한 번 더 / 다음 글자'
  const written = () => {
    const count = note.onWritten();
    phaseEl.textContent = `잘했어요! 「${word}」를 ${count}번 썼어요`;
    noteEl.textContent = '손에 익을 때까지 몇 번 더 써 봐요.';
    setKids(btns, 
      btn('한 번 더', note.next ? 'secondary' : '', page3),
      note.next ? btn('다음 글자 ›', '', note.next) : btn('노트로', 'secondary', () => history.back()));
  };

  // 쓰기를 마치거나 건너뛰면: 수업 안 쓰기 단계는 수업 끝 처리(틀린 단어 쓰기 → 맛보기 → 결과)로, 수업 뒤 쓰기는 결과로
  function leave() {
    if (padResize) window.removeEventListener('resize', padResize); padResize = null;
    if (wr.inLesson) { session.writing = null; return finishSession(); }
    renderResult();
  }
  // v107 샘플: 판정을 두 번 못 넘은 단어 하나만 건너뛴다 (기록은 'skipped' → 결과 화면 '다음에 해 봐요')
  function skipOne() {
    (wr.log = wr.log || []).push({ word, status: 'skipped' });
    logEvent('write_result', { word, status: 'skipped', judge: 'fail' });
    wr.i++;
    if (wr.i < wr.words.length) renderWriting(); else leave();
  }
  const skip = () => {
    for (const w of wr.words.slice(wr.i)) { (wr.log = wr.log || []).push({ word: w, status: 'skipped' }); logEvent('write_result', { word: w, status: 'skipped' }); }
    leave(); };
  render(
    note
      ? h('div', { class: 'topbar' },
        h('button', { class: 'close', 'aria-label': '쓰기 노트로', onclick: () => history.back() }, '‹'),
        h('div', { class: 'write-title' }, note.title))
      : wr.inLesson
        // 수업 안 쓰기 단계: 수업과 같은 위 칸 (‹ 홈 · 진행 막대 · 숫자). 건너뛰기는 아래 제목 줄 오른쪽
        ? h('div', { class: 'topbar' },
          h('button', { class: 'close home-btn', 'aria-label': '수업 그만두고 홈으로', onclick: quitLesson }, '‹ 홈'),
          h('div', { class: 'bar', role: 'progressbar', 'aria-label': '진행도', 'aria-valuemin': 0, 'aria-valuemax': stepTotal(), 'aria-valuenow': stepTotal() }, brushStroke(100)),
          h('span', { class: 'count strong', 'aria-label': `${stepTotal()}번째 단계, 전체 ${stepTotal()}개` }, h('b', {}, String(stepTotal())), h('small', {}, ` / ${stepTotal()}`)))
      : h('div', { class: 'topbar' },
        h('div', { class: 'write-title' }, wr.today ? '오늘 글자 하나 써 봐요' : `틀린 단어 따라 쓰기 · ${wr.i + 1}/${wr.words.length}`),
        h('button', { class: 'link-btn small', onclick: skip }, '건너뛰기 ›')),
    h('div', { class: 'step write-step' }, // v95: 쓰기 화면은 모두 칸을 아래 버튼 바로 위로
      wr && wr.inLesson ? h('div', { class: 'step-meta small muted write-meta' }, h('span', {}, `${session.day.n}일차 · 오늘 ${unitOf(wr.words[0])} 쓰기`), h('button', { class: 'link-btn small', onclick: skip }, '건너뛰기 ›')) : null,
      pageEl, phaseEl, noteEl, modelBox, pad, (gateMsg = h('p', { class: 'small muted write-gate', role: 'status' }))),
    h('div', { class: 'footer' }, btns));
  page1();
}

// ───────── 오늘 할 수 있게 된 것 (canDo) + 스스로 확인 ─────────
// 기록: progress.completed[n].self = 'can'(해낼 수 있어요) | 'more'(조금 더 연습), selfAt. 예전 기록에는 없으므로 없으면 '안 고름'.
// 맛보기 카드 (P1-1, 2026-12-19): 1-10일차는 "오늘 글자로 읽어 봐요"(그날까지 배운 글자만) + 인사 맛보기,
// 11일차부터는 "보너스 단어"(수업에 없던 단어) + 오늘의 한마디. 먼저 읽어 보고 → 눌러서 읽기·뜻 확인 + 소리. 점수·복습 목록과는 무관
// 인사 따라 말하기 (P1-1, 1-10일차) — 버튼을 누르면 수업의 따라 말하기와 같은 녹음 화면이 카드 안에 열린다.
// 녹음은 기기 안에서만 재생하고 저장·전송하지 않는다. 기록은 이벤트 taster(what: greeting_say)만
function greetSay(day, g) {
  const slot = h('div');
  const note = h('p', { class: 'small muted' }, day.n <= 10 ? '아직 안 배운 글자도 섞여 있어요 — 11일차부터 제대로 배워요.' : '');
  const open = h('button', { class: 'btn secondary', onclick: () => {
    open.remove();
    setKids(slot, speakPanel({
      audio: `tts:${g[0]}`,
      say: g[0],
      onAttempt: (n) => logEvent('taster', { day: day.n, what: 'greeting_say', text: g[0], tries: n }),
      onCheck: (result, tries) => logEvent('taster', { day: day.n, what: 'greeting_say', text: g[0], result, tries }),
      again: true,
    }));
  } }, '따라 말해 보기');
  return h('div', { class: 'taster-say' }, open, slot, note);
}

// 글자 칸 한 줄: 글자 하나에 원고지 칸 하나 (KanjiVG 획 데이터, 없으면 붓글씨 글꼴). 맛보기·완료 화면에서 쓴다
function gridWord(word, { cls = '', fill = .64 } = {}) {
  return h('span', { class: `gword ${cls}`, 'aria-hidden': 'true', style: `--n:${[...word].length}` },
    [...word].map((ch) => h('span', { class: `gcell${/\s/.test(ch) ? ' sp' : ''}` }, /\s/.test(ch) ? null : glyphEl(ch, { fill }))));
}

function tasterBox(day) {
  const t = day.taster;
  if (!t) return null;
  // 낱말: 원고지 칸에 읽어 보고, 누르면 옆 칸에 읽기·뜻이 나온다 (소리도). 채점·복습 목록과는 무관
  const wordBtn = ([jp, reading, meaning]) => {
    const out = h('span', { class: 'tw-out' }, h('span', { class: 'tw-wait' }, '눌러서 확인'));
    const btn = h('button', { class: 'taster-word', 'aria-label': `${jp} — 눌러서 읽기 확인` }, gridWord(jp), out);
    btn.onclick = () => {
      if (audioIndex[jp]) play(`tts:${jp}`);
      if (btn.dataset.open) return;
      btn.dataset.open = '1';
      btn.setAttribute('aria-label', `${jp} ${reading} ${meaning}`);
      out.replaceChildren(h('b', {}, reading), h('small', {}, meaning));
      logEvent('taster', { day: day.n, what: 'word', text: jp });
    };
    return btn;
  };
  const g = t.greeting;
  const early = day.n <= 10; // 히라가나를 배우는 기간 (1-10일차)
  const sec = (title, side) => h('div', { class: 'tp-sec' }, h('h2', {}, title), side ? h('span', {}, side) : null);
  return h('section', { class: 'taster' },
    t.words ? sec(early ? '오늘 글자로 읽어 봐요' : '보너스 단어', '읽어 보고 눌러요') : null,
    t.words ? h('div', { class: 'taster-words' }, t.words.map(wordBtn)) : null,
    t.words ? h('p', { class: 'small muted' }, early ? '지금까지 배운 글자만으로 읽을 수 있는 단어예요.' : '오늘 수업에 없던 단어예요. 먼저 읽어 보고 눌러서 확인하세요.') : null,
    g ? sec(early ? '인사 맛보기' : '오늘의 한마디', '듣고 따라 말해요') : null,
    g ? h('div', { class: 'taster-greet', role: 'img', 'aria-label': g[0] }, gridWord(g[0], { cls: 'greet', fill: .64 })) : null,
    g ? h('p', { class: 'tg-mean' }, h('b', {}, g[1]), h('span', {}, g[2])) : null,
    g && t.situation ? h('p', { class: 'small taster-when' }, h('b', {}, '언제 써요? '), t.situation) : null,
    g && audioIndex[g[0]] ? h('button', { class: 'btn secondary tg-hear', onclick: () => { play(`tts:${g[0]}`); logEvent('taster', { day: day.n, what: 'greeting', text: g[0] }); } }, speakerIcon(), '듣기') : null,
    g && early ? greetSay(day, g) : null, // 1-10일차: 녹음 따라 말해 보기
    g && !early ? h('p', { class: 'small muted' }, '듣고 소리 내어 따라 말해 보세요.') : null);
}

// 맛보기 전용 페이지 (P1-1): 제목·단어·인사가 한 화면에, 아래 버튼 하나로 완료 화면. 단어 누르기는 권하지만 강제하지 않는다
function renderTasterPage() {
  const { day } = session;
  logEvent('taster', { day: day.n, what: 'page_open' });
  const go = () => {
    session.tasterSeen = true;
    logEvent('taster', { day: day.n, what: 'page_next', opened: document.querySelectorAll('.taster-word[data-open]').length });
    renderResult();
  };
  render(h('div', { class: 'taster-page' },
    h('div', { class: 'tp-head' },
      h('div', { class: 'tp-k' }, nothingDone() ? `${day.n}일차 맛보기` : `${day.n}일차 수업 완료`),
      h('h1', {}, '끝내기 전에 잠깐 맛보기'),
      h('p', { class: 'small muted' }, '채점하지 않아요. 가볍게 읽어 보세요.')),
    h('div', { class: 'm-rule' }),
    tasterBox(day),
    h('div', { class: 'footer' }, h('button', { class: 'btn', onclick: go }, '결과 보기 ›'))));
}

function canDoBox(day, results) {
  if (!day.canDo) return null;
  const msg = h('p', { class: 'small muted', role: 'status' });
  const btns = h('div', { class: 'checks', role: 'group', 'aria-label': '스스로 확인' });
  const choose = (self) => {
    const rec = progress.completed[day.n];
    if (rec) { rec.self = self; rec.selfAt = new Date().toISOString(); }
    if (self === 'more') markForPractice(day, results);
    saveProgress();
    // 고른 칸에 붓 체크 (원고지 칸 체크 방식)
    btns.querySelectorAll('button').forEach((b) => { const on = b.dataset.self === self; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); b.querySelector('.sq').replaceChildren(...(on ? [brushCheck()] : [])); });
    msg.textContent = self === 'more'
      ? '좋아요. 내일 수업 전에 짧게 다시 풀어봐요. (다음 일차는 그대로 열려 있어요)'
      : '이 기분으로 다음 일차도 가 봐요.';
  };
  const btn = (self, text) => h('button', { class: 'check-cell', 'data-self': self, 'aria-pressed': 'false', onclick: () => choose(self) }, h('span', { class: 'sq' }), text);
  btns.append(btn('can', '해낼 수 있어요'), btn('more', '조금 더 연습할래요'));
  return h('section', { class: 'cando' },
    h('div', { class: 'small muted' }, '오늘 할 수 있게 된 것'),
    h('p', { class: 'cando-text' }, day.canDo),
    h('div', { class: 'small' }, '스스로 확인해 볼까요?'),
    btns, msg);
}

// '조금 더 연습할래요': 그 일차에서 틀린 문제를 복습 목록 맨 앞으로(priority).
// 틀린 문제가 없으면 그 일차 문제 2개를 복습 목록에 넣는다. 다음 일차는 막지 않는다.
const MORE_PICK = 2;
function markForPractice(day, results) {
  const now = new Date().toISOString();
  // 그 일차의 문제만 (복습일은 복습 범위 일차의 문제). 앞에 나온 다른 일차 복습 문제는 제외
  const from = day.type === 'review' ? day.review.from : day.n;
  const to = day.type === 'review' ? day.review.to : day.n;
  const inDay = (id) => { const e = stepIndex.get(id); return !!e && e.n >= from && e.n <= to; };
  const ids = new Set(results.filter((r) => !r.correct && isScored(r.step) && inDay(r.step.id)).map((r) => r.step.id));
  for (const id of Object.keys(progress.review)) if (inDay(id)) ids.add(id);
  if (!ids.size) {
    const pool = [];
    for (let n = from; n <= to; n++) (days[n - 1].steps || []).filter(isScored).forEach((s) => pool.push(s));
    shuffled(pool).slice(0, MORE_PICK).forEach((s) => {
      // 틀린 적은 없으니 한 번만 맞히면 빠지게 streak 1로 넣는다
      progress.review[s.id] = { tags: s.tags || [], streak: 1, wrongAt: now, priority: true };
    });
    return;
  }
  for (const id of ids) {
    const step = stepIndex.get(id).step;
    progress.review[id] = Object.assign(progress.review[id] || { tags: step.tags || [], streak: 0, wrongAt: now }, { priority: true });
  }
}

// ───────── 결과 ─────────

// 2차 테스트 반영 (2026-12-20): 결과 화면의 쓰기·말하기 통계 — 실제로 한 것, 스스로 확인만 한 것, 건너뛴 것을 나눠 보여 준다
// 2차 테스트 반영 (2026-12-20): 채점 문제를 하나도 풀지 않았고 쓰기·말하기도 실제로 하지 않았는지 (관리자 '결과 ▶'로 건너뛴 경우 등)
function nothingDone() {
  if (session.results.length) return false;
  const wl = (session.writing && session.writing.log) || [];
  const sl = session.speakLog || [];
  return !wl.some((x) => x.status === 'match' || x.status === 'self') && !sl.some((x) => x.status === 'said' || x.status === 'recorded');
}
// 2차 테스트 반영 (2026-12-20): 건너뛴 쓰기·말하기 개수
function skippedCounts() {
  const wl = (session.writing && !session.writing.today && session.writing.log) || []; // v93: 덤으로 쓰는 오늘 글자는 건너뛰어도 '다음에 해 봐요'에 넣지 않는다
  const sl = session.speakLog || [];
  return {
    // 건너뛴 수업 안 쓰기 단계도 '쓰기 N개는 다음에 해 봐요'에 센다 (수업 단계이므로 한 것처럼 보이지 않게)
    write: wl.filter((x) => x.status === 'skipped' || x.status === 'empty').length
      + ((session.writeStep && session.writeStep.log) || []).filter((x) => x.status === 'skipped' || x.status === 'empty').length,
    speak: sl.filter((x) => x.status === 'skipped' || x.status === 'nomic').length,
  };
}
// 2차 테스트 반영 (2026-12-20): 결과 화면 제목 아래 한 줄 — '완벽해요'는 다 맞히고 건너뛴 것도 없을 때만
const PERFECT_LINE = '모두 맞혔어요. 건너뛴 것도 없어요';
function headline(wrongCount) {
  const sk = skippedCounts();
  const later = [sk.speak && `말하기 ${sk.speak}개`, sk.write && `쓰기 ${sk.write}개`].filter(Boolean).join('와 ');
  if (!wrongCount && !later) return PERFECT_LINE;
  if (!wrongCount) return `문제는 모두 맞혔어요. ${later}는 다음에 해 봐요`;
  const what = session.kind === 'practice' ? '복습을' : '수업을';
  return later ? `${what} 마쳤어요. ${later}는 다음에 해 봐요` : `${what} 마쳤어요. 틀린 문제는 다음에 한 번 더 나와요`;
}

function activityLines() {
  const parts = (pairs) => pairs.filter(([, n]) => n).map(([t, n]) => `${t} ${n}`).join(' · ');
  const out = [];
  const ws = session.writeStep && session.writeStep.log;
  if (ws && ws.length) {
    const did = ws.filter((x) => x.status === 'match' || x.status === 'self').length;
    out.push(h('p', { class: 'muted small' }, did ? `오늘 ${unitOf(ws[0].word)} 「${ws[0].word}」를 직접 썼어요 · 쓰기 노트에 '씀'으로 남았어요` : `오늘 ${unitOf(ws[0].word)} 「${ws[0].word}」 쓰기는 건너뛰었어요`));
  }
  const wl = session.writing && session.writing.log;
  if (wl && wl.length) {
    const c = (s) => wl.filter((x) => x.status === s).length;
    const did = c('match') + c('self');
    if (session.writing.today) out.push(h('p', { class: 'muted small' }, did ? `오늘 글자 「${wl[0].word}」를 직접 썼어요` : '오늘 글자 쓰기는 건너뛰었어요'));
    else out.push(h('p', { class: 'muted small' }, did
      ? `틀린 단어 ${wl.length}개 중 ${did}개를 직접 썼어요 (${parts([['본보기와 비슷', c('match')], ['스스로 확인', c('self')]])})`
      : `틀린 단어 ${wl.length}개 쓰기를 건너뛰었어요`,
    did && c('skipped') + c('empty') ? ` · 건너뜀 ${c('skipped') + c('empty')}개` : ''));
  }
  const sl = session.speakLog;
  // 말하기 검증: 항목마다 한 줄 — 한 것과 건너뛴 것을 그대로 (글자 확인은 켠 경우만 덧붙임)
  if (sl && sl.length && session.kind === 'day') {
    const what = { said: '녹음했어요 · 비슷해요', recorded: '녹음했어요', skipped: '건너뜀', nomic: '마이크를 못 써서 넘어감' };
    const heardTxt = { match: ' · 글자 확인: 그대로 들렸어요', diff: ' · 글자 확인: 다르게 들렸어요', none: ' · 글자 확인: 못 알아들음' };
    if (SPX) {
      // v107 샘플(?sp): 한 줄 요약(직접 말한 것 / 건너뛴 것) + 항목마다 목표·들린 글자 나란히. 점수 없음
      const did = sl.filter((x) => x.status === 'said' || x.status === 'recorded').length;
      const sk = sl.filter((x) => x.status === 'skipped').length, nm = sl.filter((x) => x.status === 'nomic').length;
      out.push(h('p', { class: 'speak-sum' }, h('b', {}, `따라 말하기 ${sl.length}개 중 ${did}개를 직접 말했어요`),
        sk ? ` · 건너뜀 ${sk}개` : '', nm ? ` · 마이크를 못 씀 ${nm}개` : ''));
      out.push(h('ul', { class: 'speak-done small' }, sl.map((x) => {
        const didIt = x.status === 'said' || x.status === 'recorded';
        return h('li', { class: didIt ? 'did' : 'not' },
          h('span', { class: 'sd-st' }, didIt ? '말함' : x.status === 'nomic' ? '못 함' : '건너뜀'),
          h('b', { class: 'jp', lang: 'ja' }, x.say || ''),
          didIt && x.heardText ? h('span', { class: 'sd-heard' }, '들린 글자 ', h('b', { class: 'jp', lang: 'ja' }, x.heardText), x.heard === 'match' ? ' · 같음' : ' · 다름')
            : didIt ? h('span', { class: 'sd-heard' }, x.status === 'said' ? '스스로 확인: 비슷해요' : '녹음만 함') : null);
      })));
      return out;
    }
    out.push(h('ul', { class: 'speak-done small' }, sl.map((x) =>
      h('li', { class: x.status === 'said' || x.status === 'recorded' ? 'did' : 'not' },
        '말하기 ', h('b', { class: 'jp', lang: 'ja' }, x.say || ''), ` — ${what[x.status] || ''}${x.heard ? heardTxt[x.heard] : ''}`))));
    return out;
  }
  if (sl && sl.length) {
    const c = (s) => sl.filter((x) => x.status === s).length;
    const did = c('said') + c('recorded');
    out.push(h('p', { class: 'muted small' }, did
      ? `따라 말하기 ${sl.length}개 중 ${did}개를 녹음했어요 (${parts([['비슷해요 확인', c('said')], ['녹음만', c('recorded')]])})`
      : `따라 말하기 ${sl.length}개를 건너뛰었어요`,
    did && c('skipped') ? ` · 건너뜀 ${c('skipped')}개` : '', c('nomic') ? ` · 마이크를 못 써서 넘어감 ${c('nomic')}개` : ''));
  }
  return out;
}

function renderResult() {
  stopAudio();
  // 맛보기 전용 페이지: 완료 기록과 상관없이 나온다 (문제를 안 풀고 결과로 가도). 완료 기록은 finishSession에서 이미 저장됐다(0/0이면 저장 안 함). 한 번 보면 다시 거치지 않는다
  if (session.kind === 'day' && tasterPaged(session.day) && !session.tasterSeen) return renderTasterPage();
  const { kind, day, results, startedAt } = session;
  const total = results.length;
  const correct = results.filter((r) => r.correct).length;
  const secs = Math.round((Date.now() - startedAt) / 1000);
  const low = total > 0 && correct / total < LOW_ACCURACY;
  const reviewLeft = progressSummary(progress).review; // v104: 계정 화면 '남은 복습'과 같은 기준

  let nextMsg = null;
  let moreBox = null; // 하루 하나 더 안내 (통계 바로 아래)
  let moreAct = null; // 그 두 버튼 (아래 고정 칸)
  if (kind === 'practice' && progress.lastResult) {
    progress.lastResult.reviewedAt = new Date().toISOString();
    saveProgress();
  }
  const empty = nothingDone(); // 채점 문제도 쓰기·말하기도 하나도 안 했으면 완료·개방 문구를 쓰지 않는다
  if (kind === 'day' && !empty) {
    const prev = recordDayCompletion();

    if (day.n === days.length) nextMsg = h('p', { class: 'next-msg' }, '30일 코스를 모두 끝냈어요!');
    else if (!prev) {
      const st = dayStatus(day.n + 1);
      if (st === 'open') nextMsg = h('p', { class: 'next-msg' }, `${day.n + 1}일차가 열렸어요`);
      else if (st === 'rest') nextMsg = h('p', { class: 'next-msg' }, `오늘 하루도 성공! ${day.n + 1}일차는 내일 새벽 ${rules().dayStartsAt}시에 열려요. 오늘 하나 더 하고 싶으면 진도판에서 열 수 있어요 (하루 최대 ${rules().dailyNewDays}개)`);
      else if (st === 'tomorrow') nextMsg = h('p', { class: 'next-msg' }, `오늘 ${rules().dailyNewDays}개를 다 했어요. ${day.n + 1}일차는 내일 새벽 ${rules().dayStartsAt}시에 열려요`);
      // 오늘 처음 하나를 끝냈으면 한 번만 고르게 한다: 오늘 하루도 성공!(잠금 유지) / 하루만 더 해볼까?(다음 일차 열기)
      // 창(모달) 대신 결과 화면 안의 고르는 칸으로 (2026-12-23). 통계·자가 점검을 가리지 않는다. 직접 골라야 열리는 규칙은 같다
      if (st === 'rest' && !session.moreAsked) {
        const restMsg = `오늘 하루도 성공! ${day.n + 1}일차는 내일 새벽 ${rules().dayStartsAt}시에 열려요.`;
        // v90: 고르는 버튼은 아래 고정 칸(엄지 자리)으로. 여기엔 안내만 남긴다
        moreBox = h('section', { class: 'more-choice' },
          h('p', {}, h('b', {}, '오늘 하나 더 열 수 있어요'), h('small', {}, `하루 최대 ${rules().dailyNewDays}개. 쉬면 ${day.n + 1}일차는 내일 새벽 ${rules().dayStartsAt}시에 열려요.`)));
        const s = session;
        moreAct = [
          h('button', { class: 'btn secondary', onclick: () => {
            if (session !== s) return;
            session.moreAsked = true; logEvent('more_today', { choice: 'rest', from: 'result' });
            toast(restMsg); history.back();
          } }, '여기까지', h('small', {}, '진도판으로')),
          h('button', { class: 'btn', onclick: () => {
            if (session !== s) return;
            session.moreAsked = true; openOneMore('result');
            renderResult(); window.scrollTo(0, 0);
          } }, '하루만 더', h('small', {}, `${day.n + 1}일차 열기 ›`)),
        ];
        nextMsg = null; // 위 안내와 같은 말이라 한 번만
      }
    }
  }

  const wrong = results.filter((r) => !r.correct);
  // 복습 이유 샘플 (?rv): 이번에 푼 복습 문제가 다음에 언제 나오는지 + 간격 규칙 한 줄
  let rvBox = null;
  // v100: 이번에 푼 복습 문제만 같은 때끼리 묶는다. 묶음 제목의 "N문제" = 그 아래 항목 수 (예전엔 제목 숫자를 복습 목록 전체에서 세어 목록과 안 맞았다)
  if (RVS) {
    const seen = new Set();
    const rows = session.items.filter((it) => it.why && !seen.has(it.step.id) && seen.add(it.step.id)).map((it) => {
      const r = results.find((x) => x.step === it.step);
      if (!r) return null;
      const label = String(it.step.write || r.correctText || it.step.prompt.split('\n')[0]);
      return Object.assign({ label: label.length > 16 ? `${label.slice(0, 15)}…` : label, ok: r.correct }, reviewNext(it.step.id));
    }).filter(Boolean);
    const left = todayReview().length; // 오늘 아직 남은 복습 (홈 숫자와 같다)
    if (rows.length || kind === 'practice') {
      const groups = new Map();
      for (const x of rows.sort((a, b) => a.d - b.d)) { if (!groups.has(x.text)) groups.set(x.text, []); groups.get(x.text).push(x); }
      const first = rows.find((x) => x.d < 999);
      const firstWhen = first && (first.d < 1 ? '오늘' : first.text.replace(/에 (다시|마지막 확인)$/, '').replace(/ (다시|마지막 확인)$/, ''));
      rvBox = h('section', { class: 'rv-next' },
        h('h2', {}, session.early ? '미리 푼 문제예요 · 맞혀도 복습 일정은 그대로예요' // v101
          : first ? `이번에 푼 복습은 ${firstWhen}부터 다시 나와요` : rows.length ? '이번에 푼 복습은 모두 목록에서 빠졌어요' : '복습 목록을 모두 비웠어요'),
        [...groups].map(([text, xs]) => h('div', { class: 'rv-group' },
          h('p', { class: 'rv-when' }, h('b', {}, text), ` · ${xs.length}문제`),
          h('p', { class: 'rv-items', lang: 'ja' }, xs.map((x) => h('span', { class: x.ok ? 'ok' : 'bad' }, x.label))))),
        h('p', { class: 'rv-left' }, left ? `오늘 남은 복습 ${left}개 — 홈에서 이어서 풀 수 있어요` : noReviewText()),
        h('p', { class: 'rv-rule' }, `복습 간격: ${RV_RULE}`));
    }
  }
  const nextOpen = kind === 'day' && day.n < days.length && dayStatus(day.n + 1) === 'open';

  if (empty) {
    render(h('div', { class: 'result' },
      null,
      h('h1', {}, '아직 푼 문제가 없어요'),
      h('p', { class: 'muted' }, kind === 'practice' ? '복습을 끝까지 풀면 결과가 나와요.' : `${day.n}일차 문제를 풀면 완료로 기록돼요.`),
      h('div', { class: 'footer' },
        kind === 'day' ? h('button', { class: 'btn', onclick: () => startDay(day.n, true) }, `${day.n}일차 처음부터`) : null,
        h('button', { class: `btn${kind === 'day' ? ' secondary' : ''}`, onclick: () => history.back() }, '진도판으로'))));
    return;
  }
  const perfect = !wrong.length && headline(0) === PERFECT_LINE;
  // v90 B안: 아래 고정 칸엔 지금 고를 것만 (하루 더 / 다음 일차 / 재시험 / 진도판). "다시 하기"는 본문 끝 글자 버튼
  const back = (label = '진도판으로') => h('button', { class: 'btn secondary', onclick: () => history.back() }, label);
  // v93: [오늘 글자 쓰기 노트] — 결과 화면을 노트로 바꾸므로 노트에서 '‹'를 누르면 진도판(홈)으로 간다
  const shown = kind === 'day' && hasNote(day.n) ? noteShown(day) : [];
  const multi = shown.some((w) => [...w].length > 1);
  const noteBtn = shown.length
    ? h('button', { class: `btn secondary note-go${multi ? ' words' : ''}`, onclick: () => { replaceScreen({ screen: 'note', n: day.n }); renderNote(day.n, true); } },
      h('b', {}, `오늘 ${noteUnit(shown)} 쓰기 노트 ›`), h('small', { class: 'jp', lang: 'ja', 'aria-label': `${shown.join(' ')} — ${shown.some((w) => writeCount(w)) ? `밑줄은 써 본 ${noteUnit(shown)}: ${shown.filter((w) => writeCount(w)).join(' ')}` : '아직 하나도 안 써 봤어요'}` }, shown.map((w) => h('span', { class: writeCount(w) ? 'w-done' : null }, w))))
    : null;
  const actions = h('div', { class: 'footer' }, h('div', { class: 'foot-row' },
    moreAct ? moreAct
      : nextOpen ? [back(), h('button', { class: 'btn', onclick: () => startDay(day.n + 1, true) }, `${day.n + 1}일차 시작 ›`)]
      : session.gateStage ? [back('테스트 안내로'), h('button', { class: 'btn', onclick: () => startGate(session.gateStage, true) }, '다시 시험 보기')]
      : h('button', { class: 'btn', onclick: () => history.back() }, '진도판으로')));
  const redo = kind === 'day' ? h('div', { class: 'res-links' }, h('button', { class: 'link-btn', onclick: () => startDay(day.n, true) }, `${day.n}일차 다시 하기`)) : null;
  // 완료 순간: 오늘 날짜 도장이 큰 원고지 칸에 찍힌다 (홈 진도판 도장과 같은 규칙: n = 일차 번호) + 붓글씨 한마디
  const word = perfect ? ['よく できました', '참 잘했어요', '요쿠 데키마시타'] : ['がんばったね', '애썼어요', '감밧타네'];
  const todayDs = studyDate();
  const td = ymdDate(todayDs);
  const stamp = h('div', { class: 'res-stamp' },
    h('div', { class: 'res-cell', role: 'img', 'aria-label': kind === 'day' ? `${td.getMonth() + 1}월 ${td.getDate()}일 도장` : '복습 끝' },
      sealEl(todayDs, kind === 'day' ? day.n : 0, 'stamp')),
    h('div', { class: 'res-word' }, h('span', { class: 'ja', lang: 'ja' }, word[0]), h('span', { class: 'ko' }, h('b', {}, word[1]), word[2])));
  render(h('div', { class: 'result' },
    h('div', { class: 'res-head' },
      h('span', { class: 'res-k' }, kind === 'practice' ? (session.area ? `${session.area.title} 영역 복습` : session.early ? '미리 복습' : '틀린 문제 복습') : `${day.n}일차 · ${day.title}`),
      h('span', { class: 'res-t' }, `${td.getMonth() + 1}월 ${td.getDate()}일`)),
    h('h1', { class: 'res-title' }, titleSpans(kind === 'practice' ? '복습 끝' : `${day.n}일차 끝`)),
    stamp,
    h('p', { class: 'headline' }, headline(wrong.length)),
    resultStats(results, secs),
    noteBtn, // v93: 점수 바로 아래 (2026-12-23 샘플 1 승인)
    moreBox,
    nextMsg, // v90: 다음 일차 안내도 첫 화면에 (점수 바로 아래)
    // v106: 수업을 끝낸 완료 화면마다 도장판 이미지로 (30일을 다 끝냈으면 '완주')
    SHR && kind === 'day' && session.recorded ? h('button', { class: 'h2-box h2-kana-go h2-share-go res-share', onclick: () => renderShare() }, days.every((d) => isDone(d.n)) ? '완주 도장판 이미지로 남기기 ›' : '도장판 이미지로 남기기 ›') : null,
    ...activityLines(),
    rvBox, // 복습 이유 샘플 (?rv)
    kind === 'day' ? canDoBox(day, results) : null,
    low && reviewLeft
      ? h('section', { class: 'banner' },
        h('div', {}, h('b', {}, '복습 먼저 해볼까요?'), h('div', { class: 'small muted' }, '틀린 문제를 한 번 더 풀면 훨씬 오래 기억나요.')),
        h('button', { class: 'btn', onclick: () => startPractice(true) }, '복습하기'))
      : null,
    wrong.length
      ? h('section', { class: 'res-wrong' },
        h('h2', {}, `틀린 문제 ${wrong.length}개 · 내일부터 수업 앞에 한 번 더 나와요`),
        h('ul', { class: 'review' }, wrong.map((r) =>
          h('li', {},
            h('div', {}, r.step.prompt.split('\n')[0]),
            r.correctText ? h('div', { class: 'muted' }, '정답: ', h('b', { class: 'jp' }, r.correctText)) : null,
            r.note ? h('div', { class: 'muted' }, r.note) : null,
            r.step.tags && r.step.tags.length ? h('div', { class: 'tags' }, r.step.tags.map((t) => h('span', { class: 'tag' }, t))) : null))))
      : null,
    kind === 'practice' && !rvBox ? h('p', { class: 'muted small' }, reviewLeft ? `복습 목록에 ${reviewLeft}문제가 남아 있어요. 1일·3일 뒤 수업 앞에 다시 나오고, 그때 두 번 연속 맞히면 빠져요.` : '복습 목록을 모두 비웠어요!') : null,
    (P21 || testerOn()) && kind === 'day' ? h('button', { class: 'btn secondary send-log-btn', onclick: () => openSendLog('result') }, '테스트 기록 보내기') : null,
    kind === 'day' && session.recorded ? remindCard() : null,
    redo,
    actions));
}

// 완료 화면 숫자 칸 (명조): 글자·뜻 문제 / 짝 맞추기·순서 (연습 점수) / 걸린 시간. 힌트 단계 수는 아래 한 줄
function resultStats(results, secs) {
  const isMain = (r) => r.step.type !== 'match' && r.step.type !== 'order';
  const main = results.filter(isMain);
  const side = results.filter((r) => !isMain(r));
  const ok = (rs) => rs.filter((r) => r.correct).length;
  // v125: 문제마다 '가장 깊은 단계' 하나만 세던 것을, 실제로 본 단계를 모두 센다 (1단계 → 정답 보기 = 1단계 1번 + 정답 보기 1번)
  const used = (r) => r.hintShown || (r.hintLevel ? [r.hintLevel] : r.hinted ? [1] : []);
  const lv = (n) => results.reduce((s, r) => s + used(r).filter((x) => x === n).length, 0);
  const hintQs = results.filter((r) => used(r).length).length;
  const hintParts = [lv(1) && `1단계 ${lv(1)}번`, lv(2) && `2단계 ${lv(2)}번`, lv(3) && `정답 보기 ${lv(3)}번`].filter(Boolean);
  if (hintParts.length) hintParts[hintParts.length - 1] += ` (힌트 쓴 문제 ${hintQs}개)`;
  const min = Math.floor(secs / 60);
  const cell = (big, small, label) => h('div', {}, h('b', {}, big, small ? h('small', {}, small) : null), h('span', {}, label));
  return [
    h('div', { class: 'res-stats' },
      cell(String(ok(main)), ` / ${main.length}`, '글자·뜻 문제'),
      side.length ? cell(String(ok(side)), ` / ${side.length}`, '짝 맞추기·순서 (연습)') : null,
      min ? cell(String(min), secs % 60 ? `분 ${secs % 60}초` : '분', '걸린 시간') : cell(String(secs), '초', '걸린 시간')),
    hintParts.length ? h('p', { class: 'muted small' }, `힌트: ${hintParts.join(' · ')}`) : null,
  ];
}

// 붓으로 그은 체크 (자기점검 칸)
function brushCheck() {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 40 40'); s.setAttribute('aria-hidden', 'true');
  s.innerHTML = '<path d="M6 22 C 10 24, 13 28, 15 33 C 20 22, 28 11, 37 4 L 38 6 C 30 14, 22 25, 16 37 L 13 37 C 11 31, 8 27, 5 24 Z" style="fill:var(--seal)" filter="url(#h2-ink3)"/>';
  return s;
}

// ───────── 코스 불러오기 (단계마다 코스가 다를 수 있다) ─────────
// 일차 파일 경로는 코스 파일이 있는 폴더 기준
async function loadCourseData(file) {
  if (courseCache.has(file)) {
    const cached = courseCache.get(file);
    if (cacheBust) await refillDays(cached); // 다시 시도: 못 받았던 일차만 새로 받기
    return cached;
  }
  const dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/') + 1) : '';
  const c = await fetchJson(`content/${file}`);
  return loadCourseDataSafe(file, dir, c);
}

// 일차 파일을 하나씩 따로 받고 검사한다. 못 받았거나 검사에서 걸린 일차만 "준비 중"(unavailable)으로 막고
// 나머지 일차·홈은 그대로 쓴다. 목차(course.json) 자체가 실패하면 그때만 전체 오류 화면.
function unavailableDay(n, why) {
  return { n, title: '불러오지 못했어요', goal: '', canDo: '', type: 'lesson', estMinutes: 5, steps: [], words: [], unavailable: true, why };
}
async function loadDaySafe(dir, ref, n) {
  try {
    const d = await fetchJson(`content/${dir}${ref.file}`);
    const r = validateDay(d, { expectN: n, label: ref.file });
    if (r.errors.length) throw Object.assign(new Error('검사 오류'), { lines: r.errors.map((x) => `${x.path} ${x.msg}`) });
    return d;
  } catch (e) {
    console.error('[일차 불러오기 실패]', ref.file, e.message, ...(e.lines || []));
    logEvent('load_error', { what: ref.file, detail: [e.message, ...(e.lines || [])].join(' | ').slice(0, 300) });
    return unavailableDay(n, e.message);
  }
}
async function loadCourseDataSafe(file, dir, c) {
  const ds = await Promise.all(c.days.map((ref, i) => loadDaySafe(dir, ref, i + 1)));
  // 일차끼리 얽힌 검사(문제 id 중복·복습일 범위 등)는 정상 일차만으로. 남은 오류가 있으면 전체 오류(드묾)
  // 소리 누락은 검사기(check.html)에서 잡고, 앱은 구조 오류만 막는다
  const { errors, warnings } = validateCourse(c, ds.map((d) => (d.unavailable ? null : d)));
  warnings.forEach((w) => console.warn('[콘텐츠 경고]', w.path, w.msg));
  const bad = new Set(ds.filter((d) => d.unavailable).map((d) => d.n));
  const rest = errors.filter((x) => !/^course\.days\[(\d+)\]$/.test(x.path) || !bad.has(Number(/\d+/.exec(x.path)[0]) + 1));
  if (rest.length) {
    const e = new Error('콘텐츠에 오류가 있어요');
    e.lines = rest.map((x) => `${x.path}\n  ${x.msg}`);
    throw e;
  }
  const data = { course: c, days: ds, file, dir };
  courseCache.set(file, data);
  return data;
}
async function refillDays(data) {
  for (const [i, d] of data.days.entries()) {
    if (!d.unavailable) continue;
    const nd = await loadDaySafe(data.dir, data.course.days[i], i + 1);
    data.days[i] = nd;
    if (data.days === days && nd.type === 'lesson') for (const s of nd.steps) stepIndex.set(s.id, { step: s, n: nd.n });
  }
}
// "준비 중" 일차 하나만 다시 받기 (저장본 건너뜀). 성공하면 진도판을 다시 그린다
let retrying = false;
async function retryDay(n) {
  const data = [...courseCache.values()].find((x) => x.days === days);
  if (!data || retrying) return;
  retrying = true;
  toast('다시 불러오는 중…');
  cacheBust = Date.now();
  const d = await loadDaySafe(data.dir, data.course.days[n - 1], n);
  retrying = false;
  if (d.unavailable) return toast('아직 불러오지 못했어요. 잠시 후 다시 시도해 주세요');
  days[n - 1] = d;
  if (d.type === 'lesson') for (const s of d.steps) stepIndex.set(s.id, { step: s, n });
  toast(`${n}일차를 불러왔어요`);
  renderHome();
}

function useCourse(data) {
  course = data.course;
  days = data.days;
  stepIndex.clear();
  for (const d of days) if (d.type === 'lesson') for (const s of d.steps) stepIndex.set(s.id, { step: s, n: d.n });
  progress = loadProgress();
}

// 단계의 (첫) 코스를 현재 코스로. 코스가 없는(준비 중) 단계면 false
async function ensureStageCourse(stage) {
  if (!stage.courses.length) return false;
  const ref = stage.courses[0];
  if (!course || course.id !== ref.id) useCourse(await loadCourseData(ref.file));
  return true;
}

// ───────── 단계 목록 ─────────
let stageNoteFor = null; // 잠긴 이유를 펼쳐 보여 주는 단계 id

function courseDoneText(ref) {
  if (course && course.id === ref.id) return `${days.filter((d) => isDone(d.n)).length} / ${days.length}일 완료`;
  let n = 0;
  try { n = Object.keys((JSON.parse(localStorage.getItem(progressKey(ref.id))) || {}).completed || {}).length; } catch (_) { /* 기록 없음 */ }
  const cached = courseCache.get(ref.file);
  try { const c = (JSON.parse(localStorage.getItem(progressKey(ref.id))) || {}).completed || {}; if (cached) n = Object.keys(c).filter((k) => cached.days.some((d) => d.n === +k)).length; } catch (_) { /* 기록 없음 */ } // v103: 지금 코스와 같은 기준 (코스에 있는 일차만)
  return cached ? `${n} / ${cached.days.length}일 완료` : `${n}일 완료`;
}

// ───────── 단어장 (2026-12-24 샘플 승인 → v102 기본, 뜻 가리기 추가) ─────────
// 끝낸 일차의 수업 단어(days[].words 중 뜻이 있는 것)와 맛보기 단어(taster.words)를 일차 순으로 모은다. 안 끝낸 일차는 보이지 않는다.
// 단어를 누르면 소리. 일차마다 끊고, 일차 제목은 스크롤해도 위에 붙어 있게.
const WBS = true; // v102: 샘플 승인 → 기본
// 같은 단어는 한 번만 센다 (v103 기준, 홈·부제·목록·일차 머리 숫자가 모두 이 목록에서 나온다):
//  - 끝낸 일차 어딘가에서 수업 단어로 배웠으면 수업 단어로, 처음 배운 일차에 둔다
//  - 맛보기로만 봤으면 처음 본 일차에 맛보기로 둔다
// 복습일(5·10…일차)도 맛보기 단어가 있어서 넣는다 (v102까지는 빠져 있었음). 새 단어가 없는 날은 이유 한 줄
function wordbookDays() {
  const done = days.filter((d) => (d.type === 'lesson' || d.type === 'review') && isDone(d.n));
  const own = (d) => (d.type === 'lesson' && Array.isArray(d.words) ? d.words : []);
  const lessonWords = new Set(done.flatMap((d) => own(d).filter((w) => w && w[2]).map((w) => w[0])));
  const seen = new Set();
  return done.map((d) => {
    const take = (list, taster) => (Array.isArray(list) ? list : [])
      .filter((w) => w && w[0] && w[2] && !(taster && lessonWords.has(w[0])) && !seen.has(w[0]) && seen.add(w[0]))
      .map((w) => ({ jp: w[0], read: w[1] || '', ko: w[2], taster }));
    const items = [...take(own(d), false), ...take(d.taster && d.taster.words, true)];
    const note = d.type === 'review'
      ? `복습하는 날이라 새 수업 단어는 없어요${items.length ? ' · 맛보기 단어만 모았어요' : ''}`
      : !items.length ? '이 날 단어는 앞 일차에 이미 모여 있어요' : null;
    return { d, items, note };
  });
}
// v102 뜻 가리기: 켜면 뜻·읽기 자리를 가리고, 줄을 누르면 그 줄만 뜻이 보이며 소리가 난다 (외웠는지 스스로 확인).
// 켜짐 여부는 이 화면을 보는 동안만 기억한다 (저장하지 않음)
let wbHide = false;
// v107 샘플(?wbx): 틀린 적 있는 단어 — 그 단어를 쓰는 문제(step.write, 또는 정답 보기)를 한 번이라도 틀렸으면.
// 아직 복습·마지막 확인 목록에 남아 있으면 '복습 중'. 새 기록은 만들지 않고 있는 기록(stats·review·recheck)만 읽는다
// 문제와 단어 잇기: 문제 소리가 그 단어(tts:단어)이거나, 정답·따라 쓸 단어가 그 단어이거나, 문제 글에 「단어」로 나오면
function wrongWordMap(words) {
  const m = new Map();
  const set = new Set(words);
  for (const [id, e] of stepIndex) {
    const st = progress.stats && progress.stats[id];
    const open = !!(progress.review[id] || progress.recheck[id]);
    if (!open && !(st && st.n > st.ok)) continue;
    const s = e.step;
    const cands = [s.write, typeof s.audio === 'string' && s.audio.startsWith('tts:') ? s.audio.slice(4) : null,
      Array.isArray(s.items) && typeof s.answer === 'number' ? s.items[s.answer] : null,
      ...(Array.isArray(s.answer) ? s.answer : []),
      ...[...String(s.prompt || '').matchAll(/「([^」]+)」/g)].map((x) => x[1])];
    for (const w of cands) if (w && set.has(w)) m.set(w, (m.get(w) || false) || open);
  }
  return m;
}
const hira = (s) => String(s).replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
function renderWordbook(fromPop) {
  session = null;
  stopAudio();
  if (!fromPop) pushScreen({ screen: 'wordbook' });
  const groups = wordbookDays();
  const all = groups.flatMap((g) => g.items);
  const nT = all.filter((w) => w.taster).length;
  const wrongs = WBX ? wrongWordMap(all.map((w) => w.jp)) : new Map();
  const nW = all.filter((w) => wrongs.has(w.jp)).length;
  const row = (w) => {
    const file = audioFileFor(`tts:${w.jp}`);
    const label = (shown) => `${w.jp}${shown ? ` ${w.read} ${w.ko}` : ', 뜻 가림'}${w.taster ? ', 맛보기 단어' : ''}${shown ? (file ? ', 눌러서 소리 듣기' : ', 소리 준비 중') : ', 눌러서 뜻 보기'}`;
    const ko = h('span', { class: 'wb-ko' }, h('b', {}, w.ko), h('small', {}, w.read));
    const key = hira([w.jp, w.read, w.ko].join(' ')).toLowerCase();
    return h('button', {
      class: `wb-row${[...w.jp].length > 6 ? ' long' : ''}${w.taster ? ' taster' : ''}${file ? '' : ' no-sound'}${wbHide ? ' masked' : ''}`,
      'data-key': key, 'data-wrong': wrongs.has(w.jp) ? '1' : '',
      'aria-label': label(!wbHide),
      onclick: (e) => {
        const b = e.currentTarget;
        if (b.classList.contains('masked')) { b.classList.remove('masked'); b.classList.add('shown'); b.setAttribute('aria-label', label(true)); }
        if (!file) return toast('이 단어는 소리를 준비 중이에요');
        document.querySelectorAll('.wb-row.playing').forEach((x) => x.classList.remove('playing'));
        b.classList.add('playing');
        play(`tts:${w.jp}`);
      },
    },
    h('span', { class: 'wb-jp', lang: 'ja' }, w.jp),
    ko,
    h('span', { class: 'wb-mask', 'aria-hidden': 'true' }, '눌러서 뜻 보기'),
    w.taster ? h('span', { class: 'wb-tag' }, '맛보기') : null,
    WBX && wrongs.has(w.jp) ? h('span', { class: `wb-tag wrong${wrongs.get(w.jp) ? ' open' : ''}` }, wrongs.get(w.jp) ? '복습 중' : '틀렸던') : null,
    h('span', { class: 'wb-play', 'aria-hidden': 'true' }, file ? '▶' : '–'));
  };
  const toggle = all.length ? h('button', {
    class: `h2-box wb-toggle${wbHide ? ' solid' : ''}`, 'aria-pressed': String(wbHide),
    onclick: () => { wbHide = !wbHide; const y = scrollY; renderWordbook(true); window.scrollTo(0, y); },
  }, wbHide ? '뜻 모두 보기' : '뜻 가리기') : null;
  // v107 샘플(?wbx): 검색(일본어·읽기·뜻) + 틀린 단어만 보기. 다시 그리지 않고 줄을 숨겼다 보였다 한다 (입력 중 자판이 닫히지 않게)
  const findIn = h('input', { type: 'search', class: 'wb-search', placeholder: '단어·읽기·뜻으로 찾기', 'aria-label': '단어 찾기', enterkeyhint: 'search' });
  const wrongBtn = h('button', { class: 'h2-box wb-wrong', 'aria-pressed': 'false', disabled: !nW }, `틀린 단어만 ${nW}`);
  const findMsg = h('p', { class: 'wb-find-msg small muted', role: 'status' });
  const wbFind = h('div', { class: 'wb-find' }, h('div', { class: 'wb-find-row' }, findIn, wrongBtn), findMsg);
  const applyFind = () => {
    const q = hira(findIn.value.trim()).toLowerCase();
    const onlyWrong = wrongBtn.getAttribute('aria-pressed') === 'true';
    let shown = 0;
    document.querySelectorAll('.wb-day').forEach((sec) => {
      let n = 0;
      sec.querySelectorAll('.wb-row').forEach((r) => { const ok = (!q || r.dataset.key.includes(q)) && (!onlyWrong || r.dataset.wrong); r.hidden = !ok; if (ok) n++; });
      sec.hidden = (q || onlyWrong) && !n;
      // 찾는 중에는 일차 머리 숫자도 '찾음 N / 전체'로 (보이는 줄 수와 숫자가 어긋나지 않게)
      const hs = sec.querySelector('.wb-head small');
      if (hs) { hs.dataset.all = hs.dataset.all || hs.textContent; hs.textContent = q || onlyWrong ? `찾음 ${n} / ${hs.dataset.all}` : hs.dataset.all; }
      shown += n;
    });
    findMsg.textContent = q || onlyWrong ? (shown ? `${shown}개 찾았어요` : onlyWrong && !q ? '틀린 단어가 없어요' : '찾는 단어가 없어요. 배운 단어만 모여 있어요') : '';
  };
  findIn.addEventListener('input', applyFind);
  wrongBtn.onclick = () => { wrongBtn.setAttribute('aria-pressed', String(wrongBtn.getAttribute('aria-pressed') !== 'true')); wrongBtn.classList.toggle('solid'); applyFind(); };
  render(
    h('div', { class: 'topbar' },
      h('button', { class: 'close', 'aria-label': '뒤로', onclick: () => history.back() }, '‹'),
      h('b', { class: 'screen-title' }, '단어장')),
    all.length
      ? h('div', { class: 'wb-top' },
        h('p', { class: 'wb-sum' }, h('b', {}, String(all.length)), '개 모았어요', h('small', {}, `수업 ${all.length - nT} · 맛보기 ${nT}`)),
        toggle)
      : h('p', { class: 'wb-sum' }, '1일차를 끝내면 그날 단어가 여기에 모여요.'),
    WBX && all.length ? wbFind : null,
    all.length ? speedRow() : null,
    all.length ? h('p', { class: 'wb-help' }, wbHide ? '일본어만 보고 뜻을 떠올린 뒤, 줄을 눌러 맞는지 확인해 보세요.' : '누르면 소리가 나와요. 뜻 가리기로 외웠는지 확인해 볼 수 있어요.') : null,
    groups.map((g) => h('section', { class: `wb-day${g.items.length ? '' : ' empty'}`, 'aria-label': `${g.d.n}일차 단어 ${g.items.length}개${g.note ? `. ${g.note}` : ''}` },
      h('h2', { class: 'wb-head' }, h('span', {}, h('b', {}, `${g.d.n}일차`), ` ${g.d.title}`), h('small', {}, g.items.length ? `${g.items.length}개` : '새 단어 없음')),
      g.note ? h('p', { class: 'wb-note' }, g.note) : null,
      g.items.map(row))));
}

// ───────── 도장판 공유 이미지 (개선 8번, 2026-12-24 샘플 승인 → v105 기본) ─────────
// 기기 안에서 캔버스로 한 장(1080×1350)을 그린다. 서버에 올리지 않는다. 이름·이메일 같은 개인정보는 넣지 않는다.
// 원고지 배경 + 30칸 진도판(끝낸 날은 그날 날짜 도장, 홈 도장과 같은 기울기·농도 규칙) + 앱 이름 + 시작·완료 날짜
const SHR = true; // v105: 샘플 승인 → 기본
const SHARE_W = 1080, SHARE_H = 1350;
const SH_INK = '#1b1713', SH_PAPER = '#f8f4ec', SH_SEAL = '#c9241a';
function shareFacts() {
  const done = days.filter((d) => isDone(d.n));
  const dates = done.map((d) => studyDate(progress.completed[d.n].firstAt || progress.completed[d.n].at)).sort();
  const md = (ds) => { const t = ymdDate(ds); return `${t.getFullYear()}. ${t.getMonth() + 1}. ${t.getDate()}.`; };
  const all = done.length === days.length;
  const last = done.length ? Math.max(...done.map((d) => d.n)) : 0;
  return {
    done, all, last,
    head: all ? `${days.length}일을 다 걸었어요` : `${last}일차까지 왔어요`,
    sub: all ? `${md(dates[0])} 시작 · ${md(dates[dates.length - 1])} 완주` : `${done.length} / ${days.length}일 · ${md(dates[0])} 시작`,
  };
}
async function drawShareCanvas() {
  await Promise.all(['48px HomeBrushKo', '800 40px HomeMincho'].map((f) => document.fonts.load(f).catch(() => null)));
  const f = shareFacts();
  const c = document.createElement('canvas');
  c.width = SHARE_W; c.height = SHARE_H;
  const g = c.getContext('2d');
  // 종이 + 원고지 칸 (옅은 인주색 가는 선)
  g.fillStyle = SH_PAPER; g.fillRect(0, 0, SHARE_W, SHARE_H);
  g.strokeStyle = 'rgba(201,36,26,.16)'; g.lineWidth = 2;
  for (let x = 60; x <= SHARE_W - 60; x += 48) { g.beginPath(); g.moveTo(x, 60); g.lineTo(x, SHARE_H - 60); g.stroke(); }
  for (let y = 60; y <= SHARE_H - 60; y += 48) { g.beginPath(); g.moveTo(60, y); g.lineTo(SHARE_W - 60, y); g.stroke(); }
  g.strokeStyle = SH_INK; g.lineWidth = 4; g.strokeRect(60, 60, SHARE_W - 120, SHARE_H - 120);
  // 앱 이름 (붓글씨 = 제목), 한 줄 (또렷한 글씨)
  const pad = (y, h) => { g.fillStyle = SH_PAPER; g.fillRect(100, y, SHARE_W - 200, h); };
  pad(96, 200);
  g.fillStyle = SH_INK; g.textBaseline = 'alphabetic'; g.textAlign = 'left';
  g.font = '92px HomeBrushKo, serif'; g.fillText(course.title, 110, 200);
  g.font = '800 52px system-ui, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif'; g.fillText(f.head, 112, 272);
  // 30칸 진도판 (5열 × 6줄)
  const cell = 140, bx = (SHARE_W - cell * 5) / 2, by = 318;
  pad(by - 6, cell * 6 + 12);
  g.strokeStyle = 'rgba(201,36,26,.55)'; g.lineWidth = 2;
  for (let i = 1; i < 5; i++) { g.beginPath(); g.moveTo(bx + i * cell, by); g.lineTo(bx + i * cell, by + cell * 6); g.stroke(); }
  for (let j = 1; j < 6; j++) { g.beginPath(); g.moveTo(bx, by + j * cell); g.lineTo(bx + cell * 5, by + j * cell); g.stroke(); }
  g.strokeStyle = SH_INK; g.lineWidth = 4; g.strokeRect(bx, by, cell * 5, cell * 6);
  days.forEach((d, i) => {
    const x = bx + (i % 5) * cell, y = by + Math.floor(i / 5) * cell;
    g.fillStyle = 'rgba(27,23,19,.7)'; g.font = '700 26px system-ui, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif'; g.textAlign = 'left'; g.textBaseline = 'top';
    g.fillText(String(d.n), x + 12, y + 10);
    const rec = progress.completed[d.n];
    if (!rec) return;
    const ds = studyDate(rec.firstAt || rec.at);
    const tilt = [-9, 5, -3, 11, -6, 2, -12, 7][d.n % 8] * Math.PI / 180;
    const ink = [.97, .8, .9, .74, .93, .85][d.n % 6];
    g.save();
    g.translate(x + cell / 2 + ((d.n * 7) % 5 - 2) * 2, y + cell * 0.54 + ((d.n * 3) % 5 - 2) * 2);
    g.rotate(tilt); g.globalAlpha = ink;
    const r = cell * 0.37;
    g.strokeStyle = SH_SEAL; g.lineWidth = 7; g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.stroke();
    g.lineWidth = 2.5; g.beginPath(); g.arc(0, 0, r - 9, 0, Math.PI * 2); g.stroke();
    g.fillStyle = SH_SEAL; g.font = '800 56px HomeMincho, serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(String(ymdDate(ds).getDate()), 0, 4);
    g.restore();
  });
  // 아래: 날짜 + 앱 이름 작게
  pad(by + cell * 6 + 20, 116);
  g.fillStyle = SH_INK; g.textAlign = 'left'; g.textBaseline = 'alphabetic';
  g.font = '700 34px system-ui, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif'; g.fillText(f.sub, 112, by + cell * 6 + 70);
  g.fillStyle = 'rgba(27,23,19,.75)'; g.font = '500 28px system-ui, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
  g.fillText('한국인 왕초보를 위한 30일 일본어', 112, by + cell * 6 + 116);
  return c;
}
let shareUrl = null;
async function renderShare(fromPop) {
  session = null;
  stopAudio();
  if (!fromPop) pushScreen({ screen: 'share' });
  const f = shareFacts();
  const box = h('div', { class: 'share-img' }, h('p', { class: 'small' }, '이미지를 만드는 중…'));
  const msg = h('p', { class: 'share-msg small', 'aria-live': 'polite' });
  const saveBtn = h('button', { class: 'btn', disabled: true }, '이미지 저장하기');
  const sendBtn = h('button', { class: 'btn secondary', disabled: true }, '공유하기'); // v106: 늘 보인다. 공유가 안 되는 기기에서는 저장으로 안내
  render(
    h('div', { class: 'topbar' },
      h('button', { class: 'close', 'aria-label': '뒤로', onclick: () => history.back() }, '‹'),
      h('b', { class: 'screen-title' }, '도장판 이미지')),
    h('p', { class: 'share-lead' }, f.all ? '30일 도장판을 한 장으로 남겨요.' : `${f.head}. 지금까지 찍은 도장을 한 장으로 남겨요.`),
    box,
    h('p', { class: 'share-note small' }, '이 기기 안에서 만든 그림이에요. 이름·이메일은 들어가지 않고, 어디에도 올라가지 않아요.'),
    msg,
    h('div', { class: 'footer share-btns' }, sendBtn, saveBtn));
  if (!f.done.length) { setKids(box, h('p', { class: 'small' }, '1일차를 끝내면 첫 도장이 찍혀요.')); return; }
  const c = await drawShareCanvas();
  const blob = await new Promise((ok) => c.toBlob(ok, 'image/png'));
  if (shareUrl) URL.revokeObjectURL(shareUrl);
  shareUrl = URL.createObjectURL(blob);
  const name = `ja30-dojang-${f.all ? 'complete' : `day${f.last}`}.png`;
  setKids(box, h('img', { src: shareUrl, alt: `${course.title} 도장판. ${f.head}. ${f.sub}`, width: SHARE_W, height: SHARE_H }));
  saveBtn.disabled = false;
  saveBtn.onclick = () => {
    const a = h('a', { href: shareUrl, download: name });
    document.body.append(a); a.click(); a.remove();
    logEvent('share', { what: 'save', all: f.all, days: f.done.length });
    msg.textContent = '저장했어요. 휴대폰에서는 다운로드나 사진 앱에서 찾을 수 있어요.';
  };
  const file = new File([blob], name, { type: 'image/png' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    sendBtn.disabled = false;
    sendBtn.onclick = async () => {
      try {
        await navigator.share({ files: [file], title: course.title });
        logEvent('share', { what: 'sheet', all: f.all, days: f.done.length });
      } catch (e) { if (!e || e.name !== 'AbortError') msg.textContent = '공유를 열지 못했어요. [이미지 저장하기]로 저장한 뒤 메시지 앱에서 사진으로 보내 주세요.'; }
    };
  } else {
    // 그림 파일 공유를 못 하는 기기·브라우저 (대부분의 PC 브라우저 등): 버튼은 두고, 누르면 저장으로 안내
    sendBtn.disabled = false;
    sendBtn.onclick = () => {
      logEvent('share', { what: 'no_sheet', all: f.all, days: f.done.length });
      msg.textContent = '이 브라우저에서는 바로 보내기가 안 돼요. [이미지 저장하기]로 저장한 뒤 메시지 앱에서 사진으로 보내 주세요.';
    };
  }
}

// ───────── 가나표 (개선 5번, 2026-12-23 샘플 승인 → v99 기본) ─────────
// 히라가나를 행 단위 원고지 격자로. 배운 글자(그 글자를 배우는 일차를 끝냄) 먹색 진하게, 아직 옅게, 오늘 끝낸 일차의 글자는 인주 테두리.
// 글자를 누르면 아래 칸에 읽는 법·소리 듣기·쓰기 노트 바로 가기. 가타카나는 아래에 옅게 (30일은 맛보기뿐)
const KNS = true; // v99: 샘플 승인 → 기본
const KANA_ROWS = [ // [행 이름, 다섯 칸(빈 칸은 null), 읽는 법]
  ['あ', 'あいうえお', '아 이 우 에 오'], ['か', 'かきくけこ', '카 키 쿠 케 코'], ['さ', 'さしすせそ', '사 시 스 세 소'],
  ['た', 'たちつてと', '타 치 츠 테 토'], ['な', 'なにぬねの', '나 니 누 네 노'], ['は', 'はひふへほ', '하 히 후 헤 호'],
  ['ま', 'まみむめも', '마 미 무 메 모'], ['や', 'や_ゆ_よ', '야 _ 유 _ 요'], ['ら', 'らりるれろ', '라 리 루 레 로'],
  ['わ', 'わ___を', '와 _ _ _ 오'], ['ん', 'ん____', '응 _ _ _ _'],
];
const KANA_DAKU = [
  ['が', 'がぎぐげご', '가 기 구 게 고'], ['ざ', 'ざじずぜぞ', '자 지 즈 제 조'], ['だ', 'だぢづでど', '다 지 즈 데 도'],
  ['ば', 'ばびぶべぼ', '바 비 부 베 보'], ['ぱ', 'ぱぴぷぺぽ', '파 피 푸 페 포'],
];
const toKata = (ch) => String.fromCharCode(ch.charCodeAt(0) + 0x60);

// ───────── 한국어 대조 설명 (v107 샘플 ?kr) ─────────
// 한국인 왕초보가 자주 헷갈리는 글자 짝: 다른 곳 하나만 짚는 한 줄 (오답 피드백·가나표에서 같이 쓴다)
const CONFUSE_GROUPS = [
  // v107 9개 + v109 8개 (いこ·さち·しつ·たな·けは·くへ·まほ·うら). 순서는 배우는 순서. 검수 기록: docs/대조설명-검수.md
  ['あお', 'お는 오른쪽 위에 따로 찍는 점이 있어요.'],
  ['いこ', 'い는 두 획이 좌우로 서 있고, こ는 두 획이 위아래로 누워 있어요.'],
  ['さき', 'き는 가로선이 두 개, さ는 하나예요.'],
  ['さち', 'さ와 ち는 좌우가 뒤집힌 것처럼 닮았어요. 아래를 보세요 — さ는 아래 획을 따로 짧게 긋고, ち는 이어진 획이 오른쪽으로 크게 불룩해요.'],
  ['しつ', 'し는 위에서 내려와 오른쪽으로 휘고, つ는 왼쪽에서 가로로 가다 아래로 휘어요.'],
  ['たな', 'た와 な는 왼쪽 반이 같아요. 오른쪽이 た는 こ 같은 두 획, な는 점 하나와 아래 고리예요.'],
  ['けは', 'け와 は는 왼쪽 세로선이 같아요. け는 오른쪽 획이 길게 내려와 끝나고, は는 아래에 고리가 있어요.'],
  ['はほ', 'ほ는 오른쪽 가로선이 두 개이고 세로선이 위로 튀어나오지 않아요. は는 가로선 하나에 세로선이 위로 튀어나와요.'],
  ['くへ', 'く는 왼쪽으로 꺾인 < 모양, へ는 위로 솟은 ^ 모양이에요.'],
  ['ぬめ', 'ぬ는 끝에 작은 고리가 있고, め는 고리 없이 끝나요.'],
  ['まほ', 'ま와 ほ는 오른쪽(가로선 둘 + 아래 고리)이 같아요. ほ는 왼쪽에 세로선이 하나 더 있고, ま는 세로선이 위로 튀어나와요.'],
  ['ねれわ', 'ね·れ·わ는 왼쪽 세로획이 같아요. 오른쪽 끝을 보세요 — ね는 작은 고리, れ는 밖으로 차올림, わ는 고리 없이 둥글게 끝나요.'],
  ['るろ', 'る는 끝에 작은 고리가 있고, ろ는 고리 없이 끝나요.'],
  ['いり', 'り는 오른쪽 획이 왼쪽보다 길게 내려와요.'],
  ['うら', 'う와 ら는 위의 짧은 획이 같아요. う는 아래 획이 바로 오른쪽으로 둥글게 돌고, ら는 왼쪽에서 세로로 먼저 내려온 뒤 돌아요.'],
  ['シツ', 'シ는 점이 왼쪽에 세로로, ツ는 위에 가로로 놓여요. 마지막 획도 シ는 아래에서 위로, ツ는 위에서 아래로 그어요.'],
  ['ソン', 'ン은 점이 왼쪽에 눕고 긴 획을 아래에서 위로, ソ는 점이 위에 서고 긴 획을 위에서 아래로 그어요.'],
];
// 소리 대조 (낱말끼리 다를 때): [규칙, 카드용 예, 들어 볼 낱말] — 오답 한 줄에서는 예 대신 그 문제의 두 낱말을 붙인다
const SOUND_NOTES = {
  sokuon: ['작은 っ는 소리 없이 한 박자 쉬어요. 한국어 받침 ㅅ처럼 짧게 끊겨요', 'きて 키테 / きって 킷테', ['きて', 'きって']],
  long: ['길게 끄는 소리도 한 박자예요. 짧게 말하면 다른 낱말이 돼요', 'おばさん 아주머니 / おばあさん 할머니', ['おばさん', 'おばあさん']],
  n: ['ん은 혼자서 한 박자를 차지해요. 뒤 소리에 따라 ㅁ·ㄴ·ㅇ처럼 들려요', 'せんせい는 せ·ん·せ·い 네 박자', ['せんせい']],
  youon: ['작은 ゃ·ゅ·ょ는 앞 글자와 합쳐 한 소리예요', 'きゃ 캬 / きや 키야', ['きゃ', 'きや']],
  daku: ['점 두 개(゛)가 붙으면 탁한 소리, 동그라미(゜)는 ㅍ 소리예요', 'か 카 · が 가 · は 하 · ば 바 · ぱ 파', ['か', 'が', 'は', 'ば', 'ぱ']],
  // v109 추가
  jizu: ['ぢ·づ는 じ·ず와 소리가 같아요. 낱말에는 대부분 じ·ず를 써요', 'ぢ 지 = じ 지 · づ 즈 = ず 즈', ['じ', 'ぢ', 'ず', 'づ']],
  spell: ['えい·おう로 적힌 소리는 보통 길게 읽어요', 'せんせい 센세- · がっこう 각코-', ['せんせい', 'がっこう']],
  particle: ['조사로 쓸 때 は는 와, へ는 에, を는 오로 읽어요', 'わたしは 와타시와', ['わたしは']],
};
const noteText = (k, a, b) => `${SOUND_NOTES[k][0]} — ${a ? `${a} / ${b}` : SOUND_NOTES[k][1]}.`;
const undaku = (s) => s.normalize('NFD').replace(/[\u3099\u309a]/g, '').normalize('NFC');
let readToKana = null;
// 오답 한 줄: 정답과 고른 답이 무엇 때문에 헷갈리는지. 모르면 null
function confuseLine(correct, picked) {
  if (!correct || !picked || correct === picked) return null;
  if (!readToKana) {
    readToKana = new Map();
    for (const [, chars, reads] of KANA_ROWS.concat(KANA_DAKU)) reads.split(' ').forEach((r, i) => { if (r !== '_' && chars[i] !== '_' && !readToKana.has(r)) readToKana.set(r, chars[i]); });
  }
  // 보기가 한국어 읽기(예: 네·레·와)면 그 읽기의 글자로 바꿔 비교
  const a = readToKana.get(correct) || correct, b = readToKana.get(picked) || picked;
  if (!/^[ぁ-んァ-ヶー]+$/.test(a) || !/^[ぁ-んァ-ヶー]+$/.test(b)) return null;
  const A = [...a], B = [...b];
  if (A.length === B.length) {
    const diff = A.map((c, i) => [c, B[i]]).filter(([x, y]) => x !== y);
    if (diff.length === 1) {
      const [x, y] = diff[0];
      const g = CONFUSE_GROUPS.find(([cs]) => cs.includes(x) && cs.includes(y));
      if (g) return g[1];
      if (undaku(x) === undaku(y)) return noteText('daku', a, b);
    }
  }
  const strip = (s, re) => s.replace(re, '');
  if (strip(a, /っ|ッ/g) === strip(b, /っ|ッ/g)) return noteText('sokuon', a, b);
  if (strip(a, /ん|ン/g) === strip(b, /ん|ン/g)) return noteText('n', a, b);
  if (strip(a, /[ーあいうえお]/g) === strip(b, /[ーあいうえお]/g) && a.length !== b.length) return noteText('long', a, b);
  const big = (s) => s.replace(/[ゃゅょャュョ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 1));
  if (big(a) === big(b)) return noteText('youon', a, b);
  return null;
}
// 가나표 맨 아래 '헷갈리기 쉬운 것': 글자 짝 전부 + 소리 규칙 전부 (소리 파일이 있는 것만 듣기 버튼). v109: 3장 → 전체 목록
const krSay = (w) => (audioFileFor(`tts:${w}`) ? h('button', { class: 'kr-say', 'aria-label': `${w} 듣기`, onclick: () => play(`tts:${w}`) }, h('span', { class: 'jp', lang: 'ja' }, w), speakerIcon()) : h('span', { class: 'kr-say off jp', lang: 'ja' }, w));
const krCard = (title, words, text) => h('div', { class: 'kr-card' }, title ? h('h3', {}, title) : null, h('div', { class: 'kr-words' }, words.map(krSay)), h('p', {}, text));
const SOUND_TITLES = { sokuon: '작은 っ', long: '길게 끄는 소리', n: 'ん', youon: '작은 ゃ·ゅ·ょ', daku: '점(゛)과 동그라미(゜)', jizu: 'ぢ·づ', spell: 'えい·おう', particle: '조사 は·へ·を' };
function contrastCards() {
  return h('section', { class: 'kana-sec kr-sec' }, h('h2', {}, '헷갈리기 쉬운 것'),
    h('h3', { class: 'kr-sub' }, '모양이 비슷한 글자'),
    CONFUSE_GROUPS.filter(([cs]) => /^[ぁ-ん]+$/.test(cs)).map(([cs, text]) => krCard(null, [...cs], text)),
    h('h3', { class: 'kr-sub' }, '헷갈리는 소리'),
    Object.keys(SOUND_NOTES).map((k) => krCard(SOUND_TITLES[k], SOUND_NOTES[k][2], noteText(k))));
}
// 수업 안 글자 소개 화면 (v109): 그 화면에서 짝이 완성되는 글자(짝의 마지막 글자를 배우는 화면)에 한 번만 보여 준다.
// 점수·복습·진행 숫자와 무관. 소리 규칙은 아래 화면에만 (그 화면 설명과 겹치는 규칙은 빼고 비교 낱말만)
const LESSON_SOUND = { 'd07-s02': ['n'], 'd08-s01': ['jizu'], 'd09-s02': ['sokuon', 'long', 'spell'] };
const LESSON_SOUND_SHORT = { sokuon: 1, long: 1 }; // 설명은 이미 화면에 있어서 비교 낱말만
let krAt = null;
function lessonContrast(step) {
  if (!KRX || !step || !session || !session.day || session.day.type !== 'lesson') return null;
  if (!krAt) {
    // 글자 → 처음 소개되는 글자 소개 화면 (일차 순서, 화면 순서)
    const first = new Map();
    let order = 0;
    for (const d of days) {
      if (d.type !== 'lesson') continue;
      for (const s of d.steps || []) {
        if (s.type !== 'info') continue;
        order++;
        const src = stepSound(s);
        if (Array.isArray(src)) for (const t of src) { const c = t.slice(4); if ([...c].length === 1 && !first.has(c)) first.set(c, { id: s.id, order }); }
      }
    }
    krAt = new Map();
    for (const g of CONFUSE_GROUPS) {
      const pos = [...g[0]].map((c) => first.get(c));
      if (pos.some((p) => !p)) continue; // 30일 안에서 소개하지 않는 글자가 있으면 수업에는 넣지 않는다 (가나표에만)
      const last = pos.reduce((a, b) => (b.order > a.order ? b : a));
      if (!krAt.has(last.id)) krAt.set(last.id, []);
      krAt.get(last.id).push(g);
    }
  }
  const groups = krAt.get(step.id) || [];
  const sounds = LESSON_SOUND[step.id] || [];
  if (!groups.length && !sounds.length) return null;
  // 글자 소개 화면이 한 화면에 들어가도록 접어 둔다 (한 줄: 무엇과 무엇이 헷갈리는지). 누르면 펼쳐진다
  const names = [...groups.map(([cs]) => [...cs].join('·')), ...sounds.map((k) => SOUND_TITLES[k])].join(', ');
  return h('details', { class: 'kr-inline' }, h('summary', { class: 'kr-inline-h' }, h('b', {}, '헷갈리기 쉬운 것 '), names),
    groups.map(([cs, text]) => krCard(null, [...cs], text)),
    sounds.map((k) => krCard(null, SOUND_NOTES[k][2], LESSON_SOUND_SHORT[k] ? `비교해 들어 봐요 — ${SOUND_NOTES[k][1]}` : noteText(k))));
}
let kanaSel = null;
// 글자 → 배우는 일차: 수업 낱말 목록의 한 글자 항목에서 처음 나오는 날. 없으면 같은 행 첫 글자의 날 (탁음 행은 8일차 규칙으로 배움)
function kanaDays() {
  const m = new Map();
  for (const d of days) if (d.type === 'lesson') for (const w of dayWords(d)) if (w.length === 2 && [...w[0]].length === 1 && !m.has(w[0])) m.set(w[0], { n: d.n, read: w[1] });
  return m;
}
function kanaInfo(ch, rowHead, read, map) {
  const own = map.get(ch);
  const row = map.get(rowHead) || map.get(toKata(rowHead));
  const n = own ? own.n : row ? row.n : null;
  const rec = n && progress.completed[n];
  const today = !!(rec && rec.firstAt && studyDate(rec.firstAt) === studyDate());
  return { ch, n, read: (own && own.read) || read, done: !!(n && isDone(n)), today, own: !!own };
}
// 가나표 '배운 글자' 수와 전체 수 (가나표·학습 기록이 같은 함수를 쓴다)
function kanaLearnedCount(map = kanaDays()) {
  return KANA_ROWS.concat(KANA_DAKU).reduce((s, [head, chars, reads]) => s + [...chars].filter((c, i) => c !== '_' && kanaInfo(c, head, reads.split(' ')[i], map).done).length, 0);
}
const kanaTotalCount = () => KANA_ROWS.concat(KANA_DAKU).reduce((s, [, chars]) => s + [...chars].filter((c) => c !== '_').length, 0);
function renderKana(fromPop) {
  session = null;
  stopAudio();
  if (!fromPop) pushScreen({ screen: 'kana' });
  const map = kanaDays();
  const sheet = h('div', { class: 'kana-sheet', 'aria-live': 'polite' });
  const show = (k, kata) => {
    kanaSel = k.ch;
    document.querySelectorAll('.kana-cell.sel').forEach((b) => b.classList.remove('sel'));
    const btn = document.querySelector(`.kana-cell[data-ch="${k.ch}"]`);
    if (btn) btn.classList.add('sel');
    const file = audioFileFor(`tts:${k.ch}`);
    const items = k.n && k.n <= days.length && !kata ? noteItems(days[k.n - 1]) : [];
    const ni = items.indexOf(k.ch);
    const canNote = k.done && hasNote(k.n) && ni >= 0;
    const where = kata ? (k.own ? `${k.n}일차 맛보기에서 ${k.done ? '봤어요' : '봐요'} · 본격 학습은 N5 단계` : '30일 과정에서는 배우지 않아요 · N5 단계에서 배워요')
      : k.n ? (k.done ? `${k.n}일차에 배웠어요${k.own ? '' : ' (탁음 규칙)'}` : `${k.n}일차에 배워요`) : '';
    setKids(sheet,
      h('div', { class: 'ks-char', lang: 'ja' }, k.ch),
      h('div', { class: 'ks-info' }, h('b', {}, k.read), h('span', {}, where)),
      KRX ? (() => { const gs = CONFUSE_GROUPS.filter(([cs]) => cs.includes(k.ch)); return gs.length ? h('p', { class: 'ks-why' }, h('b', {}, '헷갈리는 짝 '), gs.map((g) => g[1]).join(' ')) : null; })() : null,
      h('div', { class: 'ks-btns' },
        h('button', { class: 'btn secondary', disabled: !file, onclick: () => play(`tts:${k.ch}`) }, file ? '▶ 소리 듣기' : '소리 준비 중'),
        kata ? null : canNote
          ? h('button', { class: 'btn secondary', onclick: () => openNoteWrite(k.n, ni) }, '쓰기 노트 ›')
          : h('button', { class: 'btn secondary', disabled: true }, k.done ? '쓰기 노트에 없어요' : `${k.n}일차 뒤에 쓰기`)));
    sheet.hidden = false;
  };
  const grid = (rows, kata, label) => h('div', { class: `kana-grid${kata ? ' kata' : ''}`, role: 'grid', 'aria-label': label },
    rows.map(([head, chars, reads]) => {
      const rd = reads.split(' ');
      const hd = kata ? toKata(head) : head;
      return h('div', { class: 'kana-row', role: 'row' },
        h('span', { class: 'kana-head', role: 'rowheader', lang: 'ja' }, `${hd}행`),
        [...chars].map((c, i) => {
          if (c === '_') return h('span', { class: 'kana-cell empty', role: 'gridcell', 'aria-hidden': 'true' });
          const ch = kata ? toKata(c) : c;
          const k = kanaInfo(ch, kata ? toKata(head) : head, rd[i], map);
          const cls = kata ? (k.own && k.done ? 'seen' : 'later') : k.today ? 'done today' : k.done ? 'done' : 'later';
          return h('button', {
            class: `kana-cell ${cls}${kanaSel === ch ? ' sel' : ''}`, role: 'gridcell', 'data-ch': ch, lang: 'ja',
            'aria-label': `${ch} ${k.read}${kata ? '' : k.today ? ', 오늘 배운 글자' : k.done ? ', 배운 글자' : ', 아직 안 배운 글자'}`,
            onclick: () => show(k, kata),
          }, ch);
        }));
    }));
  const learned = kanaLearnedCount(map);
  const kanaTotal = kanaTotalCount(); // v103: 71을 표에서 직접 센다 (v110: 학습 기록 화면과 같은 함수)
  render(
    h('div', { class: 'topbar' },
      h('button', { class: 'close', 'aria-label': '뒤로', onclick: () => history.back() }, '‹'),
      h('b', { class: 'screen-title' }, '가나표')),
    h('div', { class: 'kana-top' },
      h('p', { class: 'kana-count' }, h('b', {}, String(learned)), ` / ${kanaTotal} 히라가나를 배웠어요`),
      h('p', { class: 'kana-key' },
        h('span', {}, h('i', { class: 'k-done' }, 'あ'), '배운 글자'),
        h('span', {}, h('i', { class: 'k-today' }, 'あ'), '오늘 배운 글자'),
        h('span', {}, h('i', { class: 'k-later' }, 'あ'), '아직'))),
    speedRow(),
    h('section', { class: 'kana-sec' }, h('h2', {}, '히라가나'), grid(KANA_ROWS, false, '히라가나 기본 46자')),
    h('section', { class: 'kana-sec' }, h('h2', {}, '탁음·반탁음', h('small', {}, ' 8일차')), grid(KANA_DAKU, false, '히라가나 탁음·반탁음 25자')),
    KRX ? contrastCards() : null, // v107 샘플(?kr)
    h('section', { class: 'kana-sec kata-sec' },
      h('h2', {}, '가타카나', h('small', {}, ' 아직 배우는 단계가 아니에요')),
      h('p', { class: 'kana-note' }, '30일 과정에서는 메뉴·상품 읽기 맛보기(22·24일차)로 16자만 봐요. 행별 학습은 N5 단계 첫 파트에서 해요.'),
      grid(KANA_ROWS, true, '가타카나 기본 46자 (맛보기)')),
    sheet);
  sheet.hidden = true;
  if (kanaSel) {
    const all = [...KANA_ROWS, ...KANA_DAKU];
    for (const [head, chars, reads] of all) { const i = [...chars].indexOf(kanaSel); if (i >= 0) { show(kanaInfo(kanaSel, head, reads.split(' ')[i], map), false); break; } }
  }
}

function renderStages(fromPop) {
  session = null;
  stopAudio();
  if (!fromPop) pushScreen({ screen: 'stages' });

  const cards = stagesCfg.stages.map((s) => {
    const st = stageState(s.id);
    const rec = stageRec(s.id);
    const ready = s.status === 'ready' && s.courses.length > 0;
    const label = st === 'passed' ? '통과' : st === 'locked' ? '잠김' : ready ? '진행 중' : '준비 중';
    const info = [];
    if (st !== 'locked' && ready) info.push(courseDoneText(s.courses[0]));
    if (st !== 'locked' && s.gate) info.push(rec.attempts ? `통과 테스트 최고 ${pctText(rec.best)} · ${rec.attempts}회` : '통과 테스트 아직 안 봄');

    let body = null;
    if (st === 'locked') {
      const prev = stageById(s.unlock.stage);
      if (stageNoteFor === s.id) {
        body = h('div', { class: 'stage-note' },
          h('p', {}, `${stageName(prev)}의 통과 테스트를 통과하면 열려요.`),
          prev.gate && stageState(prev.id) !== 'locked'
            ? h('button', { class: 'btn secondary', onclick: (e) => { e.stopPropagation(); renderGateIntro(prev.id); } }, `${prev.title} 통과 테스트 보러 가기`)
            : h('p', { class: 'small muted' }, '앞 단계부터 차례로 열어야 해요.'));
      }
    } else if (!ready) {
      body = h('p', { class: 'small muted' }, '준비 중이에요. 콘텐츠가 들어오면 여기서 시작해요.');
    } else {
      body = h('div', { class: 'stage-btns' },
        h('button', { class: 'btn', onclick: () => openStage(s.id) }, s.id === stageProg.current ? '진도판으로' : '이 단계 시작'),
        s.gate ? h('button', { class: 'btn secondary', onclick: () => renderGateIntro(s.id) }, '통과 테스트') : null);
    }

    const toggle = () => { stageNoteFor = stageNoteFor === s.id ? null : s.id; renderStages(true); };
    return h('section', {
      class: `card stage-card ${st}`,
      ...(st === 'locked' ? { role: 'button', tabindex: 0, 'aria-label': `${stageName(s)} · 잠김. 눌러서 여는 방법 보기`, onclick: toggle, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } } } : {}),
    },
    h('div', { class: 'stage-head' }, h('b', {}, stageName(s)), h('span', { class: 'tag' }, label)),
    s.subtitle ? h('div', { class: 'small muted' }, s.subtitle) : null,
    info.length ? h('div', { class: 'small muted' }, info.join(' · ')) : null,
    body);
  });

  render(
    h('div', { class: 'topbar' },
      h('button', { class: 'close', 'aria-label': '뒤로', onclick: () => history.back() }, '‹'),
      h('b', { class: 'screen-title' }, '단계')),
    h('p', { class: 'small muted' }, '단계 끝의 통과 테스트에 합격하면 다음 단계가 열려요. 실력이 있다면 코스를 끝내지 않고 바로 테스트를 봐도 돼요.'),
    KNS ? h('button', { class: 'btn secondary', onclick: () => renderKana() }, '가나표 보기 ›') : null, // 가나표 샘플 (?kana)
    ...cards);
  // 단계 화면에 들어오면 통과 테스트 재료를 미리 받아 둔다 (시작할 때 기다리지 않게)
  stagesCfg.stages.forEach((x) => { if (x.gate && stageState(x.id) !== 'locked') loadGate(x).catch(() => {}); });
}

async function openStage(id) {
  const s = stageById(id);
  try { await ensureStageCourse(s); } catch (e) { return renderError(e.message || '콘텐츠를 불러오지 못했어요', e.lines || [String(e)], !e.lines, () => openStage(id)); }
  stageProg.current = id;
  saveStageProgress();
  history.back(); // 단계 목록 → 홈(현재 단계의 진도판)
}

// ───────── 통과 테스트 ─────────
async function loadGate(stage) {
  if (gateCache.has(stage.gate)) return gateCache.get(stage.gate);
  const g = await fetchJson(`content/${stage.gate}`);
  const idx = new Map();
  for (const ref of stage.courses) {
    for (const d of (await loadCourseData(ref.file)).days) for (const st of d.steps || []) idx.set(st.id, st);
  }
  const r = validateGate(g, { stepIndex: idx, stageId: stage.id, label: stage.gate });
  r.warnings.forEach((w) => console.warn('[통과 테스트 경고]', w.path, w.msg));
  if (r.errors.length) {
    const e = new Error('통과 테스트에 오류가 있어요');
    e.lines = r.errors.map((x) => `${x.path}\n  ${x.msg}`);
    throw e;
  }
  gateCache.set(stage.gate, g);
  return g;
}

async function renderGateIntro(stageId, fromPop) {
  session = null;
  stopAudio();
  if (!fromPop) pushScreen({ screen: 'gate', stage: stageId });
  const s = stageById(stageId);
  // 아직 안 받았으면 바로 "준비 중" 표시 (화면이 멈춘 것처럼 보이지 않게)
  if (!gateCache.has(s.gate)) renderLoading('통과 테스트 준비 중…');
  let g;
  try { g = await loadGate(s); } catch (e) { return renderError(e.message || '통과 테스트를 불러오지 못했어요', e.lines || [String(e)], false, () => renderGateIntro(stageId, true)); }

  const rec = stageRec(stageId);
  const st = stageState(stageId);
  const total = g.areas.reduce((sum, a) => sum + a.count, 0);
  const next = stagesCfg.stages.find((x) => x.unlock.type === 'gate' && x.unlock.stage === stageId);
  const record = st === 'passed'
    ? `✓ ${rec.passedAt.slice(0, 10)}에 통과했어요 · 최고 ${pctText(rec.best)} · ${rec.attempts}회`
    : rec.attempts ? `지금까지 ${rec.attempts}번 · 최고 ${pctText(rec.best)} · 지난번 ${pctText(rec.last.pct)}` : '아직 본 적이 없어요.';

  render(
    h('div', { class: 'topbar' },
      h('button', { class: 'close', 'aria-label': '뒤로', onclick: () => history.back() }, '‹'),
      h('b', { class: 'screen-title' }, '통과 테스트')),
    h('section', { class: `hero${st === 'passed' ? ' rest' : ''}` },
      h('div', { class: 'hero-label' }, stageName(s)),
      h('div', { class: 'hero-title' }, g.title),
      h('p', { class: 'muted' }, `${total}문항 · 합격 기준 ${pctText(passRateOf(s, g))} 이상`),
      st === 'locked'
        ? h('button', { class: 'btn big', disabled: true }, '앞 단계를 통과하면 열려요')
        : h('button', { class: 'btn big', onclick: () => startGate(stageId) }, rec.attempts ? '다시 시험 보기' : '시작')),
    gateCriteria(s, g),
    h('section', { class: 'card' },
      h('p', {}, record),
      next ? h('p', { class: 'small muted' }, `합격하면 ${stageName(next)}${next.courses.length ? '' : ' (준비 중)'} 단계가 열려요.`) : null,
      skipNote(s, g),
      h('p', { class: 'small muted' }, '재시험 횟수 제한은 없어요.')));
}

// 통과 테스트의 의도 (2026-12-19 정리): 코스를 끝낸 뒤의 확인용이면서, 이미 아는 사람이 코스를 건너뛰는 용도도 겸한다.
// 그래서 진도와 상관없이 언제든 볼 수 있고, 문제는 항상 그 단계 코스 전체(range)에서 나온다.
// 코스를 다 끝내지 않았으면 "아직 안 배운 내용도 나와요"를 시험 전에 분명히 알린다.
function skipNote(s, g) {
  if (stageProg.current !== s.id || !days.length) return null;
  const done = days.filter((d) => isDone(d.n)).length;
  if (done >= days.length) return h('p', { class: 'small muted' }, `코스 ${days.length}일을 모두 끝냈어요. 배운 범위 전체에서 나와요.`);
  return h('p', { class: 'small' },
    `지금 ${done}/${days.length}일 끝냈어요. 테스트는 ${g.range ? `${g.range[0]}~${g.range[1]}일차` : '코스'} 전체에서 나오기 때문에 아직 안 배운 내용도 나와요. `,
    '이미 아는 분이 코스를 건너뛰는 용도로도 볼 수 있어요.');
}

// 통과 기준 + 영역별 지금 달성도. 숫자는 모두 stages.json / gates/*.json에서 읽는다.
// 달성도 = 그 영역 문제 중 내가 풀어 본 문제에서, 마지막에 맞힌 문제의 비율 (progress.stats)
const HINT_TEXT = { hide: '시험 중에는 한글 발음 힌트가 나오지 않아요.', dim: '시험 중에는 한글 발음 힌트가 흐리게 나와요 (눌러야 보여요).', show: '시험 중에도 한글 발음 힌트가 보여요.' };
function areaProgress(a) {
  const stats = progress.stats || {};
  const tried = a.from.filter((id) => stats[id]);
  return { tried: tried.length, ok: tried.filter((id) => stats[id].last).length, pool: a.from.length };
}
function gateCriteria(s, g) {
  const rate = passRateOf(s, g);
  const rows = g.areas.map((a) => {
    const p = areaProgress(a);
    const pct = p.tried ? p.ok / p.tried : null;
    const met = pct !== null && pct >= rate - 1e-9;
    return h('li', { class: 'gate-area' },
      h('div', { class: 'gate-area-head' },
        h('b', {}, `${a.title} ${a.count}문제`),
        h('span', { class: `tag${pct === null ? '' : met ? ' ok' : ' warn'}` }, pct === null ? '아직 안 풀어 봄' : `지금 ${pctText(pct)}`)),
      h('div', { class: 'small muted' }, a.desc || ''),
      h('div', { class: 'small muted' }, pct === null
        ? `이 영역 문제(${p.pool}개)를 수업에서 풀면 달성도가 나와요.`
        : `풀어 본 ${p.tried}문제 중 ${p.ok}문제를 맞혔어요.`));
  });
  return h('section', { class: 'card gate-criteria' },
    h('h2', {}, '통과 기준'),
    h('ul', { class: 'plain' },
      h('li', {}, `${g.areas.map((a) => `${a.title} ${a.count}문제`).join(' · ')} (총 ${g.areas.reduce((n, a) => n + a.count, 0)}문제)`),
      g.range ? h('li', {}, `출제 범위: ${g.range[0]}~${g.range[1]}일차 (${stageName(s)} 코스 전체)`) : null,
      h('li', {}, `전체 ${pctText(rate)} 이상 맞히면 통과`),
      h('li', {}, HINT_TEXT[g.hint || 'hide'])),
    h('h2', {}, '영역별 지금 달성도'),
    h('ul', { class: 'plain' }, rows),
    h('p', { class: 'small muted' }, `기준선 ${pctText(rate)}. 달성도는 수업·복습에서 푼 기록으로 계산해요.`));
}

// 영역마다 문제 목록에서 count개를 새로 뽑아 섞는다 (볼 때마다 문제가 달라짐)
let gateStarting = false;
async function startGate(stageId, replace) {
  const s = stageById(stageId);
  // 누른 버튼을 바로 "준비 중…"으로 바꾸고 두 번 눌리지 않게
  if (gateStarting) return;
  gateStarting = true;
  setTimeout(() => { gateStarting = false; }, 800);
  const b = document.activeElement;
  if (b && b.tagName === 'BUTTON') { b.disabled = true; b.replaceChildren(h('span', { class: 'spinner', 'aria-hidden': 'true' }), ' 준비 중…'); }
  let g;
  try {
    g = await loadGate(s);
    await ensureStageCourse(s);
  } catch (e) { return renderError(e.message || '통과 테스트를 불러오지 못했어요', e.lines || [String(e)], false, () => startGate(stageId, true)); }
  stageProg.current = stageId;
  saveStageProgress();
  const items = shuffled(g.areas.flatMap((a) => shuffled(a.from).slice(0, a.count)
    .map((id) => ({ step: stepIndex.get(id).step, n: stepIndex.get(id).n, area: a.id }))));
  beginSession({ kind: 'gate', day: null, items, gate: g, stage: s, passRate: passRateOf(s, g) }, replace);
}

// 점수 기록 (한 번만): 시도 횟수, 최고 점수, 지난 점수(영역별), 통과 일시
function recordGateResult() {
  if (session.recorded) return session.gateResult;
  const { stage, gate, items, results, passRate } = session;
  const areaOf = new Map(items.map((x) => [x.step.id, x.area]));
  const areas = gate.areas.map((a) => {
    const rs = results.filter((r) => areaOf.get(r.step.id) === a.id);
    return { id: a.id, title: a.title, correct: rs.filter((r) => r.correct).length, total: rs.length };
  });
  const total = results.length;
  const correct = results.filter((r) => r.correct).length;
  const pct = total ? correct / total : 0;
  const pass = total > 0 && pct >= passRate - 1e-9;
  const openBefore = new Set(stagesCfg.stages.filter((x) => stageState(x.id) !== 'locked').map((x) => x.id));

  const rec = stageRec(stage.id);
  const now = new Date().toISOString();
  rec.attempts += 1;
  rec.last = { pct, correct, total, pass, at: now, areas: areas.map(({ id, correct: c, total: t }) => ({ id, correct: c, total: t })) };
  rec.best = Math.max(rec.best || 0, pct);
  if (pass && !rec.passedAt) rec.passedAt = now;
  saveStageProgress();

  const opened = stagesCfg.stages.filter((x) => !openBefore.has(x.id) && stageState(x.id) !== 'locked');
  session.recorded = true;
  session.gateResult = { pct, correct, total, pass, areas, opened };
  logEvent('gate_complete', { stage: stage.id, pass, correct, total, pct: Math.round(pct * 100), areas: areas.map(({ id, correct: c, total: t }) => ({ id, correct: c, total: t })) });
  return session.gateResult;
}

function renderGateResult() {
  stopAudio();
  const { stage, gate, passRate } = session;
  const r = recordGateResult();

  const rows = r.areas.map((a) => {
    const def = gate.areas.find((x) => x.id === a.id);
    const weak = a.total > 0 && a.correct / a.total < passRate;
    return h('li', {},
      h('div', { class: 'area-row' }, h('b', {}, `${weak ? '✗' : '✓'} ${a.title}`), h('span', {}, `${a.correct} / ${a.total}`)),
      weak && def.desc ? h('div', { class: 'small muted' }, def.desc) : null,
      weak && def.days ? h('div', { class: 'small muted' }, `관련 일차: ${def.days.join(' · ')}`) : null,
      weak ? h('button', { class: 'btn secondary', onclick: () => startAreaPractice(stage.id, a.id) }, `${a.title} 복습하기`) : null);
  });

  render(h('div', { class: 'result' },
    null,
    h('h1', {}, r.pass ? '합격!' : '아쉽게 불합격'),
    h('p', { class: 'score' }, pctText(r.pct)),
    h('p', { class: 'muted' }, `${r.correct} / ${r.total} · 합격 기준 ${pctText(passRate)}`),
    r.opened.map((x) => h('p', { class: 'next-msg' }, `${stageName(x)} 단계가 열렸어요${x.courses.length ? '' : ' (준비 중)'}`)),
    h('section', { class: 'card' }, h('h2', {}, '영역별 결과'), h('ul', { class: 'review' }, rows)),
    r.pass ? null : h('p', { class: 'muted small' }, '약한 영역을 복습하고 다시 도전해 보세요. 재시험 횟수 제한은 없어요.'),
    h('div', { class: 'footer' },
      r.pass ? null : h('button', { class: 'btn', onclick: () => startGate(stage.id, true) }, '다시 시험 보기'),
      h('button', { class: `btn${r.pass ? '' : ' secondary'}`, onclick: () => history.back() }, r.pass ? '확인' : '나가기'))));
}

// 영역 복습: 그 영역 문제 중 틀린 것부터, 나머지는 무작위로 채운다
function startAreaPractice(stageId, areaId) {
  const a = gateCache.get(stageById(stageId).gate).areas.find((x) => x.id === areaId);
  const pool = a.from.filter((id) => stepIndex.has(id)).map((id) => stepIndex.get(id));
  const wrong = shuffled(pool.filter((e) => progress.review[e.step.id]));
  const rest = shuffled(pool.filter((e) => !progress.review[e.step.id]));
  const items = [...wrong, ...rest].slice(0, PRACTICE_MAX).map((e) => ({ step: e.step, n: e.n }));
  beginSession({ kind: 'practice', day: null, items, area: a, gateStage: stageId }, true);
}

// ───────── 기록 보기 / 내보내기 (숨은 화면: 주소 끝에 #log) ─────────
const EVENT_NAMES = ['app_open', 'day_return', 'course_start', 'lesson_start', 'step_answer', 'lesson_complete', 'lesson_exit',
  'review_start', 'review_complete', 'course_complete', 'gate_start', 'gate_complete', 'speak_attempt', 'speak_selfcheck', 'more_today', 'load_error', 'taster', 'write_check', 'write_result', 'send_log', 'feedback', 'remind_offer', 'remind_calendar', 'account_sample', 'account', 'asr_choice', 'speak_heard'];

function downloadText(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h('a', { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function eventsCsv() {
  const evs = eventStore.events;
  const keys = ['t', 'e', ...new Set(evs.flatMap((x) => Object.keys(x)).filter((k) => k !== 't' && k !== 'e'))];
  const cell = (v) => {
    if (v === undefined || v === null) return '';
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '\ufeff' + [['uid', ...keys].join(','), ...evs.map((x) => [eventStore.uid, ...keys.map((k) => cell(x[k]))].join(','))].join('\n');
}

function renderLog() {
  session = null;
  stopAudio();
  if (!eventStore) loadEvents();
  const evs = eventStore.events;
  const counts = new Map(EVENT_NAMES.map((n) => [n, 0]));
  for (const x of evs) counts.set(x.e, (counts.get(x.e) || 0) + 1);
  const stamp = studyDate().replace(/-/g, '');
  const leave = () => { history.replaceState({ home: true }, '', location.pathname + location.search); renderHome(); };
  render(
    h('div', { class: 'topbar' },
      h('button', { class: 'close', 'aria-label': '홈으로', onclick: leave }, '‹'),
      h('b', { class: 'screen-title' }, '기록 보기')),
    h('section', { class: 'card' },
      testerOn()
        ? h('p', { class: 'small muted' }, `테스트 참가 ${tester.code}: 동의한 뒤의 기록을 운영자의 구글 시트로 보내고 있어요. 이름·이메일·녹음·쓴 글씨는 보내지 않아요.`)
        : h('p', { class: 'small muted' }, '이 기기 안에만 있는 기록이에요. 어디로도 보내지 않아요. 이름·이메일은 기록하지 않고 아래의 무작위 번호만 써요.'),
      testerOn() ? h('p', { class: 'small' }, `보낸 기록: ${tester.sentN || 0}번까지${tester.sentAt ? ` · 마지막 ${new Date(tester.sentAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` : ''}${tester.err ? ` · ${tester.err}` : ''}${TESTER_ENDPOINT ? '' : ' · 받을 시트 주소가 아직 없어요'}`) : null,
      testerOn() ? h('button', { class: 'btn secondary', onclick: async () => { await sendTesterEvents(); renderLog(); } }, '지금 보내기') : null,
      h('p', { class: 'small' }, `익명 번호: ${eventStore.uid}`),
      h('p', { class: 'small' }, `기록 ${evs.length}개${evs.length ? ` · ${evs[0].t.slice(0, 10)} ~ ${evs[evs.length - 1].t.slice(0, 10)}` : ''} (최대 ${EVENT_MAX}개, 넘으면 오래된 것부터 지워져요)`),
      ADMIN ? h('p', { class: 'small muted' }, '관리자 모드에서는 기록하지 않아요.') : null),
    h('section', { class: 'card' },
      h('h2', {}, '종류별 개수'),
      h('div', { class: 'log-counts' }, [...counts].flatMap(([n, c]) => [h('span', {}, n), h('b', {}, String(c))]))),
    h('div', { class: 'stage-btns' },
      h('button', { class: 'btn', disabled: !evs.length, onclick: () => downloadText(`ja30-log-${stamp}.json`, JSON.stringify(eventStore, null, 1), 'application/json') }, 'JSON으로 내보내기'),
      h('button', { class: 'btn secondary', disabled: !evs.length, onclick: () => downloadText(`ja30-log-${stamp}.csv`, eventsCsv(), 'text/csv') }, 'CSV(엑셀)로 내보내기'),
      h('button', { class: 'btn secondary', disabled: !evs.length, onclick: async () => {
        if (!(await askConfirm(`기록 ${evs.length}개를 지울까요?\n학습 진도는 그대로 남아요. 지운 기록은 되돌릴 수 없어요.`, '지우기', '취소'))) return;
        eventStore.events = [];
        saveEvents();
        renderLog();
      } }, '기록 지우기')),
    h('section', {},
      h('h2', {}, '최근 기록 50개 (최신이 위)'),
      h('div', { class: 'log-list' }, evs.slice(-50).reverse().map((x) => {
        const { t, e, ...rest } = x;
        return `${t.slice(5, 19).replace('T', ' ')}  ${e}  ${JSON.stringify(rest, (k, v) => (v === null ? undefined : v))}\n`; // 예전 기록의 빈 값(null)은 빼고 보여 준다
      }).join('') || '아직 기록이 없어요.')));
}

window.addEventListener('hashchange', () => { if (location.hash === '#log' && course) renderLog(); });

// ───────── 오류 화면 ─────────
// 오류 화면: 사용자에게는 쉬운 문구와 "다시 시도"만 (개발용 상세는 콘솔·기록에만)
function renderError(title, lines, retry, retryFn) {
  return renderLoadProblem(title, lines, retryFn || boot);
}

// 사용자에게는 쉬운 문구만, 개발용 상세(파일 이름·HTTP 코드·검사 오류)는 콘솔과 기록(#log, load_error)에만.
// '다시 시도'는 몇 번을 실패해도 사라지지 않고, 누르면 "다시 불러오는 중…"을 보여 주며 저장본을 건너뛰고 새로 받는다.
function renderLoadProblem(title, lines, retryFn) {
  console.error('[불러오기 문제]', title, ...(lines || []));
  logEvent('load_error', { what: title, detail: (lines || []).join(' | ').slice(0, 300) });
  const btn = h('button', { class: 'btn big', onclick: async () => {
    btn.disabled = true;
    btn.replaceChildren(h('span', { class: 'spinner', 'aria-hidden': 'true' }), ' 다시 불러오는 중…');
    cacheBust = Date.now();
    await retryFn();
  } }, '다시 시도');
  render(h('div', { class: 'error center' },
    null,
    h('h1', {}, '잠시 문제가 생겼어요'),
    h('p', { class: 'muted' }, '다시 시도해 주세요. 계속 안 되면 인터넷 연결을 확인하거나 앱을 닫았다가 다시 열어 주세요.'),
    btn));
}

// "준비 중" 로딩 화면 (뒤로 가기는 가능)
function renderLoading(text) {
  render(
    h('div', { class: 'topbar' }, h('button', { class: 'close', 'aria-label': '뒤로', onclick: () => history.back() }, '‹')),
    h('div', { class: 'loading center', role: 'status' }, h('span', { class: 'spinner big', 'aria-hidden': 'true' }), h('p', { class: 'muted' }, text)));
}

// ───────── 시작 ─────────
async function fetchJson(path) {
  if (p0Slow && path.includes(p0Slow.key)) await new Promise((r) => setTimeout(r, p0Slow.num));
  if (p0Fail && path.includes(p0Fail.key) && p0Fail.num > 0) {
    p0Fail.num -= 1;
    throw new Error(`${path}: HTTP 503 (실패 흉내)`);
  }
  const url = cacheBust ? `${path}?r=${cacheBust}` : path;
  const res = await fetch(url, { cache: cacheBust ? 'reload' : 'no-cache' });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

// 새 버전 먼저 확인 (v79, 2026-12-21): 저장본(옛 버전)이 먼저 그려졌다가 몇 초 뒤 새 버전으로 바뀌는 일을 막는다.
// 이미 앱을 쓰던 기기(서비스워커가 있음)이고 인터넷이 되면, 서버의 sw.js 버전 번호만 먼저 읽어 본다.
// 번호가 다르면 홈을 그리지 않고 "새 버전 받는 중"을 보여 준 채 설치가 끝나길 기다렸다가 새 버전으로 다시 연다.
// v106 (로딩 줄이기): 확인은 콘텐츠를 불러오는 동안 함께 하고(예전엔 확인이 끝나야 불러오기 시작), 답을 1.5초까지만 기다린다 (예전 4초).
// 늦게 오면 지금 저장본으로 열고, 새 버전은 뒤에서 받아 다음에 홈으로 올 때 바뀐다. 설치가 20초 넘게 걸려도 저장본으로 연다.
const VERSION_CHECK_MS = 1500;
function checkLiveVersion() {
  if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller || !navigator.onLine || location.protocol === 'file:') return Promise.resolve(null);
  if (sessionStorage.getItem('ja-upd-tried') === APP_VERSION) return Promise.resolve(null); // 이번 창에서 한 번 기다렸는데도 안 바뀌었으면 다시 막지 않는다
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), VERSION_CHECK_MS);
  return fetch(`sw.js?check=${Date.now()}`, { cache: 'no-store', signal: ctl.signal })
    .then((r) => r.text())
    .then((txt) => (txt.match(/CACHE_BASE \+ '(v\d+)'/) || [])[1] || null)
    .catch(() => null)
    .finally(() => clearTimeout(t));
}
async function waitForNewVersion(live) {
  if (!live || live === APP_VERSION) return;
  sessionStorage.setItem('ja-upd-tried', APP_VERSION);
  render(h('div', { class: 'updating', role: 'status' },
    h('p', { class: 'tp-k' }, '새 버전'),
    h('h1', {}, '새 버전을 받는 중이에요'),
    h('p', { class: 'muted' }, '몇 초면 끝나요. 진도 기록은 그대로 남아요.'),
    h('div', { class: 'upd-bar' }, h('i'))));
  await new Promise((resolve) => {
    const done = () => { location.reload(); };
    navigator.serviceWorker.addEventListener('controllerchange', done, { once: true });
    navigator.serviceWorker.getRegistration().then((reg) => reg && reg.update()).catch(() => {});
    setTimeout(resolve, 20000); // 너무 오래 걸리면 저장본으로 연다 (새 버전은 다음에 열 때 적용)
  });
}

async function boot() {
  takeAuthFromUrl(); // 로그인하고 돌아온 주소면 토큰을 읽고 주소에서 지운다
  // 첫 순간부터 로딩 표시 (새 버전 확인을 기다리는 동안에도 빈 화면이 아니게, 2026-12-23)
  if (!document.querySelector('#app .boot-load')) render(h('p', { class: 'muted center boot-load' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), ' 불러오는 중…'));
  // v106: 서로 기다릴 필요 없는 것은 동시에 시작 (새 버전 확인 · 소리 목록 · 획순)
  const liveCheck = checkLiveVersion();
  const extras = Promise.all([loadAudioIndex(), loadStrokes()]);

  try {
    stagesCfg = await fetchJson('content/stages.json');
  } catch (e) {
    return renderError('콘텐츠를 불러오지 못했어요', [String(e.message || e)], true);
  }
  const sr = validateStages(stagesCfg);
  sr.warnings.forEach((w) => console.warn('[단계 경고]', w.path, w.msg));
  if (sr.errors.length) return renderError('단계 설정에 오류가 있어요', sr.errors.map((e) => `${e.path}\n  ${e.msg}`));
  loadStageProgress();

  // 현재 단계의 코스 (처음이면 Stage 0 = 30일 코스)
  try {
    await ensureStageCourse(stageById(stageProg.current));
  } catch (e) {
    return e.lines ? renderError(e.message, e.lines) : renderError('콘텐츠를 불러오지 못했어요', [String(e.message || e)], true);
  }

  await extras;
  await waitForNewVersion(await liveCheck); // 새 버전이 있으면 여기서 받고 다시 연다 (홈을 그리기 전)
  saveStageProgress();
  initTester();
  logAppOpen();
  if (location.hash === '#log') { history.replaceState({ log: true }, ''); return renderLog(); }
  history.replaceState({ home: true }, '');
  if (authJustReturned) accountReturned();
  else {
    renderHome();
    if (SAMPLE_OPEN) openSample(SAMPLE_OPEN); // v108: 샘플 주소는 그 화면을 바로 연다 (뒤로 가면 홈)
    if (auth && !ADMIN) syncNow().catch((e) => console.warn('[동기화 실패]', e));
  }
  askTesterConsent().then(() => sendTesterEvents());
}

boot();

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('서비스워커 등록 실패', e));
  });
  // 배포 후 새 버전이 들어오면: 홈 화면이면 바로 다시 불러오고, 수업 중이면 홈으로 돌아올 때 적용 (푸는 중에 끊지 않음)
  // 처음 설치(원래 관리자 없음)일 때는 다시 불러오지 않는다
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    if (atHome) { reloading = true; location.reload(); } else updateWaiting = true;
  });
}
