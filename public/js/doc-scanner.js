/**
 * SIMPEG CamScanner-style Document Scanner
 * - 4-Corner Interactive Perspective Warp (Homography)
 * - Adaptive Local Shadow Removal (Separable Box-Blur Illumination Normalization)
 * - Multi-page Compressed PDF Export (pdf-lib)
 * - Live Chat Media Parser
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

  /**
   * Auto-detect 4 paper corners in normalized [0..1] coordinates: [TL, TR, BR, BL]
   */
  function autoDetectPaperCorners(img) {
    var fallback = [
      { x: 0.03, y: 0.03 },
      { x: 0.97, y: 0.03 },
      { x: 0.97, y: 0.97 },
      { x: 0.03, y: 0.97 }
    ];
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

      var pR = 0, pG = 0, pB = 0, pCnt = 0;
      for (var y = Math.floor(h * 0.35); y < Math.floor(h * 0.65); y++) {
        for (var x = Math.floor(w * 0.35); x < Math.floor(w * 0.65); x++) {
          var prgb = rgbAt(x, y);
          pR += prgb[0]; pG += prgb[1]; pB += prgb[2]; pCnt++;
        }
      }
      pR /= Math.max(1, pCnt); pG /= Math.max(1, pCnt); pB /= Math.max(1, pCnt);
      var paperLum = lumFromRgb([pR, pG, pB]);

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
      if (bgToPaperDist < 24 && lumDiff < 12) return fallback;

      function isPaperPixel(x, y) {
        var rgb = rgbAt(x, y);
        var distBg = Math.abs(rgb[0] - bR) + Math.abs(rgb[1] - bG) + Math.abs(rgb[2] - bB);
        var distPaper = Math.abs(rgb[0] - pR) + Math.abs(rgb[1] - pG) + Math.abs(rgb[2] - pB);
        var lum = lumFromRgb(rgb);
        if (lumDiff >= 12 && lum >= borderLum + lumDiff * 0.4) return true;
        return distPaper < distBg * 0.9;
      }

      // Build despeckled binary paper mask (3x3 majority filter removes desk glare/noise)
      var rawMask = new Uint8Array(w * h);
      for (var my = 2; my < h - 2; my++) {
        for (var mx = 2; mx < w - 2; mx++) {
          if (isPaperPixel(mx, my)) rawMask[my * w + mx] = 1;
        }
      }

      var mask = new Uint8Array(w * h);
      var paperCount = 0;
      for (var ky = 2; ky < h - 2; ky++) {
        for (var kx = 2; kx < w - 2; kx++) {
          var n =
            rawMask[(ky - 1) * w + (kx - 1)] + rawMask[(ky - 1) * w + kx] + rawMask[(ky - 1) * w + (kx + 1)] +
            rawMask[ky * w + (kx - 1)] + rawMask[ky * w + kx] + rawMask[ky * w + (kx + 1)] +
            rawMask[(ky + 1) * w + (kx - 1)] + rawMask[(ky + 1) * w + kx] + rawMask[(ky + 1) * w + (kx + 1)];
          if (n >= 5) {
            mask[ky * w + kx] = 1;
            paperCount++;
          }
        }
      }

      if (paperCount < (w * h) * 0.12) return fallback;

      // Fit top, bottom, left, right edges using median/linear fit of edge points (immune to stray pixels)
      function fitLineXtoY(pts) {
        if (pts.length < 3) return null;
        var sx = 0, sy = 0, sxx = 0, sxy = 0;
        for (var i = 0; i < pts.length; i++) {
          sx += pts[i].x; sy += pts[i].y;
          sxx += pts[i].x * pts[i].x; sxy += pts[i].x * pts[i].y;
        }
        var n = pts.length;
        var denom = n * sxx - sx * sx;
        var m = Math.abs(denom) < 1e-6 ? 0 : (n * sxy - sx * sy) / denom;
        var b = (sy - m * sx) / n;
        return { m: m, b: b }; // y = m*x + b
      }

      function fitLineYtoX(pts) {
        if (pts.length < 3) return null;
        var sy = 0, sx = 0, syy = 0, sxy = 0;
        for (var i = 0; i < pts.length; i++) {
          sy += pts[i].y; sx += pts[i].x;
          syy += pts[i].y * pts[i].y; sxy += pts[i].y * pts[i].x;
        }
        var n = pts.length;
        var denom = n * syy - sy * sy;
        var m = Math.abs(denom) < 1e-6 ? 0 : (n * sxy - sy * sx) / denom;
        var b = (sx - m * sy) / n;
        return { m: m, b: b }; // x = m*y + b
      }

      var topPts = [], botPts = [], leftPts = [], rightPts = [];
      for (var sx = Math.floor(w * 0.2); sx <= Math.floor(w * 0.8); sx += Math.max(2, Math.floor(w / 24))) {
        var ty = -1, by2 = -1;
        for (var y1 = 2; y1 < Math.floor(h * 0.65); y1++) {
          if (mask[y1 * w + sx] && mask[(y1 + 2) * w + sx]) { ty = y1; break; }
        }
        for (var y2 = h - 3; y2 > Math.floor(h * 0.35); y2--) {
          if (mask[y2 * w + sx] && mask[(y2 - 2) * w + sx]) { by2 = y2; break; }
        }
        if (ty !== -1) topPts.push({ x: sx, y: ty });
        if (by2 !== -1) botPts.push({ x: sx, y: by2 });
      }

      for (var sy = Math.floor(h * 0.2); sy <= Math.floor(h * 0.8); sy += Math.max(2, Math.floor(h / 24))) {
        var lx = -1, rx = -1;
        for (var x1 = 2; x1 < Math.floor(w * 0.65); x1++) {
          if (mask[sy * w + x1] && mask[sy * w + (x1 + 2)]) { lx = x1; break; }
        }
        for (var x2 = w - 3; x2 > Math.floor(w * 0.35); x2--) {
          if (mask[sy * w + x2] && mask[sy * w + (x2 - 2)]) { rx = x2; break; }
        }
        if (lx !== -1) leftPts.push({ x: lx, y: sy });
        if (rx !== -1) rightPts.push({ x: rx, y: sy });
      }

      var topL = fitLineXtoY(topPts);
      var botL = fitLineXtoY(botPts);
      var leftL = fitLineYtoX(leftPts);
      var rightL = fitLineYtoX(rightPts);
      if (!topL || !botL || !leftL || !rightL) return fallback;

      function intersect(hLine, vLine) {
        // y = hLine.m * x + hLine.b  and  x = vLine.m * y + vLine.b
        var denom = 1 - hLine.m * vLine.m;
        if (Math.abs(denom) < 1e-4) return null;
        var y = (hLine.m * vLine.b + hLine.b) / denom;
        var x = vLine.m * y + vLine.b;
        return { x: x, y: y };
      }

      var tl = intersect(topL, leftL);
      var tr = intersect(topL, rightL);
      var br = intersect(botL, rightL);
      var bl = intersect(botL, leftL);
      if (!tl || !tr || !br || !bl) return fallback;

      var clampN = function (v) { return Math.max(0.01, Math.min(0.99, v)); };
      return [
        { x: clampN(tl.x / w), y: clampN(tl.y / h) },
        { x: clampN(tr.x / w), y: clampN(tr.y / h) },
        { x: clampN(br.x / w), y: clampN(br.y / h) },
        { x: clampN(bl.x / w), y: clampN(bl.y / h) }
      ];
    } catch (e) {
      return fallback;
    }
  }

  /**
   * Solve 8x8 linear system (Gaussian elimination) for Homography matrix H
   * mapping dst (u,v) -> src (x,y)
   */
  function computeHomography(dstPts, srcPts) {
    var A = [];
    var B = [];
    for (var i = 0; i < 4; i++) {
      var u = dstPts[i].x, v = dstPts[i].y;
      var x = srcPts[i].x, y = srcPts[i].y;
      A.push([u, v, 1, 0, 0, 0, -x * u, -x * v]);
      B.push(x);
      A.push([0, 0, 0, u, v, 1, -y * u, -y * v]);
      B.push(y);
    }

    var n = 8;
    for (var col = 0; col < n; col++) {
      var maxRow = col;
      for (var row = col + 1; row < n; row++) {
        if (Math.abs(A[row][col]) > Math.abs(A[maxRow][col])) maxRow = row;
      }
      var tmpA = A[col]; A[col] = A[maxRow]; A[maxRow] = tmpA;
      var tmpB = B[col]; B[col] = B[maxRow]; B[maxRow] = tmpB;

      var pivot = A[col][col] || 1e-10;
      for (var j = col; j < n; j++) A[col][j] /= pivot;
      B[col] /= pivot;

      for (var r = 0; r < n; r++) {
        if (r === col) continue;
        var factor = A[r][col];
        for (var k = col; k < n; k++) A[r][k] -= factor * A[col][k];
        B[r] -= factor * B[col];
      }
    }
    return [B[0], B[1], B[2], B[3], B[4], B[5], B[6], B[7], 1];
  }

  /**
   * Fast O(W*H) separable box blur on a single-channel Float32Array
   */
  function fastBoxBlur(src, w, h, radius) {
    var tmp = new Float32Array(w * h);
    var dst = new Float32Array(w * h);
    var win = radius * 2 + 1;

    // Horizontal pass
    for (var y = 0; y < h; y++) {
      var rowOff = y * w;
      var sum = 0;
      for (var i = -radius; i <= radius; i++) {
        var cx = Math.max(0, Math.min(w - 1, i));
        sum += src[rowOff + cx];
      }
      for (var x = 0; x < w; x++) {
        tmp[rowOff + x] = sum / win;
        var addX = Math.min(w - 1, x + radius + 1);
        var remX = Math.max(0, x - radius);
        sum += src[rowOff + addX] - src[rowOff + remX];
      }
    }

    // Vertical pass
    for (var vx = 0; vx < w; vx++) {
      var vsum = 0;
      for (var vi = -radius; vi <= radius; vi++) {
        var cy = Math.max(0, Math.min(h - 1, vi));
        vsum += tmp[cy * w + vx];
      }
      for (var vy = 0; vy < h; vy++) {
        dst[vy * w + vx] = vsum / win;
        var addY = Math.min(h - 1, vy + radius + 1);
        var remY = Math.max(0, vy - radius);
        vsum += tmp[addY * w + vx] - tmp[remY * w + vx];
      }
    }
    return dst;
  }

  /**
   * Adaptive Local Shadow Removal + Document Enhancement
   */
  function applyScannerFilter(imgData, w, h, filterMode) {
    if (filterMode === 'original') return imgData;
    var d = imgData.data;
    var len = w * h;

    // Compute luminance channel and local illumination estimate
    var lum = new Float32Array(len);
    for (var i = 0; i < len; i++) {
      var p = i * 4;
      lum[i] = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
    }

    var radius = Math.max(12, Math.round(Math.max(w, h) / 22));
    var localBg = fastBoxBlur(lum, w, h, radius);

    if (filterMode === 'bw') {
      for (var j = 0; j < len; j++) {
        var bg = Math.max(40, localBg[j]);
        var ratio = lum[j] / bg;
        var norm = Math.min(255, ratio * 235);
        // Crisp adaptive threshold
        var val = (norm - 175) * 3.2 + 175;
        if (val > 218) val = 255;
        else if (val < 38) val = 0;
        else val = Math.max(0, Math.min(255, val));
        var idx = j * 4;
        d[idx] = d[idx + 1] = d[idx + 2] = val;
      }
      return imgData;
    }

    // 'magic' mode: Gentle shadow removal + natural color/stamp preservation
    for (var k = 0; k < len; k++) {
      var bgL = Math.max(65, localBg[k]);
      var gain = Math.min(1.55, 228 / bgL);
      var idxM = k * 4;
      for (var c = 0; c < 3; c++) {
        var orig = d[idxM + c];
        var lifted = orig * gain;
        // Blend 60% shadow-lifted + 40% original so colors stay natural and never blow out
        var v = lifted * 0.6 + orig * 0.4;
        v = (v - 128) * 1.08 + 128;
        d[idxM + c] = Math.max(0, Math.min(255, v));
      }
    }
    return imgData;
  }

  /**
   * 3x3 Unsharp Mask sharpening so document text & signatures look crisp
   */
  function sharpenImageData(imgData, w, h, strength) {
    if (!strength || w < 3 || h < 3) return imgData;
    var src = new Uint8ClampedArray(imgData.data);
    var dst = imgData.data;
    var s = strength;
    var center = 1 + 4 * s;

    for (var y = 1; y < h - 1; y++) {
      for (var x = 1; x < w - 1; x++) {
        var idx = (y * w + x) * 4;
        var up = idx - w * 4;
        var dn = idx + w * 4;
        var lf = idx - 4;
        var rt = idx + 4;

        for (var c = 0; c < 3; c++) {
          var val = src[idx + c] * center - (src[up + c] + src[dn + c] + src[lf + c] + src[rt + c]) * s;
          dst[idx + c] = val < 0 ? 0 : (val > 255 ? 255 : val);
        }
      }
    }
    return imgData;
  }

  /**
   * Warp 4-corner quadrilateral to straightened rectangle, then rotate & filter
   */
  function renderPageToCanvas(page, maxDim, targetCanvas) {
    var img = page.img;
    var sw = img.naturalWidth;
    var sh = img.naturalHeight;

    // Extract source canvas
    var srcCanvas = document.createElement('canvas');
    srcCanvas.width = sw;
    srcCanvas.height = sh;
    var sctx = srcCanvas.getContext('2d');
    sctx.drawImage(img, 0, 0, sw, sh);
    var srcData = sctx.getImageData(0, 0, sw, sh).data;

    var corners = page.corners || [
      { x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }
    ];
    var srcPts = corners.map(function (pt) { return { x: pt.x * sw, y: pt.y * sh }; });

    var dist = function (a, b) { return Math.hypot(a.x - b.x, a.y - b.y); };
    var topW = dist(srcPts[0], srcPts[1]);
    var botW = dist(srcPts[3], srcPts[2]);
    var leftH = dist(srcPts[0], srcPts[3]);
    var rightH = dist(srcPts[1], srcPts[2]);

    var rawW = Math.max(20, (topW + botW) / 2);
    var rawH = Math.max(20, (leftH + rightH) / 2);
    var scale = Math.max(rawW, rawH) > maxDim ? maxDim / Math.max(rawW, rawH) : 1;

    var warpW = Math.max(20, Math.round(rawW * scale));
    var warpH = Math.max(20, Math.round(rawH * scale));

    var dstPts = [
      { x: 0, y: 0 },
      { x: warpW - 1, y: 0 },
      { x: warpW - 1, y: warpH - 1 },
      { x: 0, y: warpH - 1 }
    ];
    var H = computeHomography(dstPts, srcPts);

    var warpCanvas = document.createElement('canvas');
    warpCanvas.width = warpW;
    warpCanvas.height = warpH;
    var wctx = warpCanvas.getContext('2d');
    var outImg = wctx.createImageData(warpW, warpH);
    var od = outImg.data;

    for (var y = 0; y < warpH; y++) {
      for (var x = 0; x < warpW; x++) {
        var denom = H[6] * x + H[7] * y + H[8];
        var sx = (H[0] * x + H[1] * y + H[2]) / denom;
        var sy = (H[3] * x + H[4] * y + H[5]) / denom;

        var dstIdx = (y * warpW + x) * 4;
        if (sx >= 0 && sx < sw - 1 && sy >= 0 && sy < sh - 1) {
          var x0 = sx | 0, y0 = sy | 0;
          var fx = sx - x0, fy = sy - y0;
          var i00 = (y0 * sw + x0) * 4;
          var i10 = i00 + 4;
          var i01 = i00 + sw * 4;
          var i11 = i01 + 4;
          var w00 = (1 - fx) * (1 - fy);
          var w10 = fx * (1 - fy);
          var w01 = (1 - fx) * fy;
          var w11 = fx * fy;

          od[dstIdx] = srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11;
          od[dstIdx + 1] = srcData[i00 + 1] * w00 + srcData[i10 + 1] * w10 + srcData[i01 + 1] * w01 + srcData[i11 + 1] * w11;
          od[dstIdx + 2] = srcData[i00 + 2] * w00 + srcData[i10 + 2] * w10 + srcData[i01 + 2] * w01 + srcData[i11 + 2] * w11;
          od[dstIdx + 3] = 255;
        } else {
          od[dstIdx] = od[dstIdx + 1] = od[dstIdx + 2] = od[dstIdx + 3] = 255;
        }
      }
    }

    if (page.filter && page.filter !== 'original') {
      applyScannerFilter(outImg, warpW, warpH, page.filter);
      sharpenImageData(outImg, warpW, warpH, page.filter === 'bw' ? 0.55 : 0.45);
    }
    wctx.putImageData(outImg, 0, 0);

    // Apply 90-degree rotation if requested
    var rot = (page.rotation || 0) % 360;
    var swap = rot === 90 || rot === 270;
    var cw = swap ? warpH : warpW;
    var ch = swap ? warpW : warpH;

    var canvas = targetCanvas || document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    var ctx = canvas.getContext('2d');
    ctx.save();
    ctx.translate(cw / 2, ch / 2);
    ctx.rotate((rot * Math.PI) / 180);
    ctx.drawImage(warpCanvas, -warpW / 2, -warpH / 2);
    ctx.restore();

    return canvas;
  }

  async function buildCompressedPdf(pages, maxTotalBytes) {
    var PDFLib = await loadPdfLib();
    var qualitySteps = [
      { maxDim: 1400, qColor: 0.75, qBw: 0.65 },
      { maxDim: 1150, qColor: 0.60, qBw: 0.50 },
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
        var pageWidth = 595.28;
        var pageHeight = (canvas.height / canvas.width) * pageWidth;
        var pdfPage = pdfDoc.addPage([pageWidth, pageHeight]);
        pdfPage.drawImage(jpgImg, { x: 0, y: 0, width: pageWidth, height: pageHeight });
      }

      var pdfBytes = await pdfDoc.save({ useObjectStreams: true });
      if (!maxTotalBytes || pdfBytes.byteLength <= maxTotalBytes || stepIdx === qualitySteps.length - 1) {
        return new File([pdfBytes], 'scan_dokumen_' + Date.now() + '.pdf', { type: 'application/pdf' });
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
    var editCornersMode = false;
    var dragCornerIdx = -1;

    var overlay = document.createElement('div');
    overlay.id = 'simpeg-doc-scanner-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(15,23,42,.78);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:12px;';

    overlay.innerHTML =
      '<div style="background:#fff;border-radius:20px;max-width:680px;width:100%;max-height:94vh;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,.35);font-family:inherit;">' +
        '<div style="padding:14px 18px;border-bottom:1px solid #e2e8f0;display:flex;align-items:center;justify-content:space-between;gap:8px;">' +
          '<div>' +
            '<div style="font-weight:800;font-size:15px;color:#0f172a;">' + title + '</div>' +
            '<div style="font-size:11px;color:#64748b;">Perspective Warp 4 Sudut + Shadow Removal + PDF Kompresi</div>' +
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
          '<canvas data-sc="preview" style="display:none;max-width:100%;max-height:48vh;border-radius:10px;box-shadow:0 8px 24px rgba(15,23,42,.2);background:#fff;touch-action:none;"></canvas>' +
        '</div>' +

        '<div data-sc="controls" style="display:none;padding:12px 16px;border-top:1px solid #e2e8f0;background:#fff;">' +
          '<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:10px;">' +
            '<button type="button" data-sc="toggleCorners" style="padding:6px 10px;border-radius:8px;border:1px solid #4f46e5;background:#eef2ff;color:#4338ca;font-size:11px;font-weight:700;cursor:pointer;">✂️ Atur 4 Sudut</button>' +
            '<button type="button" data-sc="autoCorners" style="padding:6px 10px;border-radius:8px;border:1px solid #a7f3d0;background:#ecfdf5;color:#047857;font-size:11px;font-weight:700;cursor:pointer;">✨ Auto-Sudut</button>' +
            '<button type="button" data-sc="rotate" style="padding:6px 10px;border-radius:8px;border:1px solid #cbd5e1;background:#f8fafc;font-size:11px;font-weight:700;cursor:pointer;">↻ Putar 90°</button>' +
            '<button type="button" data-sc="filter-original" style="padding:6px 10px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;font-size:11px;font-weight:700;cursor:pointer;">Asli</button>' +
            '<button type="button" data-sc="filter-magic" style="padding:6px 10px;border-radius:8px;border:1px solid #4f46e5;background:#eef2ff;color:#4338ca;font-size:11px;font-weight:700;cursor:pointer;">✨ Magic Color</button>' +
            '<button type="button" data-sc="filter-bw" style="padding:6px 10px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;font-size:11px;font-weight:700;cursor:pointer;">🖨️ Hitam-Putih</button>' +
            '<button type="button" data-sc="delPage" style="margin-left:auto;padding:6px 10px;border-radius:8px;border:1px solid #fecdd3;background:#fff1f2;color:#be123c;font-size:11px;font-weight:700;cursor:pointer;">Hapus Hal.</button>' +
          '</div>' +
          '<div data-sc="cornerHint" style="display:none;font-size:11px;color:#4338ca;background:#eef2ff;padding:6px 10px;border-radius:8px;margin-bottom:8px;font-weight:600;">Geser 4 titik sudut ke pojok kertas, lalu klik <b>✓ Terapkan Lurus</b>.</div>' +
          '<div data-sc="thumbs" style="display:flex;gap:6px;overflow-x:auto;padding-bottom:4px;"></div>' +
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
    var thumbsEl = q('thumbs');
    var saveBtn = q('save');
    var statusEl = q('status');
    var countBadge = q('countBadge');

    function drawCornerEditor(pg) {
      var img = pg.img;
      var maxD = 680;
      var sc = Math.max(img.naturalWidth, img.naturalHeight) > maxD ? maxD / Math.max(img.naturalWidth, img.naturalHeight) : 1;
      var cw = Math.round(img.naturalWidth * sc);
      var ch = Math.round(img.naturalHeight * sc);
      previewCanvas.width = cw;
      previewCanvas.height = ch;

      var ctx = previewCanvas.getContext('2d');
      ctx.drawImage(img, 0, 0, cw, ch);

      // Dim outside polygon
      ctx.fillStyle = 'rgba(15, 23, 42, 0.35)';
      ctx.fillRect(0, 0, cw, ch);

      var pts = pg.corners.map(function (c) { return { x: c.x * cw, y: c.y * ch }; });
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      ctx.lineTo(pts[1].x, pts[1].y);
      ctx.lineTo(pts[2].x, pts[2].y);
      ctx.lineTo(pts[3].x, pts[3].y);
      ctx.closePath();
      ctx.clip();
      ctx.drawImage(img, 0, 0, cw, ch);
      ctx.restore();

      // Draw polygon outline
      ctx.strokeStyle = '#4f46e5';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      ctx.lineTo(pts[1].x, pts[1].y);
      ctx.lineTo(pts[2].x, pts[2].y);
      ctx.lineTo(pts[3].x, pts[3].y);
      ctx.closePath();
      ctx.stroke();

      // Draw 4 draggable corner handles
      pts.forEach(function (pt, idx) {
        ctx.fillStyle = idx === dragCornerIdx ? '#10b981' : '#4f46e5';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 13, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      });
    }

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

      if (editCornersMode) {
        q('toggleCorners').textContent = '✓ Terapkan Lurus';
        q('toggleCorners').style.background = '#059669';
        q('toggleCorners').style.color = '#fff';
        q('toggleCorners').style.borderColor = '#059669';
        q('cornerHint').style.display = 'block';
        drawCornerEditor(pg);
      } else {
        q('toggleCorners').textContent = '✂️ Atur 4 Sudut';
        q('toggleCorners').style.background = '#eef2ff';
        q('toggleCorners').style.color = '#4338ca';
        q('toggleCorners').style.borderColor = '#4f46e5';
        q('cornerHint').style.display = 'none';
        renderPageToCanvas(pg, 700, previewCanvas);
      }
      updateFilterButtons(pg.filter);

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

    // Pointer/Touch handlers for 4-corner dragging
    function getCanvasNormPos(clientX, clientY) {
      var rect = previewCanvas.getBoundingClientRect();
      return {
        x: Math.max(0.01, Math.min(0.99, (clientX - rect.left) / rect.width)),
        y: Math.max(0.01, Math.min(0.99, (clientY - rect.top) / rect.height))
      };
    }

    function startDrag(clientX, clientY) {
      if (!editCornersMode || !pages[activeIdx]) return;
      var pos = getCanvasNormPos(clientX, clientY);
      var corners = pages[activeIdx].corners;
      var best = -1, bestD = 0.12;
      for (var i = 0; i < 4; i++) {
        var d = Math.hypot(corners[i].x - pos.x, corners[i].y - pos.y);
        if (d < bestD) { bestD = d; best = i; }
      }
      dragCornerIdx = best;
      if (dragCornerIdx !== -1) drawCornerEditor(pages[activeIdx]);
    }

    function moveDrag(clientX, clientY) {
      if (!editCornersMode || dragCornerIdx === -1 || !pages[activeIdx]) return;
      var pos = getCanvasNormPos(clientX, clientY);
      pages[activeIdx].corners[dragCornerIdx] = pos;
      drawCornerEditor(pages[activeIdx]);
    }

    function endDrag() {
      if (dragCornerIdx !== -1) {
        dragCornerIdx = -1;
        if (editCornersMode && pages[activeIdx]) drawCornerEditor(pages[activeIdx]);
      }
    }

    previewCanvas.addEventListener('mousedown', function (e) { startDrag(e.clientX, e.clientY); });
    window.addEventListener('mousemove', function (e) { moveDrag(e.clientX, e.clientY); });
    window.addEventListener('mouseup', endDrag);

    previewCanvas.addEventListener('touchstart', function (e) {
      if (!editCornersMode) return;
      e.preventDefault();
      if (e.touches[0]) startDrag(e.touches[0].clientX, e.touches[0].clientY);
    }, { passive: false });
    previewCanvas.addEventListener('touchmove', function (e) {
      if (!editCornersMode) return;
      e.preventDefault();
      if (e.touches[0]) moveDrag(e.touches[0].clientX, e.touches[0].clientY);
    }, { passive: false });
    previewCanvas.addEventListener('touchend', endDrag);

    function addFiles(fileList) {
      if (!fileList || !fileList.length) return;
      Array.from(fileList).forEach(function (file) {
        if (!file.type.startsWith('image/')) return;
        var reader = new FileReader();
        reader.onload = function (ev) {
          var img = new Image();
          img.onload = function () {
            pages.push({
              img: img,
              rotation: 0,
              filter: 'magic',
              corners: autoDetectPaperCorners(img)
            });
            activeIdx = pages.length - 1;
            editCornersMode = false;
            refreshUI();
          };
          img.src = ev.target.result;
        };
        reader.readAsDataURL(file);
      });
    }

    q('camera').onchange = function (e) { addFiles(e.target.files); e.target.value = ''; };
    q('gallery').onchange = function (e) { addFiles(e.target.files); e.target.value = ''; };

    q('toggleCorners').onclick = function () {
      editCornersMode = !editCornersMode;
      refreshUI();
    };

    q('autoCorners').onclick = function () {
      if (!pages[activeIdx]) return;
      pages[activeIdx].corners = autoDetectPaperCorners(pages[activeIdx].img);
      refreshUI();
    };

    q('rotate').onclick = function () {
      if (!pages[activeIdx]) return;
      pages[activeIdx].rotation = (pages[activeIdx].rotation + 90) % 360;
      refreshUI();
    };

    ['original', 'magic', 'bw'].forEach(function (f) {
      q('filter-' + f).onclick = function () {
        if (!pages[activeIdx]) return;
        pages[activeIdx].filter = f;
        editCornersMode = false;
        refreshUI();
      };
    });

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
      statusEl.textContent = 'Meluruskan & mengompresi PDF...';
      try {
        var pdfFile = await buildCompressedPdf(pages, maxTotalBytes);
        statusEl.textContent = 'Selesai (' + Math.round(pdfFile.size / 1024) + ' KB)';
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
