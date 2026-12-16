import QRCode from 'qrcode';

/** Tag-Length-Value encoding used by the Saudi (ZATCA phase-1) simplified-invoice QR; also a compact, scannable invoice summary elsewhere. */
export function tlv(fields: [number, string][]): string {
  return Buffer.concat(fields.map(([tag, v]) => { const b = Buffer.from(v, 'utf8'); return Buffer.concat([Buffer.from([tag, b.length]), b]); })).toString('base64');
}
export const invoiceTlv = (a: { seller: string; vatNumber: string; timestampIso: string; total: string; vat: string }) =>
  tlv([[1, a.seller], [2, a.vatNumber], [3, a.timestampIso], [4, a.total], [5, a.vat]]);
export const decodeTlv = (b64: string): Record<number, string> => {
  const b = Buffer.from(b64, 'base64'), out: Record<number, string> = {};
  for (let i = 0; i + 1 < b.length;) { const t = b[i], l = b[i + 1]; out[t] = b.subarray(i + 2, i + 2 + l).toString('utf8'); i += 2 + l; }
  return out;
};
/** Inline SVG (no network, no image decoding on the renderer). */
export async function qrSvg(text: string, px = 110): Promise<string> {
  const svg = await QRCode.toString(text, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' });
  return svg.replace('<svg ', `<svg width="${px}" height="${px}" `);
}
