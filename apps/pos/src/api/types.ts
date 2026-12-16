// Shapes of the data the JilMart server sends and accepts.

export type Role = 'cashier' | 'supervisor' | 'admin';

export interface User { id: number; name: string; username?: string; role: Role }
export interface LoginUser { id: number; name: string; role: Role }

export interface Pack { id: number; name: string; qty: number; price: number | null }

export interface Product {
  id: number;
  barcode: string;
  name: string;
  category: string;
  cost_price: number;
  retail_price: number;
  stock_quantity: number;
  low_stock_threshold: number;
  unit: string;
  is_weighed: number;
  track_stock?: number;
  plu?: string | null;
  price_tiers?: string | null;       // wholesale prices, JSON [{min_qty, price}]
  price_changed_at?: string | null;
  supplier_id?: number | null;
  vat_exempt?: number;               // 1 = no VAT on it (not on tax invoices)
  // Present when the scan was a pack barcode or a scale label
  pack?: Pack;
  scale_qty?: number;
}

export interface QuickKey {
  id: number;
  product_id: number | null;
  name: string;
  price: number;
  color: string;
  position: number;
}

export type Settings = Record<string, string>;

export interface Customer {
  id: number;
  name: string;
  phone: string;
  points: number;
  visits?: number;
  credit_limit?: number;        // 0 = may not buy on credit
  credit_balance?: number;      // what they owe the shop
  credit_days?: number;
  account?: CreditAccount;
  // PDPA
  consent_at?: string | null;     // when they agreed we keep their details
  marketing_ok?: number;          // offers by SMS
  sms_opt_out?: number;           // no SMS at all
  erased_at?: string | null;
}

export interface TaxInvoiceLine { name: string; quantity: number; unit: string; unit_excl: number; value_excl: number; vat: number; total_incl: number }
export interface TaxInvoice {
  id: number; invoice_number: string; seq: number; transaction_id: number; receipt_number: string;
  buyer_name: string; buyer_address: string; buyer_tin: string | null;
  rate: number; value_excl: number; vat: number; total_incl: number;
  issued_at: string; supply_date: string; cashier_name: string | null; copy?: boolean;
  lines: TaxInvoiceLine[]; exempt_count: number;
  supplier: { name: string; address: string; tin: string; vat_number: string; phone: string };
}

export interface CreditAccount {
  limit: number; balance: number; available: number; days: number;
  owing_since: string | null; owing_days: number; overdue: boolean;
}

export interface LedgerRow {
  id: number; kind: 'SALE' | 'PAYMENT' | 'REFUND' | 'VOID' | 'ADJUST'; amount: number; balance_after: number;
  method: 'CASH' | 'CARD' | 'MOBILE' | null; reference: string | null; note: string | null;
  transaction_id: number | null; receipt_number?: string | null; cashier_name?: string | null; created_at: string;
}

export interface ShiftSummary {
  sales_count: number;
  gross_sales: number;
  expected_cash: number;
  [k: string]: unknown;
}
export interface Shift {
  id: number;
  cashier_id: number;
  opened_at: string;
  opening_float: number;
  status: 'OPEN' | 'CLOSED';
  summary?: ShiftSummary;
}

export interface TransactionItem {
  id: number;
  name: string;
  quantity: number;
  price_at_sale: number;
  discount_amount: number;
  promo_discount: number;
  promo_name: string | null;
  is_weighed?: number;
  pack_id?: number | null;
  refunded_qty?: number;
  list_price?: number | null;   // normal price when a wholesale price was charged
}

export interface Transaction {
  id: number;
  receipt_number: string;
  created_at: string;
  tax_rate?: number | null;
  taxable_amount?: number | null;
  cashier_name?: string;
  till?: string | null;
  status: string;
  subtotal: number;
  discount_applied: number;
  total_amount: number;
  tax_amount: number;
  payment_method: 'CASH' | 'CARD' | 'MOBILE' | 'SPLIT' | 'CREDIT';
  cash_given: number;
  change_given: number;
  card_amount: number;
  mobile_amount: number;
  credit_amount?: number;
  credit_balance_after?: number | null;
  voucher_amount?: number;
  voucher?: { code: string; balance: number } | null;
  refunded_amount: number;
  promo_savings: number;
  points_earned: number;
  points_redeemed: number;
  points_value: number;
  receipt_token?: string;
  customer?: Customer | null;
  items: TransactionItem[];
  void_reason?: string | null;
  refunds?: Refund[];
  offline?: boolean;            // made on this till while the server was unreachable
}

export type PaymentMethod = Transaction['payment_method'];

export interface RefundItem { transaction_item_id: number; product_id: number; name: string; quantity: number; amount: number; restock: number }
export interface Refund {
  id: number;
  refund_number: string;
  receipt_number?: string;
  amount: number;
  method: 'CASH' | 'CARD' | 'MOBILE' | 'CREDIT';
  reason: string;
  cashier_name?: string;
  created_at: string;
  items?: RefundItem[];
}

export interface ZSummary {
  sales_count: number; gross_sales: number; discounts: number; tax: number; net_sales: number;
  cash_sales: number; card_sales: number; mobile_sales: number; card_count?: number; mobile_count?: number;
  voids: { count: number; total: number };
  refunds: { method: string; count: number; total: number }[];
  refund_total: number; cash_refunds: number; opening_float: number; expected_cash: number;
  credit_sales?: number; credit_count?: number;
  voucher_sales?: number;
  vouchers_sold?: { count: number; total: number; cash: number; card: number; mobile: number; free: number };
  credit_payments?: { count: number; total: number; cash: number; card: number; mobile: number };
  counted_cash?: number; variance?: number;
}
export interface ClosedShift extends Omit<Shift, 'summary'> { cashier_name: string; closed_at: string; notes: string; summary: ZSummary }

export interface PrinterInfo { id: string; name: string; host: string; port: number }

export interface Dashboard { lowStock: number; expiring: number }

export interface PaymentExtra {
  cash_given?: number;
  card_amount?: number;
  mobile_amount?: number;
  credit_amount?: number;
  voucher_code?: string;
  voucher_amount?: number;
  payment_ref?: string;
  card_last4?: string;
}

export interface Approval { approver_id: number; approver_pin: string }

export interface GiftVoucher {
  id: number; code: string; initial_value: number; balance: number; status: 'ACTIVE' | 'CANCELLED';
  expires_on: string | null; issued_to: string | null; note: string | null; issue_method: string | null; created_at: string;
  usable: boolean; reason: string | null;
}
