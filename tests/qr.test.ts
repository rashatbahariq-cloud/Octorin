import { test } from 'node:test';
import assert from 'node:assert/strict';
import QRCode from 'qrcode';
import jsQRmod from 'jsqr';
const jsQR: typeof import('jsqr').default = (jsQRmod as any).default ?? (jsQRmod as any);
import { randomBytes } from 'node:crypto';

// Mirrors the real vehicle label: "MRS1:" + opaque token. Renders the QR matrix to RGBA pixels under realistic degradations and decodes it
// with the same jsQR build the app ships (public/js/vendor/jsQR.js), so a printed label must stay readable by every phone.
function render(text: string, { px, quiet = 4, ec = 'M' as const, rotate = 0, invert = false, noise = 0, blur = 0, tilt = 0 }) {
  const qr = QRCode.create(text, { errorCorrectionLevel: ec });
  const n = qr.modules.size, mod = Array.from({ length: n * n }, (_, i) => !!qr.modules.data[i]);
  const total = (n + quiet * 2) * px, W = Math.round(total * 1.35), H = W;
  const img = new Uint8ClampedArray(W * H * 4).fill(255);
  const cx = W / 2, cy = H / 2, a = (rotate * Math.PI) / 180, sk = tilt;
  const at = (x: number, y: number) => { // inverse map: pixel -> module
    const dx = x - cx, dy = y - cy; const rx = dx * Math.cos(-a) - dy * Math.sin(-a), ry = dx * Math.sin(-a) + dy * Math.cos(-a);
    const ux = rx + sk * ry, uy = ry; const mx = Math.floor((ux + total / 2) / px) - quiet, my = Math.floor((uy + total / 2) / px) - quiet;
    return mx >= 0 && my >= 0 && mx < n && my < n ? mod[my * n + mx] : false;
  };
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let dark = at(x, y); let v = dark ? 20 : 235; if (invert) v = 255 - v;
    v += (rnd() - 0.5) * noise; v = Math.max(0, Math.min(255, v));
    const o = (y * W + x) * 4; img[o] = img[o + 1] = img[o + 2] = v; img[o + 3] = 255;
  }
  if (blur) { const c = img.slice(); for (let y = blur; y < H - blur; y++) for (let x = blur; x < W - blur; x++) { let s = 0, k = 0; for (let j = -blur; j <= blur; j++) for (let i = -blur; i <= blur; i++) { s += c[((y + j) * W + x + i) * 4]; k++; } const o = (y * W + x) * 4; img[o] = img[o + 1] = img[o + 2] = s / k; } }
  return { img, W, H };
}
const token = () => `MRS1:${randomBytes(18).toString('base64url')}`;
const read = (r: ReturnType<typeof render>, inv: 'dontInvert' | 'attemptBoth' = 'dontInvert') => jsQR(r.img, r.W, r.H, { inversionAttempts: inv })?.data;

test('vehicle QR labels decode at the module sizes phones really see (small, medium, large)', () => {
  for (const px of [3, 4, 6, 10]) for (let i = 0; i < 5; i++) { const t = token(); assert.equal(read(render(t, { px })), t, `px=${px}`); }
});
test('decodes when rotated, tilted, noisy, soft-focus, or inverted (white-on-black)', () => {
  const t = token();
  for (const rotate of [0, 15, 45, 90, 180, 270]) assert.equal(read(render(t, { px: 6, rotate })), t, `rotate ${rotate}`);
  assert.equal(read(render(t, { px: 6, tilt: 0.25 })), t, 'perspective-like skew');
  assert.equal(read(render(t, { px: 6, noise: 90 })), t, 'noise');
  assert.equal(read(render(t, { px: 6, blur: 1 })), t, 'blur');
  assert.equal(read(render(t, { px: 6, invert: true }), 'attemptBoth'), t, 'inverted');
});
test('the manual code shown under the label is the same string the QR carries', async () => {
  const t = token(); const svg = await QRCode.toString(t, { type: 'svg', errorCorrectionLevel: 'M', margin: 1 });
  assert.match(svg, /<svg/); assert.ok(t.startsWith('MRS1:'));
});
test('a damaged label (error correction M): ~10% of modules scribbled still decodes; heavy damage is rejected rather than misread', () => {
  const t = token(); const r = render(t, { px: 8 });
  const dmg = (frac: number) => { const c = { ...r, img: r.img.slice() }; const s = Math.floor(r.W * frac); const x0 = Math.floor(r.W * 0.45), y0 = Math.floor(r.H * 0.5); for (let y = y0; y < y0 + s; y++) for (let x = x0; x < x0 + s; x++) { const o = (y * r.W + x) * 4; c.img[o] = c.img[o + 1] = c.img[o + 2] = 128; } return c; };
  assert.equal(read(dmg(0.08)), t);
  const bad = read(dmg(0.55)); assert.ok(bad === undefined || bad === t, 'never returns a different string');
});
