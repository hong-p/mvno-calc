/*!
 * 알뜰폰 환승 판독기 — ads.js
 * config.js 의 adSlots 설정을 읽어 페이지의 [data-ad-position] 슬롯을 렌더링합니다.
 */
(function (root, factory) {
  'use strict';
  var api = factory(root);
  root.MVNO_ADS = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { api.renderAdSlots(); });
    else api.renderAdSlots();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function renderAdSlots(doc, cfg) {
    var d = doc || (typeof document !== 'undefined' ? document : null);
    if (!d || typeof d.querySelectorAll !== 'function') return 0;
    var c = cfg || root.MVNO_CONFIG || {};
    var client = String(c.adsenseClient || '').trim();
    var rendered = 0;

    Array.prototype.slice.call(d.querySelectorAll('[data-ad-position]')).forEach(function (el) {
      var pos = el.getAttribute('data-ad-position');
      var slot = c.adsenseEnabled && c.adSlots ? String(c.adSlots[pos] || '').trim() : '';
      if (!/^\d{6,}$/.test(slot) || !/^ca-pub-\d+$/.test(client)) {
        el.hidden = true;
        el.innerHTML = '';
        if (typeof el.removeAttribute === 'function') el.removeAttribute('data-ad-rendered');
        return;
      }
      var renderedKey = client + ':' + slot;
      if (typeof el.getAttribute === 'function' && el.getAttribute('data-ad-rendered') === renderedKey) return;
      el.hidden = false;
      if (typeof el.setAttribute === 'function') el.setAttribute('data-ad-rendered', renderedKey);
      el.innerHTML = '<div class="ad-label">광고</div>'
        + '<ins class="adsbygoogle" style="display:block" data-ad-client="' + esc(client) + '" data-ad-slot="' + esc(slot) + '" data-ad-format="auto" data-full-width-responsive="true"></ins>';
      rendered += 1;
      try { (root.adsbygoogle = root.adsbygoogle || []).push({}); } catch (e) { /* 광고 스크립트가 막혀도 본문·계산은 계속 */ }
    });

    return rendered;
  }

  return { renderAdSlots: renderAdSlots };
});
