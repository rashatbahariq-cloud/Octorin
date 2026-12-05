// QR scanning via the browser's BarcodeDetector when present; otherwise the UI falls back to manual code entry (never blocks fueling).
export const canScan = () => 'BarcodeDetector' in window && navigator.mediaDevices?.getUserMedia;
export async function scanOnce(videoEl, signal) {
  const det = new BarcodeDetector({ formats: ['qr_code'] });
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
  videoEl.srcObject = stream; await videoEl.play();
  try {
    while (!signal?.aborted) {
      const codes = await det.detect(videoEl);
      if (codes[0]) return codes[0].rawValue;
      await new Promise((r) => setTimeout(r, 250));
    }
  } finally { stream.getTracks().forEach((t) => t.stop()); }
  return null;
}
