# 30일 일본어 첫걸음 (PWA)

일본어를 처음 배우는 한국인 성인이 하루 5분씩 30일 공부하는 웹앱. 빌드 도구 없이 HTML·CSS·JS만으로 동작합니다.

## 실행

```powershell
powershell -ExecutionPolicy Bypass -File tools\serve.ps1
```

브라우저(크롬·엣지)에서 http://localhost:8765/ 를 엽니다. 콘텐츠 검사는 http://localhost:8765/check.html
(Claude 앱 안의 미리보기 창은 소리가 나오지 않으니 일반 브라우저로 확인하세요.)

## 구성

| 파일 | 역할 |
|---|---|
| `index.html`, `style.css`, `app.js` | 앱 (진도판 → 수업 → 결과, 단계 목록 → 통과 테스트) |
| `content/course.json` | 목차: 코스 정보, 해금 규칙, 일차 파일 목록 |
| `content/days/dayNN.json` | 일차별 내용 |
| `content/stages.json` | 단계(Stage 0~5) 목록: 포함 코스, 열리는 조건, 통과 테스트 파일, 합격 기준 |
| `content/gates/stageN.json` | 단계 통과 테스트: 영역(문자·단어·문장)별 출제 문제 id와 문항 수 |
| `validate.js`, `check.html` | 콘텐츠 검사기 (소리 파일 누락까지 검사) |
| `audio/` | 소리 파일과 목록 — `tools/make-audio.ps1`이 만듦 |
| `strokes/strokes.json` | 따라 쓰기용 획순 데이터 — KanjiVG (CC BY-SA 3.0), `tools/fetch-strokes.ps1`이 만듦 |
| `review/검수목록.csv` | 원어민 검수용 표 — `tools/make-review-sheet.ps1`이 만듦 |
| `sw.js`, `manifest.webmanifest`, `icons/` | PWA (설치, 오프라인, 소리 미리 받기) |
| `tools/` | 개발용 스크립트 (배포하지 않음) |
| `.env` | 음성합성 키 (공유·배포 금지, `.gitignore`에 포함) |

## 학습 규칙 (course.json `rules`, app.js 상단)

- 앞 일차를 끝내면 다음 일차가 열린다. 하루(새벽 4시 기준)에 새로 끝낼 수 있는 일차는 2개까지.
- 끝낸 일차는 언제든 다시 할 수 있고, 다시 해도 하루 제한에 세지 않는다.
- **간격 반복 복습:** 틀린 문제는 복습 목록(`review`, 다시 낼 날짜 `due`)에 저장 → **1일 뒤** 수업 앞에 다시 출제 → 맞히면 **3일 뒤** → 또 맞히면(두 번 연속) 목록에서 빠지고 **7일 뒤 마지막 확인**(`recheck`) 한 번. 마지막 확인을 틀리면 다시 목록(1일 뒤)부터. 수업 앞에는 날짜가 된 문제만 최대 3개. 날짜 전에 맞힌 것("틀린 문제 다시 풀기")은 연습으로만 친다. "조금 더 연습할래요"로 올린 문제는 날짜와 상관없이 바로 다음 수업에. 예전 기록(날짜 없음)은 틀린 날 +1일(한 번 맞혔으면 +3일)로 이어 쓴다.
- 진도판: 복습 목록에 2문제 이상 남은 일차 칸 왼쪽 위에 작은 숫자(예: •3).
- 정답률 60% 미만이면 "복습 먼저 해볼까요?"를 권하지만 다음 일차는 막지 않는다.
- 5·10·15·20·25일차는 복습일: 앞에 날짜가 된 복습 문제 최대 3개, 이어서 `review.pairs`의 일본어 단어 ↔ 뜻 짝 맞추기 (`per`쌍씩 한 문제, `repeat`번 섞어 반복). `pairs`가 없으면 범위의 문제를 섞어 출제.
- 진행 상황은 브라우저 저장소(`localStorage`의 `ja30:progress`)에 저장. 서버 없음.

## 단계(Stage)와 통과 테스트

