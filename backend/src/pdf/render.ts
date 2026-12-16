import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import { config } from '../config.js';

const require = createRequire(import.meta.url);
const fontDir = path.dirname(require.resolve('@fontsource/noto-naskh-arabic/package.json')) + '/files';
const fontB64 = (w: number) => readFileSync(path.join(fontDir, `noto-naskh-arabic-arabic-${w}-normal.woff2`)).toString('base64');
let fontCss: string | null = null;
/** The Arabic font is embedded into every document, so output is identical on any server and on any phone viewer. */
export const embeddedFontCss = () => (fontCss ??= `
@font-face{font-family:'NotoNaskh';font-weight:400;src:url(data:font/woff2;base64,${fontB64(400)}) format('woff2');}
@font-face{font-family:'NotoNaskh';font-weight:700;src:url(data:font/woff2;base64,${fontB64(700)}) format('woff2');}`);

let browser: Browser | null = null;
async function getBrowser(): Promise<Browser> {
  if (browser?.isConnected()) return browser;
  browser = await chromium.launch({ headless: true, executablePath: config.chromiumPath, args: ['--no-sandbox', '--disable-gpu'] });
  return browser;
}
export async function closeBrowser() { if (browser) { await browser.close(); browser = null; } }

/** HTML (fully self-contained, no network) -> A4 PDF. */
export async function htmlToPdf(html: string, opts: { widthMm?: number } = {}): Promise<Buffer> {
  const b = await getBrowser();
  const ctx = await b.newContext({ javaScriptEnabled: false, offline: true });
  try {
    const page = await ctx.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(() => (document as any).fonts.ready).catch(() => {});
    if (opts.widthMm) {   // thermal roll: fixed width, height fitted to the content
      const h = await page.evaluate(() => Math.ceil(document.documentElement.scrollHeight));
      return Buffer.from(await page.pdf({ width: `${opts.widthMm}mm`, height: `${Math.ceil(h * 0.2646) + 6}mm`, printBackground: true, margin: { top: '2mm', bottom: '2mm', left: '2mm', right: '2mm' } }));
    }
    return Buffer.from(await page.pdf({ format: 'A4', printBackground: true, margin: { top: '12mm', bottom: '12mm', left: '10mm', right: '10mm' } }));
  } finally { await ctx.close(); }
}

export const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
