// 브라우저에서 app.js와 이름이 겹치지 않도록 전체를 함수 안에 둔다
(function () {
'use strict';
/*
 * 콘텐츠 검증기 (의존성 없음)
 *
 * 콘텐츠 구조
 *   content/course.json        목차: 코스 정보, 규칙, 일차 파일 목록
 *   content/days/dayNN.json    일차별 내용 (수업일은 steps, 복습일은 review 범위)
 *   audio/index.json           소리 텍스트 → 파일 목록 (tools/make-audio.ps1이 만듦)
 *
 * 명령줄 (Node)
 *   node validate.js content/course.json [--strict] [--final]
 *                                                     목차 + 모든 일차 검사. 소리 누락은 집계만 하고,
 *                                                     --final(출시 전 최종 검사)이면 오류로 처리
 *   node validate.js content/days/day02.json          일차 파일 하나만 검사
 *
 * 브라우저
 *   validateCourse(course, days, { audioIndex })      audioIndex를 주면 소리 파일 누락도 오류로 잡는다
 *   validateDay(day, { audioIndex })
 *   validateStages(stages, { courseIds })             content/stages.json (단계 목록, 합격 기준, 열리는 조건)
 *   validateGate(gate, { stepIndex, stageId })        content/gates/*.json (통과 테스트: 영역별 출제 문제 id)
 */

const STEP_TYPES = ['choice', 'order', 'fill', 'match', 'listen', 'info', 'speak'];
const UNSCORED_TYPES = ['info', 'speak']; // 점수·복습에 들어가지 않는 단계 (설명, 따라 말하기)
const FILL_MODES = ['read', 'dictation']; // fill 확장: 글자 보고 읽기 입력 / 듣고 받아쓰기
const VARIANT_KANA = /[つふざじずぜぞぢづをんっゃゅょー]/; // 한글 표기가 여러 가지로 갈리는 글자
const DAY_TYPES = ['lesson', 'review'];
const HINT_LEVELS = ['show', 'dim', 'hide'];
const ACCESS = ['free', 'paid'];
const STATUS = ['draft', 'ready'];
const KANA = /[぀-ヿ一-龯]/;

const FIELDS = {
  course: ['id', 'title', 'version', 'rules', 'days'],
  rules: ['dailyNewDays', 'dayStartsAt'],
  dayRef: ['n', 'file'],
  day: ['n', 'title', 'topic', 'goal', 'canDo', 'canDoReview', 'type', 'access', 'status', 'hint', 'estMinutes', 'words', 'taster', 'steps', 'review'],
  taster: ['words', 'greeting', 'situation'],
  review: ['from', 'to', 'count', 'pairs', 'per', 'repeat'],
  step: ['id', 'type', 'mode', 'write', 'prompt', 'reading', 'items', 'answer', 'romaji', 'pad', 'say', 'audio', 'audioMode', 'hint', 'explanation', 'tags', 'extra'],
};

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string' && v.trim() !== '';
const isInt = (v) => Number.isInteger(v);
const norm = (s) => s.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.!?。]+$/, '');
const pad2 = (n) => String(n).padStart(2, '0');

// 이 step을 재생하려면 필요한 소리 텍스트 (앱의 재생 규칙과 같다)
function stepAudioTexts(step) {
  const out = [];
  if (typeof step.audio === 'string' && step.audio.startsWith('tts:')) {
    // audioMode "each": "あ、い、う"를 글자마다 따로 재생하므로 각 글자의 소리 파일이 필요하다
    if (step.audioMode === 'each') step.audio.slice(4).split('、').map((t) => t.trim()).filter(Boolean).forEach((t) => out.push(t));
    else out.push(step.audio.slice(4).trim());
  }
  if (step.type === 'match' && Array.isArray(step.items)) {
    for (const p of step.items) if (Array.isArray(p) && isStr(p[0]) && KANA.test(p[0])) out.push(p[0].trim());
  }
  return out;
}

function makeReport() {
  const errors = [];
  const warnings = [];
  return {
    errors,
    warnings,
    audioMissing: [],
    err: (path, msg) => errors.push({ path, msg }),
    warn: (path, msg) => warnings.push({ path, msg }),
  };
}

function unknownFields(r, obj, kind, path) {
  for (const k of Object.keys(obj)) {
    if (!FIELDS[kind].includes(k)) r.warn(`${path}.${k}`, '알 수 없는 필드입니다 (오타일 수 있음)');
  }
}

function checkStringList(r, list, path, min) {
  if (!Array.isArray(list)) { r.err(path, '배열이어야 합니다'); return false; }
  if (list.length < min) r.err(path, `항목이 ${min}개 이상이어야 합니다 (현재 ${list.length}개)`);
  const seen = new Set();
  list.forEach((s, i) => {
    if (!isStr(s)) return r.err(`${path}[${i}]`, '비어 있지 않은 문자열이어야 합니다');
    const k = norm(s);
    if (seen.has(k)) r.warn(`${path}[${i}]`, `"${s}" 항목이 중복됩니다`);
    seen.add(k);
  });
  return true;
}

