/**
 * SIMPEG Reusable CamScanner-style Document Scanner (Camera -> Crop/Rotate/Filter -> Compressed PDF)
 * & Live Chat Media Message Parser
 */
(function () {
  'use strict';

  function loadPdfLib() {
    if (window.PDFLib) return Promise.resolve(window.PDFLib);
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = '/js/pdf-lib.min.js';
      s.onload = function () {
        if (window.PDFLib) resolve(window.PDFLib);
        else reject(new Error('PDFLib gagal dimuat'));
      };
      s.onerror = function () { reject(new Error('Gagal memuat /js/pdf-lib.min.js')); };
      document.head.appendChild(s);
    });
  }

  function autoDetectPaperCrop(img) {
    try {
      var w = 180;
      var h = Math.max(40, Math.round((img.naturalHeight / img.naturalWidth) * w));
      var c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      var ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      var data = ctx.getImageData(0, 0, w, h).data;

      function rgbAt(x, y) {
        var idx = (y * w + x) * 4;
        return [data[idx], data[idx + 1], data[idx + 2]];
      }
      function lumFromRgb(rgb) {
        return 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
      }

      // Sample center 30% (assumed paper)
      var pR = 0, pG = 0, pB = 0, pCnt = 0;
      for (var y = Math.floor(h * 0.35); y < Math.floor(h * 0.65); y++) {
        for (var x = Math.floor(w * 0.35); x < Math.floor(w * 0.65); x++) {
          var prgb = rgbAt(x, y);
          pR += prgb[0]; pG += prgb[1]; pB += prgb[2]; pCnt++;
        }
      }
      pR /= Math.max(1, pCnt); pG /= Math.max(1, pCnt); pB /= Math.max(1, pCnt);
      var paperLum = lumFromRgb([pR, pG, pB]);

      // Sample outer 3px border (assumed background)
      var bR = 0, bG = 0, bB = 0, bCnt = 0;
      for (var bx = 0; bx < w; bx++) {
        var t1 = rgbAt(bx, 1), t2 = rgbAt(bx, h - 2);
        bR += t1[0] + t2[0]; bG += t1[1] + t2[1]; bB += t1[2] + t2[2]; bCnt += 2;
      }
      for (var by = 0; by < h; by++) {
        var l1 = rgbAt(1, by), l2 = rgbAt(w - 2, by);
        bR += l1[0] + l2[0]; bG += l1[1] + l2[1]; bB += l1[2] + l2[2]; bCnt += 2;
      }
      bR /= Math.max(1, bCnt); bG /= Math.max(1, bCnt); bB /= Math.max(1, bCnt);
      var borderLum = lumFromRgb([bR, bG, bB]);

      var bgToPaperDist = Math.abs(pR - bR) + Math.abs(pG - bG) + Math.abs(pB - bB);
      var lumDiff = paperLum - borderLum;

      // Skip only if border and center are virtually identical (paper already fills whole frame)
      if (bgToPaperDist < 24 && lumDiff < 12) {
        return { top: 0, right: 0, bottom: 0, left: 0 };
      }

      function isPaperPixel(x, y) {
        var rgb = rgbAt(x, y);
        var distBg = Math.abs(rgb[0] - bR) + Math.abs(rgb[1] - bG) + Math.abs(rgb[2] - bB);
        var distPaper = Math.abs(rgb[0] - pR) + Math.abs(rgb[1] - pG) + Math.abs(rgb[2] - pB);
        var lum = lumFromRgb(rgb);
        if (lumDiff >= 12 && lum >= borderLum + lumDiff * 0.4) return true;
        return distPaper < distBg * 0.9;
      }

      var maxPct = 35;
      function rowIsPaper(y) {
        var hit = 0;
        for (var x = Math.floor(w * 0.12); x < Math.floor(w * 0.88); x++) {
          if (isPaperPixel(x, y)) hit++;
        }
        return hit / (w * 0.76) >= 0.42;
      }
      function colIsPaper(x) {
        var hit = 0;
        for (var y = Math.floor(h * 0.12); y < Math.floor(h * 0.88); y++) {
          if (isPaperPixel(x, y)) hit++;
        }
        return hit / (h * 0.76) >= 0.42;
      }

      var topPx = 0;
      while (topPx < Math.floor(h * 0.35) && !rowIsPaper(topPx)) topPx++;
      var bottomPx = 0;
      while (bottomPx < Math.floor(h * 0.35) && !rowIsPaper(h - 1 - bottomPx)) bottomPx++;
      var leftPx = 0;
      while (leftPx < Math.floor(w * 0.35) && !colIsPaper(leftPx)) leftPx++;
      var rightPx = 0;
      while (rightPx < Math.floor(w * 0.35) && !colIsPaper(w - 1 - rightPx)) rightPx++;

      // Keep 1% safety margin so edge text is never clipped
      var clamp = function (v) { return Math.max(0, Math.min(maxPct, Math.round(v) - 1)); };
      return {
        top: clamp((topPx / h) * 100),
        bottom: clamp((bottomPx / h) * 100),
        left: clamp((leftPx / w) * 100),
        right: clamp((rightPx / w) * 100)
      };
    } catch (e) {
      return { top: 0, right: 0, bottom: 0, left: 0 };
    }
  }

  function autoDetectSkewAngle(img, crop) {
    try {
      var w = 140;
      var cCrop = crop || { top: 0, right: 0, bottom: 0, left: 0 };
      var sx = (cCrop.left / 100) * img.naturalWidth;
      var sy = (cCrop.top / 100) * img.naturalHeight;
      var sw = Math.max(20, img.naturalWidth * (1 - (cCrop.left + cCrop.right) / 100));
      var sh = Math.max(20, img.naturalHeight * (1 - (cCrop.top + cCrop.bottom) / 100));
      var h = Math.max(40, Math.round((sh / sw) * w));

      var c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      var ctx = c.getContext('2d');
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
      var data = ctx.getImageData(0, 0, w, h).data;

      // Convert to binary dark-text mask (1 for dark/edge pixel, 0 for paper)
      var gray = new Float32Array(w * h);
      var sum = 0;
      for (var i = 0; i < w * h; i++) {
        var g = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
        gray[i] = g;
        sum += g;
      }
      var mean = sum / (w * h);
      var thresh = mean - 18;

      var bestAngle = 0;
      var bestScore = -1;
      var cx = w / 2, cy = h / 2;

      for (var deg = -12; deg <= 12; deg += 0.5) {
        var rad = (deg * Math.PI) / 180;
        var cosA = Math.cos(rad);
        var sinA = Math.sin(rad);
        var rowSums = new Float32Array(h);

        for (var y = Math.floor(h * 0.1); y < Math.floor(h * 0.9); y += 2) {
          for (var x = Math.floor(w * 0.1); x < Math.floor(w * 0.9); x += 2) {
            if (gray[y * w + x] < thresh) {
              var ry = Math.round(-(x - cx) * sinA + (y - cy) * cosA + cy);
              if (ry >= 0 && ry < h) rowSums[ry] += 1;
            }
          }
        }

        // Variance of horizontal projection: maximized when text lines are horizontal
        var score = 0;
        for (var r = 1; r < h; r++) {
          var diff = rowSums[r] - rowSums[r - 1];
          score += diff * diff;
        }
        if (score > bestScore) {
          bestScore = score;
          bestAngle = deg;
        }
      }

      return Math.abs(bestAngle) < 0.5 ? 0 : bestAngle;
    } catch (e) {
      return 0;
    }
  }

  function applyFilterToImageData(imgData, filterMode) {
    if (filterMode === 'original') return imgData;
    var d = imgData.data;
    var len = d.length;

    if (filterMode === 'bw') {
      // High-contrast B&W document mode (kertas putih bersih, teks hitam tajam)
      for (var i = 0; i < len; i += 4) {
        var lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        // Contrast stretch + soft threshold
        var val = (lum - 128) * 1.9 + 140;
        if (val > 210) val = 255;
        else if (val < 55) val = 0;
        else val = Math.max(0, Math.min(255, val));
        d[i] = d[i + 1] = d[i + 2] = val;
      }
      return imgData;
    }

    // 'magic' mode: brightens paper background & boosts text contrast while keeping color
    for (var j = 0; j < len; j += 4) {
      for (var c = 0; c < 3; c++) {
        var v = d[j + c];
        v = (v - 120) * 1.35 + 138;
        if (v > 238) v = 255;
        d[j + c] = Math.max(0, Math.min(255, v));
      }
    }
    return imgData;
  }

  function renderPageToCanvas(page, maxDim, targetCanvas) {
    var img = page.img;
    var rot = (page.rotation || 0) % 360;
    var swap = rot === 90 || rot === 270;

    var crop = page.crop || { top: 0, right: 0, bottom: 0, left: 0 };
    var sx = (crop.left / 100) * img.naturalWidth;
    var sy = (crop.top / 100) * img.naturalHeight;
    var sw = Math.max(20, img.naturalWidth * (1 - (crop.left + crop.right) / 100));
    var sh = Math.max(20, img.naturalHeight * (1 - (crop.top + crop.bottom) / 100));

    var outW = swap ? sh : sw;
    var outH = swap ? sw : sh;
    var scale = 1;
    if (Math.max(outW, outH) > maxDim) {
      scale = maxDim / Math.max(outW, outH);
    }

    var cw = Math.max(1, Math.round(outW * scale));
    var ch = Math.max(1, Math.round(outH * scale));

    var canvas = targetCanvas || document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;

    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cw, ch);

    var fineAngle = page.fineAngle || 0;
    var fineRad = (fineAngle * Math.PI) / 180;
    var zoom = fineAngle ? (1 + Math.abs(Math.sin(fineRad)) * 0.45) : 1;

    ctx.save();
    ctx.translate(cw / 2, ch / 2);
    ctx.rotate(((rot + fineAngle) * Math.PI) / 180);
    var drawW = (swap ? ch : cw) * zoom;
    var drawH = (swap ? cw : ch) * zoom;
    ctx.drawImage(img, sx, sy, sw, sh, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();

    if (page.filter && page.filter !== 'original') {
      var imgData = ctx.getImageData(0, 0, cw, ch);
      applyFilterToImageData(imgData, page.filter);
      ctx.putImageData(imgData, 0, 0);
    }

    return canvas;
  }

  async function buildCompressedPdf(pages, maxTotalBytes) {
    var PDFLib = await loadPdfLib();
    var qualitySteps = [
      { maxDim: 1400, qColor: 0.72, qBw: 0.62 },
      { maxDim: 1150, qColor: 0.58, qBw: 0.50 },
      { maxDim: 950, qColor: 0.45, qBw: 0.40 }
    ];

    for (var stepIdx = 0; stepIdx < qualitySteps.length; stepIdx++) {
      var st = qualitySteps[stepIdx];
      var pdfDoc = await PDFLib.PDFDocument.create();

      for (var i = 0; i < pages.length; i++) {
        var pg = pages[i];
        var canvas = renderPageToCanvas(pg, st.maxDim);
        var q = pg.filter === 'bw' ? st.qBw : st.qColor;
        var dataUrl = canvas.toDataURL('image/jpeg', q);
        var base64 = dataUrl.split(',')[1];
        var binStr = atob(base64);
        var bytes = new Uint8Array(binStr.length);
        for (var b = 0; b < binStr.length; b++) bytes[b] = binStr.charCodeAt(b);

        var jpgImg = await pdfDoc.embedJpg(bytes);
        // Fit to standard A4 width (595.28 pt) while keeping scanned aspect ratio
        var pageWidth = 595.28;
        var pageHeight = (canvas.height / canvas.width) * pageWidth;
        var pdfPage = pdfDoc.addPage([pageWidth, pageHeight]);
        pdfPage.drawImage(jpgImg, { x: 0, y: 0, width: pageWidth, height: pageHeight });
      }

      var pdfBytes = await pdfDoc.save({ useObjectStreams: true });
      if (!maxTotalBytes || pdfBytes.byteLength <= maxTotalBytes || stepIdx === qualitySteps.length - 1) {
        var fileName = 'scan_dokumen_' + Date.now() + '.pdf';
        return new File([pdfBytes], fileName, { type: 'application/pdf' });
      }
    }
  }

  window.openDocScanner = function (opts) {
    opts = opts || {};
    var title = opts.title || 'Scan Dokumen ke PDF';
    var maxTotalBytes = (opts.maxSizeKb || 950) * 1024;
    var onComplete = typeof opts.onComplete === 'function' ? opts.onComplete : function () {};

    var pages = [];
    var activeIdx = 0;
    var showCrop = false;

    // Build modal DOM
    var overlay = document.createElement('div');
    overlay.id = 'simpeg-doc-scanner-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(15,23,42,.75);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:12px;';

    overlay.innerHTML =
      '<div style="background:#fff;border-radius:20px;max-width:680px;width:100%;max-height:94vh;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,.35);font-family:inherit;">' +
        '<div style="padding:14px 18px;border-bottom:1px solid #e2e8f0;display:flex;align-items:center;justify-content:space-between;gap:8px;">' +
          '<div>' +
            '<div style="font-weight:800;font-size:15px;color:#0f172a;">' + title + '</div>' +
            '<div style="font-size:11px;color:#64748b;">Foto dokumen → rapihkan ala scanner → PDF terkompresi</div>' +
          '</div>' +
          '<button type="button" data-sc="close" style="border:0;background:#f1f5f9;color:#475569;width:32px;height:32px;border-radius:10px;font-weight:700;cursor:pointer;">✕</button>' +
        '</div>' +

        '<div style="padding:12px 16px;background:#f8fafc;border-bottom:1px solid #e2e8f0;display:flex;flex-wrap:wrap;gap:8px;align-items:center;">' +
          '<label style="display:inline-flex;align-items:center;gap:6px;background:#4f46e5;color:#fff;padding:8px 13px;border-radius:10px;font-size:12px;font-weight:700;cursor:pointer;">' +
            '<span data-sc="cameraLabel">📷 Ambil Foto</span>' +
            '<input type="file" accept="image/*" capture="environment" data-sc="camera" style="display:none;">' +
          '</label>' +
          '<label style="display:inline-flex;align-items:center;gap:6px;background:#fff;color:#334155;border:1px solid #cbd5e1;padding:8px 13px;border-radius:10px;font-size:12px;font-weight:700;cursor:pointer;">' +
            '<span>🖼️ Pilih Galeri</span>' +
            '<input type="file" accept="image/*" multiple data-sc="gallery" style="display:none;">' +
          '</label>' +
          '<span data-sc="countBadge" style="margin-left:auto;font-size:11px;font-weight:700;color:#4f46e5;">0 halaman</span>' +
        '</div>' +

        '<div style="flex:1;overflow-y:auto;padding:14px;background:#e2e8f0;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:260px;">' +
          '<div data-sc="empty" style="text-align:center;color:#475569;font-size:13px;padding:24px;">' +
            '<div style="font-size:34px;margin-bottom:8px;">📄</div>' +
            '<b>Belum ada halaman</b><br>Klik <b>Ambil Foto</b> atau <b>Pilih Galeri</b> untuk mulai memindai dokumen.' +
          '</div>' +
          '<canvas data-sc="preview" style="display:none;max-width:100%;max-height:46vh;border-radius:10px;box-shadow:0 8px 24px rgba(15,23,42,.2);background:#fff;"></canvas>' +
        '</div>' +

        '<div data-sc="controls" style="display:none;padding:12px 16px;border-top:1px solid #e2e8f0;background:#fff;space-y:10px;">' +
          '<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:10px;">' +
            '<button type="button" data-sc="rotate" style="padding:6px 10px;border-radius:8px;border:1px solid #cbd5e1;background:#f8fafc;font-size:11px;font-weight:700;cursor:pointer;">↻ Putar 90°</button>' +
            '<button type="button" data-sc="autoDeskew" style="padding:6px 10px;border-radius:8px;border:1px solid #c7d2fe;background:#eef2ff;color:#4338ca;font-size:11px;font-weight:700;cursor:pointer;">📐 Auto-Luruskan</button>' +
            '<button type="button" data-sc="autoCrop" style="padding:6px 10px;border-radius:8px;border:1px solid #a7f3d0;background:#ecfdf5;color:#047857;font-size:11px;font-weight:700;cursor:pointer;">✨ Auto-Crop</button>' +
            '<button type="button" data-sc="toggleCrop" style="padding:6px 10px;border-radius:8px;border:1px solid #cbd5e1;background:#f8fafc;font-size:11px;font-weight:700;cursor:pointer;">✂️ Atur Crop</button>' +
            '<button type="button" data-sc="filter-original" style="padding:6px 10px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;font-size:11px;font-weight:700;cursor:pointer;">Asli</button>' +
            '<button type="button" data-sc="filter-magic" style="padding:6px 10px;border-radius:8px;border:1px solid #4f46e5;background:#eef2ff;color:#4338ca;font-size:11px;font-weight:700;cursor:pointer;">✨ Magic Color</button>' +
            '<button type="button" data-sc="filter-bw" style="padding:6px 10px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;font-size:11px;font-weight:700;cursor:pointer;">🖨️ Hitam-Putih</button>' +
            '<button type="button" data-sc="delPage" style="margin-left:auto;padding:6px 10px;border-radius:8px;border:1px solid #fecdd3;background:#fff1f2;color:#be123c;font-size:11px;font-weight:700;cursor:pointer;">Hapus Hal.</button>' +
          '</div>' +

          '<div data-sc="cropBox" style="display:none;background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:10px;margin-bottom:10px;">' +
            '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:11px;color:#334155;">' +
              '<label>Potong Atas (<span data-sc="valTop">0</span>%)<input type="range" min="0" max="35" value="0" data-sc="cropTop" style="width:100%;"></label>' +
              '<label>Potong Bawah (<span data-sc="valBottom">0</span>%)<input type="range" min="0" max="35" value="0" data-sc="cropBottom" style="width:100%;"></label>' +
              '<label>Potong Kiri (<span data-sc="valLeft">0</span>%)<input type="range" min="0" max="35" value="0" data-sc="cropLeft" style="width:100%;"></label>' +
              '<label>Potong Kanan (<span data-sc="valRight">0</span>%)<input type="range" min="0" max="35" value="0" data-sc="cropRight" style="width:100%;"></label>' +
            '</div>' +
            '<div style="margin-top:8px;padding-top:8px;border-top:1px solid #e2e8f0;font-size:11px;color:#334155;">' +
              '<label>Luruskan Miring (<span data-sc="valAngle">0</span>°)<input type="range" min="-15" max="15" step="0.5" value="0" data-sc="fineAngle" style="width:100%;"></label>' +
            '</div>' +
          '</div>' +

          '<div data-sc="thumbs" style="display:flex;gap:6px;overflow-x:auto;padding-bottom:6px;"></div>' +
        '</div>' +

        '<div style="padding:12px 16px;border-top:1px solid #e2e8f0;background:#f8fafc;display:flex;align-items:center;justify-content:space-between;gap:8px;">' +
          '<span data-sc="status" style="font-size:11px;color:#64748b;">Siap</span>' +
          '<div style="display:flex;gap:8px;">' +
            '<button type="button" data-sc="cancel" style="padding:8px 14px;border-radius:10px;border:1px solid #cbd5e1;background:#fff;font-size:12px;font-weight:700;cursor:pointer;">Batal</button>' +
            '<button type="button" data-sc="save" disabled style="padding:8px 16px;border-radius:10px;border:0;background:#059669;color:#fff;font-size:12px;font-weight:700;cursor:pointer;opacity:.5;">Buat PDF & Gunakan</button>' +
          '</div>' +
        '</div>' +
      '</div>';

    document.body.appendChild(overlay);

    var q = function (sel) { return overlay.querySelector('[data-sc="' + sel + '"]'); };
    var previewCanvas = q('preview');
    var emptyEl = q('empty');
    var controlsEl = q('controls');
    var cropBoxEl = q('cropBox');
    var thumbsEl = q('thumbs');
    var saveBtn = q('save');
    var statusEl = q('status');
    var countBadge = q('countBadge');

    function updateFilterButtons(activeFilter) {
      ['original', 'magic', 'bw'].forEach(function (f) {
        var btn = q('filter-' + f);
        if (f === activeFilter) {
          btn.style.borderColor = '#4f46e5';
          btn.style.background = '#eef2ff';
          btn.style.color = '#4338ca';
        } else {
          btn.style.borderColor = '#cbd5e1';
          btn.style.background = '#fff';
          btn.style.color = '#334155';
        }
      });
    }

    function refreshUI() {
      countBadge.textContent = pages.length + ' halaman';
      q('cameraLabel').textContent = pages.length > 0 ? '📷 Tambah Foto' : '📷 Ambil Foto';
      saveBtn.disabled = pages.length === 0;
      saveBtn.style.opacity = pages.length === 0 ? '0.5' : '1';

      if (pages.length === 0) {
        emptyEl.style.display = 'block';
        previewCanvas.style.display = 'none';
        controlsEl.style.display = 'none';
        return;
      }

      if (activeIdx >= pages.length) activeIdx = pages.length - 1;
      var pg = pages[activeIdx];

      emptyEl.style.display = 'none';
      previewCanvas.style.display = 'block';
      controlsEl.style.display = 'block';

      renderPageToCanvas(pg, 750, previewCanvas);
      updateFilterButtons(pg.filter);

      q('cropTop').value = pg.crop.top; q('valTop').textContent = pg.crop.top;
      q('cropBottom').value = pg.crop.bottom; q('valBottom').textContent = pg.crop.bottom;
      q('cropLeft').value = pg.crop.left; q('valLeft').textContent = pg.crop.left;
      q('cropRight').value = pg.crop.right; q('valRight').textContent = pg.crop.right;
      q('fineAngle').value = pg.fineAngle || 0; q('valAngle').textContent = pg.fineAngle || 0;

      thumbsEl.innerHTML = '';
      pages.forEach(function (_, idx) {
        var b = document.createElement('button');
        b.type = 'button';
        b.textContent = 'Hal ' + (idx + 1);
        b.style.cssText = 'padding:5px 10px;border-radius:8px;font-size:11px;font-weight:700;cursor:pointer;white-space:nowrap;' +
          (idx === activeIdx ? 'background:#4f46e5;color:#fff;border:1px solid #4f46e5;' : 'background:#f1f5f9;color:#475569;border:1px solid #cbd5e1;');
        b.onclick = function () { activeIdx = idx; refreshUI(); };
        thumbsEl.appendChild(b);
      });
    }

    function addFiles(fileList) {
      if (!fileList || !fileList.length) return;
      Array.from(fileList).forEach(function (file) {
        if (!file.type.startsWith('image/')) return;
        var reader = new FileReader();
        reader.onload = function (ev) {
          var img = new Image();
          img.onload = function () {
            var detectedCrop = autoDetectPaperCrop(img);
            var detectedAngle = autoDetectSkewAngle(img, detectedCrop);
            pages.push({
              img: img,
              rotation: 0,
              fineAngle: detectedAngle,
              filter: 'magic',
              crop: detectedCrop
            });
            activeIdx = pages.length - 1;
            refreshUI();
          };
          img.src = ev.target.result;
        };
        reader.readAsDataURL(file);
      });
    }

    q('camera').onchange = function (e) { addFiles(e.target.files); e.target.value = ''; };
    q('gallery').onchange = function (e) { addFiles(e.target.files); e.target.value = ''; };

    q('rotate').onclick = function () {
      if (!pages[activeIdx]) return;
      pages[activeIdx].rotation = (pages[activeIdx].rotation + 90) % 360;
      refreshUI();
    };

    q('autoDeskew').onclick = function () {
      if (!pages[activeIdx]) return;
      pages[activeIdx].fineAngle = autoDetectSkewAngle(pages[activeIdx].img, pages[activeIdx].crop);
      refreshUI();
    };

    q('autoCrop').onclick = function () {
      if (!pages[activeIdx]) return;
      pages[activeIdx].crop = autoDetectPaperCrop(pages[activeIdx].img);
      refreshUI();
    };

    q('toggleCrop').onclick = function () {
      showCrop = !showCrop;
      cropBoxEl.style.display = showCrop ? 'block' : 'none';
    };

    ['original', 'magic', 'bw'].forEach(function (f) {
      q('filter-' + f).onclick = function () {
        if (!pages[activeIdx]) return;
        pages[activeIdx].filter = f;
        refreshUI();
      };
    });

    ['Top', 'Bottom', 'Left', 'Right'].forEach(function (side) {
      q('crop' + side).oninput = function (e) {
        if (!pages[activeIdx]) return;
        pages[activeIdx].crop[side.toLowerCase()] = parseInt(e.target.value, 10) || 0;
        refreshUI();
      };
    });

    q('fineAngle').oninput = function (e) {
      if (!pages[activeIdx]) return;
      pages[activeIdx].fineAngle = parseFloat(e.target.value) || 0;
      refreshUI();
    };

    q('delPage').onclick = function () {
      if (!pages.length) return;
      pages.splice(activeIdx, 1);
      if (activeIdx > 0 && activeIdx >= pages.length) activeIdx--;
      refreshUI();
    };

    function close() {
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    }

    q('close').onclick = close;
    q('cancel').onclick = close;

    saveBtn.onclick = async function () {
      if (!pages.length) return;
      saveBtn.disabled = true;
      statusEl.textContent = 'Mengompresi & membuat PDF...';
      try {
        var pdfFile = await buildCompressedPdf(pages, maxTotalBytes);
        var kb = Math.round(pdfFile.size / 1024);
        statusEl.textContent = 'Selesai (' + kb + ' KB)';
        close();
        onComplete(pdfFile);
      } catch (err) {
        console.error('[DocScanner] Error:', err);
        alert('Gagal membuat PDF: ' + (err && err.message ? err.message : 'Error'));
        saveBtn.disabled = false;
        statusEl.textContent = 'Gagal membuat PDF';
      }
    };
  };

  /**
   * Parse [MEDIA:{...}] prefix from ChatMessage.message
   */
  window.parseChatMedia = function (rawMessage) {
    var msg = String(rawMessage || '');
    if (msg.indexOf('[MEDIA:') === 0) {
      var endIdx = msg.indexOf(']');
      if (endIdx !== -1) {
        try {
          var meta = JSON.parse(msg.slice(7, endIdx));
          var caption = msg.slice(endIdx + 1).replace(/^\n/, '').trim();
          return { media: meta, caption: caption };
        } catch (e) {}
      }
    }
    return { media: null, caption: msg };
  };
})();
