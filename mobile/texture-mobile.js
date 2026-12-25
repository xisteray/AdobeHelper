/**
 * texture-mobile.js
 * Lightweight mobile Canvas texture converter for Camera-to-Texture workflow:
 * 1. Auto-Even Illumination (High Pass via fast separable box blur)
 * 2. Grayscale & High Contrast
 * 3. Seamless Tile (Half-offset + feathered center cross blend) & 2x2 Tile Preview
 */
(function (global) {
  function clamp(v) {
    return v < 0 ? 0 : v > 255 ? 255 : v;
  }

  function boxBlurPlane(src, dst, w, h, radius) {
    const r = Math.max(1, Math.floor(radius));
    const div = r * 2 + 1;
    const tmp = new Float32Array(w * h);

    for (let y = 0; y < h; y++) {
      const row = y * w;
      let sum = 0;
      for (let kx = -r; kx <= r; kx++) {
        sum += src[row + (kx < 0 ? 0 : kx >= w ? w - 1 : kx)];
      }
      for (let x = 0; x < w; x++) {
        tmp[row + x] = sum / div;
        const l = x - r < 0 ? 0 : x - r;
        const ri = x + r + 1 >= w ? w - 1 : x + r + 1;
        sum += src[row + ri] - src[row + l];
      }
    }

    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let ky = -r; ky <= r; ky++) {
        sum += tmp[(ky < 0 ? 0 : ky >= h ? h - 1 : ky) * w + x];
      }
      for (let y = 0; y < h; y++) {
        dst[y * w + x] = sum / div;
        const t = y - r < 0 ? 0 : y - r;
        const b = y + r + 1 >= h ? h - 1 : y + r + 1;
        sum += tmp[b * w + x] - tmp[t * w + x];
      }
    }
  }

  function smoothstep(e0, e1, x) {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  }

  function processMobileTexture(img, opts, maxDim = 512) {
    let w = img.naturalWidth || img.width;
    let h = img.naturalHeight || img.height;
    if (maxDim && Math.max(w, h) > maxDim) {
      const s = maxDim / Math.max(w, h);
      w = Math.max(16, Math.round(w * s));
      h = Math.max(16, Math.round(h * s));
    }

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);

    const imgData = ctx.getImageData(0, 0, w, h);
    const data = imgData.data;
    const count = w * h;

    // 1. Auto-Even Illumination (High Pass)
    if (opts.evenLight) {
      const luma = new Float32Array(count);
      const blur = new Float32Array(count);
      const blur2 = new Float32Array(count);
      let mean = 0;
      for (let i = 0; i < count; i++) {
        const p = i * 4;
        const y = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
        luma[i] = y;
        mean += y;
      }
      mean /= count;
      const rad = Math.max(4, Math.round(w * 0.055));
      boxBlurPlane(luma, blur, w, h, rad);
      boxBlurPlane(blur, blur2, w, h, rad);
      const strength = 0.72;
      const target = 128 * strength + mean * (1 - strength);
      for (let i = 0; i < count; i++) {
        const p = i * 4;
        const delta = (target - blur2[i]) * strength;
        data[p] = clamp(data[p] + delta);
        data[p + 1] = clamp(data[p + 1] + delta);
        data[p + 2] = clamp(data[p + 2] + delta);
      }
    }

    // 2. Grayscale & High Contrast
    if (opts.grayscale) {
      const factor = 1 + ((opts.contrast ?? 50) / 100) * 1.85;
      const gray = new Float32Array(count);
      let sum = 0;
      for (let i = 0; i < count; i++) {
        const p = i * 4;
        const y = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
        gray[i] = y;
        sum += y;
      }
      const mean = sum / count;
      for (let i = 0; i < count; i++) {
        const p = i * 4;
        const v = clamp((gray[i] - mean) * factor + 128);
        data[p] = data[p + 1] = data[p + 2] = v;
      }
    }

    // 3. Seamless Tile
    if (opts.seamless) {
      const orig = new Uint8ClampedArray(data);
      const out = new Uint8ClampedArray(data.length);
      const hw = w >> 1;
      const hh = h >> 1;
      const feather = 0.26;
      for (let y = 0; y < h; y++) {
        const sy = (y + hh) % h;
        const wy = 1 - smoothstep(0, feather, Math.abs(y - hh) / hh);
        for (let x = 0; x < w; x++) {
          const sx = (x + hw) % w;
          const wx = 1 - smoothstep(0, feather, Math.abs(x - hw) / hw);
          const blend = Math.max(wx, wy);
          const inv = 1 - blend;
          const di = (y * w + x) * 4;
          const oi = (sy * w + sx) * 4;
          out[di] = Math.round(orig[oi] * inv + orig[di] * blend);
          out[di + 1] = Math.round(orig[oi + 1] * inv + orig[di + 1] * blend);
          out[di + 2] = Math.round(orig[oi + 2] * inv + orig[di + 2] * blend);
          out[di + 3] = 255;
        }
      }
      imgData.data.set(out);
    }

    ctx.putImageData(imgData, 0, 0);
    return canvas;
  }

  function renderPreview(srcCanvas, dstCanvas, tile2x2) {
    const w = srcCanvas.width;
    const h = srcCanvas.height;
    dstCanvas.width = w;
    dstCanvas.height = h;
    const ctx = dstCanvas.getContext('2d');
    if (tile2x2) {
      const hw = w / 2, hh = h / 2;
      ctx.drawImage(srcCanvas, 0, 0, hw, hh);
      ctx.drawImage(srcCanvas, hw, 0, hw, hh);
      ctx.drawImage(srcCanvas, 0, hh, hw, hh);
      ctx.drawImage(srcCanvas, hw, hh, hw, hh);
    } else {
      ctx.drawImage(srcCanvas, 0, 0);
    }
  }

  global.MobileTextureProcessor = {
    processMobileTexture,
    renderPreview
  };
})(window);
