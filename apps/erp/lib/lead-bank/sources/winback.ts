// Past customers whose last purchase was between `from` and `to` months ago
// come back as upgrade / trade-in / accessory / rental leads. The caller sees
// what they bought and when -- never cost.

import { supabaseAdmin } from '@/lib/supabase/service'
import type { IngestRow, LocalityRow } from '../server'
import { localityForPincode } from '../server'

export async function fetchWinback(monthsFrom: number, monthsTo: number, localities: LocalityRow[]): Promise<IngestRow[]> {
  const now = new Date()
  const newest = new Date(now); newest.setMonth(newest.getMonth() - monthsFrom)
  const oldest = new Date(now); oldest.setMonth(oldest.getMonth() - monthsTo)

  // Last sale per customer: pull sales in a wide window, newest first, keep the first per customer.
  const lastSale = new Map<string, { sale_date: string; item: string }>()
  const tooRecent = new Set<string>()
  let from = 0
  for (;;) {
    const { data, error } = await supabaseAdmin
      .from('sales')
      .select('customer_id, sale_date, brand, asset_description, sku')
      .not('customer_id', 'is', null)
      .eq('is_deleted', false)
      .gte('sale_date', oldest.toISOString().slice(0, 10))
      .order('sale_date', { ascending: false })
      .range(from, from + 999)
    if (error) throw new Error(error.message)
    for (const s of data || []) {
      const id = s.customer_id as string
      if (lastSale.has(id) || tooRecent.has(id)) continue
      if (s.sale_date > newest.toISOString().slice(0, 10)) { tooRecent.add(id); continue }
      lastSale.set(id, { sale_date: s.sale_date, item: [s.brand, s.asset_description || s.sku].filter(Boolean).join(' ').slice(0, 80) || 'an item' })
    }
    if (!data || data.length < 1000) break
    from += 1000
  }
  if (lastSale.size === 0) return []

  const ids = [...lastSale.keys()]
  const rows: IngestRow[] = []
  for (let i = 0; i < ids.length; i += 300) {
    const { data } = await supabaseAdmin
      .from('customers')
      .select('id, customer_name, company_name, contact_person, type, phone, email, address, city, pincode')
      .in('id', ids.slice(i, i + 300))
      .eq('is_deleted', false)
    for (const c of data || []) {
      const s = lastSale.get(c.id)!
      rows.push({
        name: c.company_name || c.customer_name,
        contact_person: c.contact_person || (c.company_name ? c.customer_name : null),
        phone: c.phone,
        email: c.email,
        address: c.address,
        pincode: c.pincode,
        city: c.city,
        locality_id: localityForPincode(localities, c.pincode)?.id || null,
        party_type: c.type === 'Individual' ? 'individual' : 'business',
        place_key: `cust:${c.id}`,
        existing_customer_id: c.id,
        consented: true,
        note: `Past customer · last bought ${s.item} on ${s.sale_date}`,
        url: `/dashboard/customers?open=${c.id}`,
      })
    }
  }
  return rows
}
