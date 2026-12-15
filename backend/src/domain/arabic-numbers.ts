/**
 * Deterministic parser for spoken Arabic numbers incl. Iraqi dialect ("مية وخمسين", "ميتين", "تلثمية", "الفين ونص", "مليون ونص").
 * No statistics, no LLM: the same words always give the same number, so amounts can be validated and shown for review.
 */
const DIGIT_MAP: Record<string, string> = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9', '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9' };

/** Normalise spelling variants so dialect/orthography differences map to one form. */
export function normalizeArabic(s: string): string {
  return s
    .replace(/[٠-٩۰-۹]/g, (d) => DIGIT_MAP[d])
    .replace(/[ً-ٰٟـ]/g, '')          // tashkeel, tatweel
    .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
    .replace(/٫/g, '.').replace(/[٬،,]/g, ',')
    .replace(/\s+/g, ' ').trim().toLowerCase();
}

const ONES: Record<string, number> = {
  صفر: 0, واحد: 1, وحده: 1, احد: 1, اثنين: 2, اثنان: 2, ثنين: 2, اثنتين: 2, ثلاثه: 3, ثلاث: 3, تلاثه: 3, تلاث: 3, ثلث: 3, اربعه: 4, اربع: 4, خمسه: 5, خمس: 5, سته: 6, ست: 6,
  سبعه: 7, سبع: 7, ثمانيه: 8, ثماني: 8, ثمان: 8, تمانيه: 8, تماني: 8, تسعه: 9, تسع: 9, عشره: 10, عشر: 10,
  حداشر: 11, احداشر: 11, اطناشر: 12, اثناشر: 12, ثلطاشر: 13, تلطاشر: 13, ثلثطاشر: 13, اربعطاشر: 14, خمسطاشر: 15, ستطاشر: 16, سبعطاشر: 17, ثمنطاشر: 18, تمنطاشر: 18, تسعطاشر: 19,
};
const TENS: Record<string, number> = { عشرين: 20, ثلاثين: 30, تلاثين: 30, اربعين: 40, خمسين: 50, ستين: 60, سبعين: 70, ثمانين: 80, تمانين: 80, تسعين: 90 };
const HUNDREDS: Record<string, number> = {
  ميه: 100, مئه: 100, مايه: 100, ميت: 100, مائه: 100, ميتين: 200, مئتين: 200, مائتين: 200, ميتان: 200, مئتان: 200,
  ثلاثميه: 300, ثلثميه: 300, تلثميه: 300, ثلاثمئه: 300, ثلاثمائه: 300, اربعميه: 400, ربعميه: 400, اربعمئه: 400, اربعمائه: 400, خمسميه: 500, خمسمئه: 500, خمسمائه: 500,
  ستميه: 600, ستمئه: 600, ستمائه: 600, سبعميه: 700, سبعمئه: 700, سبعمائه: 700, ثمنميه: 800, ثمانميه: 800, تمنميه: 800, تمانميه: 800, ثمانمائه: 800, تسعميه: 900, تسعمئه: 900, تسعمائه: 900,
};
const HUNDRED_WORDS = new Set(['ميه', 'مئه', 'مايه', 'ميت', 'مائه']);
// scale word -> [value, isDual]
const SCALES: Record<string, [number, boolean]> = {
  الف: [1e3, false], الفين: [1e3, true], الاف: [1e3, false], آلاف: [1e3, false],
  مليون: [1e6, false], مليونين: [1e6, true], ملايين: [1e6, false], مليار: [1e9, false], ملياران: [1e9, true], مليارين: [1e9, true], مليارات: [1e9, false],
};
const HALF = new Set(['نص', 'نصف']); const QUARTER = new Set(['ربع']);

export interface NumberSpan { value: number; start: number; end: number }   // token indexes [start, end)

const strip = (t: string) => (t.length > 2 && t.startsWith('و') && isNumberWordRaw(t.slice(1)) ? t.slice(1) : t);
function isNumberWordRaw(t: string) { return t in ONES || t in TENS || t in HUNDREDS || t in SCALES || HALF.has(t) || QUARTER.has(t) || /^\d+(\.\d+)?$/.test(t); }

/** Find the first maximal number phrase starting at or after `from`. Tokens must already be normalised. */
export function parseNumberFrom(tokens: string[], from = 0): NumberSpan | null {
  for (let i = from; i < tokens.length; i++) {
    const t0 = tokens[i];
    const t = t0 === 'و' ? t0 : strip(t0);
    if (!isNumberWordRaw(t) || HALF.has(t) || QUARTER.has(t)) continue;       // a bare "half" isn't an amount on its own
    let total = 0, current = 0, lastScale = 0, j = i, any = false;
    for (; j < tokens.length; j++) {
      let w = tokens[j];
      if (w === 'و') { if (any && j + 1 < tokens.length && isNumberWordRaw(strip(tokens[j + 1]))) continue; break; }
      w = strip(w);
      if (!isNumberWordRaw(w)) break;
      if (/^\d+(\.\d+)?$/.test(w)) { if (any && current !== 0 && !lastScale) break; current += Number(w); any = true; continue; }
      if (w in ONES) { current += ONES[w]; any = true; continue; }
      if (w in TENS) { current += TENS[w]; any = true; continue; }
      if (w in HUNDREDS) {
        if (HUNDRED_WORDS.has(w) && current >= 1 && current <= 9) current = current * 100;     // "ثلاث مية"
        else current += HUNDREDS[w];
        any = true; continue;
      }
      if (w in SCALES) {
        const [sv, dual] = SCALES[w];
        const mult = dual ? 2 : (current === 0 && !any ? 1 : current || 1);
        total += mult * sv; current = 0; lastScale = sv; any = true; continue;
      }
      if (HALF.has(w) || QUARTER.has(w)) {
        if (!lastScale) break;
        total += lastScale * (HALF.has(w) ? 0.5 : 0.25); lastScale = 0; any = true; j++; break;
      }
    }
    if (!any) continue;
    return { value: total + current, start: i, end: j };
  }
  return null;
}

export const tokenize = (s: string) => normalizeArabic(s).split(' ').filter(Boolean);
export function parseAllNumbers(tokens: string[]): NumberSpan[] {
  const out: NumberSpan[] = []; let i = 0;
  while (i < tokens.length) { const s = parseNumberFrom(tokens, i); if (!s) break; out.push(s); i = Math.max(s.end, i + 1); }
  return out;
}
