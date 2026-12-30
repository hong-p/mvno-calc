# 알뜰폰 환승 판독기 (mvno-calc)

현재 쓰는 요금제와 알뜰폰 요금제 3,847개를 **12·24·36개월 총액**으로 비교하는 정적 웹사이트입니다.
유심비, 할인 종료 후 요금, 잃는 인터넷·가족 결합 할인, **테더링(핫스팟) 한도**까지 반영하고, 기간할인 vs 평생할인의 손익분기점도 계산합니다.

- 빌드 단계 없음: 순수 HTML / CSS / ES6 JS (외부 프레임워크·npm 패키지 0개)
- 배포: GitHub Pages → `https://hong-p.github.io/mvno-calc/`
- 요금 데이터: [평생요금제닷컴(pyungyo.com) 공개 데이터](https://pyungyo.com/open/) (CC BY 4.0) → GitHub Actions가 하루 3번 자동 갱신
- 광고: Google AdSense `ca-pub-2251786384152348` (루트 도메인 `hong-p.github.io/ads.txt` 승인 완료)

---

## 1. 폴더 구조

```
mvno-calc/
├── index.html                      # 메인: 탭1 환승 판독기 + 탭2 기간할인 vs 평생할인 + 정적 SEO 본문/FAQ
├── breakeven.html                  # 6개월 할인 손익분기점 가상 사례 안내
├── about.html                      # 사이트 소개·계산 규칙·CC BY 4.0 출처·면책
├── privacy.html                    # 개인정보처리방침(AdSense 쿠키, 로컬 계산)
├── style.css                       # 모바일 우선 스타일(다크 모드 대응)
├── config.js                       # ★ AdSense 슬롯·CPA 배너·계산 기본값 설정
├── ads.js                          # 공용 AdSense 슬롯 렌더러 (index.html·breakeven.html)
├── app.js                          # 계산 코어 + 화면 코드 (Node 테스트로도 require 가능)
├── favicon.svg / og-image.png      # 아이콘, Open Graph 이미지(1200×630)
├── sitemap.xml                     # /, /about.html, /privacy.html
├── .nojekyll                       # GitHub Pages Jekyll 빌드 생략
├── data/
│   ├── plans.json                  # 슬림 요금제 데이터(evidence 원문 제외, 약 2.9MB / gzip 약 230KB)
│   └── meta.json                   # updatedAt, fetchedAt, count, carriers, byType, source, attribution, license
├── scripts/
│   └── update-plans.mjs            # Node 20+ 제로 의존성 데이터 갱신 스크립트
└── .github/workflows/
    └── update-plans.yml            # 하루 3번(UTC 02:00·08:00·14:00 = KST 11:00·17:00·23:00) 자동 갱신
```

---

## 2. 로컬에서 먼저 확인하기

`index.html`을 파일로 직접 열면(`file://`) 브라우저 보안 정책 때문에 `data/plans.json`을 불러오지 못합니다. 간단한 정적 서버로 여세요.

```bash
cd mvno-calc
python3 -m http.server 8080
# 브라우저에서 http://localhost:8080/ 접속
# (Node가 있으면) npx serve .
```

데이터 갱신 스크립트를 직접 돌려 보기 (Node 20 이상):

```bash
node scripts/update-plans.mjs
# [완료] 요금제 3847개 · 통신사 44곳 · 기준 2026-12-27 20:19 KST
# 내용이 그대로면 파일을 쓰지 않고 "[변경 없음]"으로 끝납니다.
```

테스트용 옵션(기본값은 그대로 두세요):

```bash
node scripts/update-plans.mjs --source https://pyungyo.com/open/plans.json --data-dir data
# 환경 변수 PLANS_SOURCE_URL, PLANS_DATA_DIR 로도 지정 가능
```

**실패 안전장치**: 내려받기 실패, JSON 파싱 실패, 스키마 검증 실패(`plans` 배열 아님 / 개수 100개 미만 / `id·brand·name·mno·fee·type` 이상) 중 하나라도 걸리면 종료 코드 1로 끝나고 **기존 `data/plans.json`·`data/meta.json`을 덮어쓰지 않습니다.** 파일은 임시 파일에 쓴 뒤 rename 합니다.

---

## 3. GitHub 저장소 만들기 (`hong-p/mvno-calc`)

1. GitHub에서 새 저장소 **`mvno-calc`** 를 만듭니다(Public). Initialize 옵션(README, .gitignore)은 **아무것도 체크하지 마세요.**
2. 이 폴더를 그대로 푸시합니다. (`.github`, `.nojekyll` 같은 숨김 파일 포함)

```bash
cd mvno-calc
git init -b main
git add -A
git commit -m "feat: 알뜰폰 환승 판독기 정적 웹 제작"
git remote add origin https://github.com/hong-p/mvno-calc.git
git push -u origin main
```

> zip을 풀었다면 `mvno-calc/` 폴더 안에서 위 명령을 실행하세요. `git add -A`는 `.github/workflows/update-plans.yml`과 `.nojekyll`도 함께 올립니다(`git status`로 한 번 확인).

---

## 4. GitHub Pages 켜기

1. 저장소 → **Settings → Pages**
2. **Build and deployment → Source**: `Deploy from a branch`
3. **Branch**: `main` / `/ (root)` → **Save**
4. 1~2분 뒤 `https://hong-p.github.io/mvno-calc/` 가 열립니다.

- 루트 도메인 `https://hong-p.github.io/` 의 `ads.txt`에 `google.com, pub-2251786384152348, DIRECT, f08c47fec0942fa0` 가 이미 있으므로 프로젝트 페이지(`/mvno-calc/`)에도 그대로 적용됩니다. ads.txt를 mvno-calc 폴더에 따로 만들 필요 없습니다.
- `.nojekyll` 이 있어 Jekyll이 파일을 걸러내지 않습니다.

---

## 5. GitHub Actions 자동 갱신 확인

`.github/workflows/update-plans.yml` 은 아래에서 실행됩니다.

- `schedule: cron '0 2,8,14 * * *'` → UTC 02:00 / 08:00 / 14:00 = **KST 11:00 / 17:00 / 23:00**
  (평생요금제닷컴은 KST 10:30·13:30·16:30·19:30·22:30 에 갱신하므로 그 직후에 받아옵니다)
- `workflow_dispatch` → **Actions 탭 → 요금제 데이터 갱신 (update-plans) → Run workflow** 로 수동 실행

준비물:

1. 저장소 → **Settings → Actions → General → Workflow permissions** 에서 **Read and write permissions** 를 선택하고 Save. (워크플로에도 `permissions: contents: write` 가 있지만 저장소 설정이 Read-only면 푸시가 403으로 실패합니다.)
2. **Actions** 탭에서 `update-plans` 워크플로를 한 번 수동 실행해 초록 체크를 확인합니다.
3. 커밋은 `data/plans.json`·`data/meta.json` **내용이 바뀐 경우에만** 만들어지고, 같으면 “변경 없음”으로 끝납니다.

> GitHub의 `schedule`은 부하에 따라 몇 분~수십 분 늦게 실행될 수 있습니다. 또한 60일 동안 저장소에 커밋이 없으면 스케줄이 자동 비활성화될 수 있는데, 이 워크플로는 데이터가 바뀔 때 커밋하므로 보통 유지됩니다.

---

## 6. 검색엔진 등록

### 6-1. 루트 `robots.txt`에 사이트맵 추가

`hong-p/hong-p.github.io` 저장소의 루트 `robots.txt` 끝에 아래 줄을 추가하고 푸시합니다.

```
Sitemap: https://hong-p.github.io/mvno-calc/sitemap.xml
```

### 6-2. Google Search Console

1. [search.google.com/search-console](https://search.google.com/search-console) → **URL 접두어** 속성으로 `https://hong-p.github.io/mvno-calc/` 추가
2. 소유 확인: **HTML 태그** 방식을 고르면 `<meta name="google-site-verification" content="...">` 가 나옵니다. 이 값을 `index.html`·`about.html`·`privacy.html` 의 `<head>` (기존 `google-adsense-account` 메타 옆)에 붙여 넣고 푸시한 뒤 **확인**을 누릅니다. (또는 HTML 파일 업로드 방식이면 받은 파일을 `mvno-calc` 루트에 넣고 푸시)
3. **Sitemaps** 에 `sitemap.xml` 제출 → `https://hong-p.github.io/mvno-calc/sitemap.xml`
4. **URL 검사**에 `https://hong-p.github.io/mvno-calc/` 를 넣고 **색인 요청**

### 6-3. 네이버 서치어드바이저 (Yeti)

1. [searchadvisor.naver.com](https://searchadvisor.naver.com) → **웹마스터 도구** → 사이트 등록에 `https://hong-p.github.io/mvno-calc/` 입력
2. 소유 확인: **HTML 태그** 방식이면 `<meta name="naver-site-verification" content="...">` 를 세 HTML 파일의 `<head>`에 추가해 푸시합니다. (파일 업로드 방식이면 받은 파일을 `mvno-calc` 루트에 넣고 푸시)
3. **요청 → 사이트맵 제출** 에 `sitemap.xml` 제출, **웹페이지 수집** 요청
4. 정적 HTML에 계산 방식·스냅샷 표·함정 5가지·FAQ 6개가 모두 들어 있어 JavaScript를 실행하지 않는 Yeti/크롤러도 본문을 읽을 수 있습니다.

---

## 7. AdSense 광고 슬롯 연결

AdSense 스크립트 태그(`ca-pub-2251786384152348`)는 네 HTML 파일(`index.html`, `breakeven.html`, `about.html`, `privacy.html`)의 `<head>`에 **이미 비동기(async)** 로 들어 있습니다. 광고를 실제로 띄우려면 광고 단위 ID만 넣으면 됩니다.

1. [AdSense](https://www.google.com/adsense/) → **광고 → 광고 단위별** → 새 광고 단위 만들기(반응형 디스플레이)
2. 발급된 숫자 ID를 `config.js` 의 `adSlots` 에 넣습니다. **가짜 ID를 넣지 마세요.** 빈 문자열이면 해당 영역은 숨겨집니다.

```js
adSlots: {
  top: '1234567890',     // 탭 위
  inline: '1234567891',  // 탭 1 결과 아래
  bottom: '1234567892'   // 본문 끝(스냅샷 표 위)
},
```

3. 광고를 끄고 싶으면 `adsenseEnabled: false` (HTML의 스크립트 태그는 심사·확인용이므로 지우지 마세요).
4. 슬롯이 채워지지 않아도 영역이 깨지지 않도록 최소 높이와 ‘광고’ 라벨을 두었습니다.

---

## 8. 제휴(CPA) 배너 켜기

`config.js` 의 `cpaBanner` 는 기본 `enabled: false` 이고 URL도 비어 있습니다. **검증된 제휴 링크가 생겼을 때만** 채우세요.

```js
cpaBanner: {
  enabled: true,
  label: '광고',
  title: '인터넷 가입 비교 — 사은품 확인',
  description: '제휴 링크를 통해 가입하면 사이트 운영자가 수수료를 받을 수 있습니다.',
  cta: '자세히 보기',
  url: 'https://...실제 제휴 링크...',
  rel: 'sponsored noopener noreferrer'
},
```

- `url` 은 `https://` 로 시작해야 하고, `example.com`·`REPLACE` 같은 자리표시자는 화면에 나타나지 않습니다.
- `label` 은 ‘광고’로 두어 공정위 추천·보증 심사와 AdSense 정책에 맞춘 고지가 함께 표시되게 하세요.

---

## 9. 자주 바꿀 만한 값

| 무엇 | 어디 |
| --- | --- |
| 광고 슬롯·켜기/끄기, CPA 배너 | `config.js` |
| 유심비 미표기 요금제 가정값(기본 5,500원) | `config.js` 의 `assumedUsimWon` |
| 프리셋(현재 요금제 예시 3개) | `app.js` 의 `PRESETS` |
| 기간할인 vs 평생할인 기본 예시값 | `app.js` 의 `COMPARE_DEFAULTS` |
| 색·여백·다크 모드 | `style.css` 상단 `:root` 변수 |
| 정적 스냅샷 표·FAQ·함정 5가지 문구 | `index.html` 아래쪽 `.seo` 섹션 (FAQ는 `<head>`의 FAQPage JSON-LD와 같은 내용으로 유지하세요) |
| 데이터 원본 주소·검증 규칙 | `scripts/update-plans.mjs` |

---

## 10. 데이터 처리 규칙 (참고)

- 원본은 `https://pyungyo.com/open/plans.json` (응답 약 3.4MB). `evidence` 원문(약 214KB)을 빼고 `data/plans.json` 으로 저장합니다.
- 남기는 필드(33개): `id, type, brand, name, mno, network, fee, listFee, promoMonths, afterFee, dataGb, dailyDataGb, dataUnlimited, qosKbps, voiceMin, voiceUnlimited, smsCount, smsUnlimited, extraCallKind, extraCallMin, usimFree, usimWon, tetheringKind, tetheringGb, bundleInternet, bundleMobile, dataSharing, noCondition, signupUntil, feeSince, sourceUrl, pageUrl, checkedAt`
- `type`: `lifetime` 평생 · `flat` 정가 · `period` 기간 할인 · `limited` 선착순·기간한정 평생 · `nodate` 종료일 없는 할인
- `tetheringKind`: `amount` 별도 한도 · `base` 기본 제공량과 동일 · `null` 한도 미표기
- 출처 표시(CC BY 4.0): 화면의 `평생요금제닷컴(pyungyo.com) 집계 · {기준 시각} · 가입 전 통신사 공식 화면에서 최종 금액과 조건을 확인하세요` 문구를 지우지 마세요.

---

## 11. 테스트

손익분기점 사례의 6·12·24개월 총액, 할인 종료 경계, 유심비·결합 손실, 정적 본문·링크·sitemap 검사:

```bash
node --test scripts/breakeven.test.cjs
```

`breakeven.html`은 가상 사례 안내입니다. `./#case-six-months`는 기존 비교기에 이 사례만 미리 채웁니다. 기존 `./#compare`와 기본값은 유지합니다. 촬영안·측정 제약·검증 기록은 `docs/breakeven-experiment.md`에 있습니다.

```bash
# 문법 검사
node --check app.js && node --check ads.js && node --check config.js && node --check scripts/update-plans.mjs

# 계산 코어 스모크 테스트 (Node 20+)
node -e "
const app = require('./app.js'), plans = require('./data/plans.json');
const c = app.runComparison(plans, {currentFee:38200,currentType:'mvno',horizon:24,minData:100,minQos:5000,minTethering:10});
console.log(c.verdict.text);            // 갈아타기 유리 · 24개월 총 364,800원 절약
console.log(c.excluded.byReason[0].reason, c.excluded.byReason[0].top[0].plan.name); // tethering [5G]이지 오래쓰는 무제한 125GB+5M
const r = app.compareRatePlans(app.COMPARE_DEFAULTS);
console.log(r.message, r.rows[1].aTotal, r.rows[1].bTotal); // 12개월째부터 평생할인이 유리! 673900 381600
"
```

---

## 12. 문제 해결

| 증상 | 원인 / 해결 |
| --- | --- |
| 화면에 “요금제 데이터를 불러오지 못했습니다” | `file://` 로 열었거나 `data/plans.json` 경로가 틀림 → 정적 서버로 열고, 저장소에 `data/` 가 푸시됐는지 확인 |
| Actions에서 `git push` 403 | Settings → Actions → General → Workflow permissions → **Read and write permissions** |
| Actions 스케줄이 안 돎 | 저장소 60일 무커밋 시 비활성화 → Actions 탭에서 워크플로 Enable / 수동 Run workflow |
| 광고가 안 보임 | `config.js` 의 `adSlots` 가 비어 있으면 의도적으로 숨김. 슬롯 ID 입력 후 AdSense 심사 상태 확인 |
| 데이터가 최신이 아님 | 브라우저 캐시(최대 10분) 또는 Actions 실행 시각 확인. `data/meta.json` 의 `updatedAtKst` 를 보면 기준 시각을 알 수 있음 |
| FAQ를 바꿨는데 검색 결과 설명이 그대로 | `<head>` 의 FAQPage JSON-LD도 같은 내용으로 함께 고치세요 |
