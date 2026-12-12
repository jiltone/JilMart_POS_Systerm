/* ── JilMart POS — LankaQR ─────────────────────────────────────────────────────
   LankaQR follows the EMVCo merchant-presented QR standard. A bank gives the
   shop a STATIC code (customer types the amount). From that payload we build a
   DYNAMIC code for each bill: point of initiation "12", the amount in tag 54,
   and a fresh CRC. Works in the browser (till, customer display) and in Node.
   ─────────────────────────────────────────────────────────────────────────── */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LankaQR = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF) as EMVCo requires
  function crc16(str) {
    let crc = 0xffff;
    for (let i = 0; i < str.length; i++) {
      crc ^= str.charCodeAt(i) << 8;
      for (let b = 0; b < 8; b++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
    return crc.toString(16).toUpperCase().padStart(4, '0');
  }

  function parse(payload) {
    const s = String(payload || '').trim();
    const tags = [];
    let i = 0;
    while (i < s.length) {
      const id = s.substr(i, 2), len = Number(s.substr(i + 2, 2));
      if (!/^\d{2}$/.test(id) || !Number.isInteger(len) || i + 4 + len > s.length) throw new Error('Not a valid EMV QR payload');
      tags.push({ id, value: s.substr(i + 4, len) });
      i += 4 + len;
    }
    return tags;
  }

  const tlv = (id, v) => id + String(v.length).padStart(2, '0') + v;

  // Checks a pasted static payload and returns what the till will show
  function inspect(payload) {
    const tags = parse(payload);
    const get = id => (tags.find(t => t.id === id) || {}).value;
    const problems = [];
    if (get('00') !== '01') problems.push('Does not start with an EMV payload header');
    const crc = get('63');
    if (!crc) problems.push('No CRC (tag 63)');
    else {
      const s = String(payload).trim();
      if (crc16(s.slice(0, -4)) !== crc.toUpperCase()) problems.push('CRC does not match — the text may be incomplete');
    }
    if (get('53') && get('53') !== '144') problems.push(`Currency is ${get('53')}, not LKR (144)`);
    if (get('58') && get('58') !== 'LK') problems.push(`Country is ${get('58')}, not LK`);
    const accounts = tags.filter(t => Number(t.id) >= 2 && Number(t.id) <= 51).length;
    if (!accounts) problems.push('No merchant account information found');
    return { merchant: get('59') || '', city: get('60') || '', mcc: get('52') || '', currency: get('53') || '',
             dynamic: get('01') === '12', amount: get('54') || null, problems, ok: problems.length === 0 };
  }

  // Static payload + amount -> dynamic payload for this bill
  function withAmount(payload, amount) {
    const amt = Number(amount);
    if (!(amt > 0)) throw new Error('Amount must be above 0');
    const tags = parse(payload).filter(t => !['01', '54', '63'].includes(t.id));
    tags.push({ id: '01', value: '12' }, { id: '54', value: amt.toFixed(2) });
    tags.sort((a, b) => Number(a.id) - Number(b.id));
    const body = tags.map(t => tlv(t.id, t.value)).join('') + '6304';
    return body + crc16(body);
  }

  return { crc16, parse, inspect, withAmount };
});
