/** Integer -> Arabic words for amounts on invoices ("فقط ... لا غير"). Handles masculine counted nouns (dinar/riyal/dirham). */
const ones = ['', 'واحد', 'اثنان', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة', 'عشرة', 'أحد عشر', 'اثنا عشر', 'ثلاثة عشر', 'أربعة عشر', 'خمسة عشر', 'ستة عشر', 'سبعة عشر', 'ثمانية عشر', 'تسعة عشر'];
const tens = ['', '', 'عشرون', 'ثلاثون', 'أربعون', 'خمسون', 'ستون', 'سبعون', 'ثمانون', 'تسعون'];
const hundreds = ['', 'مائة', 'مائتان', 'ثلاثمائة', 'أربعمائة', 'خمسمائة', 'ستمائة', 'سبعمائة', 'ثمانمائة', 'تسعمائة'];

function below1000(n: number): string {
  const parts: string[] = [];
  const h = Math.floor(n / 100), r = n % 100;
  if (h) parts.push(hundreds[h]);
  if (r) {
    if (r < 20) parts.push(ones[r]);
    else { const t = Math.floor(r / 10), o = r % 10; parts.push(o ? `${ones[o]} و${tens[t]}` : tens[t]); }
  }
  return parts.join(' و');
}

const scales: { value: number; one: string; two: string; few: string; many: string }[] = [
  { value: 1e9, one: 'مليار', two: 'ملياران', few: 'مليارات', many: 'مليار' },
  { value: 1e6, one: 'مليون', two: 'مليونان', few: 'ملايين', many: 'مليون' },
  { value: 1e3, one: 'ألف', two: 'ألفان', few: 'آلاف', many: 'ألف' },
];

export function integerToArabicWords(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n >= 1e12) throw new RangeError('unsupported amount');
  if (n === 0) return 'صفر';
  const parts: string[] = [];
  let rest = n;
  for (const s of scales) {
    const q = Math.floor(rest / s.value);
    if (!q) continue;
    rest -= q * s.value;
    if (q === 1) parts.push(s.one);
    else if (q === 2) parts.push(s.two);
    else if (q <= 10) parts.push(`${below1000(q)} ${s.few}`);
    else parts.push(`${integerToArabicWords(q)} ${s.many}`);
  }
  if (rest) parts.push(below1000(rest));
  return parts.join(' و');
}

export function amountInWords(amount: string, currencyNameAr: string, minor = 0): string {
  const [i, f = ''] = amount.split('.');
  const whole = Number(i);
  let s = `فقط ${integerToArabicWords(whole)} ${currencyNameAr}`;
  if (minor > 0 && Number(f.padEnd(minor, '0').slice(0, minor)) > 0) s += ` و${Number(f.padEnd(minor, '0').slice(0, minor))}/${10 ** minor}`;
  return `${s} لا غير`;
}
