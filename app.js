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

  // 필터를 평가하는 순서(먼저 걸린 이유 하나로 분류)
  var FAIL_REASONS = ['rate', 'network', 'data', 'qos', 'tethering', 'tetheringUnknown', 'voice', 'usim', 'condition', 'bundle'];
  // '더 싼데 빠진 요금제' 안내에서 보여 줄 순서 (테더링·속도·통신망처럼 사용자가 일부러 건 조건을 위로, 데이터는 기본 조건이라 맨 아래)
  var FAIL_DISPLAY_ORDER = ['tethering', 'tetheringUnknown', 'qos', 'network', 'rate', 'voice', 'usim', 'condition', 'bundle', 'data'];

  var PRESETS = {
    uplus: { currentFee: 38200, currentType: 'mvno', bundleDiscount: 0, minData: 100, minQos: 5000, note: '현재 요금제와 같은 비교 조건(데이터 100GB+ · 소진 후 5Mbps+)도 함께 맞췄어요.' },
    major: { currentFee: 69000, currentType: 'major', bundleDiscount: 0, minData: 0, minQos: 0, note: '통신 3사 69,000원 요금제에 선택약정 25%를 적용해 월 51,750원으로 계산합니다.' },
    value15: { currentFee: 19900, currentType: 'mvno', bundleDiscount: 0, minData: 15, minQos: 0, note: '데이터 15GB 이상 요금제와 비교하도록 맞췄어요.' }
  };

  var COMPARE_DEFAULTS = {
    a: { promoMonths: 7, promoFee: 100, afterFee: 39600, usimWon: 0, payback: 0, bundleLoss: 0 },
    b: { fee: 15900, usimWon: 0, payback: 0, bundleLoss: 0 }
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

  function normalizeFilter(raw) {
    var f = raw || {};
    var horizon = Number(f.horizon);
    if (HORIZONS.indexOf(horizon) === -1) horizon = 24;
    return {
      currentFee: Math.max(0, num(f.currentFee)),
      currentType: f.currentType === 'major' ? 'major' : 'mvno',
      bundleDiscount: Math.max(0, num(f.bundleDiscount)),
      horizon: horizon,
      minData: Math.max(0, num(f.minData)),
      minQos: Math.max(0, num(f.minQos)),
      network: ['SKT', 'KT', 'LGU'].indexOf(f.network) !== -1 ? f.network : 'all',
      minTethering: Math.max(0, num(f.minTethering)),
      rateType: f.rateType === 'stable' || f.rateType === 'period' ? f.rateType : 'all',
      voiceUnlimited: !!f.voiceUnlimited,
      usimFreeOnly: !!f.usimFreeOnly,
      noConditionOnly: !!f.noConditionOnly,
      bundleInternetOnly: !!f.bundleInternetOnly,
      sort: ['total', 'fee', 'save'].indexOf(f.sort) !== -1 ? f.sort : 'total'
    };
  }

  /** 조건에 처음 걸린 이유 하나를 돌려줍니다. 통과하면 null. */
  function firstFailReason(plan, f) {
    if (f.rateType === 'stable' && plan.type === 'period') return 'rate';
    if (f.rateType === 'period' && plan.type !== 'period') return 'rate';
    if (f.network !== 'all' && plan.mno !== f.network) return 'network';
    if (planMonthlyData(plan) + 1e-9 < f.minData) return 'data';
    if (num(plan.qosKbps) + 1e-9 < f.minQos) return 'qos';
    if (f.minTethering > 0) {
      if (plan.tetheringGb === null || plan.tetheringGb === undefined) return 'tetheringUnknown';
      if (num(plan.tetheringGb) + 1e-9 < f.minTethering) return 'tethering';
    }
    if (f.voiceUnlimited && !plan.voiceUnlimited) return 'voice';
    if (f.usimFreeOnly && !plan.usimFree) return 'usim';
    if (f.noConditionOnly && !plan.noCondition) return 'condition';
    if (f.bundleInternetOnly && !plan.bundleInternet) return 'bundle';
    return null;
  }

  function failReasonLabel(reason, f) {
    switch (reason) {
      case 'rate': return f.rateType === 'period' ? '기간할인 요금제 아님' : '요금 유형(평생·정가만)';
      case 'network': return '통신망 불일치';
      case 'data': return '데이터 ' + formatGb(f.minData) + ' 미만';
      case 'qos': return '소진 후 속도 ' + formatQos(f.minQos) + ' 미만';
      case 'tethering': return '테더링 ' + formatGb(f.minTethering) + ' 미달';
      case 'tetheringUnknown': return '테더링 한도 미표기';
      case 'voice': return '통화 무제한 아님';
      case 'usim': return '유심 무료 아님';
      case 'condition': return '부가조건 있음';
      case 'bundle': return '인터넷 결합 불가';
      default: return reason;
    }
  }

  /**
   * 탭 1의 전체 계산.
   * 반환:
   *  - filter, months, currentMonthly, currentTotal
   *  - ranked: [{rank, plan, cost, savings, monthlySavings}]
   *  - best: ranked[0] 또는 null
   *  - verdict: {kind: 'switch'|'stay'|'same'|'none', savings, text}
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
      return { plan: p, cost: cost, savings: currentTotal - cost.total, monthlySavings: (currentTotal - cost.total) / months };
    });

    var byId = function (a, b) { return String(a.plan.id).localeCompare(String(b.plan.id)); };
    var comparators = {
      total: function (a, b) { return (a.cost.total - b.cost.total) || (num(a.plan.fee) - num(b.plan.fee)) || byId(a, b); },
      fee: function (a, b) { return (num(a.plan.fee) - num(b.plan.fee)) || (a.cost.total - b.cost.total) || byId(a, b); },
      // 절약액 = 현재 총액 − 후보 총액 이므로 "절약액 큰 순"은 총액 낮은 순과 같은 순서입니다. (월평균 절약액을 카드에 함께 표시)
      save: function (a, b) { return (b.savings - a.savings) || (num(a.plan.fee) - num(b.plan.fee)) || byId(a, b); }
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
      totalPlans: list.length,
      eligibleCount: eligible.length,
      ranked: decorated,
      best: best,
      verdict: verdict,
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
      minTethering: 0,
      rateType: 'all',
      voiceUnlimited: false,
      usimFreeOnly: false,
      noConditionOnly: false,
      bundleInternetOnly: false,
      sort: 'total'
    },
    visible: DEFAULT_VISIBLE,
    activePreset: 'uplus'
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
    var main;
    if (gb <= 0 && daily <= 0) main = '데이터 없음';
    else if (daily > 0) main = '월 ' + formatGb(gb) + ' + 매일 ' + formatGb(daily) + ' (월 ' + formatGb(gb + daily * MONTHS_PER_DAY_DATA) + ' 환산)';
    else main = '월 ' + formatGb(gb);
    var qos = num(plan.qosKbps);
    return main + (qos > 0 ? ' · 소진 후 ' + formatQos(qos) + ' 계속' : ' · 소진 후 차단·과금');
  }

  function callSpecText(plan) {
    var voice;
    if (plan.voiceUnlimited) voice = '통화 무제한';
    else if (plan.voiceMin != null) voice = '통화 ' + formatWon(plan.voiceMin) + '분';
    else if (plan.extraCallKind === 'none') voice = '통화 미제공';
    else voice = '통화 기본 없음';
    if (!plan.voiceUnlimited && plan.extraCallKind === 'separate' && plan.extraCallMin != null) {
      voice += ' (초과 ' + formatWon(plan.extraCallMin) + '원/분)';
    }
    var sms;
    if (plan.smsUnlimited) sms = '문자 무제한';
    else if (plan.smsCount != null) sms = '문자 ' + formatWon(plan.smsCount) + '건';
    else sms = '문자 별도';
    return voice + ' · ' + sms;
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

  /** 자동 경고·안내 칩 */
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
    if (plan.usimFree) chips.push({ tone: 'good', text: '유심 무료' });
    else if (plan.usimWon === null || plan.usimWon === undefined) chips.push({ tone: 'warn-soft', text: '유심비 미표기', title: '유심비가 공개 데이터에 없어 일반유심 기준 ' + formatWon(ctx.assumedUsimWon) + '원으로 가정해 계산했습니다.' });
    else chips.push({ tone: 'info', text: '유심비 ' + formatWon(plan.usimWon) + '원' });
    if (plan.noCondition === false) chips.push({ tone: 'warn-soft', text: '부가조건 있음', title: "최소 사용 조건·의무 기간·가입 조건이 있거나 '조건 없음'이 확인되지 않은 요금제입니다." });
    if (plan.bundleInternet) chips.push({ tone: 'good', text: '인터넷 결합 가능' });
    if (plan.bundleMobile) chips.push({ tone: 'info', text: '모바일 결합 가능' });
    return chips;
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
    if (item.savings > 0) {
      saveLine = '<p class="card-save up">현재 요금제보다 <strong>' + formatWon(item.savings) + '원 절약</strong> <span class="muted">(월평균 ' + formatWon(item.savings / months) + '원)</span></p>';
    } else if (item.savings === 0) {
      saveLine = '<p class="card-save same">현재 요금제와 ' + months + '개월 총액이 같습니다</p>';
    } else {
      saveLine = '<p class="card-save down">현재 요금제보다 <strong>' + formatWon(-item.savings) + '원 비쌈</strong></p>';
    }

    var chipsHtml = planChips(p, ctx).map(function (ch) {
      return '<span class="chip chip-' + ch.tone + '"' + (ch.title ? ' title="' + esc(ch.title) + '"' : '') + '>' + esc(ch.text) + '</span>';
    }).join('');

    var rankCls = item.rank <= 3 ? ' rank-top' : '';
    var specs = ''
      + '<li><span class="k">데이터</span>' + esc(dataSpecText(p)) + '</li>'
      + '<li><span class="k">통화·문자</span>' + esc(callSpecText(p)) + '</li>'
      + '<li><span class="k">테더링</span>' + esc(tetherSpecText(p)) + '</li>'
      + '<li><span class="k">유심</span>' + esc(usimText(p, c, ctx.assumedUsimWon)) + '</li>'
      + (p.bundleInternet ? '<li><span class="k">결합</span>인터넷 결합 가능</li>' : '')
      + (p.bundleMobile ? '<li><span class="k">결합</span>모바일 결합 가능</li>' : '');

    var links = '';
    if (sourceUrl) {
      links += '<a class="btn btn-primary" href="' + esc(sourceUrl) + '" target="_blank" rel="noopener noreferrer">통신사 공식 페이지에서 확인</a>';
    }
    if (pageUrl) {
      links += '<a class="btn btn-ghost" href="' + esc(pageUrl) + '" target="_blank" rel="noopener noreferrer">근거·확인 시각</a>';
    }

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
      + '  <p class="card-breakdown">' + esc(breakdown) + '</p>'
      + saveLine
      + '  <ul class="card-specs">' + specs + '</ul>'
      + '  <div class="chips">' + chipsHtml + '</div>'
      + '  <div class="card-actions">' + links + '</div>'
      + '  <p class="card-checked">통신사 확인 ' + esc(formatKstDateTime(p.checkedAt) || '-') + (ctx.updatedLabel ? ' · 데이터 기준 ' + esc(ctx.updatedLabel) : '') + '</p>'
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
    bits.push(ctx.months + '개월 ' + formatWon(entry.total) + '원');
    return '<strong>' + esc(p.brand) + ' ' + esc(p.name) + '</strong> <span class="muted">(' + esc(bits.join(' · ')) + ')</span>';
  }

  function renderVerdict(comp) {
    var el = $('verdict');
    if (!el) return;
    var f = comp.filter;
    var curLabel = f.currentType === 'major'
      ? '통신3사 선택약정 25% 반영 월 ' + formatWon(comp.currentMonthly) + '원 (입력 ' + formatWon(f.currentFee) + '원 × 75%)'
      : '월 ' + formatWon(comp.currentMonthly) + '원';
    var bundleNote = f.bundleDiscount > 0 ? ' · 결합 할인 손실 월 ' + formatWon(f.bundleDiscount) + '원 포함' : '';
    var html = '';
    var kind = comp.verdict.kind;
    if (kind === 'none') {
      html = '<div class="verdict v-none"><div class="v-tag">조건에 맞는 후보 없음</div>'
        + '<p class="v-title">조건을 조금 완화해 보세요</p>'
        + '<p class="v-sub">현재 조건(데이터 ' + esc(formatGb(f.minData)) + (f.minQos ? ' · QoS ' + esc(formatQos(f.minQos)) : '') + (f.minTethering ? ' · 테더링 ' + esc(formatGb(f.minTethering)) + '+' : '') + ')에 맞는 요금제가 없습니다.</p></div>';
    } else {
      var cls = kind === 'switch' ? 'v-switch' : 'v-stay';
      var tag = kind === 'switch' ? '갈아타기 유리' : (kind === 'same' ? '차이 없음' : '유지 유리');
      var title;
      if (kind === 'switch') title = comp.months + '개월 총 ' + formatWon(comp.verdict.savings) + '원 절약';
      else if (kind === 'same') title = '지금 요금제와 ' + comp.months + '개월 총액이 같습니다';
      else title = '지금 요금제가 ' + comp.months + '개월 총 ' + formatWon(-comp.verdict.savings) + '원 저렴';
      var best = comp.best;
      var bestBreak = '요금제 ' + formatWon(best.cost.planCost) + '원 + 유심 ' + (best.cost.usimFree ? '0원' : formatWon(best.cost.usimWon) + '원' + (best.cost.usimAssumed ? '(가정)' : '')) + (best.cost.bundleCost > 0 ? ' + 결합 손실 ' + formatWon(best.cost.bundleCost) + '원' : '');
      html = ''
        + '<div class="verdict ' + cls + '">'
        + '  <div class="v-main"><span class="v-tag">' + esc(tag) + '</span><p class="v-title">' + esc(title) + '</p></div>'
        + '  <div class="v-compare">'
        + '    <div><span class="v-k">현재</span> ' + esc(curLabel) + ' → ' + comp.months + '개월 <strong>' + formatWon(comp.currentTotal) + '원</strong></div>'
        + '    <div><span class="v-k">1위 후보</span> <strong>' + esc(best.plan.brand) + ' ' + esc(best.plan.name) + '</strong> · 월 ' + formatWon(best.plan.fee) + '원 → ' + comp.months + '개월 <strong>' + formatWon(best.cost.total) + '원</strong> <span class="muted">(' + esc(bestBreak) + ')</span></div>'
        + '    <div class="v-meta">조건에 맞는 후보 <strong>' + formatWon(comp.eligibleCount) + '개</strong> / 전체 ' + formatWon(comp.totalPlans) + '개' + esc(bundleNote) + '</div>'
        + '  </div>'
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
    el.innerHTML = '<div class="ex-box">'
      + '<p class="ex-title">더 싼데 조건 때문에 빠진 요금제 <strong>' + formatWon(ex.total) + '개</strong></p>'
      + '<ul class="ex-list">' + items + '</ul>'
      + '<p class="ex-note">위 요금제들을 포함하면 순위가 바뀝니다. 테더링·속도 조건을 바꿔 다시 확인해 보세요.</p>'
      + '</div>';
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
      updatedLabel: state.meta && state.meta.updatedAtKst ? formatKstPretty(state.meta.updatedAt) : ''
    };
    renderVerdict(comp);
    renderExclusions(comp);
    if (countEl) countEl.textContent = '조건에 맞는 요금제 ' + formatWon(comp.eligibleCount) + '개 / 전체 ' + formatWon(comp.totalPlans) + '개';

    if (!comp.eligibleCount) {
      listEl.innerHTML = '<li class="empty">조건에 맞는 요금제가 없습니다. 데이터·QoS·테더링 조건을 낮추거나 필터를 초기화해 보세요.</li>';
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

  /* ---------- 폼 읽기/쓰기 ---------- */
  function readFilterFromDom() {
    var checkedRadio = function (name, fallback) {
      var el = document.querySelector('input[name="' + name + '"]:checked');
      return el ? el.value : fallback;
    };
    state.filter = normalizeFilter({
      currentFee: $('currentFee') ? $('currentFee').value : state.filter.currentFee,
      currentType: checkedRadio('currentType', state.filter.currentType),
      bundleDiscount: $('bundleDiscount') ? $('bundleDiscount').value : 0,
      horizon: checkedRadio('horizon', state.filter.horizon),
      minData: $('minData') ? $('minData').value : 0,
      minQos: $('minQos') ? $('minQos').value : 0,
      network: $('network') ? $('network').value : 'all',
      minTethering: $('minTethering') ? $('minTethering').value : 0,
      rateType: $('rateType') ? $('rateType').value : 'all',
      voiceUnlimited: $('tgVoice') ? $('tgVoice').checked : false,
      usimFreeOnly: $('tgUsim') ? $('tgUsim').checked : false,
      noConditionOnly: $('tgCondition') ? $('tgCondition').checked : false,
      bundleInternetOnly: $('tgBundle') ? $('tgBundle').checked : false,
      sort: $('sort') ? $('sort').value : 'total'
    });
  }

  function writeFilterToDom() {
    var f = state.filter;
    if ($('currentFee')) $('currentFee').value = f.currentFee;
    if ($('bundleDiscount')) $('bundleDiscount').value = f.bundleDiscount;
    if ($('minData')) $('minData').value = String(f.minData);
    if ($('minQos')) $('minQos').value = String(f.minQos);
    if ($('network')) $('network').value = f.network;
    if ($('minTethering')) $('minTethering').value = String(f.minTethering);
    if ($('rateType')) $('rateType').value = f.rateType;
    if ($('sort')) $('sort').value = f.sort;
    if ($('tgVoice')) $('tgVoice').checked = f.voiceUnlimited;
    if ($('tgUsim')) $('tgUsim').checked = f.usimFreeOnly;
    if ($('tgCondition')) $('tgCondition').checked = f.noConditionOnly;
    if ($('tgBundle')) $('tgBundle').checked = f.bundleInternetOnly;
    qsa('input[name="currentType"]').forEach(function (el) { el.checked = el.value === f.currentType; });
    qsa('input[name="horizon"]').forEach(function (el) { el.checked = Number(el.value) === f.horizon; });
    qsa('.seg-option').forEach(function (el) {
      var input = el.querySelector('input');
      if (input) el.classList.toggle('is-active', input.checked);
    });
  }

  function renderCurrentHint() {
    var el = $('current-hint');
    if (!el) return;
    var f = state.filter;
    var monthly = currentEffectiveMonthly(f.currentFee, f.currentType);
    var base = '현재 부담: 월 ' + formatWon(monthly) + '원 · ' + f.horizon + '개월 ' + formatWon(monthly * f.horizon) + '원';
    if (f.currentType === 'major') base += ' (선택약정 25% 적용' + (f.bundleDiscount > 0 ? ', 결합 할인 손실 월 ' + formatWon(f.bundleDiscount) + '원은 후보 쪽에 합산' : '') + ')';
    else if (f.bundleDiscount > 0) base += ' (결합 할인 손실 월 ' + formatWon(f.bundleDiscount) + '원은 후보 쪽에 합산)';
    el.textContent = base;
    var feeLabel = $('fee-label');
    if (feeLabel) feeLabel.textContent = f.currentType === 'major' ? '현재 월 요금 (선택약정 할인 전, 부가세 포함)' : '현재 월 요금 (부가세 포함)';
  }

  function setPresetNote(text) {
    var el = $('preset-note');
    if (el) { el.textContent = text || ''; el.hidden = !text; }
    qsa('.preset').forEach(function (b) { b.classList.toggle('is-active', b.getAttribute('data-preset') === state.activePreset); });
  }

  function applyPreset(name, silent) {
    var pr = PRESETS[name];
    if (!pr) return;
    state.activePreset = name;
    state.filter.currentFee = pr.currentFee;
    state.filter.currentType = pr.currentType;
    state.filter.bundleDiscount = pr.bundleDiscount;
    state.filter.minData = pr.minData;
    state.filter.minQos = pr.minQos;
    state.visible = DEFAULT_VISIBLE;
    writeFilterToDom();
    renderCurrentHint();
    setPresetNote(pr.note);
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
        sub.textContent = '1~' + prev + '개월은 기간할인이 ' + formatWon(gap) + '원 이득, ' + result.breakEven + '개월째부터 누적 합계가 역전됩니다.';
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
    setPresetNote(PRESETS[state.activePreset].note);
    writeCompareToDom(COMPARE_DEFAULTS);
    renderCompare();
    renderAdSlots();
    renderCpaBanner();

    // 탭
    qsa('[role="tab"]').forEach(function (tab) {
      tab.addEventListener('click', function () { selectTab(tab.getAttribute('data-tab')); });
    });
    var initialTab = (root.location && root.location.hash === '#compare') ? 'compare' : 'calc';
    selectTab(initialTab);

    // 프리셋
    qsa('.preset').forEach(function (btn) {
      btn.addEventListener('click', function () { applyPreset(btn.getAttribute('data-preset')); });
    });

    // 탭 1 폼 변경 → 다시 계산
    var form = $('calc-form');
    if (form) {
      var onChange = function (ev) {
        if (ev && ev.target && ev.target.id === 'currentFee') state.activePreset = null;
        var t = ev && ev.target;
        if (t && (t.name === 'currentType' || t.id === 'currentFee')) state.activePreset = null;
        if (t && t.getAttribute && t.getAttribute('data-reset-visible') !== 'false') state.visible = DEFAULT_VISIBLE;
        readFilterFromDom();
        writeFilterToDom();
        renderCurrentHint();
        setPresetNote(state.activePreset && PRESETS[state.activePreset] ? PRESETS[state.activePreset].note : '');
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
        minData: 0, minQos: 0, network: 'all', minTethering: 0, rateType: 'all', sort: 'total'
      });
      state.visible = DEFAULT_VISIBLE;
      writeFilterToDom(); renderCurrentHint(); setPresetNote(''); renderResults();
    });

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
    if (cmpReset) cmpReset.addEventListener('click', function () { writeCompareToDom(COMPARE_DEFAULTS); renderCompare(); });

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
    FAIL_REASONS: FAIL_REASONS,
    // 유틸
    num: num, formatWon: formatWon, formatGb: formatGb, formatQos: formatQos, esc: esc,
    formatKstDateTime: formatKstDateTime, formatKstDate: formatKstDate, formatKstPretty: formatKstPretty,
    // 코어(탭 1)
    planMonthlyData: planMonthlyData,
    planUsim: planUsim,
    planCostForMonths: planCostForMonths,
    evaluatePlan: evaluatePlan,
    currentEffectiveMonthly: currentEffectiveMonthly,
    normalizeFilter: normalizeFilter,
    firstFailReason: firstFailReason,
    failReasonLabel: failReasonLabel,
    runComparison: runComparison,
    planChips: planChips,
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
