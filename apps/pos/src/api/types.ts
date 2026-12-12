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
}

export interface Transaction {
  id: number;
  receipt_number: string;
  created_at: string;
  cashier_name?: string;
  till?: string | null;
  status: string;
  subtotal: number;
  discount_applied: number;
  total_amount: number;
  tax_amount: number;
  payment_method: 'CASH' | 'CARD' | 'MOBILE' | 'SPLIT';
  cash_given: number;
  change_given: number;
  card_amount: number;
  mobile_amount: number;
  refunded_amount: number;
  promo_savings: number;
  points_earned: number;
  points_redeemed: number;
  points_value: number;
  receipt_token?: string;
  customer?: Customer;
  items: TransactionItem[];
}

export type PaymentMethod = Transaction['payment_method'];

export interface PaymentExtra {
  cash_given?: number;
  card_amount?: number;
  mobile_amount?: number;
  payment_ref?: string;
  card_last4?: string;
}

export interface Approval { approver_id: number; approver_pin: string }
