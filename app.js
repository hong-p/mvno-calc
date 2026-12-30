/*!
 * 알뜰폰 환승 판독기 — app.js
 * 계산 코어(순수 함수) + 화면(DOM) 코드가 함께 있는 무의존성 스크립트.
 * - 브라우저: <script defer src="app.js"> 로 불러오면 자동으로 화면을 초기화합니다.
 * - Node(테스트): require('./app.js') 로 순수 함수만 꺼내 쓸 수 있습니다. (DOM 코드는 실행되지 않음)
 */
(function (root, factory) {
  'use strict';
  var api = factory(root);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { api.init(); });
    else api.init();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  /* =====================================================================
   * 0. 상수
   * ===================================================================== */
  var ASSUMED_USIM_WON = 5500;     // 유심비가 공개 데이터에 없는 요금제에 적용하는 가정값 (일반유심 평균 수준)
  var HORIZONS = [12, 24, 36];
  var MONTHS_PER_DAY_DATA = 30;    // dailyDataGb → 월 환산 (30일)
  var MAJOR_DISCOUNT_RATE = 0.25;  // 통신 3사 선택약정 25% 할인
  var MAX_BREAKEVEN_MONTHS = 120;

  var MNO_LABEL = { SKT: 'SKT망', KT: 'KT망', LGU: 'LG U+망' };
  var TYPE_LABEL = { lifetime: '평생', flat: '정가', period: '기간할인', limited: '선착순', nodate: '종료일 없는 할인' };

  // 내 요금제 스펙 선택 단계 (검색 자동채우기 때 내 요금제 스펙을 이 단계 중 가장 가까운 값으로 옮깁니다)
  var DATA_STEPS = [1, 5, 10, 15, 30, 50, 70, 100, 150, 200];
  var QOS_STEPS = [400, 1000, 3000, 5000];
  var VOICE_STEPS = [100, 200, 300];
  var SMS_STEPS = [100, 200, 300];
  var TETHER_STEPS = [5, 10, 20, 50, 100];
  var SEARCH_LIMIT = 8;

  // 필터를 평가하는 순서(먼저 걸린 이유 하나로 분류)
  var FAIL_REASONS = ['rate', 'network', 'networkGen', 'data', 'qos', 'tethering', 'tetheringUnknown', 'voice', 'sms', 'usim', 'condition', 'bundle'];
  // '더 싼데 빠진 요금제' 안내에서 보여 줄 순서 (테더링·속도·통신망처럼 사용자가 일부러 건 조건을 위로, 데이터는 기본 조건이라 맨 아래)
  var FAIL_DISPLAY_ORDER = ['tethering', 'tetheringUnknown', 'qos', 'network', 'networkGen', 'rate', 'voice', 'sms', 'usim', 'condition', 'bundle', 'data'];

  var NETWORK_GEN_LABEL = { all: '전체(LTE·5G)', LTE: 'LTE', '5G': '5G' };

  var PRESETS = {
    uplus: {
      currentFee: 38200, currentType: 'mvno', bundleDiscount: 0, networkGen: 'all',
      minData: 100, minQos: 5000, minVoice: 'unlimited', minSms: 'unlimited', minTethering: 10
    },
    major: {
      currentFee: 69000, currentType: 'major', bundleDiscount: 0, networkGen: 'all',
      minData: 100, minQos: 0, minVoice: 'unlimited', minSms: 'unlimited', minTethering: 0
    },
    value15: {
      currentFee: 19900, currentType: 'mvno', bundleDiscount: 0, networkGen: 'all',
      minData: 15, minQos: 0, minVoice: 100, minSms: 100, minTethering: 0
    }
  };

  var COMPARE_DEFAULTS = {
    a: { promoMonths: 7, promoFee: 100, afterFee: 39600, usimWon: 0, payback: 0, bundleLoss: 0 },
    b: { fee: 15900, usimWon: 0, payback: 0, bundleLoss: 0 }
  };

  // 손익분기점 안내의 가상 사례. URL에는 입력값 대신 고정된 사례 이름만 씁니다.
  var COMPARE_CASE_SIX_MONTHS = {
    a: { promoMonths: 6, promoFee: 5000, afterFee: 25000, usimWon: 0, payback: 0, bundleLoss: 0 },
    b: { fee: 15000, usimWon: 0, payback: 0, bundleLoss: 0 }
  };

  /* =====================================================================
   * 1. 작은 유틸
   * ===================================================================== */
  function num(v) { var n = typeof v === 'number' ? v : Number(v); return Number.isFinite(n) ? n : 0; }
  function toInt(v, fallback) { var n = Math.round(num(v)); return Number.isFinite(n) ? n : fallback; }

  var wonFormatter = (typeof Intl !== 'undefined' && Intl.NumberFormat) ? new Intl.NumberFormat('ko-KR') : null;
  function formatWon(n) {
    var v = Math.round(num(n));
    if (wonFormatter) return wonFormatter.format(v);
    return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  function formatGb(gb) {
    var n = Math.round(num(gb) * 100) / 100;
    return n + 'GB';
  }
  function formatQos(kbps) {
    var k = num(kbps);
    if (k <= 0) return '차단·과금';
    if (k >= 1000) {
      var m = k / 1000;
      return (Number.isInteger(m) ? String(m) : String(Math.round(m * 10) / 10)) + 'Mbps';
    }
    return Math.round(k) + 'kbps';
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function safeHttpUrl(u) {
    return (typeof u === 'string' && /^https?:\/\//i.test(u.trim())) ? u.trim() : '';
  }
  function toDate(iso) {
    if (!iso) return null;
    var s = String(iso);
    // 표준시 표기가 없는 문자열(예: 2026-12-31T22:00)은 KST로 해석
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(s)) s += '+09:00';
    var d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  function kstParts(iso) {
    var d = toDate(iso);
    if (!d) return null;
    try {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
      }).formatToParts(d).reduce(function (acc, p) { acc[p.type] = p.value; return acc; }, {});
    } catch (e) { return null; }
  }
  /** "2026-12-27 19:35" (KST) */
  function formatKstDateTime(iso) {
    var p = kstParts(iso);
    return p ? p.year + '-' + p.month + '-' + p.day + ' ' + p.hour + ':' + p.minute : '';
  }
  /** "2026-12-31" (KST) */
  function formatKstDate(iso) {
    var p = kstParts(iso);
    return p ? p.year + '-' + p.month + '-' + p.day : '';
  }
  /** "2026년 12월 27일 20:19" (KST) */
  function formatKstPretty(iso) {
    var p = kstParts(iso);
    return p ? p.year + '년 ' + Number(p.month) + '월 ' + Number(p.day) + '일 ' + p.hour + ':' + p.minute : '';
  }

  /* =====================================================================
   * 2. 계산 코어 — 탭 1: 내 요금제 환승 판독기
   * ===================================================================== */

  /** 월 환산 데이터(GB): 기본 데이터 + 매일 데이터 × 30일 */
  function planMonthlyData(plan) {
    return num(plan.dataGb) + num(plan.dailyDataGb) * MONTHS_PER_DAY_DATA;
  }

  /** 유심비: 무료 0원 / 표기값 / 미표기면 가정값 */
  function planUsim(plan, assumedUsimWon) {
    var assumed = assumedUsimWon == null ? ASSUMED_USIM_WON : num(assumedUsimWon);
    if (plan.usimFree) return { won: 0, free: true, assumed: false, unknown: false };
    if (plan.usimWon !== null && plan.usimWon !== undefined && Number.isFinite(Number(plan.usimWon))) {
      return { won: num(plan.usimWon), free: false, assumed: false, unknown: false };
    }
    return { won: assumed, free: false, assumed: true, unknown: true };
  }

  /** 기간 할인(period)은 할인 개월까지만 fee, 이후는 afterFee. 나머지는 fee × 개월. */
  function planCostForMonths(plan, months) {
    var m = Math.max(0, Math.round(num(months)));
    if (plan.type === 'period' && plan.promoMonths != null && plan.afterFee != null) {
      var promoMonths = Math.max(0, num(plan.promoMonths));
      var promo = Math.min(m, promoMonths);
      return num(plan.fee) * promo + num(plan.afterFee) * Math.max(0, m - promoMonths);
    }
    return num(plan.fee) * m;
  }

  /**
   * 후보 요금제 총액:
   *   요금제(기간 할인 반영) + 유심비 1회 + 잃는 인터넷·가족 결합 할인 × 개월
   */
  function evaluatePlan(plan, months, opts) {
    opts = opts || {};
    var m = Math.max(0, Math.round(num(months)));
    var assumedUsimWon = opts.assumedUsimWon == null ? ASSUMED_USIM_WON : num(opts.assumedUsimWon);
    var bundleDiscount = Math.max(0, num(opts.bundleDiscount));
    var planCost = planCostForMonths(plan, m);
    var usim = planUsim(plan, assumedUsimWon);
    var bundleCost = bundleDiscount * m;
    var total = planCost + usim.won + bundleCost;
    return {
      planCost: planCost,
      usimWon: usim.won,
      usimFree: usim.free,
      usimAssumed: usim.assumed,
      usimUnknown: usim.unknown,
      bundleCost: bundleCost,
      total: total,
      avgMonthly: m > 0 ? total / m : 0
    };
  }

  /** 현재 월 부담: 통신 3사 선택약정 25%면 자동 반영 */
  function currentEffectiveMonthly(fee, currentType) {
    var f = Math.max(0, num(fee));
    if (currentType === 'major') return Math.round(f * (1 - MAJOR_DISCOUNT_RATE));
    return Math.round(f);
  }

  /** 통화·문자 최소 조건: 0 = 무관, 숫자 = 분/건 이상, 'unlimited' = 무제한 */
  function normalizeSpecLevel(v) {
    if (v === 'unlimited' || v === 'inf' || v === '무제한') return 'unlimited';
    var n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return n;
  }

  function normalizeFilter(raw) {
    var f = raw || {};
    var horizon = Number(f.horizon);
    if (HORIZONS.indexOf(horizon) === -1) horizon = 24;
    var minVoice = normalizeSpecLevel(f.minVoice);
    var minSms = normalizeSpecLevel(f.minSms);
    // 기존 voiceUnlimited 불리언 호환: true 면 'unlimited' 로 매핑
    if (minVoice === 0 && f.voiceUnlimited) minVoice = 'unlimited';
    if (minSms === 0 && f.smsUnlimited) minSms = 'unlimited';
    return {
      currentFee: Math.max(0, num(f.currentFee)),
      currentType: f.currentType === 'major' ? 'major' : 'mvno',
      bundleDiscount: Math.max(0, num(f.bundleDiscount)),
      horizon: horizon,
      minData: Math.max(0, num(f.minData)),
      minQos: Math.max(0, num(f.minQos)),
      network: ['SKT', 'KT', 'LGU'].indexOf(f.network) !== -1 ? f.network : 'all',
      networkGen: (f.networkGen === 'LTE' || f.networkGen === '5G') ? f.networkGen : 'all',
      minTethering: Math.max(0, num(f.minTethering)),
      minVoice: minVoice,
      minSms: minSms,
      rateType: f.rateType === 'stable' || f.rateType === 'period' ? f.rateType : 'all',
      voiceUnlimited: minVoice === 'unlimited',
      smsUnlimited: minSms === 'unlimited',
      usimFreeOnly: !!f.usimFreeOnly,
      noConditionOnly: !!f.noConditionOnly,
      bundleInternetOnly: !!f.bundleInternetOnly,
      sort: ['total', 'fee', 'save'].indexOf(f.sort) !== -1 ? f.sort : 'total'
    };
  }

  /** 통화 조건 충족 여부: 무제한 요금제는 어떤 통화 조건도 통과, 숫자 조건은 voiceMin >= 기준 */
  function meetsVoice(plan, minVoice) {
    if (!minVoice) return true;
    if (plan.voiceUnlimited) return true;
    if (minVoice === 'unlimited') return false;
    if (plan.voiceMin === null || plan.voiceMin === undefined) return false;
    return num(plan.voiceMin) + 1e-9 >= minVoice;
  }

  /** 문자 조건 충족 여부: 무제한 요금제는 어떤 문자 조건도 통과, 숫자 조건은 smsCount >= 기준 */
  function meetsSms(plan, minSms) {
    if (!minSms) return true;
    if (plan.smsUnlimited) return true;
    if (minSms === 'unlimited') return false;
    if (plan.smsCount === null || plan.smsCount === undefined) return false;
    return num(plan.smsCount) + 1e-9 >= minSms;
  }

  /** 조건에 처음 걸린 이유 하나를 돌려줍니다. 통과하면 null. */
  function firstFailReason(plan, f) {
    if (f.rateType === 'stable' && plan.type === 'period') return 'rate';
    if (f.rateType === 'period' && plan.type !== 'period') return 'rate';
    if (f.network !== 'all' && plan.mno !== f.network) return 'network';
    if (f.networkGen !== 'all' && plan.network !== f.networkGen) return 'networkGen';
    if (planMonthlyData(plan) + 1e-9 < f.minData) return 'data';
    if (num(plan.qosKbps) + 1e-9 < f.minQos) return 'qos';
    if (f.minTethering > 0) {
      if (plan.tetheringGb === null || plan.tetheringGb === undefined) return 'tetheringUnknown';
      if (num(plan.tetheringGb) + 1e-9 < f.minTethering) return 'tethering';
    }
    if (!meetsVoice(plan, f.minVoice)) return 'voice';
    if (!meetsSms(plan, f.minSms)) return 'sms';
    if (f.usimFreeOnly && !plan.usimFree) return 'usim';
    if (f.noConditionOnly && !plan.noCondition) return 'condition';
    if (f.bundleInternetOnly && !plan.bundleInternet) return 'bundle';
    return null;
  }

  function failReasonLabel(reason, f) {
    switch (reason) {
      case 'rate': return f.rateType === 'period' ? '기간할인 요금제 아님' : '요금 유형(평생·정가만)';
      case 'network': return '통신망 불일치';
      case 'networkGen': return 'LTE/5G 망 세대 불일치';
      case 'data': return '데이터 ' + formatGb(f.minData) + ' 미만';
      case 'qos': return '소진 후 속도 ' + formatQos(f.minQos) + ' 미만';
      case 'tethering': return '테더링 ' + formatGb(f.minTethering) + ' 미달';
      case 'tetheringUnknown': return '테더링 한도 미표기';
      case 'voice': return '통화 조건 미달';
      case 'sms': return '문자 조건 미달';
      case 'usim': return '유심 무료 아님';
      case 'condition': return '부가조건 있음';
      case 'bundle': return '인터넷 결합 불가';
      default: return reason;
    }
  }

  /** 비교 기준 스펙 배지 문자열 목록 (예: ['데이터 100GB+', 'QoS 5Mbps+', '통화 무제한', '문자 무제한', '테더링 10GB+']) */
  function specBadgeTexts(f) {
    var nf = (f && f.minVoice !== undefined && f.minSms !== undefined) ? f : normalizeFilter(f);
    var out = [];
    if (nf.networkGen === 'LTE' || nf.networkGen === '5G') out.push(nf.networkGen);
    if (nf.minData > 0) out.push('데이터 ' + formatGb(nf.minData) + '+');
    if (nf.minQos > 0) out.push('QoS ' + formatQos(nf.minQos) + '+');
    if (nf.minVoice === 'unlimited') out.push('통화 무제한');
    else if (nf.minVoice > 0) out.push('통화 ' + formatWon(nf.minVoice) + '분+');
    if (nf.minSms === 'unlimited') out.push('문자 무제한');
    else if (nf.minSms > 0) out.push('문자 ' + formatWon(nf.minSms) + '건+');
    if (nf.minTethering > 0) out.push('테더링 ' + formatGb(nf.minTethering) + '+');
    return out;
  }

  /** 판정 박스 상단의 작은 스펙 한 줄 (예: '전체(LTE·5G) · 100GB+ · 5Mbps+ · 통화/문자 무제한 · 테더링 10GB+') */
  function specSummaryText(f) {
    var nf = (f && f.minVoice !== undefined && f.minSms !== undefined && f.networkGen !== undefined) ? f : normalizeFilter(f);
    var parts = [NETWORK_GEN_LABEL[nf.networkGen] || NETWORK_GEN_LABEL.all];
    if (nf.network !== 'all') parts.push(MNO_LABEL[nf.network] || nf.network);
    if (nf.rateType === 'stable') parts.push('평생·정가만');
    else if (nf.rateType === 'period') parts.push('기간할인만');
    if (nf.minData > 0) parts.push(formatGb(nf.minData) + '+');
    if (nf.minQos > 0) parts.push(formatQos(nf.minQos) + '+');
    var voice = nf.minVoice === 'unlimited' ? '무제한' : (nf.minVoice > 0 ? formatWon(nf.minVoice) + '분+' : '');
    var sms = nf.minSms === 'unlimited' ? '무제한' : (nf.minSms > 0 ? formatWon(nf.minSms) + '건+' : '');
    if (voice && sms && voice === sms) parts.push('통화/문자 ' + voice);
    else {
      if (voice) parts.push('통화 ' + voice);
      if (sms) parts.push('문자 ' + sms);
    }
    if (nf.minTethering > 0) parts.push('테더링 ' + formatGb(nf.minTethering) + '+');
    if (parts.length === 1) return parts[0] + ' · 스펙 조건 없음';
    return parts.join(' · ');
  }

  /**
   * 탭 1의 전체 계산.
   * 반환:
   *  - filter, months, currentMonthly, currentTotal, hasCurrentFee
   *  - ranked: [{rank, plan, cost, savings, monthlySavings}] — hasCurrentFee=false(현재 월 요금 0·빈값)면 savings=null
   *  - best: ranked[0] 또는 null
   *  - verdict: {kind: 'switch'|'stay'|'same'|'spec'|'none', savings, text}
   *  - specBadges: 비교 기준 스펙 배지 문자열 목록
   *  - excluded: { total, byReason: [{reason, count, top:[{plan,total}]}] } — 결과 1위보다 더 싼데 필터에 걸려 빠진 요금제
   */
  function runComparison(plans, rawFilter, opts) {
    opts = opts || {};
    var f = normalizeFilter(rawFilter);
    var months = f.horizon;
    var assumedUsimWon = opts.assumedUsimWon == null ? ASSUMED_USIM_WON : num(opts.assumedUsimWon);
    var evalOpts = { assumedUsimWon: assumedUsimWon, bundleDiscount: f.bundleDiscount };

    var currentMonthly = currentEffectiveMonthly(f.currentFee, f.currentType);
    var currentTotal = currentMonthly * months;
    // 현재 월 요금이 비었거나 0이면 절약액 비교 대신 '내 스펙 기준 최저가' 모드
    var hasCurrentFee = currentMonthly > 0;

    var buckets = {};
    FAIL_REASONS.forEach(function (r) { buckets[r] = []; });
    var eligible = [];
    var list = Array.isArray(plans) ? plans : [];
    for (var i = 0; i < list.length; i += 1) {
      var p = list[i];
      var reason = firstFailReason(p, f);
      if (reason) buckets[reason].push(p); else eligible.push(p);
    }

    var decorated = eligible.map(function (p) {
      var cost = evaluatePlan(p, months, evalOpts);
      if (!hasCurrentFee) return { plan: p, cost: cost, savings: null, monthlySavings: null };
      return { plan: p, cost: cost, savings: currentTotal - cost.total, monthlySavings: (currentTotal - cost.total) / months };
    });

    var byId = function (a, b) { return String(a.plan.id).localeCompare(String(b.plan.id)); };
    var comparators = {
      total: function (a, b) { return (a.cost.total - b.cost.total) || (num(a.plan.fee) - num(b.plan.fee)) || byId(a, b); },
      fee: function (a, b) { return (num(a.plan.fee) - num(b.plan.fee)) || (a.cost.total - b.cost.total) || byId(a, b); },
      // 절약액 = 현재 총액 − 후보 총액 이므로 "절약액 큰 순"은 총액 낮은 순과 같은 순서입니다. (월평균 절약액을 카드에 함께 표시)
      save: function (a, b) {
        if (hasCurrentFee) return (b.savings - a.savings) || (num(a.plan.fee) - num(b.plan.fee)) || byId(a, b);
        return comparators.total(a, b);
      }
    };
    decorated.sort(comparators[f.sort]);
    decorated.forEach(function (d, idx) { d.rank = idx + 1; });

    var best = decorated.length ? decorated[0] : null;
    var bestTotal = best ? best.cost.total : null;

    var excluded = { total: 0, byReason: [] };
    if (best) {
      FAIL_REASONS.forEach(function (reason) {
        var cheaper = buckets[reason]
          .map(function (p) { return { plan: p, total: evaluatePlan(p, months, evalOpts).total }; })
          .filter(function (x) { return x.total < bestTotal; })
          .sort(function (a, b) { return (a.total - b.total) || (num(a.plan.fee) - num(b.plan.fee)) || String(a.plan.id).localeCompare(String(b.plan.id)); });
        if (cheaper.length) {
          excluded.total += cheaper.length;
          excluded.byReason.push({ reason: reason, count: cheaper.length, top: cheaper.slice(0, 3) });
        }
      });
      excluded.byReason.sort(function (a, b) {
        return FAIL_DISPLAY_ORDER.indexOf(a.reason) - FAIL_DISPLAY_ORDER.indexOf(b.reason);
      });
    }

    var verdict;
    if (!best) {
      verdict = { kind: 'none', savings: 0, text: '조건에 맞는 요금제가 없습니다' };
    } else if (!hasCurrentFee) {
      verdict = { kind: 'spec', savings: null, text: '내 스펙 기준 최저가 · ' + months + '개월 ' + formatWon(best.cost.total) + '원' };
    } else if (best.savings > 0) {
      verdict = { kind: 'switch', savings: best.savings, text: '갈아타기 유리 · ' + months + '개월 총 ' + formatWon(best.savings) + '원 절약' };
    } else if (best.savings === 0) {
      verdict = { kind: 'same', savings: 0, text: '지금 요금제와 총액이 같습니다' };
    } else {
      verdict = { kind: 'stay', savings: best.savings, text: '유지 유리 · 지금 요금제가 ' + months + '개월 총 ' + formatWon(-best.savings) + '원 저렴' };
    }

    return {
      filter: f,
      months: months,
      assumedUsimWon: assumedUsimWon,
      currentMonthly: currentMonthly,
      currentTotal: currentTotal,
      hasCurrentFee: hasCurrentFee,
      totalPlans: list.length,
      eligibleCount: eligible.length,
      ranked: decorated,
      best: best,
      verdict: verdict,
      specBadges: specBadgeTexts(f),
      excluded: excluded
    };
  }

  /* =====================================================================
   * 3. 계산 코어 — 탭 2: 기간할인 vs 평생할인 직접 비교기
   * ===================================================================== */
  function normalizeCompareInput(raw) {
    var r = raw || {};
    var a = r.a || {};
    var b = r.b || {};
    var promoMonths = toInt(a.promoMonths, 7);
    if (promoMonths < 1) promoMonths = 1;
    if (promoMonths > MAX_BREAKEVEN_MONTHS) promoMonths = MAX_BREAKEVEN_MONTHS;
    return {
      a: {
        promoMonths: promoMonths,
        promoFee: Math.max(0, num(a.promoFee)),
        afterFee: Math.max(0, num(a.afterFee)),
        usimWon: Math.max(0, num(a.usimWon)),
        payback: Math.max(0, num(a.payback)),
        bundleLoss: Math.max(0, num(a.bundleLoss))
      },
      b: {
        fee: Math.max(0, num(b.fee)),
        usimWon: Math.max(0, num(b.usimWon)),
        payback: Math.max(0, num(b.payback)),
        bundleLoss: Math.max(0, num(b.bundleLoss))
      }
    };
  }

  /** 기간할인 A의 m개월 누적 부담: 유심(1회) + 할인료×할인개월 + 이후요금 + m×(결합손실 − 월 페이백) */
  function periodCumulative(a, m) {
    var promo = Math.min(m, a.promoMonths);
    var fees = promo * a.promoFee + Math.max(0, m - a.promoMonths) * a.afterFee;
    return a.usimWon + fees + m * (a.bundleLoss - a.payback);
  }
  /** 평생할인 B의 m개월 누적 부담: 유심(1회) + m×(월요금 + 결합손실 − 월 페이백) */
  function lifetimeCumulative(b, m) {
    return b.usimWon + m * (b.fee + b.bundleLoss - b.payback);
  }

  function compareRatePlans(rawInput) {
    var input = normalizeCompareInput(rawInput);
    var rows = [12, 24, 36].map(function (m) {
      var aTotal = periodCumulative(input.a, m);
      var bTotal = lifetimeCumulative(input.b, m);
      var diff = bTotal - aTotal; // 양수: 기간할인이 저렴, 음수: 평생할인이 저렴
      return {
        months: m,
        aTotal: aTotal,
        bTotal: bTotal,
        diff: diff,
        aAvg: aTotal / m,
        bAvg: bTotal / m,
        winner: diff > 0 ? 'a' : (diff < 0 ? 'b' : 'tie')
      };
    });

    // 손익분기: 평생할인 B의 누적 부담이 처음으로 기간할인 A보다 낮아지는 달
    var breakEven = null;
    for (var m = 1; m <= MAX_BREAKEVEN_MONTHS; m += 1) {
      if (lifetimeCumulative(input.b, m) < periodCumulative(input.a, m) - 1e-9) { breakEven = m; break; }
    }

    var series = [];
    var chartMonths = 36;
    if (breakEven && breakEven > chartMonths) chartMonths = Math.min(MAX_BREAKEVEN_MONTHS, breakEven + 6);
    for (var k = 1; k <= chartMonths; k += 1) {
      series.push({ month: k, a: periodCumulative(input.a, k), b: lifetimeCumulative(input.b, k) });
    }

    var message;
    if (breakEven === null) {
      message = MAX_BREAKEVEN_MONTHS + '개월 내내 기간할인이 유리해요';
    } else if (breakEven === 1) {
      message = '1개월째부터 평생할인이 유리!';
    } else {
      message = breakEven + '개월째부터 평생할인이 유리!';
    }

    // 24개월 기준 요약 (표와 별도로 화면에 크게 보여 줄 값)
    var row24 = rows[1];
    return {
      input: input,
      rows: rows,
      breakEven: breakEven,
      message: message,
      series: series,
      chartMonths: chartMonths,
      effectiveMonthly: {
        a24: row24.aAvg,
        b24: row24.bAvg,
        a12: rows[0].aAvg,
        b12: rows[0].bAvg,
        a36: rows[2].aAvg,
        b36: rows[2].bAvg
      }
    };
  }

  /** 누적 부담 비교 꺾은선 SVG (순수 문자열, 640×280 viewBox) */
  function buildRateChartSvg(result) {
    var W = 640, H = 280, padL = 58, padR = 18, padT = 20, padB = 36;
    var series = result.series || [];
    var n = series.length;
    if (!n) return '';
    var maxV = 1;
    series.forEach(function (p) { maxV = Math.max(maxV, p.a, p.b); });
    // 보기 좋은 눈금 간격
    var steps = 4;
    var rawStep = maxV / steps;
    var mag = Math.pow(10, Math.floor(Math.log(rawStep) / Math.LN10));
    var stepCandidates = [1, 2, 2.5, 5, 10];
    var niceStep = mag * 10;
    for (var ci = 0; ci < stepCandidates.length; ci += 1) {
      if (stepCandidates[ci] * mag >= rawStep) { niceStep = stepCandidates[ci] * mag; break; }
    }
    var top = Math.ceil(maxV / niceStep) * niceStep;
    var x = function (m) { return padL + (n === 1 ? 0 : (m - 1) / (n - 1)) * (W - padL - padR); };
    var y = function (v) { return padT + (1 - v / top) * (H - padT - padB); };
    var r1 = function (v) { return Math.round(v * 10) / 10; };
    var pathA = series.map(function (p, i) { return (i ? 'L' : 'M') + r1(x(p.month)) + ' ' + r1(y(p.a)); }).join(' ');
    var pathB = series.map(function (p, i) { return (i ? 'L' : 'M') + r1(x(p.month)) + ' ' + r1(y(p.b)); }).join(' ');

    var grid = [];
    for (var v = 0; v <= top + 1e-6; v += niceStep) {
      var yy = r1(y(v));
      var label = v >= 10000 ? formatWon(v / 10000) + '만' : formatWon(v);
      grid.push('<line x1="' + padL + '" y1="' + yy + '" x2="' + (W - padR) + '" y2="' + yy + '" class="ch-grid"/>');
      grid.push('<text x="' + (padL - 8) + '" y="' + (yy + 4) + '" text-anchor="end" class="ch-axis">' + esc(label) + '</text>');
    }

    var xTicks = [1, 6, 12, 18, 24, 30, 36].filter(function (m) { return m <= n; });
    if (xTicks[xTicks.length - 1] !== n) xTicks.push(n);
    var xTickHtml = xTicks.map(function (m) {
      return '<text x="' + r1(x(m)) + '" y="' + (H - 12) + '" text-anchor="middle" class="ch-axis">' + m + '개월</text>';
    }).join('');

    var marker = '';
    if (result.breakEven && result.breakEven >= 1 && result.breakEven <= n) {
      var bx = r1(x(result.breakEven));
      var by = r1(y(lifetimeCumulative(result.input.b, result.breakEven)));
      marker = '<line x1="' + bx + '" y1="' + padT + '" x2="' + bx + '" y2="' + (H - padB) + '" class="ch-be"/>'
        + '<circle cx="' + bx + '" cy="' + by + '" r="4.5" class="ch-dot-b"/>'
        + '<text x="' + (bx + (result.breakEven > n * 0.75 ? -8 : 8)) + '" y="' + (padT + 14) + '" text-anchor="' + (result.breakEven > n * 0.75 ? 'end' : 'start') + '" class="ch-be-label">손익분기 ' + result.breakEven + '개월</text>';
    }

    return '<svg class="chart-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="기간할인과 평생할인 누적 부담 비교 그래프">'
      + grid.join('')
      + '<path d="' + pathA + '" class="ch-line-a"/>'
      + '<path d="' + pathB + '" class="ch-line-b"/>'
      + marker
      + xTickHtml
      + '</svg>';
  }

  /* =====================================================================
   * 3-1. 내 요금제 검색·스펙 자동채우기 (순수 함수)
   * ===================================================================== */
  /** 검색어·검색대상 정규화: 소문자, '기가'→'gb', 구분기호·공백 정리 */
  function normalizeSearchText(s) {
    return String(s == null ? '' : s).toLowerCase()
      .replace(/기가/g, 'gb')
      .replace(/[,_/]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  function planSearchName(plan) {
    return normalizeSearchText((plan.brand || '') + ' ' + (plan.name || ''));
  }
  /** 검색 대상 문자열: 통신사·요금제명 + 데이터·QoS·통화·문자·테더링·통신망 */
  function planSearchText(plan) {
    var bits = [plan.brand, plan.name];
    var gb = planMonthlyData(plan);
    if (gb > 0) bits.push(formatGb(gb));
    var qos = num(plan.qosKbps);
    if (qos > 0) bits.push(formatQos(qos));
    if (plan.voiceUnlimited) bits.push('통화 무제한');
    else if (plan.voiceMin != null) bits.push('통화 ' + formatWon(plan.voiceMin) + '분');
    if (plan.smsUnlimited) bits.push('문자 무제한');
    else if (plan.smsCount != null) bits.push('문자 ' + formatWon(plan.smsCount) + '건');
    if (plan.tetheringGb != null) bits.push('테더링 ' + formatGb(plan.tetheringGb));
    if (plan.mno) bits.push(plan.mno);
    if (plan.network) bits.push(plan.network);
    return normalizeSearchText(bits.filter(Boolean).join(' '));
  }
  /**
   * 요금제 검색: brand + name (및 데이터·QoS·통화·문자·테더링 요약)에서 모든 토큰이 맞는 요금제를 최대 limit개.
   * 숫자 토큰은 데이터 용량이 정확히 같은 요금제를 먼저 보여 줍니다(예: '유모바일 100' → 100GB 요금제 우선).
   */
  function searchPlans(plans, query, limit) {
    var max = limit == null ? SEARCH_LIMIT : Math.max(1, Math.round(num(limit)));
    var q = normalizeSearchText(query);
    if (!q || !Array.isArray(plans)) return [];
    var tokens = q.split(' ');
    var scored = [];
    for (var i = 0; i < plans.length; i += 1) {
      var p = plans[i];
      if (!p) continue;
      var nameHay = planSearchName(p);
      var fullHay = planSearchText(p);
      var hayNoSpace = fullHay.replace(/ /g, '');
      var all = true;
      var score = 0;
      for (var t = 0; t < tokens.length; t += 1) {
        var tok = tokens[t];
        if (fullHay.indexOf(tok) === -1 && hayNoSpace.indexOf(tok.replace(/ /g, '')) === -1) { all = false; break; }
        if (/^\d+(\.\d+)?$/.test(tok)) {
          var n = Number(tok);
          if (planMonthlyData(p) === n) score += 0;
          else if (num(p.qosKbps) === n || num(p.tetheringGb) === n) score += 1;
          else if (nameHay.indexOf(tok) !== -1) score += 2;
          else score += 4;
        } else if (nameHay.indexOf(tok) !== -1) {
          score += 0;
        } else {
          score += 3;
        }
      }
      if (!all) continue;
      scored.push({ plan: p, score: score });
    }
    scored.sort(function (a, b) {
      return (a.score - b.score) || (num(a.plan.fee) - num(b.plan.fee)) || String(a.plan.id).localeCompare(String(b.plan.id));
    });
    return scored.slice(0, max).map(function (x) { return x.plan; });
  }

  /** 단계 배열에서 value 이하인 가장 큰 단계 (없으면 0) */
  function largestStep(steps, value) {
    var v = num(value), best = 0;
    for (var i = 0; i < steps.length; i += 1) {
      if (v + 1e-9 >= steps[i]) best = steps[i];
    }
    return best;
  }

  /** 요금제 → '내 요금제 스펙' 필터 값(가장 가까운 단계) + 월 요금 */
  function planToSpecFilter(plan) {
    var p = plan || {};
    var voice = 0;
    if (p.voiceUnlimited) voice = 'unlimited';
    else if (p.voiceMin != null) voice = largestStep(VOICE_STEPS, p.voiceMin);
    var sms = 0;
    if (p.smsUnlimited) sms = 'unlimited';
    else if (p.smsCount != null) sms = largestStep(SMS_STEPS, p.smsCount);
    var teth = (p.tetheringGb === null || p.tetheringGb === undefined) ? 0 : largestStep(TETHER_STEPS, p.tetheringGb);
    return {
      minData: largestStep(DATA_STEPS, planMonthlyData(p)),
      minQos: largestStep(QOS_STEPS, p.qosKbps),
      minVoice: voice,
      minSms: sms,
      minTethering: teth,
      currentFee: Math.max(0, num(p.fee)),
      currentType: 'mvno'
    };
  }

  /* =====================================================================
   * 4. 화면(DOM) — 브라우저에서만 실행
   * ===================================================================== */
  var DEFAULT_VISIBLE = 10;
  var PAGE_SIZE = 10;
  var state = {
    plans: null,
    meta: null,
    dataError: null,
    filter: {
      currentFee: PRESETS.uplus.currentFee,
      currentType: PRESETS.uplus.currentType,
      bundleDiscount: 0,
      horizon: 24,
      minData: PRESETS.uplus.minData,
      minQos: PRESETS.uplus.minQos,
      network: 'all',
      networkGen: 'all',
      minTethering: PRESETS.uplus.minTethering,
      minVoice: PRESETS.uplus.minVoice,
      minSms: PRESETS.uplus.minSms,
      rateType: 'all',
      voiceUnlimited: true,
      smsUnlimited: true,
      usimFreeOnly: false,
      noConditionOnly: false,
      bundleInternetOnly: false,
      sort: 'total'
    },
    visible: DEFAULT_VISIBLE,
    activePreset: 'uplus',
    searchResults: [],
    searchActive: -1,
    pickedPlanId: null,
    exOpen: false
  };

  function $(id) { return document.getElementById(id); }
  function qsa(sel, ctx) { return Array.prototype.slice.call((ctx || document).querySelectorAll(sel)); }

  function getConfig() {
    var c = root.MVNO_CONFIG;
    return (c && typeof c === 'object') ? c : {};
  }
  function getAssumedUsim() {
    var c = getConfig();
    return c.assumedUsimWon == null ? ASSUMED_USIM_WON : num(c.assumedUsimWon);
  }

  function typeBadge(plan) {
    if (plan.type === 'period') return (plan.promoMonths != null ? plan.promoMonths + '개월 특가' : '기간 특가');
    if (plan.type === 'limited') return '선착순 한정';
    return TYPE_LABEL[plan.type] || plan.type || '';
  }

  function dataSpecText(plan) {
    var gb = num(plan.dataGb), daily = num(plan.dailyDataGb);
    if (gb <= 0 && daily <= 0) return '데이터 없음';
    if (daily > 0) return '월 ' + formatGb(gb) + ' + 매일 ' + formatGb(daily) + ' (월 ' + formatGb(gb + daily * MONTHS_PER_DAY_DATA) + ' 환산)';
    return '월 ' + formatGb(gb);
  }

  function qosSpecText(plan) {
    var qos = num(plan.qosKbps);
    return qos > 0 ? '소진 후 ' + formatQos(qos) + '까지 계속' : '소진 후 차단·과금';
  }

  function voiceSpecText(plan) {
    if (plan.voiceUnlimited) return '통화 무제한';
    if (plan.voiceMin != null) {
      var vm = num(plan.voiceMin);
      var text;
      if (vm > 0) text = '통화 ' + formatWon(vm) + '분';
      else text = plan.extraCallKind === 'none' ? '통화 미제공' : '통화 기본 0분';
      if (vm > 0 && plan.extraCallKind === 'separate' && plan.extraCallMin != null) {
        text += ' (초과 ' + formatWon(plan.extraCallMin) + '원/분)';
      }
      return text;
    }
    if (plan.extraCallKind === 'none') return '통화 미제공';
    return '통화 기본 없음';
  }

  function smsSpecText(plan) {
    if (plan.smsUnlimited) return '문자 무제한';
    if (plan.smsCount != null) {
      var c = num(plan.smsCount);
      return c > 0 ? '문자 ' + formatWon(c) + '건' : '문자 미제공';
    }
    return '문자 별도';
  }

  /** 검색 결과 한 줄 요약 (예: 월 38,200원 · LTE · 데이터 100GB · QoS 5Mbps · 통화 무제한 · 문자 무제한 · 테더링 11GB) */
  function searchItemMeta(plan) {
    var gb = planMonthlyData(plan);
    var bits = ['월 ' + formatWon(plan.fee) + '원'];
    if (plan.network) bits.push(plan.network);
    bits.push('데이터 ' + (gb > 0 ? formatGb(gb) : '없음'));
    var qos = num(plan.qosKbps);
    if (qos > 0) bits.push('QoS ' + formatQos(qos));
    bits.push(plan.voiceUnlimited ? '통화 무제한' : (plan.voiceMin != null ? '통화 ' + formatWon(plan.voiceMin) + '분' : '통화 별도'));
    bits.push(plan.smsUnlimited ? '문자 무제한' : (plan.smsCount != null ? '문자 ' + formatWon(plan.smsCount) + '건' : '문자 별도'));
    bits.push(plan.tetheringGb == null ? '테더링 미표기' : '테더링 ' + formatGb(plan.tetheringGb));
    return bits.join(' · ');
  }

  function tetherSpecText(plan) {
    if (plan.tetheringGb === null || plan.tetheringGb === undefined) return '테더링 한도 미표기 (가입 전 확인)';
    if (plan.tetheringKind === 'base') return '테더링 ' + formatGb(plan.tetheringGb) + ' (기본 제공량과 동일)';
    return '테더링 ' + formatGb(plan.tetheringGb) + ' (별도 한도)';
  }

  function usimText(plan, cost, assumedUsimWon) {
    if (cost.usimFree) return '유심 무료';
    if (cost.usimAssumed) return '유심 ' + formatWon(cost.usimWon) + '원 (미표기 가정)';
    return '유심 ' + formatWon(cost.usimWon) + '원';
  }

  /** 자동 경고·안내 칩 (유심 정보는 카드 스펙 요약 줄에 있으므로 제외) */
  function planChips(plan, ctx) {
    var chips = [];
    var gb = num(plan.dataGb);
    var tg = plan.tetheringGb;
    if (tg === null || tg === undefined) {
      chips.push({ tone: 'warn-soft', text: '테더링 한도 미표기', title: '통신사 공식 화면에 테더링(핫스팟) 한도가 적혀 있지 않습니다. 핫스팟을 쓴다면 가입 전에 꼭 확인하세요.' });
    } else if (gb > 0 && num(tg) < gb) {
      chips.push({ tone: 'warn', text: '테더링 ' + formatGb(tg) + ' 제한', title: '기본 데이터 ' + formatGb(gb) + ' 중 핫스팟(테더링)은 ' + formatGb(tg) + '까지만 쓸 수 있습니다.' });
    }
    if (plan.type === 'period' && plan.afterFee != null) {
      chips.push({ tone: 'warn', text: plan.promoMonths + '개월 뒤 ' + formatWon(plan.afterFee) + '원', title: '할인 기간이 끝나면 이 요금으로 오릅니다.' });
    }
    if (plan.type === 'nodate') chips.push({ tone: 'info', text: '종료일 없는 할인', title: '할인 종료일이 정해져 있지 않은 요금제입니다. 통신사 사정으로 바뀔 수 있습니다.' });
    if (plan.type === 'limited') chips.push({ tone: 'warn', text: '선착순·기간한정', title: '선착순 또는 가입 기한이 있는 평생 요금제입니다.' });
    if (plan.signupUntil) chips.push({ tone: 'warn', text: '가입 마감 ' + formatKstDate(plan.signupUntil), title: '이 날짜 이후에는 가입할 수 없을 수 있습니다.' });
    if (plan.noCondition === false) chips.push({ tone: 'warn-soft', text: '부가조건 있음', title: "최소 사용 조건·의무 기간·가입 조건이 있거나 '조건 없음'이 확인되지 않은 요금제입니다." });
    if (plan.bundleInternet) chips.push({ tone: 'good', text: '인터넷 결합 가능' });
    if (plan.bundleMobile) chips.push({ tone: 'info', text: '모바일 결합 가능' });
    return chips;
  }

  /** 후보 카드의 한 줄 스펙 요약 (예: '150GB · 5Mbps · 통화/문자 무제한 · 테더링 10GB · 유심 0원') */
  function cardSpecSummary(plan, cost) {
    var bits = [];
    var gb = planMonthlyData(plan);
    var daily = num(plan.dailyDataGb);
    if (gb > 0) bits.push(formatGb(gb) + (daily > 0 ? '(매일 ' + formatGb(daily) + ')' : ''));
    else bits.push('데이터 없음');
    var qos = num(plan.qosKbps);
    bits.push(qos > 0 ? formatQos(qos) : '소진 후 차단');
    var voice = plan.voiceUnlimited ? '무제한' : (plan.voiceMin != null ? formatWon(plan.voiceMin) + '분' : '별도');
    var sms = plan.smsUnlimited ? '무제한' : (plan.smsCount != null ? formatWon(plan.smsCount) + '건' : '별도');
    if (voice === '무제한' && sms === '무제한') bits.push('통화/문자 무제한');
    else {
      bits.push('통화 ' + voice);
      bits.push('문자 ' + sms);
    }
    bits.push(plan.tetheringGb == null ? '테더링 미표기' : '테더링 ' + formatGb(plan.tetheringGb));
    if (cost) {
      bits.push(cost.usimFree ? '유심 0원' : (cost.usimAssumed ? '유심 ' + formatWon(cost.usimWon) + '원(가정)' : '유심 ' + formatWon(cost.usimWon) + '원'));
    }
    return bits.join(' · ');
  }

  function renderCard(item, ctx) {
    var p = item.plan, c = item.cost, months = ctx.months;
    var sourceUrl = safeHttpUrl(p.sourceUrl);
    var pageUrl = safeHttpUrl(p.pageUrl);
    var badges = '<span class="badge b-' + esc(p.type) + '">' + esc(typeBadge(p)) + '</span>';
    if (p.mno) badges += '<span class="badge b-mno">' + esc(MNO_LABEL[p.mno] || p.mno) + '</span>';
    if (p.network) badges += '<span class="badge b-net' + (p.network === '5G' ? ' is-5g' : '') + '">' + esc(p.network) + '</span>';

    var afterText;
    if (p.type === 'period' && p.afterFee != null) afterText = '<span class="price-after">' + esc(String(p.promoMonths)) + '개월 뒤 ' + formatWon(p.afterFee) + '원</span>';
    else if (p.type === 'lifetime') afterText = '<span class="price-after muted">평생 유지</span>';
    else if (p.type === 'flat') afterText = '<span class="price-after muted">정가 요금</span>';
    else if (p.type === 'limited') afterText = '<span class="price-after muted">평생 · 선착순</span>';
    else afterText = '<span class="price-after muted">종료일 없는 할인</span>';

    var usimLine = c.usimFree ? '0원(무료)' : (c.usimAssumed ? formatWon(c.usimWon) + '원(미표기 가정)' : formatWon(c.usimWon) + '원');
    var breakdown = '요금제 ' + formatWon(c.planCost) + '원 + 유심 ' + usimLine + (c.bundleCost > 0 ? ' + 결합 손실 ' + formatWon(c.bundleCost) + '원' : '');

    var saveLine;
    if (!ctx.hasCurrentFee) {
      if (item.rank === 1) saveLine = '<p class="card-save best">내 스펙 기준 최저가</p>';
      else saveLine = '<p class="card-save gap">최저가보다 <strong>+' + formatWon(item.cost.total - ctx.bestTotal) + '원</strong> <span class="muted">(' + months + '개월)</span></p>';
    } else if (item.savings > 0) {
      saveLine = '<p class="card-save up">현재보다 <strong>' + formatWon(item.savings) + '원 절약</strong> <span class="muted">(월 ' + formatWon(item.savings / months) + '원)</span></p>';
    } else if (item.savings === 0) {
      saveLine = '<p class="card-save same">현재 요금제와 ' + months + '개월 총액이 같습니다</p>';
    } else {
      saveLine = '<p class="card-save down">현재보다 <strong>' + formatWon(-item.savings) + '원 비쌈</strong></p>';
    }

    var chipsHtml = planChips(p, ctx).map(function (ch) {
      return '<span class="chip chip-' + ch.tone + '"' + (ch.title ? ' title="' + esc(ch.title) + '"' : '') + '>' + esc(ch.text) + '</span>';
    }).join('');

    var rankCls = item.rank <= 3 ? ' rank-top' : '';
    var links = '';
    if (sourceUrl) {
      links += '<a class="btn btn-primary" href="' + esc(sourceUrl) + '" target="_blank" rel="noopener noreferrer">공식 페이지에서 확인</a>';
    }
    var moreInner = '<p class="card-breakdown">' + esc(breakdown) + '</p>';
    if (pageUrl) {
      moreInner += '<p class="card-source-link"><a href="' + esc(pageUrl) + '" target="_blank" rel="noopener noreferrer">근거 페이지(평생요금제닷컴)에서 보기</a></p>';
    }
    moreInner += '<p class="card-checked">통신사 확인 ' + esc(formatKstDateTime(p.checkedAt) || '-') + (ctx.updatedLabel ? ' · 데이터 기준 ' + esc(ctx.updatedLabel) : '') + '</p>';

    return ''
      + '<article class="card' + (item.rank === 1 ? ' card-top' : '') + '" data-plan-id="' + esc(p.id) + '" data-rank="' + item.rank + '">'
      + '  <div class="card-head">'
      + '    <div class="badges">' + badges + '</div>'
      + '    <span class="rank' + rankCls + '">' + item.rank + '위</span>'
      + '  </div>'
      + '  <h3 class="card-title"><span class="card-brand">' + esc(p.brand) + '</span> ' + esc(p.name) + '</h3>'
      + '  <div class="card-price">'
      + '    <div class="price-now"><span class="price-label">월</span> <strong class="price-num">' + formatWon(p.fee) + '</strong><span class="price-unit">원</span>' + afterText + '</div>'
      + '    <div class="price-total"><span>' + months + '개월 총액</span> <strong>' + formatWon(c.total) + '원</strong></div>'
      + '  </div>'
      + saveLine
      + '  <p class="card-spec-line">' + esc(cardSpecSummary(p, c)) + '</p>'
      + (chipsHtml ? '  <div class="chips">' + chipsHtml + '</div>' : '')
      + '  <div class="card-actions">' + links + '</div>'
      + '  <details class="card-more"><summary>근거·확인 시각</summary>' + moreInner + '</details>'
      + '</article>';
  }

  function describeFailExample(entry, reason, ctx) {
    var p = entry.plan;
    var bits = [];
    bits.push('월 ' + formatWon(p.fee) + '원');
    if (reason === 'tethering') bits.push('테더링 ' + formatGb(p.tetheringGb));
    if (reason === 'tetheringUnknown') bits.push('테더링 한도 미표기');
    if (reason === 'data') bits.push('데이터 ' + formatGb(planMonthlyData(p)));
    if (reason === 'qos') bits.push('소진 후 ' + formatQos(p.qosKbps));
    if (reason === 'network') bits.push(MNO_LABEL[p.mno] || p.mno);
    if (reason === 'networkGen') bits.push(p.network || '망 세대 미표기');
    if (reason === 'voice' && ctx && ctx.filter) {
      var mv = ctx.filter.minVoice;
      bits.push(mv === 'unlimited' ? '통화 무제한 아님' : '통화 ' + (p.voiceUnlimited ? '무제한' : (p.voiceMin != null ? formatWon(p.voiceMin) + '분' : '별도')));
    }
    if (reason === 'sms' && ctx && ctx.filter) {
      var ms = ctx.filter.minSms;
      bits.push(ms === 'unlimited' ? '문자 무제한 아님' : '문자 ' + (p.smsUnlimited ? '무제한' : (p.smsCount != null ? formatWon(p.smsCount) + '건' : '별도')));
    }
    bits.push(ctx.months + '개월 ' + formatWon(entry.total) + '원');
    return '<strong>' + esc(p.brand) + ' ' + esc(p.name) + '</strong> <span class="muted">(' + esc(bits.join(' · ')) + ')</span>';
  }

  /** 판정 박스 상단의 작은 스펙 한 줄 HTML */
  function specBadgeHtml(comp) {
    var text = specSummaryText(comp.filter);
    return '<p class="v-spec-line" aria-label="비교 기준 스펙">' + esc(text) + '</p>';
  }

  function renderVerdict(comp) {
    var el = $('verdict');
    if (!el) return;
    var f = comp.filter;
    var bundleNote = f.bundleDiscount > 0 ? ' · 결합 할인 손실 월 ' + formatWon(f.bundleDiscount) + '원 포함' : '';
    var metaTail = '후보 ' + formatWon(comp.eligibleCount) + '개 / 전체 ' + formatWon(comp.totalPlans) + '개' + bundleNote;
    var html = '';
    var kind = comp.verdict.kind;
    if (kind === 'none') {
      html = '<div class="verdict v-none">' + specBadgeHtml(comp)
        + '  <div class="v-main"><span class="v-tag">조건에 맞는 후보 없음</span><p class="v-title">조건을 조금 완화해 보세요</p></div>'
        + '  <p class="v-meta">데이터·속도·통화·문자·테더링·망 세대 중 하나를 낮춰 보세요.</p>'
        + '</div>';
      el.innerHTML = html;
      return;
    }
    var best = comp.best;
    var bestLine = '<p class="v-best"><span class="v-k">1위</span> <strong>' + esc(best.plan.brand) + ' ' + esc(best.plan.name) + '</strong> · 월 ' + formatWon(best.plan.fee) + '원 · ' + comp.months + '개월 <strong>' + formatWon(best.cost.total) + '원</strong></p>';
    if (kind === 'spec') {
      html = ''
        + '<div class="verdict v-switch">'
        + specBadgeHtml(comp)
        + '  <div class="v-main"><span class="v-tag">내 스펙 기준 최저가</span><p class="v-title">' + esc(comp.months + '개월 최저 ' + formatWon(best.cost.total) + '원') + '</p></div>'
        + '  ' + bestLine
        + '  <p class="v-meta">현재 월 요금을 넣으면 절약액을 계산해요 · ' + esc(metaTail) + '</p>'
        + '</div>';
    } else {
      var cls = kind === 'switch' ? 'v-switch' : 'v-stay';
      var tag = kind === 'switch' ? '갈아타기 유리' : (kind === 'same' ? '차이 없음' : '유지 유리');
      var title;
      if (kind === 'switch') title = comp.months + '개월 총 ' + formatWon(comp.verdict.savings) + '원 절약';
      else if (kind === 'same') title = '지금 요금제와 ' + comp.months + '개월 총액이 같습니다';
      else title = '지금 요금제가 ' + comp.months + '개월 총 ' + formatWon(-comp.verdict.savings) + '원 저렴';
      var curLabel = f.currentType === 'major'
        ? '통신3사 선택약정 25% 반영 월 ' + formatWon(comp.currentMonthly) + '원'
        : '월 ' + formatWon(comp.currentMonthly) + '원';
      html = ''
        + '<div class="verdict ' + cls + '">'
        + specBadgeHtml(comp)
        + '  <div class="v-main"><span class="v-tag">' + esc(tag) + '</span><p class="v-title">' + esc(title) + '</p></div>'
        + '  ' + bestLine
        + '  <p class="v-meta">현재 ' + esc(curLabel) + ' → ' + comp.months + '개월 ' + formatWon(comp.currentTotal) + '원 · ' + esc(metaTail) + '</p>'
        + '</div>';
    }
    el.innerHTML = html;
  }

  function renderExclusions(comp) {
    var el = $('exclusions');
    if (!el) return;
    var ex = comp.excluded;
    if (!comp.best || !ex.total) { el.innerHTML = ''; el.hidden = true; return; }
    el.hidden = false;
    var items = ex.byReason.map(function (b) {
      var label = failReasonLabel(b.reason, comp.filter);
      var examples = b.top.map(function (t) { return describeFailExample(t, b.reason, comp); }).join(' / ');
      return '<li><span class="ex-reason">' + esc(label) + ' · ' + formatWon(b.count) + '개</span> <span class="ex-ex">예: ' + examples + '</span></li>';
    }).join('');
    el.innerHTML = '<details class="ex-box"' + (state.exOpen ? ' open' : '') + '>'
      + '<summary class="ex-summary"><span>더 싼데 조건 미달 요금제 <strong>' + formatWon(ex.total) + '개</strong></span></summary>'
      + '<ul class="ex-list">' + items + '</ul>'
      + '<p class="ex-note">조건을 바꾸면 순위가 바뀔 수 있어요.</p>'
      + '</details>';
  }

  function renderResults() {
    var listEl = $('results');
    var countEl = $('result-count');
    var moreBtn = $('btn-more');
    if (!listEl) return;
    if (!Array.isArray(state.plans)) {
      listEl.innerHTML = '';
      if (countEl) countEl.textContent = '';
      if (moreBtn) moreBtn.hidden = true;
      return;
    }
    var comp = runComparison(state.plans, state.filter, { assumedUsimWon: getAssumedUsim() });
    var ctx = {
      months: comp.months,
      filter: comp.filter,
      assumedUsimWon: comp.assumedUsimWon,
      hasCurrentFee: comp.hasCurrentFee,
      bestTotal: comp.best ? comp.best.cost.total : 0,
      updatedLabel: state.meta && state.meta.updatedAtKst ? formatKstPretty(state.meta.updatedAt) : ''
    };
    renderVerdict(comp);
    renderExclusions(comp);
    if (countEl) countEl.textContent = '조건에 맞는 요금제 ' + formatWon(comp.eligibleCount) + '개 / 전체 ' + formatWon(comp.totalPlans) + '개';

    if (!comp.eligibleCount) {
      listEl.innerHTML = '<li class="empty">조건에 맞는 요금제가 없습니다. 데이터·QoS·통화·문자·테더링 스펙을 낮추거나 조건 초기화를 눌러 보세요.</li>';
      if (moreBtn) moreBtn.hidden = true;
      return;
    }
    var slice = comp.ranked.slice(0, state.visible);
    listEl.innerHTML = slice.map(function (item) { return '<li>' + renderCard(item, ctx) + '</li>'; }).join('');
    if (moreBtn) {
      var remain = comp.eligibleCount - slice.length;
      moreBtn.hidden = remain <= 0;
      moreBtn.textContent = '더 보기 (남은 ' + formatWon(remain) + '개 · 다음 ' + Math.min(PAGE_SIZE, remain) + '개)';
    }
    return comp;
  }

  /* ---------- 내 요금제 검색 자동채우기 (DOM) ---------- */
  function hideSearchResults() {
    var listEl = $('plan-search-results');
    var inputEl = $('planSearch');
    if (listEl) { listEl.hidden = true; listEl.innerHTML = ''; }
    if (inputEl) inputEl.setAttribute('aria-expanded', 'false');
    state.searchResults = [];
    state.searchActive = -1;
  }

  function setSearchActive(idx) {
    var items = qsa('#plan-search-results .ps-item');
    if (!items.length) { state.searchActive = -1; return; }
    var n = items.length;
    var next = ((idx % n) + n) % n;
    state.searchActive = next;
    items.forEach(function (btn, i) {
      btn.classList.toggle('is-active', i === next);
      var li = btn.parentNode;
      if (li && li.setAttribute) li.setAttribute('aria-selected', i === next ? 'true' : 'false');
    });
    var active = items[next];
    if (active && active.scrollIntoView) active.scrollIntoView({ block: 'nearest' });
  }

  function renderSearchResults(query) {
    var listEl = $('plan-search-results');
    var statusEl = $('search-status');
    var inputEl = $('planSearch');
    if (!listEl || !inputEl) return;
    var q = String(query == null ? '' : query).trim();
    if (!q) {
      hideSearchResults();
      if (statusEl) statusEl.textContent = '';
      return;
    }
    if (!Array.isArray(state.plans)) {
      hideSearchResults();
      if (statusEl) statusEl.textContent = '요금제 데이터를 불러오는 중이에요. 잠시 뒤 다시 입력해 주세요.';
      return;
    }
    var results = searchPlans(state.plans, q, SEARCH_LIMIT);
    if (!results.length) {
      hideSearchResults();
      if (statusEl) statusEl.textContent = '‘' + q + '’에 맞는 요금제를 찾지 못했어요. 통신사명(유모바일, 엠모바일…)이나 데이터 용량(100GB)을 함께 넣어 보세요.';
      return;
    }
    state.searchResults = results;
    state.searchActive = -1;
    listEl.innerHTML = results.map(function (p, i) {
      return '<li role="option" id="ps-opt-' + i + '" aria-selected="false">'
        + '<button type="button" class="ps-item" data-plan-id="' + esc(p.id) + '" data-idx="' + i + '">'
        + '<span class="ps-name"><strong>' + esc(p.brand) + '</strong> ' + esc(p.name) + '</span>'
        + '<span class="ps-meta">' + esc(searchItemMeta(p)) + '</span>'
        + '</button></li>';
    }).join('');
    listEl.hidden = false;
    inputEl.setAttribute('aria-expanded', 'true');
    if (statusEl) statusEl.textContent = '검색 결과 ' + results.length + '개 — 선택하면 스펙과 월 요금이 자동으로 채워져요.';
  }

  function clearPickedPlan() {
    state.pickedPlanId = null;
    var picked = $('picked-plan');
    if (picked) { picked.hidden = true; picked.innerHTML = ''; }
  }

  function renderPickedPlan(plan) {
    var picked = $('picked-plan');
    if (!picked) return;
    if (!plan) { clearPickedPlan(); return; }
    var after = (plan.type === 'period' && plan.afterFee != null)
      ? ' <span class="picked-after">(' + esc(String(plan.promoMonths)) + '개월 뒤 ' + formatWon(plan.afterFee) + '원)</span>' : '';
    picked.innerHTML = '<span class="picked-label">선택한 요금제</span><strong>' + esc(plan.brand) + ' ' + esc(plan.name) + '</strong> · ' + esc(searchItemMeta(plan)) + after;
    picked.hidden = false;
  }

  /** 검색 결과 선택: 스펙·월 요금을 한 번에 자동 입력 */
  function applyPlanFromSearch(planId) {
    if (!Array.isArray(state.plans)) return;
    var plan = null;
    for (var i = 0; i < state.plans.length; i += 1) {
      if (String(state.plans[i].id) === String(planId)) { plan = state.plans[i]; break; }
    }
    if (!plan) return;
    var spec = planToSpecFilter(plan);
    state.activePreset = null;
    state.pickedPlanId = plan.id;
    state.filter.currentFee = spec.currentFee;
    state.filter.currentType = spec.currentType;
    state.filter.minData = spec.minData;
    state.filter.minQos = spec.minQos;
    state.filter.minVoice = spec.minVoice;
    state.filter.minSms = spec.minSms;
    state.filter.minTethering = spec.minTethering;
    state.filter.voiceUnlimited = spec.minVoice === 'unlimited';
    state.filter.smsUnlimited = spec.minSms === 'unlimited';
    state.visible = DEFAULT_VISIBLE;
    state.filter = normalizeFilter(state.filter);
    writeFilterToDom();
    renderCurrentHint();
    updatePresetActive();
    hideSearchResults();
    var inputEl = $('planSearch');
    if (inputEl) inputEl.value = plan.brand + ' ' + plan.name;
    var statusEl = $('search-status');
    if (statusEl) statusEl.textContent = '요금제를 찾았어요. 스펙과 월 요금을 채웠습니다.';
    renderPickedPlan(plan);
    renderResults();
  }

  /* ---------- 폼 읽기/쓰기 ---------- */
  function readFilterFromDom() {
    var checkedRadio = function (name, fallback) {
      var el = document.querySelector('input[name="' + name + '"]:checked');
      return el ? el.value : fallback;
    };
    var selectVal = function (id, fallback) {
      return $(id) ? $(id).value : fallback;
    };
    state.filter = normalizeFilter({
      currentFee: $('currentFee') ? $('currentFee').value : state.filter.currentFee,
      currentType: checkedRadio('currentType', state.filter.currentType),
      bundleDiscount: $('bundleDiscount') ? $('bundleDiscount').value : 0,
      horizon: checkedRadio('horizon', state.filter.horizon),
      minData: selectVal('minData', 0),
      minQos: selectVal('minQos', 0),
      minVoice: selectVal('minVoice', 0),
      minSms: selectVal('minSms', 0),
      network: selectVal('network', 'all'),
      networkGen: checkedRadio('networkGen', 'all'),
      minTethering: selectVal('minTethering', 0),
      rateType: selectVal('rateType', 'all'),
      usimFreeOnly: $('tgUsim') ? $('tgUsim').checked : false,
      noConditionOnly: $('tgCondition') ? $('tgCondition').checked : false,
      bundleInternetOnly: $('tgBundle') ? $('tgBundle').checked : false,
      sort: selectVal('sort', 'total')
    });
  }

  /** <details class="more-filters"> summary 문구를 현재 선택값으로 갱신 (기본: '세부 설정 · 24개월 · 전체요금') */
  function updateMoreSummary() {
    var el = $('more-summary');
    if (!el) return;
    var f = state.filter;
    var parts = ['세부 설정', f.horizon + '개월'];
    if (f.rateType === 'stable') parts.push('평생·정가만');
    else if (f.rateType === 'period') parts.push('기간할인만');
    else parts.push('전체요금');
    if (f.currentType === 'major') parts.push('통신3사 25%');
    if (f.network !== 'all') parts.push(MNO_LABEL[f.network] || f.network);
    if (f.bundleDiscount > 0) parts.push('결합손실 ' + formatWon(f.bundleDiscount) + '원');
    if (f.usimFreeOnly) parts.push('유심 무료');
    if (f.noConditionOnly) parts.push('부가조건 없음');
    if (f.bundleInternetOnly) parts.push('인터넷 결합');
    if (f.sort !== 'total') parts.push(f.sort === 'fee' ? '월요금순' : '절약액순');
    el.textContent = parts.join(' · ');
  }

  function writeFilterToDom() {
    var f = state.filter;
    var feeEl = $('currentFee');
    if (feeEl) {
      // 사용자가 입력 중일 때는 입력값을 건드리지 않음(0 입력이나 빈값을 그대로 두기 위해)
      var typing = (typeof document !== 'undefined' && document.activeElement === feeEl);
      if (!typing || String(feeEl.value).trim() === '') feeEl.value = f.currentFee > 0 ? f.currentFee : '';
    }
    if ($('bundleDiscount')) $('bundleDiscount').value = f.bundleDiscount;
    if ($('minData')) $('minData').value = String(f.minData);
    if ($('minQos')) $('minQos').value = String(f.minQos);
    if ($('minVoice')) $('minVoice').value = String(f.minVoice);
    if ($('minSms')) $('minSms').value = String(f.minSms);
    if ($('minTethering')) $('minTethering').value = String(f.minTethering);
    if ($('network')) $('network').value = f.network;
    if ($('rateType')) $('rateType').value = f.rateType;
    if ($('sort')) $('sort').value = f.sort;
    if ($('tgUsim')) $('tgUsim').checked = f.usimFreeOnly;
    if ($('tgCondition')) $('tgCondition').checked = f.noConditionOnly;
    if ($('tgBundle')) $('tgBundle').checked = f.bundleInternetOnly;
    qsa('input[name="currentType"]').forEach(function (el) { el.checked = el.value === f.currentType; });
    qsa('input[name="horizon"]').forEach(function (el) { el.checked = Number(el.value) === f.horizon; });
    qsa('input[name="networkGen"]').forEach(function (el) { el.checked = el.value === f.networkGen; });
    qsa('.seg-option, .netgen-chip').forEach(function (el) {
      var input = el.querySelector('input');
      if (input) el.classList.toggle('is-active', input.checked);
    });
    updateMoreSummary();
  }

  function renderCurrentHint() {
    var el = $('current-hint');
    if (!el) return;
    var f = state.filter;
    var feeLabel = $('fee-label');
    if (feeLabel) feeLabel.textContent = f.currentType === 'major' ? '현재 월 요금 (선택약정 전)' : '현재 월 요금 (선택)';
    if (!f.currentFee || f.currentFee <= 0) {
      el.textContent = '요금을 비우면 「내 스펙 기준 최저가」로 비교해요';
      return;
    }
    var monthly = currentEffectiveMonthly(f.currentFee, f.currentType);
    var base = '지금 부담 월 ' + formatWon(monthly) + '원 · ' + f.horizon + '개월 ' + formatWon(monthly * f.horizon) + '원';
    if (f.bundleDiscount > 0) base += ' · 결합 손실 월 ' + formatWon(f.bundleDiscount) + '원 후보에 합산';
    el.textContent = base;
  }

  function updatePresetActive() {
    qsa('.preset').forEach(function (b) { b.classList.toggle('is-active', b.getAttribute('data-preset') === state.activePreset); });
  }

  function applyPreset(name, silent) {
    var pr = PRESETS[name];
    if (!pr) return;
    state.activePreset = name;
    state.filter.currentFee = pr.currentFee;
    state.filter.currentType = pr.currentType;
    state.filter.bundleDiscount = pr.bundleDiscount;
    state.filter.networkGen = pr.networkGen || 'all';
    state.filter.minData = pr.minData;
    state.filter.minQos = pr.minQos;
    state.filter.minVoice = pr.minVoice;
    state.filter.minSms = pr.minSms;
    state.filter.minTethering = pr.minTethering;
    state.filter.voiceUnlimited = pr.minVoice === 'unlimited';
    state.filter.smsUnlimited = pr.minSms === 'unlimited';
    state.visible = DEFAULT_VISIBLE;
    state.filter = normalizeFilter(state.filter);
    clearPickedPlan();
    hideSearchResults();
    var inputEl = $('planSearch');
    if (inputEl) inputEl.value = '';
    var statusEl = $('search-status');
    if (statusEl) statusEl.textContent = '';
    writeFilterToDom();
    renderCurrentHint();
    updatePresetActive();
    renderResults();
    if (!silent && state.plans) {
      var v = $('verdict');
      if (v && v.scrollIntoView && window.matchMedia && window.matchMedia('(max-width: 720px)').matches) {
        // 모바일에서는 결과가 바로 보이도록 요약으로 스크롤
        v.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
  }

  /* ---------- 탭 2 렌더 ---------- */
  function readCompareFromDom() {
    var val = function (id) { return $(id) ? $(id).value : 0; };
    return {
      a: {
        promoMonths: val('cA_months'), promoFee: val('cA_fee'), afterFee: val('cA_after'),
        usimWon: val('cA_usim'), payback: val('cA_payback'), bundleLoss: val('cA_bundle')
      },
      b: {
        fee: val('cB_fee'), usimWon: val('cB_usim'), payback: val('cB_payback'), bundleLoss: val('cB_bundle')
      }
    };
  }

  function writeCompareToDom(input) {
    var d = normalizeCompareInput(input);
    if ($('cA_months')) $('cA_months').value = d.a.promoMonths;
    if ($('cA_fee')) $('cA_fee').value = d.a.promoFee;
    if ($('cA_after')) $('cA_after').value = d.a.afterFee;
    if ($('cA_usim')) $('cA_usim').value = d.a.usimWon;
    if ($('cA_payback')) $('cA_payback').value = d.a.payback;
    if ($('cA_bundle')) $('cA_bundle').value = d.a.bundleLoss;
    if ($('cB_fee')) $('cB_fee').value = d.b.fee;
    if ($('cB_usim')) $('cB_usim').value = d.b.usimWon;
    if ($('cB_payback')) $('cB_payback').value = d.b.payback;
    if ($('cB_bundle')) $('cB_bundle').value = d.b.bundleLoss;
  }

  function renderCompare() {
    var rootEl = $('compare-app');
    if (!rootEl) return;
    var result = compareRatePlans(readCompareFromDom());
    var be = $('cmp-breakeven');
    var sub = $('cmp-breakeven-sub');
    var tbody = $('cmp-tbody');
    var bars = $('cmp-bars');
    var chart = $('cmp-chart');
    var avg = $('cmp-avg');

    if (be) be.textContent = result.message;
    if (sub) {
      if (result.breakEven === null) sub.textContent = '입력한 조건에서는 ' + MAX_BREAKEVEN_MONTHS + '개월 동안 누적 부담이 역전되지 않습니다.';
      else if (result.breakEven === 1) sub.textContent = '첫 달부터 평생할인의 누적 부담이 더 낮습니다.';
      else {
        var prev = result.breakEven - 1;
        var gap = lifetimeCumulative(result.input.b, prev) - periodCumulative(result.input.a, prev);
        sub.textContent = (gap === 0 ? prev + '개월 시점에는 두 요금제의 누적 부담이 같습니다. ' : prev + '개월 시점에는 기간할인이 ' + formatWon(gap) + '원 이득입니다. ') + result.breakEven + '개월째부터 누적 합계가 역전됩니다.';
      }
    }

    if (tbody) {
      tbody.innerHTML = result.rows.map(function (r) {
        var win = r.winner === 'tie' ? '같음' : (r.winner === 'b' ? '평생할인 ' + formatWon(Math.abs(r.diff)) + '원 유리' : '기간할인 ' + formatWon(Math.abs(r.diff)) + '원 유리');
        var cls = r.winner === 'b' ? 'win-b' : (r.winner === 'a' ? 'win-a' : '');
        return '<tr>'
          + '<th scope="row">' + r.months + '개월</th>'
          + '<td class="num">' + formatWon(r.aTotal) + '원</td>'
          + '<td class="num">' + formatWon(r.bTotal) + '원</td>'
          + '<td class="' + cls + '">' + esc(win) + '</td>'
          + '</tr>';
      }).join('');
    }

    if (avg) {
      avg.innerHTML = '<div class="avg-item"><span>24개월 월평균 · 기간할인 A</span><strong>' + formatWon(result.effectiveMonthly.a24) + '원</strong></div>'
        + '<div class="avg-item"><span>24개월 월평균 · 평생할인 B</span><strong>' + formatWon(result.effectiveMonthly.b24) + '원</strong></div>';
    }

    if (bars) {
      var maxVal = 1;
      result.rows.forEach(function (r) { maxVal = Math.max(maxVal, r.aTotal, r.bTotal); });
      bars.innerHTML = result.rows.map(function (r) {
        var aw = Math.max(2, Math.round(r.aTotal / maxVal * 100));
        var bw = Math.max(2, Math.round(r.bTotal / maxVal * 100));
        return '<div class="bar-group">'
          + '<div class="bar-label">' + r.months + '개월 총액</div>'
          + '<div class="bar-row"><span class="bar-name">기간할인 A</span><div class="bar-track"><div class="bar bar-a" style="width:' + aw + '%"></div></div><span class="bar-val">' + formatWon(r.aTotal) + '원</span></div>'
          + '<div class="bar-row"><span class="bar-name">평생할인 B</span><div class="bar-track"><div class="bar bar-b" style="width:' + bw + '%"></div></div><span class="bar-val">' + formatWon(r.bTotal) + '원</span></div>'
          + '</div>';
      }).join('');
    }

    if (chart) chart.innerHTML = buildRateChartSvg(result);
    return result;
  }

  /* ---------- 광고·제휴 배너 ---------- */
  function renderAdSlots() {
    var cfg = getConfig();
    var client = String(cfg.adsenseClient || '').trim();
    qsa('[data-ad-position]').forEach(function (el) {
      var pos = el.getAttribute('data-ad-position');
      var slot = cfg.adsenseEnabled && cfg.adSlots ? String(cfg.adSlots[pos] || '').trim() : '';
      if (!/^\d{6,}$/.test(slot) || !/^ca-pub-\d+$/.test(client)) { el.hidden = true; el.innerHTML = ''; return; }
      el.hidden = false;
      el.innerHTML = '<div class="ad-label">광고</div>'
        + '<ins class="adsbygoogle" style="display:block" data-ad-client="' + esc(client) + '" data-ad-slot="' + esc(slot) + '" data-ad-format="auto" data-full-width-responsive="true"></ins>';
      try { (root.adsbygoogle = root.adsbygoogle || []).push({}); } catch (e) { /* 광고 스크립트가 막혀도 계산은 계속 */ }
    });
  }

  function renderCpaBanner() {
    var el = $('cpa-banner');
    if (!el) return;
    var c = getConfig().cpaBanner || {};
    var url = safeHttpUrl(c.url);
    var placeholder = !url || /example\.(com|org)|REPLACE|YOUR_/i.test(url);
    if (!c.enabled || placeholder) { el.hidden = true; el.innerHTML = ''; return; }
    el.hidden = false;
    el.innerHTML = '<div class="cpa-box">'
      + '<span class="cpa-label">' + esc(c.label || '광고') + '</span>'
      + '<div class="cpa-text"><strong>' + esc(c.title || '') + '</strong>' + (c.description ? '<p>' + esc(c.description) + '</p>' : '') + '</div>'
      + '<a class="btn btn-primary" href="' + esc(url) + '" target="_blank" rel="' + esc(c.rel || 'sponsored noopener noreferrer') + '">' + esc(c.cta || '자세히 보기') + '</a>'
      + '</div>';
  }

  /* ---------- 데이터 로딩 ---------- */
  function updateAttribution(meta) {
    var pretty = meta && meta.updatedAt ? formatKstPretty(meta.updatedAt) : '';
    qsa('[data-attribution]').forEach(function (el) {
      if (meta && pretty) {
        el.textContent = '평생요금제닷컴(pyungyo.com) 집계 · ' + pretty + ' 기준 · 가입 전 통신사 공식 화면에서 최종 금액과 조건을 확인하세요';
      }
    });
    var badge = $('data-status');
    if (badge && meta) {
      badge.textContent = '요금제 ' + formatWon(meta.count) + '개 · 통신사 ' + formatWon(meta.carriers) + '곳 · 기준 ' + pretty;
      badge.hidden = false;
    }
    if (meta) {
      qsa('[data-plan-count]').forEach(function (el) { el.textContent = formatWon(meta.count) + '개'; });
    }
  }

  function showDataError(message) {
    var el = $('data-error');
    if (!el) return;
    el.hidden = false;
    el.innerHTML = '<strong>요금제 데이터를 불러오지 못했습니다.</strong> ' + esc(message)
      + ' — 인터넷 연결을 확인하거나, 아래 스냅샷 표(2026-12-27 기준)를 참고하세요.';
  }

  function loadData() {
    var cfg = getConfig();
    var metaUrl = cfg.metaSource || 'data/meta.json';
    var plansUrl = cfg.dataSource || 'data/plans.json';
    var fetchJson = function (url) {
      return fetch(url, { headers: { accept: 'application/json' } }).then(function (res) {
        if (!res.ok) throw new Error(url + ' HTTP ' + res.status);
        return res.json();
      });
    };
    return Promise.all([fetchJson(metaUrl), fetchJson(plansUrl)]).then(function (pair) {
      var meta = pair[0], plans = pair[1];
      if (!Array.isArray(plans) || !plans.length) throw new Error('plans.json 형식이 올바르지 않습니다.');
      state.meta = meta || null;
      state.plans = plans;
      state.dataError = null;
      updateAttribution(state.meta);
      renderResults();
      var searchInput = $('planSearch');
      if (searchInput && searchInput.value.trim() && state.pickedPlanId == null) renderSearchResults(searchInput.value);
    }).catch(function (err) {
      state.dataError = err && err.message ? err.message : String(err);
      showDataError(state.dataError);
      renderResults();
    });
  }

  /* ---------- 탭 ---------- */
  function selectTab(name) {
    qsa('[role="tab"]').forEach(function (tab) {
      var on = tab.getAttribute('data-tab') === name;
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
      tab.classList.toggle('is-active', on);
      tab.tabIndex = on ? 0 : -1;
    });
    qsa('[role="tabpanel"]').forEach(function (panel) {
      var on = panel.getAttribute('data-panel') === name;
      panel.hidden = !on;
    });
    if (name === 'compare') renderCompare();
  }

  function init() {
    if (state.inited) return;
    state.inited = true;

    // 폼 초기값
    writeFilterToDom();
    renderCurrentHint();
    updatePresetActive();
    var isSixMonthCase = root.location && root.location.hash === '#case-six-months';
    if ($('compare-case-note')) $('compare-case-note').hidden = !isSixMonthCase;
    writeCompareToDom(isSixMonthCase ? COMPARE_CASE_SIX_MONTHS : COMPARE_DEFAULTS);
    renderCompare();
    renderAdSlots();
    renderCpaBanner();

    // 탭
    qsa('[role="tab"]').forEach(function (tab) {
      tab.addEventListener('click', function () { selectTab(tab.getAttribute('data-tab')); });
    });
    var initialTab = (isSixMonthCase || (root.location && root.location.hash === '#compare')) ? 'compare' : 'calc';
    selectTab(initialTab);
    // 같은 문서 안의 뒤로·앞으로 이동이나 홈 링크에서도 진입 탭을 맞춥니다.
    root.addEventListener('hashchange', function () {
      var hash = root.location.hash;
      if (hash === '#case-six-months') {
        writeCompareToDom(COMPARE_CASE_SIX_MONTHS);
        if ($('compare-case-note')) $('compare-case-note').hidden = false;
        selectTab('compare');
      } else if (hash === '#compare') selectTab('compare');
      else if (!hash) selectTab('calc');
    });

    // 프리셋
    qsa('.preset').forEach(function (btn) {
      btn.addEventListener('click', function () { applyPreset(btn.getAttribute('data-preset')); });
    });

    // 내 요금제 검색 자동채우기
    var searchInput = $('planSearch');
    var searchList = $('plan-search-results');
    if (searchInput) {
      searchInput.addEventListener('input', function () {
        if (state.pickedPlanId != null) clearPickedPlan();
        renderSearchResults(searchInput.value);
      });
      searchInput.addEventListener('keydown', function (ev) {
        var key = ev.key;
        if (key === 'ArrowDown') {
          ev.preventDefault();
          if (!state.searchResults.length && searchInput.value.trim()) {
            renderSearchResults(searchInput.value);
            if (!state.searchResults.length) return;
          }
          setSearchActive(state.searchActive + 1);
        } else if (key === 'ArrowUp') {
          ev.preventDefault();
          if (state.searchResults.length) setSearchActive(state.searchActive - 1);
        } else if (key === 'Enter') {
          if (state.searchResults.length) {
            ev.preventDefault();
            var pick = state.searchResults[state.searchActive >= 0 ? state.searchActive : 0];
            if (pick) applyPlanFromSearch(pick.id);
          }
        } else if (key === 'Escape') {
          hideSearchResults();
        }
      });
      searchInput.addEventListener('focus', function () {
        if (searchInput.value.trim() && !state.searchResults.length && state.pickedPlanId == null) renderSearchResults(searchInput.value);
      });
    }
    if (searchList) {
      searchList.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest('.ps-item') : null;
        if (!btn) return;
        applyPlanFromSearch(btn.getAttribute('data-plan-id'));
      });
    }
    document.addEventListener('click', function (ev) {
      var box = ev.target && ev.target.closest ? ev.target.closest('.plan-search') : null;
      if (!box) hideSearchResults();
    });

    // 탭 1 폼 변경 → 다시 계산
    var form = $('calc-form');
    if (form) {
      var onChange = function (ev) {
        var t = ev && ev.target;
        if (t && t.id === 'planSearch') return; // 검색 입력은 자체 핸들러에서 처리
        if (t && (t.id === 'currentFee' || t.name === 'currentType' || t.name === 'minData' || t.name === 'minQos' || t.name === 'minVoice' || t.name === 'minSms' || t.name === 'minTethering')) state.activePreset = null;
        if (t && t.getAttribute && t.getAttribute('data-reset-visible') !== 'false') state.visible = DEFAULT_VISIBLE;
        readFilterFromDom();
        writeFilterToDom();
        renderCurrentHint();
        updatePresetActive();
        renderResults();
      };
      form.addEventListener('input', onChange);
      form.addEventListener('change', onChange);
      form.addEventListener('submit', function (e) { e.preventDefault(); });
    }
    var resetBtn = $('btn-reset');
    if (resetBtn) resetBtn.addEventListener('click', function () {
      state.activePreset = null;
      state.filter = normalizeFilter({
        currentFee: state.filter.currentFee, currentType: state.filter.currentType, bundleDiscount: state.filter.bundleDiscount, horizon: state.filter.horizon,
        minData: 0, minQos: 0, minVoice: 0, minSms: 0, network: 'all', networkGen: 'all', minTethering: 0, rateType: 'all', sort: 'total',
        voiceUnlimited: false, smsUnlimited: false, usimFreeOnly: false, noConditionOnly: false, bundleInternetOnly: false
      });
      state.visible = DEFAULT_VISIBLE;
      clearPickedPlan();
      hideSearchResults();
      var si = $('planSearch'); if (si) si.value = '';
      var ss = $('search-status'); if (ss) ss.textContent = '';
      writeFilterToDom(); renderCurrentHint(); updatePresetActive(); renderResults();
    });

    // '더 싼데 조건 미달 요금제' 열림 상태 유지 (details toggle 이벤트는 버블링하지 않아 캡처 단계로 수신)
    document.addEventListener('toggle', function (ev) {
      var t = ev && ev.target;
      if (t && t.classList && t.classList.contains('ex-box')) state.exOpen = !!t.open;
    }, true);

    var moreBtn = $('btn-more');
    if (moreBtn) moreBtn.addEventListener('click', function () { state.visible += PAGE_SIZE; renderResults(); });

    // 탭 2 폼
    var cmpForm = $('compare-form');
    if (cmpForm) {
      var onCmp = function () { renderCompare(); };
      cmpForm.addEventListener('input', onCmp);
      cmpForm.addEventListener('change', onCmp);
      cmpForm.addEventListener('submit', function (e) { e.preventDefault(); });
    }
    var cmpReset = $('btn-cmp-reset');
    if (cmpReset) cmpReset.addEventListener('click', function () {
      writeCompareToDom(COMPARE_DEFAULTS);
      if ($('compare-case-note')) $('compare-case-note').hidden = true;
      renderCompare();
    });

    loadData();
  }

  /* =====================================================================
   * 5. 내보내기
   * ===================================================================== */
  return {
    // 상수
    ASSUMED_USIM_WON: ASSUMED_USIM_WON,
    HORIZONS: HORIZONS,
    MONTHS_PER_DAY_DATA: MONTHS_PER_DAY_DATA,
    MAJOR_DISCOUNT_RATE: MAJOR_DISCOUNT_RATE,
    PRESETS: PRESETS,
    COMPARE_DEFAULTS: COMPARE_DEFAULTS,
    COMPARE_CASE_SIX_MONTHS: COMPARE_CASE_SIX_MONTHS,
    FAIL_REASONS: FAIL_REASONS,
    FAIL_DISPLAY_ORDER: FAIL_DISPLAY_ORDER,
    DATA_STEPS: DATA_STEPS,
    QOS_STEPS: QOS_STEPS,
    VOICE_STEPS: VOICE_STEPS,
    SMS_STEPS: SMS_STEPS,
    TETHER_STEPS: TETHER_STEPS,
    SEARCH_LIMIT: SEARCH_LIMIT,
    // 유틸
    num: num, formatWon: formatWon, formatGb: formatGb, formatQos: formatQos, esc: esc,
    formatKstDateTime: formatKstDateTime, formatKstDate: formatKstDate, formatKstPretty: formatKstPretty,
    // 코어(탭 1)
    planMonthlyData: planMonthlyData,
    planUsim: planUsim,
    planCostForMonths: planCostForMonths,
    evaluatePlan: evaluatePlan,
    currentEffectiveMonthly: currentEffectiveMonthly,
    normalizeSpecLevel: normalizeSpecLevel,
    normalizeFilter: normalizeFilter,
    meetsVoice: meetsVoice,
    meetsSms: meetsSms,
    firstFailReason: firstFailReason,
    failReasonLabel: failReasonLabel,
    specBadgeTexts: specBadgeTexts,
    specSummaryText: specSummaryText,
    runComparison: runComparison,
    planChips: planChips,
    cardSpecSummary: cardSpecSummary,
    NETWORK_GEN_LABEL: NETWORK_GEN_LABEL,
    // 검색·스펙 자동채우기
    normalizeSearchText: normalizeSearchText,
    planSearchText: planSearchText,
    searchPlans: searchPlans,
    largestStep: largestStep,
    planToSpecFilter: planToSpecFilter,
    searchItemMeta: searchItemMeta,
    dataSpecText: dataSpecText,
    qosSpecText: qosSpecText,
    voiceSpecText: voiceSpecText,
    smsSpecText: smsSpecText,
    // 코어(탭 2)
    normalizeCompareInput: normalizeCompareInput,
    periodCumulative: periodCumulative,
    lifetimeCumulative: lifetimeCumulative,
    compareRatePlans: compareRatePlans,
    buildRateChartSvg: buildRateChartSvg,
    // DOM
    init: init
  };
});
