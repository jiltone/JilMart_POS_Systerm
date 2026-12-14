// Barcodes as SVG, for shelf labels, gift vouchers and receipts printed on a
// normal (Windows) printer. EAN-13 for 13-digit codes with a valid check digit
// (what scanners read best), Code 128 for anything else.

const EAN_L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const EAN_G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
const EAN_R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
const EAN_FIRST = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

export function ean13Check(d12: string): number {
  return (10 - (d12.split('').reduce((s, c, i) => s + Number(c) * (i % 2 ? 3 : 1), 0) % 10)) % 10;
}
export const isEan13 = (code: string) => /^\d{13}$/.test(code) && ean13Check(code.slice(0, 12)) === Number(code[12]);

// "1" = bar, "0" = space, one module each
function ean13Modules(code: string): string {
  const d = code.split('').map(Number);
  const parity = EAN_FIRST[d[0]];
  let m = '101';
  for (let i = 1; i <= 6; i++) m += (parity[i - 1] === 'L' ? EAN_L : EAN_G)[d[i]];
  m += '01010';
  for (let i = 7; i <= 12; i++) m += EAN_R[d[i]];
  return m + '101';
}

// Code 128 set B (all printable ASCII)
const C128 = [
  '11011001100', '11001101100', '11001100110', '10010011000', '10010001100', '10001001100', '10011001000', '10011000100', '10001100100', '11001001000',
  '11001000100', '11000100100', '10110011100', '10011011100', '10011001110', '10111001100', '10011101100', '10011100110', '11001110010', '11001011100',
  '11001001110', '11011100100', '11001110100', '11101101110', '11101001100', '11100101100', '11100100110', '11101100100', '11100110100', '11100110010',
  '11011011000', '11011000110', '11000110110', '10100011000', '10001011000', '10001000110', '10110001000', '10001101000', '10001100010', '11010001000',
  '11000101000', '11000100010', '10110111000', '10110001110', '10001101110', '10111011000', '10111000110', '10001110110', '11101110110', '11010001110',
  '11000101110', '11011101000', '11011100010', '11011101110', '11101011000', '11101000110', '11100010110', '11101101000', '11101100010', '11100011010',
  '11101111010', '11001000010', '11110001010', '10100110000', '10100001100', '10010110000', '10010000110', '10000101100', '10000100110', '10110010000',
  '10110000100', '10011010000', '10011000010', '10000110100', '10000110010', '11000010010', '11001010000', '11110111010', '11000010100', '10001111010',
  '10100111100', '10010111100', '10010011110', '10111100100', '10011110100', '10011110010', '11110100100', '11110010100', '11110010010', '11011011110',
  '11011110110', '11110110110', '10101111000', '10100011110', '10001011110', '10111101000', '10111100010', '11110101000', '11110100010', '10111011110',
  '10111101110', '11101011110', '11110101110', '11010000100', '11010010000', '11010011100', '1100011101011',
];
function code128Modules(text: string): string {
  const vals = [104, ...text.split('').map(c => Math.min(95, Math.max(0, c.charCodeAt(0) - 32)))];
  const check = vals.reduce((s, v, i) => s + v * (i || 1), 0) % 103;
  return [...vals, check, 106].map(v => C128[v]).join('');
}

// Bars as one SVG path. `height` in px of the bars; text under them.
export function barcodeSvg(code: string, { height = 40, module = 1.6, text = true }: { height?: number; module?: number; text?: boolean } = {}): string {
  const value = String(code || '').trim();
  if (!value) return '';
  const ean = isEan13(value);
  const modules = ean ? ean13Modules(value) : code128Modules(value.replace(/[^\x20-\x7e]/g, '?'));
  const quiet = 10 * module;
  const w = modules.length * module + quiet * 2;
  let path = '';
  for (let i = 0; i < modules.length;) {
    if (modules[i] !== '1') { i++; continue; }
    let j = i;
    while (modules[j] === '1') j++;
    path += `M${(quiet + i * module).toFixed(2)} 0h${((j - i) * module).toFixed(2)}v${height}h-${((j - i) * module).toFixed(2)}z`;
    i = j;
  }
  const label = ean ? `${value[0]}  ${value.slice(1, 7)}  ${value.slice(7)}` : value;
  const th = text ? 13 : 0;
  const esc = (s: string) => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w.toFixed(1)} ${height + th}" width="${w.toFixed(1)}" height="${height + th}" role="img" aria-label="Barcode ${esc(value)}">`
    + `<rect width="100%" height="100%" fill="#fff"/><path d="${path}" fill="#000"/>`
    + (text ? `<text x="${(w / 2).toFixed(1)}" y="${height + 11}" font-family="monospace" font-size="11" text-anchor="middle" fill="#000">${esc(label)}</text>` : '')
    + '</svg>';
}