- 30일 코스 위에 얹은 상위 레이어. Stage 0 = 30일 왕초보 탈출, Stage 1~5 = JLPT N5~N1 (지금은 "준비 중").
- Stage 0만 처음부터 열려 있고, 각 단계는 **앞 단계 통과 테스트에 합격**하면 열린다. 코스를 다 끝내지 않아도 테스트를 볼 수 있다 (건너뛰기).
- 합격 기준은 `stages.json`의 `gateDefaults.passRate`(기본 0.8 = 80%). 단계(`stage.passRate`)나 테스트 파일(`passRate`)에서 따로 정할 수도 있다.
- 테스트는 볼 때마다 영역별 문제 목록(`from`)에서 `count`개를 새로 뽑는다. 한글 발음 힌트는 숨긴다(`hint`).
- 불합격하면 영역별 점수를 보여 주고, 기준에 못 미친 영역마다 "복습하기"(그 영역 문제 10개, 틀린 것 먼저) → "다시 시험 보기". 재시험 횟수 제한 없음.
- 테스트에서 틀린 문제는 30일 코스의 복습 목록에도 들어가 다음 수업 앞에 다시 나온다.
- 화면: 홈(현재 단계의 진도판, 맨 위 "단계 보기 ›") → 단계 목록 → 통과 테스트 안내 → 테스트 → 결과.
- 기록: `localStorage`의 `ja:stages` (단계별 상태·시도 횟수·최고 점수·지난 점수·통과 일시). 30일 코스 기록 `ja30:progress`는 그대로이고, 새 코스는 `ja:progress:<코스 id>`에 저장.
- 통과 테스트 안내 화면은 시험 전에 **통과 기준**(영역별 문제 수·통과율·힌트 숨김)과 **영역별 지금 달성도**를 보여 준다. 숫자는 모두 JSON에서 읽는다. 달성도 = 그 영역 문제 중 풀어 본 문제에서 마지막에 맞힌 비율 (`ja30:progress`의 `stats[문제 id] = {n, ok, last, at}`, 2026-12-19부터 쌓임).
- **새 단계 콘텐츠 넣기:** 코스 파일(예: `content/n5/course.json`, 일차 파일 경로는 그 폴더 기준)과 통과 테스트 파일을 만들고, `stages.json`의 해당 단계에 `courses`·`gate`를 적고 `status`를 `"ready"`로 바꾸면 된다. check.html이 단계·테스트 파일도 검사한다.

## 이벤트 기록 (기기 안에만)

- `localStorage`의 `ja:events` (테스트 사이트는 `test:ja:events`). 서버로 보내지 않는다. 무작위 익명 번호(`uid`)만 쓰고 이름·이메일은 받지 않는다. 최대 5000개, 넘으면 오래된 것부터 지운다. 관리자 모드에서는 기록하지 않는다.
- 이벤트: `app_open`, `day_return`(처음 연 날부터 며칠째 `dayNo`, 며칠 만 `gapDays`), `course_start`, `lesson_start`, `step_answer`(정답 여부·걸린 시간 `ms`·태그), `lesson_complete`, `lesson_exit`(몇 번째 문제 `at`에서, 뒤로 `back`/앱 닫기 `close`), `review_start`, `review_complete`, `course_complete`, `gate_start`, `gate_complete`(영역별 점수), `speak_attempt`, `speak_selfcheck`(따라 말하기).
- **보기·내보내기:** 주소 끝에 `#log` (예: `https://enlsow.github.io/ja30/#log`). 종류별 개수, 최근 50개, JSON·CSV(엑셀) 내보내기, 기록 지우기.

## 따라 쓰기

- 일차 수업(복습일 포함)을 다 풀면, 그날 틀린 문제의 `write` 단어(짝 맞추기는 실제로 잘못 짝지은 단어)를 최대 3개까지 손으로 써 본다. 한 단어를 ① 획순 보기 → ② 따라 쓰기 → ③ 혼자 쓰기 세 화면으로 나누고, 쓰는 칸에서는 화면이 스크롤되지 않는다.
- ① 흐린 본보기 위에 따라 쓰기 → ② 안 보고 쓰기 → ③ 본보기와 겹쳐 보고 "맞게 썼어요 / 다시 쓸래요"를 스스로 선택. 자동 채점은 없다.
- 위쪽 본보기는 획마다 색과 번호, "▶ 획순 보기"로 한 획씩 그려진다. 휴대폰은 손가락, 컴퓨터는 마우스로 쓴다.
- 일차 완료는 문제를 다 푼 순간 기록된다 (따라 쓰기를 건너뛰거나 도중에 나가도 완료).
- **쓰기 노트:** 진도판에서 끝낸 일차를 누르면 "✍️ 쓰기 노트" → 그날 단어장(`words`)의 글자·단어(6글자 이하, 획순 데이터가 있는 것) 카드. 카드를 누르면 같은 세 화면으로 쓰고, "맞게 썼어요"마다 `progress.writes[글자] = { count, at }`가 하나씩 는다. "한 번 더 / 다음 글자 ›"로 반복. 30일 전체 (`NOTE_TRIAL_MAX`).
- **말하기 노트:** 쓰기 노트 아래 "🗣️ 말하기 노트" → 그날 단어장(`words`, 복습일은 `review.pairs`)에서 소리 파일이 있는 글자·단어·표현 카드(한글 발음·말한 횟수 표시, 7자 넘는 표현은 한 줄 전체). 카드를 누르면 뜻·한글 발음과 함께 원음이 나오고, 수업의 따라 말하기와 같은 녹음 → 번갈아 듣기 → "비슷해요 / 다시 해볼래요". "비슷해요"마다 `progress.says[단어] = { count, tries, at }`. "🎙️ 한 번 더 녹음 / 다음 ›"로 반복. 녹음은 저장하지 않고 화면을 벗어나면 지운다. 이벤트는 `speak_attempt`·`speak_selfcheck`에 `source: "note"`, `word`를 붙인다. 30일 전체.
- 새 글자가 필요하면 `powershell -ExecutionPolicy Bypass -File tools\fetch-strokes.ps1` (KanjiVG에서 다시 받음). 출처 표기는 홈 화면 아래와 `strokes/LICENSE.txt`.

