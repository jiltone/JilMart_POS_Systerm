import type { Product } from '../api/types';

export const product = (over: Partial<Product> = {}): Product => ({
  id: 1, barcode: '2001001004', name: 'Coca-Cola 330ml', category: 'Beverages', cost_price: 85, retail_price: 110,
  stock_quantity: 50, low_stock_threshold: 10, unit: 'can', is_weighed: 0, track_stock: 1, ...over,
});

export const carrot = (over: Partial<Product> = {}): Product =>
  product({ id: 7, barcode: '7001001001', name: 'Carrot 1kg', category: 'Produce', retail_price: 160, unit: 'kg', is_weighed: 1, ...over });
