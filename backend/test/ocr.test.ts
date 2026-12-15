import { describe, it, expect } from 'vitest';
import { parseScaleReading } from '../src/domain/ocr.js';

const kg = (s: string) => parseScaleReading(s).valueKg?.toString() ?? null;

describe('scale display parser', () => {
  it('reads plain and noisy indicator text', () => {
    expect(kg('12480')).toBe('12480');
    expect(kg('ST,GS,  12 480 kg')).toBe('12480');
    expect(kg('NET + 8200.5 kg')).toBe('8200.5');
    expect(kg('1,250.75 kg')).toBe('1250.75');
  });
  it('handles Arabic-Indic digits, Arabic separators and units', () => {
    expect(kg('٤٢٨٠ كغم')).toBe('4280');
    expect(kg('١٢٫٥ طن')).toBe('12500');
    expect(kg('۱۲۳۴')).toBe('1234');
  });
  it('repairs O/0 confusion and split digits', () => {
    expect(kg('1O5O')).toBe('1050');
    expect(kg('1 2 3 4 . 5')).toBe('1234.5');
  });
  it('flags ambiguity instead of guessing silently, and returns null when nothing is readable', () => {
    const r = parseScaleReading('GROSS 12480   TARE 4280');
    expect(r.ambiguous).toBe(true); expect(r.candidates.length).toBe(2);
    expect(kg('E--')).toBeNull(); expect(parseScaleReading('---').ambiguous).toBe(true);
  });
});