## 일차 파일 형식

```jsonc
{
  "n": 2, "title": "か행 かきくけこ", "goal": "…",
  "type": "lesson",          // lesson(수업) | review(복습일)
  "access": "free",          // free | paid  — 나중에 결제를 붙일 때 사용 (지금은 표시만)
  "status": "ready",         // draft(임시) | ready(작성 완료)
  "hint": "show",            // 한글 발음 힌트: show(보이기) | dim(흐리게, 눌러서 보기) | hide(숨기기)
  "estMinutes": 5,
  "steps": [ … ]             // 복습일은 steps 대신 "review": { "from", "to", "count", "pairs": [["あお","파랑"], …], "per": 4, "repeat": 1 }
  // 직접 입력: fill에 "mode": "read"(글자 write를 보고 한글·로마자로 읽기 입력, "romaji": ["shi"] — 로마자 표기 변형은 앱이 자동 인정) / "dictation"(audio를 듣고 가나로 받아쓰기, 앱 안 가나 글자판 + 일본어 키보드 전환, "pad"로 글자판 지정 가능). 발음 reading은 숨기고 hint("힌트 보기")로만. 힌트 사용은 progress.hints에 기록, 힌트 보고 맞힌 입력 문제는 복습 목록에도 올림
  // "canDo": "…할 수 있어요" — 일차 끝 완료 화면에 크게 보여 주고 "해낼 수 있어요 / 조금 더 연습할래요"로 스스로 확인 (기록: completed[n].self = can/more, 진도판에 작은 체크/점). "canDoReview": true = 일본어 표현이 있어 검수 필요
  // "words": [["あ","아"], ["あお","아오","파랑"], …] — 단어장. 끝낸 일차를 누르고 '복습하기'에서 본다 (뜻 없는 항목은 글자 칸, 복습일은 pairs에 앞 일차의 읽기를 붙여 보여 줌)
  // 글자·단어 목록 화면은 step에 "audioMode": "each"를 붙이면 、로 나눈 조각을 하나씩 천천히 읽는다 (조각마다 소리 파일 필요)
  // 테스트 사이트(주소에 -test/)는 기록 앞에 test:를 붙여 진짜 사이트와 따로 저장하고 ?admin을 허용한다
}
```

