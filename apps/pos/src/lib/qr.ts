import qrcode from 'qrcode-generator';

// SVG markup for a QR code (rendered locally, works offline)
export function qrSvg(text: string, cellSize = 4): string {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  return q.createSvgTag({ cellSize, margin: 2, scalable: true });
}
