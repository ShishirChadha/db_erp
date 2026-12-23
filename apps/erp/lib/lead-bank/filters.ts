import type { CampaignFilters } from './constants'

/** Campaign filters from a request body, cleaned to the shape draw_lead_batch / lead_contact_matches expect. */
export function cleanFilters(f: any): CampaignFilters {
  const arr = (v: unknown) => (Array.isArray(v) ? v.map(String).filter(Boolean).slice(0, 100) : [])
  const via = ['phone', 'mobile', 'email', 'any'].includes(f?.contact_via) ? f.contact_via : 'phone'
  return {
    locality_ids: arr(f?.locality_ids),
    category_ids: arr(f?.category_ids),
    sources: arr(f?.sources),
    size_est: arr(f?.size_est).filter((s) => ['micro', 'small', 'medium', 'large'].includes(s)),
    party_type: f?.party_type === 'business' || f?.party_type === 'individual' ? f.party_type : '',
    min_score: Math.max(0, Math.min(100, Number(f?.min_score) || 0)),
    contact_via: via,
    include_customers: !!f?.include_customers,
    customers_only: !!f?.customers_only,
  }
}