- 문제 유형: `info`, `choice`, `listen`, `order`, `match`, `fill`, `speak`
- `speak`(따라 말하기): `say`(화면에 보여 줄 일본어)와 `audio`(원음) 필수, `answer`·`items` 없음. 원음 듣기 → 녹음(원음 목소리 길이 + 2초 뒤 자동 종료) → 내 목소리·원음 번갈아 듣기 + **소리 모양 비교**(기기 안에서 두 소리를 풀어 목소리 부분만 잘라 위·아래에 같은 폭으로 늘린 곡선으로 그림 — 모양 비교. 길이는 숫자로, 0.3초 이내 차이는 비슷하다고 안내. 녹음의 잡음 수준을 재서 잡음은 빼고 자름 — 점수 아님) → "비슷해요"/"다시 해볼래요". "건너뛰기"는 항상 있음. **채점·음성 인식 없음, 점수·복습·해금과 무관.** 녹음은 그 화면의 메모리에만 있고 저장·전송하지 않으며, 화면을 벗어나면 지우고 마이크를 끈다. 처음 녹음 전에 한 번 안내 문구. 녹음을 못 쓰는 기기(권한 거부·마이크 없음·미지원)는 "이 기기에서는 녹음을 쓸 수 없어요. 듣기만 계속해요". 결과: `ja30:progress`의 `speaks[문제 id] = {tries, similar, retry, skip, last, at}`, `micNoticeAt`. 이벤트 `speak_attempt`, `speak_selfcheck`(result: similar/retry/skip, mic: ok/denied/none/unsupported/error). 통과 테스트에는 넣을 수 없다(검사기 오류).
- 문제 id는 `d02-s01`처럼 일차 번호로 시작 (복습 기록이 id로 저장되므로 한 번 정하면 바꾸지 않기)
- `reading`: 한글 발음 힌트. 일차의 `hint` 단계에 따라 보이기/흐리게/숨기기
- `audio`: `"tts:あか"`처럼 읽을 일본어. 소리 파일이 없거나 재생에 실패하면 "음성을 불러오지 못했어요"
- `write`: 이 문제를 틀리면 수업 끝에 따라 써 볼 단어 (히라가나·카타카나 1~6자). 없으면 따라 쓰기에서 빠짐
- `tags`: 틀린 문제를 분류하는 태그 (예: `장음`, `ん`). 결과 화면에 표시

## 콘텐츠를 고친 뒤

1. **소리 만들기** — `.env`에 키를 적고(아래), 고친 일차만:
   ```powershell
   powershell -ExecutionPolicy Bypass -File tools\make-audio.ps1 -Days 3-4
   ```
   이미 있는 파일은 건너뜁니다 (원어민 녹음으로 바꿔 넣은 파일을 보호). `-DryRun`으로 목록만 확인.
2. **검사** — http://localhost:8765/check.html 에서 오류 0개 확인. 아직 안 만든 소리는 개수만 따로 표시되고,
   출시 전에는 "출시 전 최종 검사"를 켜서 소리 누락까지 오류 0개인지 확인
3. **검수 목록** — `powershell -ExecutionPolicy Bypass -File tools\make-review-sheet.ps1` → `review\검수목록.csv`

## 음성 키 (.env)

`.env.example`을 참고해 프로젝트 폴더의 `.env`에 적습니다.

```
AZURE_SPEECH_KEY=발급받은 키
AZURE_SPEECH_REGION=koreacentral
```

- `.env`는 `.gitignore`에 들어 있고, 로컬 서버(`serve.ps1`)도 내보내지 않습니다.
- 배포할 때 `.env`와 `tools/`는 올리지 마세요.

## 관리자 모드 (내용 확인용)

http://localhost:8765/?admin — 내 컴퓨터(localhost, 127.0.0.1)에서만 켜집니다.

- 30일 전체가 열리고 하루 제한이 없습니다. 문제 위 도구 줄에서 ◀ 이전 / 다음 ▶ / 정답 보기.
- 21~30일차에서 숨기는 한글 발음 힌트도 흐리게 보여 줍니다 (검수용).
- 빈 기록으로 시작하고 **아무것도 저장하지 않습니다.** 실제 학습 기록은 그대로이고, 새로고침하면 관리자 모드 안의 기록은 사라집니다.
- 다음 수업 앞에 붙는 복습 문제는 실제 기록이 없으므로 나오지 않습니다.
- 위의 보라색 띠의 "끄기"를 누르면 일반 모드로 돌아갑니다.
- 배포한 주소(예: github.io)나 같은 와이파이의 휴대폰(192.168.x.x)에서는 `?admin`을 붙여도 무시됩니다.

## 배포할 때

- 주소: https://enlsow.github.io/ja30/ (GitHub Pages, 저장소 `enlsow/ja30`, `main` 브랜치 그대로 공개)
- 고친 내용 올리기: `git add -A` → `git commit -m "설명"` → `git push`. 1~2분 뒤 사이트에 반영됩니다.
- `.gitignore`가 `.env`, `tools/`, `review/`를 빼 줍니다 (Pages는 저장소 파일을 모두 공개하므로).

1. 앱 파일을 고쳤으면 `sw.js`의 `CACHE` 번호를 올리세요. 설치한 앱이 다음 실행 때 새 버전과 모든 소리 파일을 받습니다.
2. 배포한 주소 뒤에 `?admin`을 붙여 열어 보고, 보라색 "관리자 모드" 띠가 **나오지 않는지** 확인하세요.
3. `.env`와 `tools/`는 올리지 마세요.
