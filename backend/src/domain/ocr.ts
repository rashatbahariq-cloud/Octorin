import { Decimal, D } from './money.js';

/**
 * Deterministic parser for scale-display text produced by an OCR engine (on the phone or server).
 * It never "guesses" silently: it returns candidates and a flag so the review screen can show them to staff.
 * Handles Arabic-Indic / Persian digits, Arabic decimal separators, spaces between digits, units (kg/t/طن/كغم),
 * and typical indicator noise ("ST,GS,", "NET", "+", "kg").
 */
const DIGITS: Record<string, string> = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9' };

export interface ScaleReading { valueKg: Decimal | null; candidates: Decimal[]; unit: 'kg' | 'ton'; ambiguous: boolean; normalized: string }

export function parseScaleReading(raw: string): ScaleReading {
  let t = raw.replace(/[٠-٩۰-۹]/g, (d) => DIGITS[d]).replace(/[٫]/g, '.').replace(/[٬،]/g, ',');
  t = t.replace(/[Oo](?=\d)|(?<=\d)[Oo]/g, '0');                    // OCR confuses O/0 next to digits
  const unit: 'kg' | 'ton' = /\b(t|ton|tons|tonne)\b|طن/i.test(t) ? 'ton' : 'kg';
  // join digits split by single spaces ("1 234 . 5" / "1 2 3 4")
  t = t.replace(/(?<=\d) (?=\d)/g, '').replace(/(?<=\d) ?\. ?(?=\d)/g, '.');
  const m = t.match(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g) ?? [];
  const nums = m.map((s) => D(s.replace(/,/g, ''))).filter((n) => n.gte(0));
  const factor = unit === 'ton' ? D(1000) : D(1);
  const cands = nums.map((n) => n.times(factor));
  // the display value is usually the largest number on the screen (tare/limit labels are smaller or absent)
  const value = cands.length ? cands.reduce((a, b) => (b.gt(a) ? b : a)) : null;
  return { valueKg: value, candidates: cands, unit, ambiguous: cands.length !== 1, normalized: t.trim() };
}
