import { D, Decimal } from './money.js';
import { normalizeArabic, tokenize, parseNumberFrom, parseAllNumbers } from './arabic-numbers.js';

/**
 * Rule-based extraction of a business operation from a (speech-to-text) transcript in Arabic / Iraqi dialect.
 * The output is a DRAFT for human review. Arithmetic is done here with exact decimals — never by a language model —
 * and nothing is persisted as a financial record by this module.
 */
export type Intent = 'expense' | 'sale' | 'purchase' | 'receipt' | 'payment' | 'unknown';
export interface Ref { id: string; code: string; name_ar: string; unit_code?: string }
export interface VoiceCatalog { items: Ref[]; customers: Ref[]; suppliers: Ref[]; categories: { id: string; code: string; name_ar: string }[]; baseCurrency: string }

export interface VoiceDraft {
  intent: Intent;
  fields: Record<string, unknown>;
  missing: string[];
  questions: string[];
  arithmetic: Record<string, string>;
  matches: { items: Ref[]; customers: Ref[]; suppliers: Ref[]; categories: string[] };
  warnings: string[];
}

const INTENT_WORDS: [Intent, string[]][] = [
  ['sale', ['بعنا', 'بعت', 'بيع', 'مبيعات', 'بعناه', 'بعنالهم']],
  ['purchase', ['اشترينا', 'اشتريت', 'شرينا', 'شريت', 'شراء', 'مشتريات']],
  ['payment', ['سددنا', 'سدد', 'دفعنا للمورد', 'حولنا للمورد', 'دفعنا ل']],
  ['receipt', ['قبضنا', 'استلمنا من', 'استلمت من', 'وصلنا من', 'سدد لنا', 'سددلنا', 'دفع لنا']],
  ['expense', ['صرفنا', 'صرفت', 'مصروف', 'مصاريف', 'دفعنا', 'خرجنا', 'صرف']],
];
const CATEGORY_WORDS: Record<string, string[]> = {
  fuel: ['وقود', 'بنزين', 'كاز', 'كازويل', 'ديزل', 'مولده', 'مولد', 'نفط', 'زيت'],
  wages: ['رواتب', 'راتب', 'اجور', 'اجوره', 'اجره', 'عمال', 'يوميه', 'معاش'],
  maintenance: ['صيانه', 'تصليح', 'اصلاح', 'قطع غيار', 'ورشه'],
  transport: ['نقل', 'شحن', 'حمل', 'سياره', 'كرى', 'اجره نقل'],
  rent: ['ايجار', 'ايجاره', 'اجار'],
  admin: ['قرطاسيه', 'ادارهي', 'اداري', 'اتصالات', 'انترنت'],
};
const CURRENCY_WORDS: Record<string, string> = { دينار: 'IQD', دنانير: 'IQD', الف: '', دولار: 'USD', دولارات: 'USD', ريال: 'SAR', درهم: 'AED' };
const UNIT_WORDS: Record<string, { unit: 'kg' | 'ton'; factor: number }> = { كيلو: { unit: 'kg', factor: 1 }, كيلوغرام: { unit: 'kg', factor: 1 }, كغم: { unit: 'kg', factor: 1 }, كجم: { unit: 'kg', factor: 1 }, طن: { unit: 'ton', factor: 1000 }, اطنان: { unit: 'ton', factor: 1000 }, طنا: { unit: 'ton', factor: 1000 } };

const hasAny = (text: string, words: string[]) => words.some((w) => new RegExp(`(^| )${w.replace(/ /g, ' ')}( |$)`).test(text) || text.includes(w));

function detectIntent(text: string): Intent {
  // order matters: "بعنا ... واستلمنا نصف المبلغ" is a sale, not a receipt
  for (const [intent, words] of INTENT_WORDS) if (hasAny(text, words.map(normalizeArabic))) return intent;
  return 'unknown';
}

const stripAl = (w: string) => (w.startsWith('ال') && w.length > 3 ? w.slice(2) : w);
const NOISE = new Set(['شركه', 'مؤسسه', 'معمل', 'مكتب', 'السيد', 'ابو', 'مواد', 'خام']);
/** 0..1: share of the name's distinctive words heard in the transcript (exact substring = 1). */
function nameScore(text: string, name: string): number {
  const n = normalizeArabic(name);
  if (!n) return 0;
  if (text.includes(n)) return 1;
  const toks = n.split(' ').filter((t) => t.length > 2 && !NOISE.has(t));
  if (!toks.length) return 0;
  const words = new Set(text.split(' ').flatMap((w) => [w, stripAl(w)]));
  return toks.filter((t) => words.has(t) || words.has(stripAl(t))).length / toks.length;
}
/** Best-scoring references; several returned means the speaker was ambiguous and the UI must ask. */
function bestMatches<T extends { name_ar: string }>(text: string, refs: T[]): T[] {
  const scored = refs.map((r) => [r, nameScore(text, r.name_ar)] as const).filter(([, sc]) => sc > 0);
  if (!scored.length) return [];
  const top = Math.max(...scored.map(([, sc]) => sc));
  return scored.filter(([, sc]) => sc === top).map(([r]) => r);
}

