import { describe, expect, it } from 'vitest';
import { EscPos, parseScaleText, receiptBytes } from './printer';

const latin1 = (b: Uint8Array) => String.fromCharCode(...b);

describe('ESC/POS printing', () => {
  it('swaps box lines and other non-ASCII characters', () => {
    const s = latin1(new EscPos().text('──×—·ශ').bytes());
    expect(s).toContain('--x-.?');
  });

  it('prints a receipt with a CODE128 barcode, a QR, a cut and a drawer kick', () => {
    const s = latin1(receiptBytes('JilMart\nTOTAL (LKR):  100.00', { barcode: 'RCP-1', qr: 'https://x/r/abc', drawer: true }));
    expect(s.startsWith('\x1b@')).toBe(true);                         // reset
    expect(s).toContain('\x1bE\x01JilMart\n\x1bE\x00');                // first line bold
    expect(s).toContain('\x1bE\x01TOTAL (LKR):  100.00\n');           // total bold
    expect(s).toContain('\x1dkI\x07{BRCP-1');                          // CODE128, length 7
    expect(s).toContain('\x1d(k\x12\x001P0https://x/r/abc');           // QR data, length 15+3
    expect(s).toContain('\x1dVB\x00');                                 // cut
    expect(s.endsWith('\x1bp\x00\x19\xfa')).toBe(true);                // drawer last, after the cut
  });

  it('leaves the drawer shut when not asked', () => {
    expect(latin1(receiptBytes('x'))).not.toContain('\x1bp');
  });
});

describe('scale readings', () => {
  it('reads kg from common scale formats', () => {
    expect(parseScaleText('ST,GS,+  1.250kg\r\n')).toBe(1.25);
    expect(parseScaleText('  0.480\r\n  0.482\r\n')).toBe(0.482);      // last reading wins
    expect(parseScaleText('ST,NT, 750.0 g\r\n')).toBe(0.75);           // grams
  });

  it('explains what went wrong', () => {
    expect(() => parseScaleText('garbage')).toThrow(/No weight received/);
    expect(() => parseScaleText('ST,GS, 0.000kg')).toThrow(/Put the item on the scale/);
  });
});
