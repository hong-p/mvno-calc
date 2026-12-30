/*!
 * 알뜰폰 환승 판독기 — config.js
 * 사이트에서 바꿀 수 있는 값은 모두 이 파일 한 곳에 모아 두었습니다.
 * (index.html / breakeven.html / about.html / privacy.html 의 AdSense 스크립트 태그는 게시자 ID가 HTML에 있어야
 *  AdSense 심사·확인이 되므로 HTML에 직접 적혀 있고, 여기 adsenseClient 값과 같아야 합니다.)
 */
(function (root) {
  'use strict';

  var MVNO_CONFIG = {
    /* 사이트 주소 (canonical·sitemap과 같아야 함) */
    siteUrl: 'https://hong-p.github.io/mvno-calc/',
    siteName: '알뜰폰 환승 판독기',

    /* ── Google AdSense ─────────────────────────────────────────────
     * adsenseClient: hong-p.github.io 루트의 ads.txt 에 등록된 게시자 ID
     *   google.com, pub-2251786384152348, DIRECT, f08c47fec0942fa0
     * adsenseEnabled: false 로 바꾸면 광고 슬롯 영역이 모두 숨겨집니다. (HTML의 스크립트 태그는 그대로 두세요)
     * adSlots: AdSense 대시보드 → 광고 → 광고 단위 에서 만든 '광고 단위 ID'(숫자)를 넣으세요.
     *   빈 문자열이면 가짜 ID를 넣지 않고 해당 영역을 숨깁니다. (예: top: '1234567890')
     *   top = 탭 위, inline = 탭 1 결과 아래·손익분기점 본문 중간, bottom = 본문 끝(스냅샷 표 위·손익분기점 하단)
     */
    adsenseClient: 'ca-pub-2251786384152348',
    adsenseEnabled: true,
    adSlots: {
      top: '7018650438',
      inline: '8140160413',
      bottom: '9261670396'
    },

    /* ── 제휴(CPA) 배너 ─────────────────────────────────────────────
     * 기본 비활성(enabled: false)입니다. 가짜 링크는 넣지 마세요.
     * 검증된 제휴 링크(예: 인터넷 가입 비교 CPA)가 생기면 아래를 채우고 enabled: true 로 바꾸면
     * 탭 2 아래에 '광고' 표시와 함께 배너가 나타납니다. (공정위 추천·보증 심사 대비 disclosure label 필수)
     * url 은 반드시 https:// 로 시작해야 하며 example.com·REPLACE 같은 자리표시자는 표시되지 않습니다.
     */
    cpaBanner: {
      enabled: false,
      label: '광고',
      title: '',
      description: '',
      cta: '자세히 보기',
      url: '',
      rel: 'sponsored noopener noreferrer'
    },

    /* ── 계산 기본값 ──────────────────────────────────────────────── */
    assumedUsimWon: 5500,          // 유심비가 공개 데이터에 없는 요금제에 적용하는 가정값(원)
    dataSource: 'data/plans.json', // scripts/update-plans.mjs 가 만드는 슬림 요금제 데이터
    metaSource: 'data/meta.json'
  };

  root.MVNO_CONFIG = MVNO_CONFIG;
  if (typeof module !== 'undefined' && module.exports) module.exports = MVNO_CONFIG;
})(typeof globalThis !== 'undefined' ? globalThis : this);