function checkStep(r, step, p, opts) {
  unknownFields(r, step, 'step', p);
  if (!isStr(step.prompt)) r.err(`${p}.prompt`, 'prompt가 비어 있습니다');
  if (!STEP_TYPES.includes(step.type)) {
    r.err(`${p}.type`, `type "${step.type}"은(는) 지원하지 않습니다 (가능: ${STEP_TYPES.join(', ')})`);
    return;
  }

  const checkChoice = () => {
    if (!checkStringList(r, step.items, `${p}.items`, 2)) return;
    const n = step.items.length;
    if (!isInt(step.answer)) r.err(`${p}.answer`, '정답은 보기 번호(0부터 시작하는 정수)여야 합니다');
    else if (step.answer < 0 || step.answer >= n) r.err(`${p}.answer`, `정답 번호 ${step.answer}이(가) 범위를 벗어납니다 (보기 0~${n - 1})`);
  };

  // extra: 보기 3개짜리 choice·listen 문제에 더하는 4번째 보기 (모양·소리가 비슷한 오답, P1-5)
  if (step.extra !== undefined) {
    if (step.type !== 'choice' && step.type !== 'listen') r.err(`${p}.extra`, 'extra는 choice·listen 유형에서만 씁니다');
    else if (!isStr(step.extra)) r.err(`${p}.extra`, 'extra는 비어 있지 않은 글자여야 합니다');
    else if (!Array.isArray(step.items) || step.items.length !== 3) r.err(`${p}.extra`, 'extra는 보기가 3개인 문제에만 씁니다');
    else if (step.items.some((it) => typeof it === 'string' && norm(it) === norm(step.extra))) r.err(`${p}.extra`, `"${step.extra}"이(가) 이미 보기에 있습니다`);
  }
  if (step.type !== 'fill' && (step.mode !== undefined || step.romaji !== undefined || step.pad !== undefined)) r.err(p, 'mode·romaji·pad는 fill 유형에서만 씁니다');
  switch (step.type) {
    case 'choice':
      checkChoice();
      break;
    case 'listen':
      if (step.audio === undefined) r.err(`${p}.audio`, 'listen 유형은 audio가 꼭 있어야 합니다');
      checkChoice();
      break;
    case 'order': {
      if (!checkStringList(r, step.items, `${p}.items`, 2)) break;
      const n = step.items.length;
      const a = step.answer;
      if (!Array.isArray(a) || !a.every(isInt)) { r.err(`${p}.answer`, '정답은 보기 번호 배열이어야 합니다 (예: [1, 0, 2])'); break; }
      if (a.length !== n) r.err(`${p}.answer`, `정답 길이(${a.length})가 보기 개수(${n})와 다릅니다`);
      const sorted = [...a].sort((x, y) => x - y);
      if (a.length === n && !sorted.every((v, i) => v === i)) r.err(`${p}.answer`, `정답은 0~${n - 1}을 한 번씩만 포함해야 합니다`);
      break;
    }
    case 'fill': {
      const a = step.answer;
      if (typeof a === 'string') { r.err(`${p}.answer`, `허용 정답 배열이어야 합니다 (예: ["${a}"])`); break; }
      checkStringList(r, a, `${p}.answer`, 1);
      if (step.items !== undefined) r.warn(`${p}.items`, 'fill 유형에서는 items를 쓰지 않습니다');
      if (!Array.isArray(a) || a.length === 0) break;
      // 직접 입력 확장: mode "read"(글자 보고 읽기 입력: 한글·로마자) / "dictation"(듣고 가나로 받아쓰기)
      if (step.mode !== undefined && !FILL_MODES.includes(step.mode)) r.err(`${p}.mode`, `mode는 ${FILL_MODES.join(' / ')} 중 하나여야 합니다`);
      if (step.mode && step.reading) r.err(`${p}.reading`, '직접 입력 문제에 발음 힌트(reading)를 보이면 정답이 드러납니다 — hint(힌트 보기)로 옮기세요');
      if (step.mode && !isStr(step.hint)) r.warn(`${p}.hint`, '직접 입력 문제는 hint(발음·로마자)를 적어 두면 "힌트 보기"로 도울 수 있습니다');
      if (step.romaji !== undefined) {
        checkStringList(r, step.romaji, `${p}.romaji`, 1);
        if (Array.isArray(step.romaji)) step.romaji.forEach((x, i) => { if (isStr(x) && !/^[a-z' -]+$/i.test(x)) r.err(`${p}.romaji[${i}]`, `"${x}"는 로마자(영문)여야 합니다`); });
      }
      if (step.mode === 'read') {
        if (!isStr(step.write) || !KANA.test(step.write)) r.err(`${p}.write`, 'read 모드는 보여 줄 일본어 글자(write)가 필요합니다');
        if (step.romaji === undefined) r.warn(`${p}.romaji`, 'read 모드에 romaji가 없으면 로마자 입력은 정답이 되지 않습니다');
      }
      if (step.mode === 'dictation') {
        if (!isStr(step.audio)) r.err(`${p}.audio`, 'dictation 모드는 들려줄 소리(audio)가 필요합니다');
        a.forEach((x, i) => { if (isStr(x) && !/^[ぁ-んァ-ヶー\s]+$/.test(x)) r.err(`${p}.answer[${i}]`, `받아쓰기 정답 "${x}"는 가나로만 써야 합니다`); });
        if (step.pad !== undefined) {
          // 글자판은 정답과 같은 글자 종류로: 히라가나 정답 → 히라가나, 가타카나 정답(22·24일차) → 가타카나·장음 ー
          const kata = a.some((x) => isStr(x) && /[ァ-ヶ]/.test(x));
          if (!Array.isArray(step.pad) || !step.pad.every((x) => isStr(x) && (kata ? /^[ァ-ヶー]$/ : /^[ぁ-ん]$/).test(x))) r.err(`${p}.pad`, kata ? 'pad는 가타카나(또는 ー) 한 글자씩의 배열이어야 합니다' : 'pad는 히라가나 한 글자씩의 배열이어야 합니다');
          else a.forEach((x) => [...x.replace(/\s/g, '')].forEach((ch) => { if (!step.pad.includes(ch)) r.err(`${p}.pad`, `정답 글자 "${ch}"가 글자판(pad)에 없습니다`); }));
        }
      }
      // 한글 정답이 하나뿐인데 표기가 갈리는 글자(つ→츠/쓰, ふ→후/푸, ざ행, を, ん, っ, 작은 ゃゅょ, 장음)가 있으면 경고
      const shown = step.mode === 'read' ? step.write : (/한글/.test(step.prompt || '') ? step.write : null);
      if (step.mode !== 'dictation' && isStr(shown) && a.length === 1 && VARIANT_KANA.test(shown.replace(/し[ゃゅょ]/g, ''))) { // しゃ·しゅ·しょ는 샤·슈·쇼 한 가지
        r.warn(`${p}.answer`, `「${shown}」에는 한글 표기가 갈리는 글자가 있어요 — 흔한 변형(예: 츠/쓰, 후/푸)도 정답에 함께 적어 주세요`);
      }
      break;
    }
    case 'match': {
      const it = step.items;
      if (!Array.isArray(it)) { r.err(`${p}.items`, '[왼쪽, 오른쪽] 짝의 배열이어야 합니다'); break; }
      if (it.length < 2) r.err(`${p}.items`, `짝이 2개 이상이어야 합니다 (현재 ${it.length}개)`);
      const left = new Set();
      const right = new Set();
      it.forEach((pair, i) => {
        const pp = `${p}.items[${i}]`;
        if (!Array.isArray(pair) || pair.length !== 2 || !isStr(pair[0]) || !isStr(pair[1])) {
          return r.err(pp, '["왼쪽", "오른쪽"] 형태의 문자열 2개여야 합니다');
        }
        if (left.has(norm(pair[0]))) r.err(pp, `왼쪽 "${pair[0]}"이(가) 중복되어 짝이 모호합니다`);
        if (right.has(norm(pair[1]))) r.err(pp, `오른쪽 "${pair[1]}"이(가) 중복되어 짝이 모호합니다`);
        left.add(norm(pair[0]));
        right.add(norm(pair[1]));
      });
      if (step.answer !== undefined) r.warn(`${p}.answer`, 'match 유형은 items의 짝이 정답이므로 answer를 쓰지 않습니다');
      break;
    }
    case 'info':
      if (step.items !== undefined) r.warn(`${p}.items`, 'info 유형에서는 items를 쓰지 않습니다');
      if (step.answer !== undefined) r.warn(`${p}.answer`, 'info 유형에서는 answer를 쓰지 않습니다');
      break;
    // 따라 말하기: 원음을 듣고 녹음해 스스로 비교한다. 채점 없음 → 정답·보기가 없다.
    case 'speak':
      if (!isStr(step.audio)) r.err(`${p}.audio`, 'speak 유형은 따라 할 원음(audio)이 꼭 있어야 합니다');
      if (step.audioMode !== undefined) r.err(`${p}.audioMode`, 'speak 유형은 한 번에 이어지는 소리 하나만 씁니다 (audioMode 쓰지 않음)');
      if (!isStr(step.say) || !KANA.test(step.say)) r.err(`${p}.say`, 'speak 유형은 화면에 보여 줄 일본어 문장(say)이 필요합니다');
      if (step.items !== undefined) r.err(`${p}.items`, 'speak 유형에는 보기(items)가 없습니다');
      if (step.answer !== undefined) r.err(`${p}.answer`, 'speak 유형은 채점하지 않으므로 answer를 쓰지 않습니다');
      if (step.write !== undefined) r.warn(`${p}.write`, 'speak 유형은 틀리는 일이 없어 write(따라 쓰기)가 쓰이지 않습니다');
      if (step.hint !== undefined) r.warn(`${p}.hint`, 'speak 유형에서는 hint(힌트 보기)를 쓰지 않습니다 — 발음은 reading에 적으세요');
      break;
  }
  if (step.type !== 'speak' && step.say !== undefined) r.err(`${p}.say`, 'say는 speak(따라 말하기) 유형에서만 씁니다');

  if (step.audio !== undefined) {
    if (!isStr(step.audio)) r.err(`${p}.audio`, 'audio는 비어 있지 않은 문자열이어야 합니다');
    else if (step.audio.startsWith('tts:') && step.audio.slice(4).trim() === '') r.err(`${p}.audio`, '"tts:" 뒤에 읽을 텍스트가 없습니다');
  }
  for (const k of ['reading', 'hint', 'explanation']) {
    if (step[k] !== undefined && !isStr(step[k])) r.err(`${p}.${k}`, `${k}는 비어 있지 않은 문자열이어야 합니다`);
  }
  if (step.tags !== undefined) {
    if (!Array.isArray(step.tags)) r.err(`${p}.tags`, 'tags는 문자열 배열이어야 합니다');
    else checkStringList(r, step.tags, `${p}.tags`, 0);
  }

  // audioMode: "each"면 "あ、い、う"처럼 、로 나눈 목록을 한 글자씩 천천히 읽는다
  if (step.audioMode !== undefined) {
    if (step.audioMode !== 'each') r.err(`${p}.audioMode`, 'audioMode는 "each"만 쓸 수 있습니다');
    else if (!isStr(step.audio) || !step.audio.includes('、')) r.err(`${p}.audioMode`, '"each"는 audio가 "tts:あ、い、う"처럼 、로 나뉜 목록일 때만 씁니다');
  }

  // write: 틀렸을 때 수업 끝에 따라 써 볼 단어 (가나만 1~6자, 모든 글자에 획순 데이터가 있어야 함)
  if (step.write !== undefined) {
    if (step.type === 'info') r.warn(`${p}.write`, '설명(info) 단계의 write는 쓰이지 않습니다');
    if (!isStr(step.write) || !/^[ぁ-んァ-ヶー]{1,6}$/.test(step.write)) {
      r.err(`${p}.write`, 'write는 히라가나·카타카나(ー 포함)만 1~6자여야 합니다');
    } else if (opts.strokes) {
      const lack = [...step.write].filter((ch) => !opts.strokes[ch]);
      if (lack.length) r.err(`${p}.write`, `획순 데이터가 없는 글자: ${lack.join(' ')} — tools\\fetch-strokes.ps1 을 실행하세요`);
    }
  }

  // 소리 파일이 빠짐없이 있는지 (audioIndex를 받았을 때만)
  // 평소에는 따로 집계만 하고, 출시 전 최종 검사(audioStrict)에서는 오류로 처리한다
  if (opts.audioIndex) {
    for (const t of stepAudioTexts(step)) {
      if (opts.audioIndex[t]) continue;
      r.audioMissing.push({ path: `${p}.audio`, text: t });
      if (opts.audioStrict) r.err(`${p}.audio`, `"${t}"의 소리 파일이 없습니다 — tools\\make-audio.ps1 을 실행하세요`);
    }
  }
}

// 일차 파일 하나 검사. opts: { ids(공유 Map), audioIndex, expectN, label }
function validateDay(day, opts, report) {
  opts = opts || {};
  const r = report || makeReport();
  const base = opts.label || 'day';
  const ids = opts.ids || new Map();

  if (!isObj(day)) { r.err(base, '일차 파일은 JSON 객체여야 합니다'); return r; }
  unknownFields(r, day, 'day', base);

  if (!isInt(day.n) || day.n < 1) r.err(`${base}.n`, 'n은 1 이상의 정수여야 합니다');
  else if (opts.expectN && day.n !== opts.expectN) r.err(`${base}.n`, `n이 ${opts.expectN}이어야 합니다 (목차 순서와 다름, 현재 ${day.n})`);
  if (!isStr(day.title)) r.err(`${base}.title`, 'title이 비어 있습니다');
  // topic: 홈 진도판 칸에 보이는 짧은 주제 (2026-12-23). 칸 폭에 맞게 6글자까지
  if (day.topic !== undefined) { if (!isStr(day.topic)) r.err(`${base}.topic`, 'topic은 비어 있지 않은 글자여야 합니다'); else if ([...day.topic].length > 6) r.warn(`${base}.topic`, `topic이 깁니다 (${[...day.topic].length}글자, 6글자까지 칸에 들어가요)`); }
  if (!isStr(day.goal)) r.err(`${base}.goal`, 'goal이 비어 있습니다');
  // 오늘 할 수 있게 된 것 (일차 끝 완료 화면에 크게 보여 줌). 한 줄 한국어. canDoReview: 일본어 표현이 있어 검수가 필요함
  if (day.canDo === undefined) r.warn(`${base}.canDo`, "canDo(오늘 할 수 있게 된 것)가 없습니다 — 완료 화면에 '할 수 있게 된 것'이 안 보입니다");
  else if (!isStr(day.canDo)) r.err(`${base}.canDo`, 'canDo는 비어 있지 않은 문자열이어야 합니다');
  else {
    if (/\n/.test(day.canDo)) r.err(`${base}.canDo`, 'canDo는 한 줄이어야 합니다');
    if (day.canDo.length > 60) r.warn(`${base}.canDo`, `canDo가 깁니다 (${day.canDo.length}자) — 휴대폰에서 한눈에 읽히게 60자 안으로 써 주세요`);
  }
  if (day.canDoReview !== undefined && typeof day.canDoReview !== 'boolean') r.err(`${base}.canDoReview`, 'canDoReview는 true/false여야 합니다');
  if (!DAY_TYPES.includes(day.type)) r.err(`${base}.type`, `type은 ${DAY_TYPES.join(' / ')} 중 하나여야 합니다`);
  if (!ACCESS.includes(day.access)) r.err(`${base}.access`, `access는 ${ACCESS.join(' / ')} 중 하나여야 합니다`);
  if (!STATUS.includes(day.status)) r.err(`${base}.status`, `status는 ${STATUS.join(' / ')} 중 하나여야 합니다`);
  if (!HINT_LEVELS.includes(day.hint)) r.err(`${base}.hint`, `hint는 ${HINT_LEVELS.join(' / ')} 중 하나여야 합니다 (발음 힌트 보이기/흐리게/숨기기)`);
  if (typeof day.estMinutes !== 'number' || !(day.estMinutes > 0)) r.err(`${base}.estMinutes`, 'estMinutes는 0보다 큰 숫자여야 합니다');
  else if (day.estMinutes > 10) r.warn(`${base}.estMinutes`, `${day.estMinutes}분은 '하루 5분' 목표보다 깁니다`);

  // 단어장 (선택): [["일본어", "읽기"], ["일본어", "읽기", "뜻"], ...] — 끝낸 일차의 '복습하기'에서 보여 준다
  if (day.words !== undefined) {
    const wp = `${base}.words`;
    if (!Array.isArray(day.words) || day.words.length === 0) r.err(wp, '[["일본어", "읽기", "뜻"], ...] 형태의 비어 있지 않은 배열이어야 합니다');
    else {
      const seen = new Set();
      day.words.forEach((w, i) => {
        if (!Array.isArray(w) || w.length < 2 || w.length > 3 || !w.every(isStr)) return r.err(`${wp}[${i}]`, '["일본어", "읽기"] 또는 ["일본어", "읽기", "뜻"]이어야 합니다');
        if (!KANA.test(w[0])) r.err(`${wp}[${i}][0]`, '첫 칸은 일본어여야 합니다');
        if (seen.has(w[0])) r.err(`${wp}[${i}][0]`, `"${w[0]}"가 중복됩니다`);
        seen.add(w[0]);
        if (opts.audioIndex && KANA.test(w[0]) && !opts.audioIndex[w[0].trim()]) {
          r.audioMissing.push({ path: `${wp}[${i}]`, text: w[0].trim() });
          if (opts.audioStrict) r.err(`${wp}[${i}]`, `"${w[0]}"의 소리 파일이 없습니다 — tools\\make-audio.ps1 을 실행하세요`);
        }
      });
    }
  }

  // 맛보기 (선택, 2026-12-19): 수업이 끝난 결과 화면에 "오늘 글자로 읽는 단어"와 인사 맛보기. 점수·복습과 무관
  //   { "words": [["일본어", "읽기", "뜻"], ...], "greeting": ["일본어", "읽기", "뜻"] }
  if (day.taster !== undefined) {
    const tp = `${base}.taster`;
    if (!isObj(day.taster)) r.err(tp, '{ "words": [...], "greeting": [...] } 형태여야 합니다');
    else {
      unknownFields(r, day.taster, 'taster', tp);
      const t = day.taster;
      const entries = [];
      if (t.words !== undefined) {
        if (!Array.isArray(t.words) || t.words.length === 0) r.err(`${tp}.words`, '[["일본어", "읽기", "뜻"], ...] 형태의 비어 있지 않은 배열이어야 합니다');
        else t.words.forEach((w, i) => entries.push([`${tp}.words[${i}]`, w]));
      }
      if (t.greeting !== undefined) entries.push([`${tp}.greeting`, t.greeting]);
      // situation: 인사를 쓰는 상황 한 줄 (선택, 2026-12-20) — 인사(greeting)가 있을 때만
      if (t.situation !== undefined) {
        if (!isStr(t.situation)) r.err(`${tp}.situation`, '인사를 쓰는 상황을 한 줄 글로 적어야 합니다');
        else if (t.greeting === undefined) r.err(`${tp}.situation`, 'situation은 greeting이 있을 때만 씁니다');
      }
      // 히라가나 구간(1-10일차) 인사 맛보기에는 "언제 써요?" 한 줄이 꼭 있어야 한다 (P1-1, 2026-12-20)
      if (t.greeting !== undefined && t.situation === undefined && day.n <= 10) r.err(`${tp}.situation`, '1-10일차 인사 맛보기에는 쓰는 상황 한 줄(situation)이 필요합니다');
      if (!entries.length) r.err(tp, 'words나 greeting 중 하나는 있어야 합니다');
      entries.forEach(([p, w]) => {
        if (!Array.isArray(w) || w.length !== 3 || !w.every(isStr)) return r.err(p, '["일본어", "읽기", "뜻"]이어야 합니다');
        if (!KANA.test(w[0])) r.err(`${p}[0]`, '첫 칸은 일본어여야 합니다');
        if (opts.audioIndex && !opts.audioIndex[w[0].trim()]) {
          r.audioMissing.push({ path: p, text: w[0].trim() });
          if (opts.audioStrict) r.err(p, `"${w[0]}"의 소리 파일이 없습니다 — tools\\make-audio.ps1 을 실행하세요`);
        }
      });
    }
  }

  if (day.type === 'review') {
    if (day.steps !== undefined) r.err(`${base}.steps`, '복습일은 steps 없이 review 범위만 적습니다 (문제는 앱이 자동으로 섞음)');
    const rv = day.review;
    if (!isObj(rv)) {
      r.err(`${base}.review`, '복습일은 review: { from, to, count }가 필요합니다');
    } else {
      unknownFields(r, rv, 'review', `${base}.review`);
      if (!isInt(rv.from) || rv.from < 1) r.err(`${base}.review.from`, 'from은 1 이상의 정수여야 합니다');
      if (!isInt(rv.to) || (isInt(day.n) && rv.to >= day.n)) r.err(`${base}.review.to`, 'to는 이 일차보다 앞이어야 합니다');
      if (isInt(rv.from) && isInt(rv.to) && rv.from > rv.to) r.err(`${base}.review`, 'from이 to보다 클 수 없습니다');
      if (!isInt(rv.count) || rv.count < 1) r.err(`${base}.review.count`, 'count는 1 이상의 정수여야 합니다');
      // pairs가 있으면: 히라가나 단어 ↔ 뜻 짝 맞추기로 복습 (per개씩 한 문제, repeat번 섞어서 반복)
      if (rv.pairs !== undefined) {
        const pp = `${base}.review.pairs`;
        if (!Array.isArray(rv.pairs) || rv.pairs.length < 2) r.err(pp, '[["일본어", "뜻"], ...] 형태로 2쌍 이상이어야 합니다');
        else {
          const seenL = new Set();
          const seenR = new Set();
          rv.pairs.forEach((pr, i) => {
            if (!Array.isArray(pr) || pr.length !== 2 || !isStr(pr[0]) || !isStr(pr[1])) return r.err(`${pp}[${i}]`, '["일본어", "뜻"] 두 칸이어야 합니다');
            if (!KANA.test(pr[0])) r.err(`${pp}[${i}][0]`, '왼쪽은 일본어(가나)여야 합니다');
            if (seenL.has(pr[0])) r.err(`${pp}[${i}][0]`, `"${pr[0]}"가 중복됩니다`);
            if (seenR.has(pr[1])) r.err(`${pp}[${i}][1]`, `뜻 "${pr[1]}"가 중복되면 짝을 구별할 수 없습니다`);
            seenL.add(pr[0]); seenR.add(pr[1]);
            if (opts.audioIndex && KANA.test(pr[0]) && !opts.audioIndex[pr[0].trim()]) {
              r.audioMissing.push({ path: `${pp}[${i}]`, text: pr[0].trim() });
              if (opts.audioStrict) r.err(`${pp}[${i}]`, `"${pr[0]}"의 소리 파일이 없습니다 — tools\\make-audio.ps1 을 실행하세요`);
            }
          });
        }
        if (rv.per !== undefined && (!isInt(rv.per) || rv.per < 2 || rv.per > 6)) r.err(`${base}.review.per`, 'per(한 문제에 묶을 짝 수)는 2~6이어야 합니다');
        if (rv.repeat !== undefined && (!isInt(rv.repeat) || rv.repeat < 1 || rv.repeat > 3)) r.err(`${base}.review.repeat`, 'repeat는 1~3이어야 합니다');
      }
    }
  } else if (day.type === 'lesson') {
    if (day.review !== undefined) r.warn(`${base}.review`, '수업일에는 review를 쓰지 않습니다');
    if (!Array.isArray(day.steps) || day.steps.length === 0) {
      r.err(`${base}.steps`, 'steps는 비어 있지 않은 배열이어야 합니다');
    } else {
      day.steps.forEach((step, si) => {
        let sp = `${base}.steps[${si}]`;
        if (!isObj(step)) return r.err(sp, '객체여야 합니다');
        if (!isStr(step.id)) r.err(`${sp}.id`, 'id가 비어 있거나 문자열이 아닙니다');
        else {
          if (ids.has(step.id)) r.err(`${sp}.id`, `id "${step.id}"이(가) 중복됩니다 (처음 나온 곳: ${ids.get(step.id)})`);
          else ids.set(step.id, sp);
          if (isInt(day.n) && !step.id.startsWith(`d${pad2(day.n)}-`)) r.warn(`${sp}.id`, `id는 "d${pad2(day.n)}-"로 시작하는 게 규칙입니다 (다른 일차에서 복사했나요?)`);
          sp += `#${step.id}`;
        }
        checkStep(r, step, sp, opts);
      });
    }
  }
  return r;
}

// 목차 + 일차 전체 검사. days[i]는 course.days[i].file을 읽은 객체
function validateCourse(course, days, opts) {
  opts = opts || {};
  const r = makeReport();
  if (!isObj(course)) { r.err('course.json', '목차는 JSON 객체여야 합니다'); return r; }
  unknownFields(r, course, 'course', 'course');
  if (!isStr(course.id)) r.err('course.id', 'id가 비어 있습니다');
  if (!isStr(course.title)) r.err('course.title', 'title이 비어 있습니다');
  if (!isInt(course.version) || course.version < 1) r.err('course.version', 'version은 1 이상의 정수여야 합니다');
  if (course.rules !== undefined) {
    if (!isObj(course.rules)) r.err('course.rules', 'rules는 객체여야 합니다');
    else {
      unknownFields(r, course.rules, 'rules', 'course.rules');
      const { dailyNewDays, dayStartsAt } = course.rules;
      if (dailyNewDays !== undefined && (!isInt(dailyNewDays) || dailyNewDays < 1)) r.err('course.rules.dailyNewDays', '1 이상의 정수여야 합니다');
      if (dayStartsAt !== undefined && (!isInt(dayStartsAt) || dayStartsAt < 0 || dayStartsAt > 23)) r.err('course.rules.dayStartsAt', '0~23 사이 정수(시)여야 합니다');
    }
  }
  if (!Array.isArray(course.days) || course.days.length === 0) {
    r.err('course.days', 'days는 비어 있지 않은 배열이어야 합니다');
    return r;
  }

  const ids = new Map();
  course.days.forEach((ref, i) => {
    const rp = `course.days[${i}]`;
    if (!isObj(ref)) return r.err(rp, '{ "n": 번호, "file": "days/dayNN.json" } 형태여야 합니다');
    unknownFields(r, ref, 'dayRef', rp);
    if (ref.n !== i + 1) r.err(`${rp}.n`, `n은 ${i + 1}이어야 합니다 — 1부터 순서대로`);
    if (!isStr(ref.file)) return r.err(`${rp}.file`, 'file이 비어 있습니다');
    const day = days ? days[i] : undefined;
    if (day === undefined || day === null) return r.err(rp, `일차 파일 "${ref.file}"을(를) 읽지 못했습니다`);
    validateDay(day, { ids, audioIndex: opts.audioIndex, audioStrict: opts.audioStrict, strokes: opts.strokes, expectN: i + 1, label: ref.file }, r);
  });

  // 맛보기 단어는 그날까지 나온 글자(그날까지 단어장에 나온 모든 글자)만으로 써야 한다 — 인사(greeting)는 소리 맛보기라 예외
  const learned = new Set();
  course.days.forEach((ref, i) => {
    const day = days && days[i];
    if (!isObj(day)) return;
    (Array.isArray(day.words) ? day.words : []).forEach((w) => { if (Array.isArray(w) && isStr(w[0])) [...w[0].replace(/\s/g, '')].forEach((ch) => learned.add(ch)); });
    // 그날 문제에서 쓰게 하는 글자(write)도 배운 글자로 친다 (예: 1일차 う)
    (Array.isArray(day.steps) ? day.steps : []).forEach((s) => { if (isObj(s) && isStr(s.write)) [...s.write].forEach((ch) => learned.add(ch)); });
    // 4번째 보기(extra)의 히라가나·가타카나도 그날까지 나온 글자여야 한다 (한글·숫자는 검사하지 않음)
    (Array.isArray(day.steps) ? day.steps : []).forEach((s, j) => {
      if (!isObj(s) || !isStr(s.extra)) return;
      const miss = [...s.extra].filter((ch) => /[ぁ-んァ-ヶ]/.test(ch) && !learned.has(ch));
      if (miss.length) r.err(`${ref.file}.steps[${j}].extra`, `"${s.extra}"에 아직 안 배운 글자가 있습니다: ${[...new Set(miss)].join(' ')}`);
    });
    const tw = isObj(day.taster) && Array.isArray(day.taster.words) ? day.taster.words : [];
    tw.forEach((w, j) => {
      if (!Array.isArray(w) || !isStr(w[0])) return;
      const miss = [...w[0].replace(/\s/g, '')].filter((ch) => !learned.has(ch));
      if (miss.length) r.err(`${ref.file}.taster.words[${j}]`, `"${w[0]}"에 아직 안 배운 글자가 있습니다: ${[...new Set(miss)].join(' ')}`);
    });
  });

  // v126 (2026-12-26): 같은 가나 단어를 다른 한글 발음으로 적은 곳 — 단어장(words)·맛보기(taster.words)·따라 말하기(say + reading)
  // 앱 규칙: 들리는 소리대로 (ん: ま·ば·ぱ 앞 ㅁ, か·が 앞 ㅇ, 그 밖·말 끝 ㄴ / っ: か 앞 ㄱ, ぱ 앞 ㅂ, 그 밖 ㅅ / 장음은 모음 한 번 더)
  const readings = new Map(); // 가나 → Map(한글 → 처음 나온 곳)
  const addReading = (kana, ko, where) => {
    if (!isStr(kana) || !isStr(ko) || !/^[ぁ-んァ-ヶー\s]+$/.test(kana) || !/[가-힣]/.test(ko)) return;
    const k = kana.replace(/\s/g, ''), v = ko.replace(/[\s,.~!?。、]/g, '');
    if (!readings.has(k)) readings.set(k, new Map());
    if (!readings.get(k).has(v)) readings.get(k).set(v, where);
  };
  course.days.forEach((ref, i) => {
    const day = days && days[i];
    if (!isObj(day)) return;
    (Array.isArray(day.words) ? day.words : []).forEach((w, j) => { if (Array.isArray(w)) addReading(w[0], w[1], `${ref.file}.words[${j}]`); });
    const tw = isObj(day.taster) && Array.isArray(day.taster.words) ? day.taster.words : [];
    tw.forEach((w, j) => { if (Array.isArray(w)) addReading(w[0], w[1], `${ref.file}.taster.words[${j}]`); });
    (Array.isArray(day.steps) ? day.steps : []).forEach((s, j) => {
      if (isObj(s) && s.type === 'speak' && isStr(s.reading) && !s.reading.includes('·')) addReading(s.say, s.reading, `${ref.file}.steps[${j}].reading`);
    });
  });
  for (const [kana, m] of readings) {
    if (m.size > 1) r.warn(`발음 표기 ${kana}`, `같은 단어를 다르게 적었습니다: ${[...m].map(([v, w]) => `${v} (${w})`).join(' / ')}`);
  }

  // 복습일 범위에 문제가 충분한지
  course.days.forEach((ref, i) => {
    const day = days && days[i];
    if (!isObj(day) || day.type !== 'review' || !isObj(day.review)) return;
    const { from, to, count } = day.review;
    if (!isInt(from) || !isInt(to)) return;
    let pool = 0;
    for (let n = from; n <= to; n++) {
      const d = days[n - 1];
      // 범위 안의 복습일은 문제가 없으므로 자연히 건너뛴다
      if (d && Array.isArray(d.steps)) pool += d.steps.filter((s) => s && !UNSCORED_TYPES.includes(s.type)).length;
    }
    if (pool < count) r.warn(`${ref.file}.review.count`, `범위(${from}~${to}일차)에 문제가 ${pool}개뿐이라 ${count}문제를 다 채울 수 없습니다`);
  });
  return r;
}

// ───────── 단계(Stage)와 통과 테스트 ─────────
const STAGE_STATUS = ['ready', 'planned'];
const STAGE_FIELDS = {
  stages: ['version', 'gateDefaults', 'stages'],
  gateDefaults: ['passRate'],
  stage: ['id', 'order', 'title', 'subtitle', 'status', 'courses', 'unlock', 'gate', 'passRate'],
  courseRef: ['id', 'file'],
  unlock: ['type', 'stage'],
  gate: ['id', 'stage', 'title', 'hint', 'passRate', 'range', 'areas'],
  area: ['id', 'title', 'desc', 'days', 'count', 'from'],
};
const stageUnknown = (r, obj, kind, path) => {
  for (const k of Object.keys(obj)) if (!STAGE_FIELDS[kind].includes(k)) r.warn(`${path}.${k}`, '알 수 없는 필드입니다 (오타일 수 있음)');
};
const isRate = (v) => typeof v === 'number' && v > 0 && v <= 1;

// content/stages.json 검사
function validateStages(data, opts) {
  opts = opts || {};
  const r = opts.report || makeReport();
  const P = 'stages.json';
  if (!isObj(data)) { r.err(P, 'JSON 객체여야 합니다'); return r; }
  stageUnknown(r, data, 'stages', P);
  if (!isInt(data.version) || data.version < 1) r.err(`${P}.version`, 'version은 1 이상의 정수여야 합니다');
  if (!isObj(data.gateDefaults) || !isRate(data.gateDefaults.passRate)) {
    r.err(`${P}.gateDefaults.passRate`, '합격 기준은 0보다 크고 1 이하인 숫자여야 합니다 (예: 0.8 = 80%)');
  } else stageUnknown(r, data.gateDefaults, 'gateDefaults', `${P}.gateDefaults`);
  if (!Array.isArray(data.stages) || !data.stages.length) { r.err(`${P}.stages`, '비어 있지 않은 배열이어야 합니다'); return r; }

  const byId = new Map();
  data.stages.forEach((s, i) => {
    const p = `${P}.stages[${i}]`;
    if (!isObj(s)) return r.err(p, '객체여야 합니다');
    stageUnknown(r, s, 'stage', p);
    if (!isStr(s.id)) r.err(`${p}.id`, 'id가 비어 있습니다');
    else if (byId.has(s.id)) r.err(`${p}.id`, `id "${s.id}"가 중복됩니다`);
    else byId.set(s.id, { s, i });
    if (s.order !== i) r.err(`${p}.order`, `order는 ${i}이어야 합니다 — 0부터 순서대로`);
    if (!isStr(s.title)) r.err(`${p}.title`, 'title이 비어 있습니다');
    if (!STAGE_STATUS.includes(s.status)) r.err(`${p}.status`, `status는 ${STAGE_STATUS.join(' / ')} 중 하나여야 합니다`);
    if (s.passRate !== undefined && !isRate(s.passRate)) r.err(`${p}.passRate`, '0보다 크고 1 이하인 숫자여야 합니다');
    if (!Array.isArray(s.courses)) r.err(`${p}.courses`, '배열이어야 합니다 (준비 중이면 빈 배열)');
    else {
      s.courses.forEach((c, j) => {
        const cp = `${p}.courses[${j}]`;
        if (!isObj(c)) return r.err(cp, '{ "id": 코스 id, "file": "course.json" } 형태여야 합니다');
        stageUnknown(r, c, 'courseRef', cp);
        if (!isStr(c.id)) r.err(`${cp}.id`, 'id가 비어 있습니다');
        if (!isStr(c.file)) r.err(`${cp}.file`, 'file이 비어 있습니다');
        if (opts.courseIds && isStr(c.id) && opts.courseIds[c.file] !== undefined && opts.courseIds[c.file] !== c.id) {
          r.err(`${cp}.id`, `"${c.file}"의 실제 id는 "${opts.courseIds[c.file]}"입니다`);
        }
      });
      if (s.status === 'ready' && !s.courses.length) r.err(`${p}.courses`, '준비 완료(ready) 단계에는 코스가 하나 이상 있어야 합니다');
    }
    if (s.gate !== null && s.gate !== undefined && !isStr(s.gate)) r.err(`${p}.gate`, '통과 테스트 파일 경로이거나 null이어야 합니다');
    if (s.status === 'ready' && !isStr(s.gate) && i < data.stages.length - 1) r.warn(`${p}.gate`, '통과 테스트가 없어 다음 단계가 열리지 않습니다');
  });

  // 열리는 조건: 첫 단계만 처음부터 열리고, 나머지는 앞 단계의 통과 테스트
  data.stages.forEach((s, i) => {
    if (!isObj(s)) return;
    const p = `${P}.stages[${i}].unlock`;
    const u = s.unlock;
    if (!isObj(u)) return r.err(p, '{ "type": "start" } 또는 { "type": "gate", "stage": "앞 단계 id" } 형태여야 합니다');
    stageUnknown(r, u, 'unlock', p);
    if (u.type === 'start') {
      if (i !== 0) r.err(`${p}.type`, '처음부터 열리는(start) 단계는 첫 단계 하나뿐이어야 합니다');
    } else if (u.type === 'gate') {
      if (i === 0) r.err(`${p}.type`, '첫 단계는 처음부터 열려 있어야 합니다 (type: "start")');
      const ref = byId.get(u.stage);
      if (!ref) r.err(`${p}.stage`, `"${u.stage}" 단계가 없습니다`);
      else if (ref.i >= i) r.err(`${p}.stage`, '앞 단계의 통과 테스트만 조건으로 쓸 수 있습니다');
    } else r.err(`${p}.type`, 'type은 "start" 또는 "gate"여야 합니다');
  });
  return r;
}

// content/gates/*.json 검사. stepIndex: 문제 id → step (그 단계 코스의 문제들)
function validateGate(gate, opts) {
  opts = opts || {};
  const r = opts.report || makeReport();
  const P = opts.label || 'gate';
  if (!isObj(gate)) { r.err(P, 'JSON 객체여야 합니다'); return r; }
  stageUnknown(r, gate, 'gate', P);
  if (!isStr(gate.id)) r.err(`${P}.id`, 'id가 비어 있습니다');
  if (!isStr(gate.title)) r.err(`${P}.title`, 'title이 비어 있습니다');
  if (opts.stageId && gate.stage !== opts.stageId) r.err(`${P}.stage`, `stage는 "${opts.stageId}"여야 합니다`);
  if (gate.hint !== undefined && !HINT_LEVELS.includes(gate.hint)) r.err(`${P}.hint`, `hint는 ${HINT_LEVELS.join(' / ')} 중 하나여야 합니다`);
  if (gate.passRate !== undefined && !isRate(gate.passRate)) r.err(`${P}.passRate`, '0보다 크고 1 이하인 숫자여야 합니다');
  if (!Array.isArray(gate.areas) || !gate.areas.length) { r.err(`${P}.areas`, '영역이 하나 이상 있어야 합니다'); return r; }

  // 출제 범위: range = [첫 일차, 끝 일차] (이 단계 코스에서 배우는 일차). 모든 문제와 영역 days가 이 안에 있어야 한다.
  // 문제의 일차는 id 앞부분(d12-s03 → 12일차)으로 확인한다.
  const dayOf = (id) => { const m = /^d(\d+)-/.exec(id); return m ? Number(m[1]) : null; };
  let range = null;
  if (gate.range === undefined) r.warn(`${P}.range`, '출제 범위(range: [첫 일차, 끝 일차])를 적어 두면 범위 밖 문제를 잡아낼 수 있습니다');
  else if (!Array.isArray(gate.range) || gate.range.length !== 2 || !gate.range.every((n) => isInt(n) && n >= 1) || gate.range[0] > gate.range[1]) r.err(`${P}.range`, 'range는 [첫 일차, 끝 일차] 형태의 정수 2개여야 합니다 (예: [1, 30])');
  else range = gate.range;
  if (range && opts.stepIndex) {
    const last = Math.max(0, ...[...opts.stepIndex.keys()].map(dayOf).filter((n) => n !== null));
    if (range[1] > last) r.err(`${P}.range`, `끝 일차 ${range[1]}가 이 단계 코스의 마지막 일차(${last})보다 큽니다`);
  }
  const inRange = (n) => !range || (n >= range[0] && n <= range[1]);
  const rangeText = range ? `${range[0]}~${range[1]}일차` : '';

  const areaIds = new Set();
  const used = new Map();
  gate.areas.forEach((a, i) => {
    const p = `${P}.areas[${i}]`;
    if (!isObj(a)) return r.err(p, '객체여야 합니다');
    stageUnknown(r, a, 'area', p);
    if (!isStr(a.id)) r.err(`${p}.id`, 'id가 비어 있습니다');
    else if (areaIds.has(a.id)) r.err(`${p}.id`, `id "${a.id}"가 중복됩니다`);
    else areaIds.add(a.id);
    if (!isStr(a.title)) r.err(`${p}.title`, 'title이 비어 있습니다 (예: 문자, 단어, 문장)');
    const daysOk = Array.isArray(a.days) && a.days.every((n) => isInt(n) && n >= 1);
    if (a.days !== undefined && !daysOk) r.err(`${p}.days`, '이 영역이 출제하는 일차 번호 배열이어야 합니다');
    if (daysOk) a.days.forEach((n) => { if (!inRange(n)) r.err(`${p}.days`, `${n}일차는 이 테스트의 출제 범위(${rangeText}) 밖입니다`); });
    if (!Array.isArray(a.from) || !a.from.length) return r.err(`${p}.from`, '출제할 문제 id 목록이 비어 있습니다');
    if (!isInt(a.count) || a.count < 1) r.err(`${p}.count`, '1 이상의 정수여야 합니다');
    else if (a.count > a.from.length) r.err(`${p}.count`, `문제 목록(${a.from.length}개)보다 많이 낼 수 없습니다`);
    a.from.forEach((id, j) => {
      const fp = `${p}.from[${j}]`;
      if (!isStr(id)) return r.err(fp, '문제 id 문자열이어야 합니다');
      const dn = dayOf(id);
      if (dn === null) r.err(fp, `"${id}"에서 일차를 알 수 없습니다 (id는 d12-s03처럼 일차로 시작해야 합니다)`);
      else {
        if (!inRange(dn)) r.err(fp, `"${id}"는 ${dn}일차 문제라 이 테스트의 출제 범위(${rangeText}) 밖입니다`);
        if (daysOk && !a.days.includes(dn)) r.err(fp, `"${id}"는 ${dn}일차 문제인데 이 영역의 출제 일차(days)에 없습니다`);
      }
      if (opts.stepIndex) {
        const st = opts.stepIndex.get(id);
        if (!st) r.err(fp, `"${id}" 문제가 이 단계의 코스에 없습니다`);
        else if (st.type === 'info') r.err(fp, `"${id}"는 설명 화면이라 출제할 수 없습니다`);
        else if (st.type === 'speak') r.err(fp, `"${id}"는 따라 말하기(채점 없음)라 출제할 수 없습니다`);
      }
      if (used.has(id)) r.warn(fp, `"${id}"가 "${used.get(id)}" 영역에도 있습니다`);
      else used.set(id, a.title);
    });
  });
  return r;
}

function formatResult(name, r) {
  const lines = [];
  const ok = r.errors.length === 0;
  lines.push(`${ok ? '통과' : '실패'}  ${name}  (오류 ${r.errors.length}개, 경고 ${r.warnings.length}개)`);
  for (const e of r.errors) lines.push(`  [오류] ${e.path}\n         ${e.msg}`);
  for (const w of r.warnings) lines.push(`  [경고] ${w.path}\n         ${w.msg}`);
  const missing = (r.audioMissing || []).length;
  if (missing && !r.errors.some((e) => e.path.endsWith('.audio'))) {
    const uniq = new Set(r.audioMissing.map((m) => m.text)).size;
    lines.push(`  [소리] 아직 소리 파일이 없는 문장 ${uniq}개 — 마지막에 tools\\make-audio.ps1 로 한 번에 만들 예정`);
  }
  return lines.join('\n');
}

function main() {
  const fs = require('fs');
  const path = require('path');
  const usage = '사용법: node validate.js <content/course.json | content/stages.json | content/days/dayNN.json> [--strict]';
  const args = process.argv.slice(2);
  const strict = args.includes('--strict');
  const audioStrict = args.includes('--final'); // 출시 전 최종 검사: 소리 누락도 오류
  const file = args.find((a) => !a.startsWith('--'));
  if (!file) { console.error(usage); process.exit(2); }

  const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, ''));
  let data;
  try { data = readJson(file); } catch (e) {
    console.log(`실패  ${file}\n  [오류] JSON을 읽을 수 없습니다: ${e.message}`);
    process.exit(1);
  }

  let r;
  if (Array.isArray(data.stages)) {
    // node validate.js content/stages.json — 단계 목록 + 각 단계의 통과 테스트(코스 문제 id까지) 검사
    const dir = path.dirname(file);
    r = makeReport();
    const courseIds = {};
    const stepsByStage = new Map();
    for (const s of data.stages) {
      const index = new Map();
      for (const c of (s && s.courses) || []) {
        try {
          const cj = readJson(path.join(dir, c.file));
          courseIds[c.file] = cj.id;
          for (const ref of cj.days || []) {
            const d = readJson(path.join(dir, ref.file));
            for (const st of d.steps || []) index.set(st.id, st);
          }
        } catch (e) { r.err(`stages.json → ${c.file}`, `코스를 읽지 못했습니다: ${e.message}`); }
      }
      if (s && s.id) stepsByStage.set(s.id, index);
    }
    validateStages(data, { courseIds, report: r });
    for (const s of data.stages) {
      if (!s || typeof s.gate !== 'string') continue;
      try { validateGate(readJson(path.join(dir, s.gate)), { stepIndex: stepsByStage.get(s.id), stageId: s.id, label: s.gate, report: r }); }
      catch (e) { r.err(s.gate, `통과 테스트 파일을 읽지 못했습니다: ${e.message}`); }
    }
  } else if (Array.isArray(data.days)) {
    const dir = path.dirname(file);
    const days = data.days.map((ref) => {
      try { return readJson(path.join(dir, ref.file)); } catch (_) { return null; }
    });
    let audioIndex = {};
    try { audioIndex = readJson(path.join(dir, '..', 'audio', 'index.json')).files || {}; } catch (_) { /* 목록 없음 → 전부 누락 */ }
    let strokes = null;
    try { strokes = readJson(path.join(dir, '..', 'strokes', 'strokes.json')).chars; } catch (_) { /* 획순 데이터 없음 → 글자 검사 생략 */ }
    r = validateCourse(data, days, { audioIndex, audioStrict, strokes });
  } else {
    r = validateDay(data, {});
  }
  console.log(formatResult(file, r));
  process.exit(r.errors.length || (strict && r.warnings.length) ? 1 : 0);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { validateCourse, validateDay, validateStages, validateGate, formatResult, stepAudioTexts, STEP_TYPES };
  if (typeof require !== 'undefined' && require.main === module) main();
} else {
  globalThis.validateCourse = validateCourse;
  globalThis.validateDay = validateDay;
  globalThis.validateStages = validateStages;
  globalThis.validateGate = validateGate;
  globalThis.formatResult = formatResult;
  globalThis.stepAudioTexts = stepAudioTexts;
}
})();
