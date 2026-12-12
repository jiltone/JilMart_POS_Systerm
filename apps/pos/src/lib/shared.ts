// The pricing engine and LankaQR live in @jilmart/shared as CommonJS so the
// server can require them. Bundlers expose such modules either as the module
// itself or under `.default` — accept both.
import * as pricingModule from '@jilmart/shared/pricing';
import * as lankaQrModule from '@jilmart/shared/lankaqr';

type PricingApi = typeof import('@jilmart/shared/pricing');
type LankaQrApi = typeof import('@jilmart/shared/lankaqr');

const unwrap = <T,>(m: unknown): T => ((m as { default?: T }).default ?? m) as T;

export const Pricing = unwrap<PricingApi>(pricingModule);
export const LankaQR = unwrap<LankaQrApi>(lankaQrModule);
export type { Promotion, PricedLine } from '@jilmart/shared/pricing';
