// Types for lankaqr.js — EMVCo / LankaQR static → dynamic payloads.

export interface Tlv { id: string; value: string }

export interface LankaQrInfo {
  merchant: string;
  city: string;
  mcc: string;
  currency: string;
  dynamic: boolean;
  amount: string | null;
  problems: string[];
  ok: boolean;
}

export function crc16(str: string): string;
export function parse(payload: string): Tlv[];
export function inspect(payload: string): LankaQrInfo;
export function withAmount(payload: string, amount: number): string;
