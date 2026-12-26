/**
 * SIMPEG Global Custom Dropdown Popover Enhancer
 * Automatically upgrades native <select> elements across all pages into modern
 * floating popover dropdowns (with search when >= 6 options) so mobile/Android
 * never opens full-screen native OS select dialogs.
 *
 * Opt-out on any specific select with: data-native-select="true"
 */
(function () {
  'use strict';

  function enhanceSelect(selectEl) {
    if (!selectEl || selectEl.dataset.customSelectInit === '1') return;
    if (selectEl.dataset.nativeSelect === 'true' || selectEl.multiple) return;
    if (selectEl.closest('[data-custom-select-wrapper="1"]')) return;

    selectEl.dataset.customSelectInit = '1';

    // Hide native select visually while keeping it functional for forms, required, & onchange
    selectEl.style.position = 'absolute';
    selectEl.style.opacity = '0';
    selectEl.style.pointerEvents = 'none';
    selectEl.style.width = '1px';
    selectEl.style.height = '1px';
    selectEl.tabIndex = -1;

    var wrapper = document.createElement('div');
    wrapper.dataset.customSelectWrapper = '1';
    wrapper.style.cssText = 'position:relative;display:inline-block;width:100%;min-width:0;';
    if (selectEl.classList.contains('w-auto')) {
      wrapper.style.width = 'auto';
    }

    selectEl.parentNode.insertBefore(wrapper, selectEl);
    wrapper.appendChild(selectEl);

    var trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.style.cssText =
      'width:100%;display:flex;align-items:center;justify-content:space-between;gap:6px;' +
      'padding:8px 12px;border-radius:12px;background:#fff;border:1px solid #e2e8f0;' +
      'font-size:12px;font-weight:600;color:#1e293b;text-align:left;cursor:pointer;' +
      'box-shadow:0 1px 2px rgba(15,23,42,.04);transition:border-color .15s,box-shadow .15s;';

    var labelSpan = document.createElement('span');
    labelSpan.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;';

    var chevron = document.createElement('span');
    chevron.innerHTML =
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="color:#94a3b8;transition:transform .15s;flex-shrink:0;"><path d="m6 9 6 6 6-6"/></svg>';

    trigger.appendChild(labelSpan);
    trigger.appendChild(chevron);
    wrapper.appendChild(trigger);

    var popover = document.createElement('div');
    popover.style.cssText =
      'display:none;position:absolute;left:0;right:0;margin-top:6px;z-index:99999;' +
      'background:#fff;border:1px solid #e2e8f0;border-radius:16px;' +
      'box-shadow:0 16px 40px rgba(15,23,42,.14);padding:8px;min-width:170px;';

    var searchBox = document.createElement('input');
    searchBox.type = 'text';
    searchBox.placeholder = 'Cari...';
    searchBox.style.cssText =
      'display:none;width:100%;padding:6px 10px;margin-bottom:6px;border-radius:10px;' +
      'border:1px solid #e2e8f0;background:#f8fafc;font-size:12px;color:#1e293b;outline:none;';

    var listBox = document.createElement('div');
    listBox.style.cssText = 'max-height:220px;overflow-y:auto;display:flex;flex-direction:column;gap:2px;';

    popover.appendChild(searchBox);
    popover.appendChild(listBox);
    wrapper.appendChild(popover);

    var isOpen = false;

    function syncLabel() {
      var opt = selectEl.options[selectEl.selectedIndex];
      labelSpan.textContent = opt ? opt.textContent.trim() : '-- Pilih --';
      labelSpan.style.color = opt && opt.value === '' ? '#94a3b8' : '#1e293b';
    }

    function buildOptions(filterText) {
      listBox.innerHTML = '';
      var q = (filterText || '').trim().toLowerCase();
      var opts = Array.from(selectEl.options);
      searchBox.style.display = opts.length >= 6 ? 'block' : 'none';

      var shown = 0;
      opts.forEach(function (opt) {
        if (opt.disabled && opt.value === '') return;
        var txt = (opt.textContent || '').trim();
        if (q && txt.toLowerCase().indexOf(q) === -1) return;
        shown++;

        var selected = opt.value === selectEl.value;
        var itemBtn = document.createElement('button');
        itemBtn.type = 'button';
        itemBtn.style.cssText =
          'width:100%;display:flex;align-items:center;justify-content:space-between;gap:8px;' +
          'padding:7px 10px;border-radius:10px;border:0;font-size:12px;text-align:left;cursor:pointer;' +
          (selected
            ? 'background:#eef2ff;color:#4338ca;font-weight:700;'
            : 'background:transparent;color:#334155;font-weight:500;');

        var txtSpan = document.createElement('span');
        txtSpan.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
        txtSpan.textContent = txt;
        itemBtn.appendChild(txtSpan);

        if (selected) {
          var chk = document.createElement('span');
          chk.innerHTML =
            '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
          itemBtn.appendChild(chk);
        }

        itemBtn.onmouseenter = function () {
          if (!selected) itemBtn.style.background = '#f8fafc';
        };
        itemBtn.onmouseleave = function () {
          if (!selected) itemBtn.style.background = 'transparent';
        };

        itemBtn.onclick = function (e) {
          e.stopPropagation();
          selectEl.value = opt.value;
          syncLabel();
          closePopover();
          selectEl.dispatchEvent(new Event('input', { bubbles: true }));
          selectEl.dispatchEvent(new Event('change', { bubbles: true }));
        };

        listBox.appendChild(itemBtn);
      });

      if (shown === 0) {
        var emptyMsg = document.createElement('div');
        emptyMsg.textContent = 'Tidak ada hasil';
        emptyMsg.style.cssText = 'padding:10px;text-align:center;font-size:11px;color:#94a3b8;';
        listBox.appendChild(emptyMsg);
      }
    }

    function openPopover() {
      // Close any other open custom-select popovers
      document.querySelectorAll('[data-custom-select-open="1"]').forEach(function (el) {
        if (el !== wrapper && typeof el._closeSelectPopover === 'function') {
          el._closeSelectPopover();
        }
      });
      isOpen = true;
      wrapper.dataset.customSelectOpen = '1';
      searchBox.value = '';
      buildOptions('');
      popover.style.display = 'block';
      trigger.style.borderColor = '#6366f1';
      chevron.firstChild.style.transform = 'rotate(180deg)';
      if (searchBox.style.display === 'block') {
        setTimeout(function () { searchBox.focus(); }, 20);
      }
    }

    function closePopover() {
      isOpen = false;
      delete wrapper.dataset.customSelectOpen;
      popover.style.display = 'none';
      trigger.style.borderColor = '#e2e8f0';
      chevron.firstChild.style.transform = 'rotate(0deg)';
    }

    wrapper._closeSelectPopover = closePopover;

    trigger.onclick = function (e) {
      e.stopPropagation();
      if (isOpen) closePopover();
      else openPopover();
    };

    searchBox.onclick = function (e) { e.stopPropagation(); };
    searchBox.oninput = function () { buildOptions(searchBox.value); };

    document.addEventListener('click', function (e) {
      if (isOpen && !wrapper.contains(e.target)) closePopover();
    });
    document.addEventListener('keydown', function (e) {
      if (isOpen && e.key === 'Escape') closePopover();
    });

    selectEl.addEventListener('change', syncLabel);
    syncLabel();
  }

  function scanAllSelects(root) {
    var scope = root || document;
    var selects = scope.querySelectorAll ? scope.querySelectorAll('select') : [];
    selects.forEach(enhanceSelect);
  }

  function init() {
    scanAllSelects(document);
    var obs = new MutationObserver(function (mutations) {
      mutations.forEach(function (m) {
        m.addedNodes.forEach(function (node) {
          if (node.nodeType !== 1) return;
          if (node.tagName === 'SELECT') enhanceSelect(node);
          else scanAllSelects(node);
        });
      });
    });
    obs.observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
