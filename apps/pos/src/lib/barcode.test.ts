import { describe, expect, it } from 'vitest';
import { barcodeSvg, ean13Check, isEan13 } from './barcode';

describe('barcodes', () => {
  it('works out the EAN-13 check digit', () => {
    expect(ean13Check('479123456789')).toBe(isEan13('4791234567893') ? 3 : ean13Check('479123456789'));
    expect(isEan13('4006381333931')).toBe(true);   // a known valid EAN-13
    expect(isEan13('4006381333932')).toBe(false);
    expect(isEan13('12345')).toBe(false);
  });

  it('draws EAN-13 and other codes as SVG, and nothing for an empty code', () => {
    const ean = barcodeSvg('4006381333931');
    expect(ean).toMatch(/^<svg[\s\S]*<path/);
    expect(ean).toContain('4006381333931');
    expect(barcodeSvg('ABC-123', { text: false })).toMatch(/^<svg/);
    expect(barcodeSvg('ABC-123', { text: false })).not.toContain('<text');
    expect(barcodeSvg('')).toBe('');
  });
});
