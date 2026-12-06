// QR reading that works on every device: native BarcodeDetector where it exists (Chrome/Android/Edge), otherwise the bundled jsQR decoder
// (iPhone Safari, Firefox, older Androids). A photo of the code is a third path. Manual entry always remains available.
let jsqrP = null;
const loadJsQR = () => jsqrP ??= window.jsQR ? Promise.resolve(window.jsQR) : new Promise((res, rej) => {
  const s = document.createElement('script'); s.src = '/js/vendor/jsQR.js'; s.onload = () => res(window.jsQR); s.onerror = () => rej(new Error('jsQR')); document.head.append(s);
});
export const canScan = () => !!navigator.mediaDevices?.getUserMedia;
export const canScanPhoto = () => true;

/** Decode a QR from raw pixels (also used by the tests). Tries normal and inverted polarity. */
export async function decodeImageData(data, w, h) {
  const q = await loadJsQR();
  const r = q(data, w, h, { inversionAttempts: 'attemptBoth' });
  return r?.data || null;
}

export async function scanOnce(videoEl, signal) {
  const native = typeof window.BarcodeDetector === 'function' ? new window.BarcodeDetector({ formats: ['qr_code'] }) : null;
  if (!native) await loadJsQR();
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
  videoEl.setAttribute('playsinline', ''); videoEl.muted = true; videoEl.srcObject = stream; await videoEl.play();
  const cv = document.createElement('canvas'), cx = cv.getContext('2d', { willReadFrequently: true });
  try {
    while (!signal?.aborted) {
      if (videoEl.videoWidth) {
        if (native) { try { const c = await native.detect(videoEl); if (c[0]) return c[0].rawValue; } catch { /* fall through to jsQR */ } }
        if (!native || window.jsQR) {
          const scale = Math.min(1, 720 / videoEl.videoWidth); cv.width = Math.round(videoEl.videoWidth * scale); cv.height = Math.round(videoEl.videoHeight * scale);
          cx.drawImage(videoEl, 0, 0, cv.width, cv.height);
          const v = window.jsQR && window.jsQR(cx.getImageData(0, 0, cv.width, cv.height).data, cv.width, cv.height, { inversionAttempts: 'dontInvert' });
          if (v?.data) return v.data;
        }
      }
      await new Promise((r) => setTimeout(r, 200));
    }
  } finally { stream.getTracks().forEach((t) => t.stop()); videoEl.srcObject = null; }
  return null;
}

/** Read a QR from a photo (camera app / gallery): works even when live video is blocked. */
export async function scanFile(file) {
  const bmp = await createImageBitmap(file);
  for (const max of [1600, 1000, 600]) { // several scales: very large photos can defeat the finder pattern
    const s = Math.min(1, max / Math.max(bmp.width, bmp.height)); const w = Math.round(bmp.width * s), h = Math.round(bmp.height * s);
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(bmp, 0, 0, w, h);
    const v = await decodeImageData(cx.getImageData(0, 0, w, h).data, w, h); if (v) return v;
  }
  return null;
}
