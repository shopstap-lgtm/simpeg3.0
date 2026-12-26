/**
 * Interactive Upload & Processing Queue Loading Overlay
 * Shows a friendly, live-updating progress modal during multipart uploads / heavy actions.
 */
(function () {
  'use strict';

  var overlayEl = null;
  var pollTimer = null;

  function ensureOverlay() {
    if (overlayEl) return overlayEl;
    overlayEl = document.createElement('div');
    overlayEl.id = 'simpeg-queue-loading-overlay';
    overlayEl.style.cssText =
      'display:none;position:fixed;inset:0;z-index:2147483646;background:rgba(15,23,42,.68);' +
      'backdrop-filter:blur(4px);align-items:center;justify-content:center;padding:16px;';

    overlayEl.innerHTML =
      '<div style="background:#fff;border-radius:24px;max-width:360px;width:100%;padding:24px;text-align:center;' +
      'box-shadow:0 24px 60px rgba(15,23,42,.3);border:1px solid #e2e8f0;font-family:inherit;">' +
        '<div style="width:52px;height:52px;margin:0 auto 14px;border-radius:16px;background:#eef2ff;color:#4f46e5;' +
        'display:flex;align-items:center;justify-content:center;">' +
          '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="animation:simpegSpin 1s linear infinite;">' +
            '<path d="M21 12a9 9 0 1 1-6.219-8.56"/>' +
          '</svg>' +
        '</div>' +
        '<div data-q="title" style="font-size:15px;font-weight:800;color:#0f172a;margin-bottom:6px;">Pekerjaan Sedang Diproses</div>' +
        '<div data-q="subtitle" style="font-size:12px;color:#64748b;line-height:1.5;margin-bottom:14px;">Mohon tunggu sebentar, berkas Anda sedang diunggah dan diproses secara bergantian.</div>' +
        '<div style="width:100%;height:6px;background:#f1f5f9;border-radius:999px;overflow:hidden;margin-bottom:10px;">' +
          '<div style="width:45%;height:100%;background:linear-gradient(90deg,#4f46e5,#10b981);border-radius:999px;animation:simpegPulseBar 1.4s ease-in-out infinite;"></div>' +
        '</div>' +
        '<div data-q="badge" style="display:inline-block;padding:4px 10px;border-radius:999px;background:#eef2ff;color:#4338ca;font-size:11px;font-weight:700;">Memproses permintaan...</div>' +
      '</div>';

    var style = document.createElement('style');
    style.textContent =
      '@keyframes simpegSpin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}' +
      '@keyframes simpegPulseBar{0%{transform:translateX(-100%)}50%{transform:translateX(120%)}100%{transform:translateX(240%)}}';
    document.head.appendChild(style);
    document.body.appendChild(overlayEl);
    return overlayEl;
  }

  function pollQueueStatus() {
    if (!overlayEl || overlayEl.style.display === 'none') return;
    fetch('/api/queue-status', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!overlayEl || overlayEl.style.display === 'none') return;
        var badge = overlayEl.querySelector('[data-q="badge"]');
        var sub = overlayEl.querySelector('[data-q="subtitle"]');
        if (d && d.queued > 0) {
          badge.textContent = 'Antrean aktif: ' + d.queued + ' menunggu giliran';
          sub.textContent = 'Server sedang memproses beberapa kiriman sekaligus. Permintaan Anda tetap diproses otomatis secara bergantian.';
        } else {
          badge.textContent = 'Sedang memproses berkas Anda...';
        }
      })
      .catch(function () {});
  }

  window.showQueueLoading = function (titleText) {
    var el = ensureOverlay();
    el.querySelector('[data-q="title"]').textContent = titleText || 'Pekerjaan Sedang Diproses';
    el.querySelector('[data-q="badge"]').textContent = 'Mengunggah berkas...';
    el.style.display = 'flex';
    clearInterval(pollTimer);
    pollQueueStatus();
    pollTimer = setInterval(pollQueueStatus, 1800);
  };

  window.hideQueueLoading = function () {
    clearInterval(pollTimer);
    if (overlayEl) overlayEl.style.display = 'none';
  };

  document.addEventListener('submit', function (e) {
    var form = e.target;
    if (!form || form.tagName !== 'FORM') return;
    var enc = (form.getAttribute('enctype') || '').toLowerCase();
    var method = (form.getAttribute('method') || 'get').toLowerCase();
    if (method === 'post' && enc === 'multipart/form-data' && !form.dataset.noQueueUi) {
      window.showQueueLoading('Berkas Sedang Diproses');
    }
  });
})();
