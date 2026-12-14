// Fungible / quantity-only SKU categories -- tracked purely by quantity via
// stock_movements (trigger-synced sku_master.quantity_in_stock), with NO per-unit
// asset_ledger row (no serial/QC/warranty per unit). Everything else (LAP/DES/MON/
// TAB/...) is serialized: one asset_ledger row per physical unit, with its own
// asset number, serial, QC, and cost.
//
// This distinction drives the purchase flow: a serialized PO line reserves N asset
// numbers and creates N asset_ledger rows; a fungible line is a single quantity-based
// row that just moves stock on receipt. See docs/decisions.md.
// Also hardcoded in SQL: public_products, v_report_accessory_stock, reserve_order_items
// (see 20261214_battery_category_quantity_only.sql) -- update those too when adding one.
export const NON_SERIALIZED_CATEGORIES = ['RAM', 'SSD', 'CPU', 'GPU', 'KBD', 'MOUSE', 'ACC', 'ADP', 'BAT']

export function isSerializedCategory(category: string | null | undefined): boolean {
  return !!category && !NON_SERIALIZED_CATEGORIES.includes(category)
}

// Non-physical categories -- a service (labor, OS install, diagnostic fee, rental
// rate) is sellable exactly like an accessory (a real sku_master row, priced,
// itemized on invoices) but has no inventory at all: no quantity_in_stock to check
// or decrement, never purchased/received, never oversold. lib/sales-cart.ts skips
// both the stock-level check and the stock_movements insert for these categories.
export const NON_STOCK_CATEGORIES = ['SERVICE']

export function isStockTrackedCategory(category: string | null | undefined): boolean {
  return !!category && !NON_STOCK_CATEGORIES.includes(category)
}
