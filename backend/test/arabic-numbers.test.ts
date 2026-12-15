import { describe, it, expect } from 'vitest';
import { tokenize, parseNumberFrom, parseAllNumbers } from '../src/domain/arabic-numbers.js';

const n = (s: string) => parseNumberFrom(tokenize(s))?.value ?? null;

describe('spoken Arabic / Iraqi numbers', () => {
  it.each([
    ['خمسة وسبعين ألف', 75000], ['خمسه وسبعين الف', 75000], ['الف', 1000], ['الفين', 2000], ['ألفين', 2000], ['ثلاث آلاف', 3000],
    ['مية وخمسين', 150], ['ميتين', 200], ['تلثمية', 300], ['خمسمية وخمسين', 550], ['ثلاث مية', 300],
    ['مئتين وخمسين ألف', 250000], ['مليون', 1_000_000], ['مليونين', 2_000_000], ['مليون ونص', 1_500_000], ['ألفين ونص', 2500], ['ألف وربع', 1250],
    ['مليون ومئتين وخمسين ألف', 1_250_000], ['ثمانية وأربعين', 48], ['حداشر', 11], ['850', 850], ['٨٥٠', 850], ['خمسة', 5], ['عشرين ألف', 20000],
    ['تسعة آلاف وخمسمية', 9500], ['مليار', 1_000_000_000],
  ])('%s -> %i', (s, v) => { expect(n(s as string)).toBe(v); });
  it('finds numbers inside a sentence and ignores plain words', () => {
    const t = tokenize('صرفنا اليوم خمسة وسبعين ألف دينار وقود للمولدة');
    const span = parseNumberFrom(t)!; expect(span.value).toBe(75000); expect(t.slice(span.start, span.end).join(' ')).toBe('خمسه وسبعين الف');
    expect(parseNumberFrom(tokenize('وقود للمولدة'))).toBeNull();
    expect(parseAllNumbers(tokenize('الفين كيلو بسعر ٨٥٠')).map((x) => x.value)).toEqual([2000, 850]);
  });
  it('a lone "half" is not an amount', () => { expect(n('نص المبلغ')).toBeNull(); });
});
