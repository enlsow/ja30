// 디자인 샘플 공통 도구 (수업·맛보기·완료 화면). 앱 코드에는 쓰지 않는다.
'use strict';
const NS = 'http://www.w3.org/2000/svg';

// 붓 테두리·도장 번짐 필터 (홈 화면과 같은 값)
document.body.insertAdjacentHTML('afterbegin', `<svg width="0" height="0" style="position:absolute" aria-hidden="true">
  <filter id="edge" x="-3%" y="-10%" width="106%" height="120%"><feTurbulence type="fractalNoise" baseFrequency=".03 .25" numOctaves="1" seed="3" result="t"/><feDisplacementMap in="SourceGraphic" in2="t" scale="1.1" xChannelSelector="R" yChannelSelector="G"/></filter>
  <filter id="ink1" x="-15%" y="-15%" width="130%" height="130%"><feTurbulence type="fractalNoise" baseFrequency=".75" numOctaves="2" seed="2" result="t"/><feDisplacementMap in="SourceGraphic" in2="t" scale="3" xChannelSelector="R" yChannelSelector="G" result="d"/><feTurbulence type="fractalNoise" baseFrequency="1.3" seed="5" result="s"/><feColorMatrix in="s" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 -.9 1.15" result="m"/><feComposite in="d" in2="m" operator="in" result="c"/><feGaussianBlur in="c" stdDeviation=".35"/></filter>
  <filter id="ink2" x="-15%" y="-15%" width="130%" height="130%"><feTurbulence type="fractalNoise" baseFrequency=".6" numOctaves="2" seed="8" result="t"/><feDisplacementMap in="SourceGraphic" in2="t" scale="4" xChannelSelector="G" yChannelSelector="R" result="d"/><feTurbulence type="fractalNoise" baseFrequency=".9 1.8" seed="13" result="s"/><feColorMatrix in="s" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 -1.3 1.25" result="m"/><feComposite in="d" in2="m" operator="in" result="c"/><feGaussianBlur in="c" stdDeviation=".6"/></filter>
  <filter id="ink3" x="-15%" y="-15%" width="130%" height="130%"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="3" seed="21" result="t"/><feDisplacementMap in="SourceGraphic" in2="t" scale="2.4" xChannelSelector="R" yChannelSelector="B" result="d"/><feTurbulence type="fractalNoise" baseFrequency="2.2" seed="17" result="s"/><feColorMatrix in="s" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 -.6 1.05" result="m"/><feComposite in="d" in2="m" operator="in" result="c"/><feGaussianBlur in="c" stdDeviation=".25"/></filter>
</svg>`);

// 글자: KanjiVG 획 데이터로 정확한 모양 (붓 느낌은 둥근 획 끝 + 획 시작점 눌러 찍기로만)
let STROKES = {};
const strokesReady = fetch('../strokes/strokes.json').then((r) => r.json()).then((j) => { STROKES = j.chars || {}; });
function glyph(ch, { width = 7, fill = .8, color = 'var(--ink)' } = {}) {
  const strokes = STROKES[ch];
  if (!strokes) { const s = document.createElement('span'); s.textContent = ch; s.className = 'jp'; return s; }
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 109 109'); svg.setAttribute('class', 'glyph'); svg.setAttribute('aria-hidden', 'true');
  const g = document.createElementNS(NS, 'g');
  g.setAttribute('fill', 'none'); g.style.stroke = color; g.setAttribute('stroke-linecap', 'round'); g.setAttribute('stroke-linejoin', 'round');
  for (const d of strokes) { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); g.append(p); }
  svg.append(g);
  svg.style.cssText = 'position:absolute;width:0;height:0';
  document.body.append(svg);
  const b = g.getBBox();
  const starts = [...g.querySelectorAll('path')].map((p) => p.getPointAtLength(0));
  svg.remove(); svg.style.cssText = '';
  const scale = (109 * fill) / Math.max(b.width + width, b.height + width);
  g.setAttribute('transform', `translate(54.5 54.5) scale(${scale}) translate(${-(b.x + b.width / 2)} ${-(b.y + b.height / 2)})`);
  g.setAttribute('stroke-width', width / scale);
  for (const s of starts) {
    const c = document.createElementNS(NS, 'circle');
    c.setAttribute('cx', s.x); c.setAttribute('cy', s.y); c.setAttribute('r', (width * .7) / scale); c.style.fill = color;
    g.append(c);
  }
  return svg;
}

// 도장: 날짜(일)만 또는 짧은 글. n으로 기울기·진하기·번짐을 정한다 (홈 진도판과 같은 규칙)
function seal(text, n, { size = '74%', font = 27, stamp = false } = {}) {
  const tilt = [-9, 5, -3, 11, -6, 2, -12, 7][n % 8];
  const op = [.97, .8, .9, .74, .93, .85][n % 6];
  const el = document.createElement('span');
  el.className = `seal${stamp ? ' stamp' : ''}`;
  el.setAttribute('aria-hidden', 'true');
  const t = `translate(-50%,-50%) translate(${(n * 7) % 5 - 2}px,${(n * 3) % 5 - 2}px) rotate(${tilt}deg)`;
  el.style.cssText = `width:${size};font-size:${font}px;--t:${t};--op:${op};transform:${t};opacity:${op};filter:url(#ink${(n % 3) + 1})`;
  el.textContent = text;
  return el;
}

// 붓선 진행 막대: 회색 먹 바탕 선 위에 인주 붓선이 지금까지 온 만큼 그어진다
function brushBar(box, done, total) {
  const w = 300;
  const path = 'M3 9 C 50 6, 110 7, 160 7 S 260 6, 297 8 L 296 11 C 240 12, 160 11, 100 12 S 30 13, 4 12 Z';
  box.innerHTML = `<svg viewBox="0 0 ${w} 18" preserveAspectRatio="none" aria-hidden="true">
    <path d="${path}" style="fill:var(--ink-12)"/>
    <clipPath id="bb-clip"><rect x="0" y="0" width="${(w * done) / total}" height="18"/></clipPath>
    <path d="${path}" clip-path="url(#bb-clip)" style="fill:var(--seal)" filter="url(#ink3)"/></svg>`;
}

// 스피커 아이콘 (이모지 대신, 기능 표시용 최소한)
const SPEAKER = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z" style="fill:currentColor"/><path d="M16 8.5c1.4 1 1.4 6 0 7M18.5 6c2.8 2.2 2.8 9.8 0 12" style="fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round"/></svg>';

// 소리: 앱의 소리 목록(audio/index.json)에서 찾아 재생 (없으면 조용히 넘어감)
let AUDIO = null;
fetch('../audio/index.json').then((r) => r.json()).then((j) => { AUDIO = j.files || {}; }).catch(() => { AUDIO = {}; });
let cur = null;
function play(text) {
  if (!AUDIO || !AUDIO[text]) return;
  if (cur) cur.pause();
  cur = new Audio('../' + AUDIO[text]);
  cur.play().catch(() => {});
}

const kanjiNum = (n) => { const d = '〇一二三四五六七八九'; if (n < 10) return d[n]; const t = Math.floor(n / 10), o = n % 10; return (t > 1 ? d[t] : '') + '十' + (o ? d[o] : ''); };
// 앱과 같은 하루 기준: 새벽 4시 전은 전날
function studyToday() { const t = new Date(); if (t.getHours() < 4) t.setDate(t.getDate() - 1); return t; }
