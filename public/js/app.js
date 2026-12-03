/**
 * SIMPEG Korwil Cibitung 2.0 - Client Utilities
 */

// Global Auto-Renderer for Lucide Icons (Optimized: Zero Infinite Loop & Incremental Root Render)
(function initLucideAutoObserver() {
  let debounceFrame = null;
  let isRenderingLucide = false;

  function patchLucideIfNeeded() {
    if (!window.lucide || typeof window.lucide.createIcons !== 'function' || window.lucide.__simpegPatched) {
      return;
    }
    const origCreateIcons = window.lucide.createIcons.bind(window.lucide);

    window.lucide.createIcons = function smartCreateIcons(opts) {
      // Pass through explicit options (e.g., custom root/attrs)
      if (opts && Object.keys(opts).length > 0) {
        isRenderingLucide = true;
        try {
          return origCreateIcons(opts);
        } finally {
          isRenderingLucide = false;
        }
      }

      // Only render unrendered placeholders (<i data-lucide>) or SVGs whose icon name dynamically changed
      const pendingEls = [];
      const candidates = document.querySelectorAll('[data-lucide]');
      for (let i = 0; i < candidates.length; i++) {
        const el = candidates[i];
        const tag = el.tagName ? el.tagName.toLowerCase() : '';
        if (tag !== 'svg') {
          pendingEls.push(el);
        } else {
          const iconName = el.getAttribute('data-lucide');
          if (iconName && !el.classList.contains('lucide-' + iconName)) {
            pendingEls.push(el);
          }
        }
      }

      if (pendingEls.length === 0) return;

      isRenderingLucide = true;
      try {
        if (pendingEls.length > 25) {
          origCreateIcons();
        } else {
          const roots = new Set();
          for (let i = 0; i < pendingEls.length; i++) {
            if (pendingEls[i].parentElement) {
              roots.add(pendingEls[i].parentElement);
            }
          }
          roots.forEach((rootEl) => {
            origCreateIcons({ root: rootEl });
          });
        }
      } finally {
        isRenderingLucide = false;
      }
    };

    window.lucide.__simpegPatched = true;
  }

  function triggerLucideIcons() {
    patchLucideIfNeeded();
    if (!window.lucide || typeof window.lucide.createIcons !== 'function') return;
    if (debounceFrame) cancelAnimationFrame(debounceFrame);
    debounceFrame = requestAnimationFrame(() => {
      debounceFrame = null;
      window.lucide.createIcons();
    });
  }

  // Initial rendering
  patchLucideIfNeeded();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', triggerLucideIcons);
  } else {
    triggerLucideIcons();
  }

  // Observe DOM additions and attribute changes ONLY for unrendered [data-lucide] elements
  if (typeof MutationObserver !== 'undefined') {
    const observer = new MutationObserver((mutations) => {
      if (isRenderingLucide) return;
      let needsRefresh = false;
      for (let i = 0; i < mutations.length; i++) {
        const m = mutations[i];
        if (m.type === 'childList' && m.addedNodes.length > 0) {
          for (let j = 0; j < m.addedNodes.length; j++) {
            const node = m.addedNodes[j];
            if (node.nodeType === 1) { // ELEMENT_NODE
              const tag = node.tagName ? node.tagName.toLowerCase() : '';
              if (tag !== 'svg' && node.hasAttribute && node.hasAttribute('data-lucide')) {
                needsRefresh = true;
                break;
              }
              if (tag !== 'svg' && node.querySelector && node.querySelector(':not(svg)[data-lucide]')) {
                needsRefresh = true;
                break;
              }
            }
          }
        } else if (m.type === 'attributes' && m.attributeName === 'data-lucide') {
          const target = m.target;
          const tag = target && target.tagName ? target.tagName.toLowerCase() : '';
          const iconName = target && target.getAttribute ? target.getAttribute('data-lucide') : '';
          if (tag !== 'svg' || (iconName && !target.classList.contains('lucide-' + iconName))) {
            needsRefresh = true;
          }
        }
        if (needsRefresh) break;
      }
      if (needsRefresh) {
        triggerLucideIcons();
      }
    });

    const startObserving = () => {
      const target = document.body || document.documentElement;
      if (target) {
        observer.observe(target, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['data-lucide']
        });
      } else {
        document.addEventListener('DOMContentLoaded', startObserving);
      }
    };
    startObserving();
  }
})();

document.addEventListener('DOMContentLoaded', () => {
  console.log('SIMPEG Korwil Cibitung 2.0 Frontend Loaded.');

  // Real-time visitor heartbeat (ultra-lightweight, 0% DB load)
  (function initPresence() {
    try {
      let vid = sessionStorage.getItem('_simpeg_vid');
      if (!vid) {
        vid = 'v_' + Math.random().toString(36).substring(2, 9) + Date.now().toString(36);
        sessionStorage.setItem('_simpeg_vid', vid);
      }

      function sendPing() {
        const payload = JSON.stringify({ clientId: vid, path: window.location.pathname });
        if (navigator.sendBeacon) {
          navigator.sendBeacon('/api/presence/ping', new Blob([payload], { type: 'application/json' }));
        } else {
          fetch('/api/presence/ping', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: payload,
            keepalive: true
          }).catch(() => {});
        }
      }

      function sendLeave() {
        const payload = JSON.stringify({ clientId: vid });
        if (navigator.sendBeacon) {
          navigator.sendBeacon('/api/presence/leave', new Blob([payload], { type: 'application/json' }));
        }
      }

      // Initial ping on page load
      sendPing();

      // Recurring ping every 45 seconds while tab is visible
      setInterval(() => {
        if (!document.hidden) sendPing();
      }, 45000);

      // Best-effort cleanup when user closes or leaves tab
      window.addEventListener('pagehide', sendLeave, { capture: true });
    } catch (e) {
      // Ignore errors on restricted storage
    }
  })();
});