/** Exact decimal helpers (no floats) */
const fmt = (d: Decimal) => d.toDecimalPlaces(4).toString();

export function extractDraft(transcript: string, cat: VoiceCatalog): VoiceDraft {
  const text = normalizeArabic(transcript);
  const tokens = tokenize(transcript);
  const intent = detectIntent(text);
  const draft: VoiceDraft = { intent, fields: {}, missing: [], questions: [], arithmetic: {}, matches: { items: [], customers: [], suppliers: [], categories: [] }, warnings: [] };
  const spans = parseAllNumbers(tokens);

  // currency (default: the plant's base currency)
  let currency = cat.baseCurrency;
  for (const t of tokens) if (CURRENCY_WORDS[t]) { currency = CURRENCY_WORDS[t]; break; }
  draft.fields.currency = currency;

  draft.matches.customers = bestMatches(text, cat.customers);
  draft.matches.suppliers = bestMatches(text, cat.suppliers);
  draft.matches.items = bestMatches(text, cat.items);

  const ask = (field: string, q: string) => { draft.missing.push(field); draft.questions.push(q); };

  if (intent === 'expense') {
    const amt = spans[0]?.value;
    if (amt == null) ask('amount', 'كم المبلغ؟'); else draft.fields.amount = fmt(D(amt));
    const scored = Object.entries(CATEGORY_WORDS).map(([code, ws]) => [code, ws.filter((w) => text.includes(normalizeArabic(w))).length] as const).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
    draft.matches.categories = scored.map(([c]) => c);
    if (!scored.length) ask('categoryCode', 'ما نوع المصروف؟ (وقود، أجور، صيانة، نقل، إيجار، إداري...)');
    else if (scored.length > 1 && scored[0][1] === scored[1][1]) { draft.fields.categoryCode = scored[0][0]; draft.warnings.push(`تصنيف غير محسوم: ${scored.map(([c]) => c).join(' / ')} — راجع التصنيف`); }
    else draft.fields.categoryCode = scored[0][0];
    // description = the transcript without the amount phrase / verbs
    draft.fields.description = transcript.trim().slice(0, 300);
    if (draft.fields.amount) draft.arithmetic = { amount: String(draft.fields.amount), currency };
    return finalize(draft);
  }

  if (intent === 'sale' || intent === 'purchase') {
    const party = intent === 'sale' ? draft.matches.customers : draft.matches.suppliers;
    if (party.length === 1) draft.fields[intent === 'sale' ? 'customerId' : 'supplierId'] = party[0].id;
    else if (party.length > 1) { ask(intent === 'sale' ? 'customerId' : 'supplierId', 'وجدت أكثر من اسم مطابق، أيهم تقصد؟'); }
    // quantity: number immediately followed by a unit word (or preceding the item name)
    let qtyKg: Decimal | null = null; let unitSpan = -1;
    for (let i = 0; i < tokens.length; i++) {
      const u = UNIT_WORDS[tokens[i]];
      if (!u) continue;
      // number just before the unit ("الفين كيلو") or just after ("كيلو ... ")
      const before = spans.find((s) => s.end === i || s.end === i - 0);
      const b = before ?? spans.find((s) => s.end === i);
      if (b) { qtyKg = D(b.value).times(u.factor); unitSpan = b.start; break; }
    }
    const item = draft.matches.items.length === 1 ? draft.matches.items[0] : null;
    if (!item) ask('itemId', draft.matches.items.length > 1 ? 'أي صنف تقصد؟' : 'ما الصنف؟');
    if (qtyKg == null) ask('qty', 'كم الكمية؟');
    // price: number after "بسعر" / "سعر"
    let price: Decimal | null = null;
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i] === 'بسعر' || tokens[i] === 'سعر' || tokens[i] === 'سعره' || (tokens[i].startsWith('ب') && tokens[i].length > 1 && /^\d/.test(tokens[i].slice(1)))) {
        const rest = tokens[i].length > 1 && tokens[i] !== 'بسعر' && tokens[i] !== 'سعر' && tokens[i] !== 'سعره' ? [tokens[i].slice(1), ...tokens.slice(i + 1)] : tokens.slice(i + 1);
        const p = parseNumberFrom(rest, 0);
        if (p && p.start <= 3) { price = D(p.value); break; }
      }
    }
    if (price == null) { const other = spans.filter((sp) => sp.start !== unitSpan); if (other.length && unitSpan >= 0) price = D(other[0].value); }
    if (price == null) ask('unitPrice', 'بكم سعر الوحدة؟');
    if (qtyKg != null) draft.fields.qtyKg = fmt(qtyKg);
    if (item) { draft.fields.itemId = item.id; draft.fields.itemName = item.name_ar; }
    if (price != null) draft.fields.unitPrice = fmt(price);

    // quantity in the item's own unit (kg/ton); the server never mixes units silently
    let qtyInUnit: Decimal | null = qtyKg;
    if (qtyKg != null && item?.unit_code === 'ton') qtyInUnit = qtyKg.div(1000);
    if (qtyInUnit != null) draft.fields.qty = fmt(qtyInUnit);
    let total: Decimal | null = null;
    if (qtyInUnit != null && price != null) {
      // price is quoted per kg unless the item itself is counted in tons
      const perUnit = item?.unit_code === 'ton' ? price : price;
      total = qtyInUnit.times(perUnit).toDecimalPlaces(4); draft.arithmetic.total = fmt(total);
    }
    // payment: "نص المبلغ", explicit amount after paid-verbs, or full cash
    const paidVerb = ['استلمنا', 'قبضنا', 'دفع', 'دفعوا', 'سددوا', 'سدد', 'دفعنا', 'كاش', 'نقد', 'نقدا'].some((w) => text.includes(w));
    let paid: Decimal | null = null;
    if (total) {
      if (/(نصف|نص) المبلغ|نصف القيمه|نص القيمه|(نصفه|نصه)/.test(text) && paidVerb) paid = total.div(2);
      else if (/(ربع) المبلغ/.test(text) && paidVerb) paid = total.div(4);
      else if (/(كامل|بالكامل|كله|كل المبلغ)/.test(text) && paidVerb) paid = total;
      else if (/(اجل|دين|بالدين|اجله)/.test(text) && !/كاش/.test(text)) paid = D(0);
      else {
        const pi = tokens.findIndex((t) => ['استلمنا', 'قبضنا', 'دفع', 'دفعوا', 'سددوا', 'دفعنا'].includes(t));
        if (pi >= 0) { const p = parseNumberFrom(tokens, pi + 1); if (p && p.start - pi <= 3) paid = D(p.value); }
        else if (/كاش|نقد/.test(text)) paid = total;
      }
    }
    if (paid != null && total) {
      if (paid.gt(total)) { draft.warnings.push('المبلغ المدفوع أكبر من الإجمالي'); paid = total; }
      draft.fields.paymentAmount = fmt(paid); draft.arithmetic.paid = fmt(paid); draft.arithmetic.remaining = fmt(total.minus(paid));
      draft.fields.paymentMethod = /تحويل|حواله/.test(text) ? 'transfer' : 'cash';
      if (paid.gt(0) && intent === 'sale') draft.questions.push('ما الصندوق الذي استُلم فيه المبلغ؟ (إن لم يُحدد يُستخدم الصندوق الافتراضي)');
      if (intent === 'sale' && total.minus(paid).gt(0) && !draft.fields.customerId && !draft.missing.includes('customerId')) ask('customerId', 'من العميل؟ (البيع الآجل يحتاج عميلاً)');
    } else if (total && intent === 'sale' && !draft.fields.customerId && !draft.missing.includes('customerId')) {
      ask('customerId', 'من العميل؟');
    }
    if (intent === 'purchase' && !draft.fields.supplierId && !draft.missing.includes('supplierId')) ask('supplierId', 'من المورد؟');
    return finalize(draft);
  }

  if (intent === 'receipt' || intent === 'payment') {
    const party = intent === 'receipt' ? draft.matches.customers : draft.matches.suppliers;
    if (party.length === 1) draft.fields[intent === 'receipt' ? 'customerId' : 'supplierId'] = party[0].id; else ask(intent === 'receipt' ? 'customerId' : 'supplierId', 'من هو الطرف؟');
    const amt = spans[0]?.value;
    if (amt == null) ask('amount', 'كم المبلغ؟'); else { draft.fields.amount = fmt(D(amt)); draft.arithmetic.amount = fmt(D(amt)); }
    return finalize(draft);
  }

  draft.questions.push('لم أفهم العملية. قل مثلاً: «صرفنا خمسين ألف وقود» أو «بعنا ألفين كيلو مطاط بسعر 850».');
  draft.missing.push('intent');
  return draft;
}

function finalize(d: VoiceDraft): VoiceDraft { d.missing = [...new Set(d.missing)]; return d; }
