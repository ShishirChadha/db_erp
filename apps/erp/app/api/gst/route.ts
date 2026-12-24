import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/auth/session';
import { stateCodeFromGstin, stateNameFromCode } from '@/lib/gstStateCodes';

// GST portal lookup through Apify's themineworks/gst-taxpayer-lookup
// (2026-12-24). It replaced mikolabs/gst, which Apify now blocks until the
// account grants it FULL access to the whole Apify account (403
// full-permission-actor-not-approved), so every lookup was failing. This one
// runs with limited permissions, reads the official GST portal, and costs
// about $0.009 a lookup (vs $0.02). Repeat lookups within 7 days are free.
const GST_ACTOR = 'themineworks~gst-taxpayer-lookup';
interface GSTResponseItem {
  _type?: string;
  found?: boolean;
  legalName?: string | null;
  tradeName?: string | null;
  status?: string | null;
  principalAddress?: string | null;
  error?: string | null;
}

// Very small in-process cache -- a GSTIN's registered details rarely change,
// and this avoids paying for a repeat lookup (e.g. the user re-opening the
// same customer's edit dialog) within a single server process's lifetime.
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const cache = new Map<string, { data: any; expiresAt: number }>();

// The Apify run takes 10-30 s.
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  // Any authenticated, active user may look up a GSTIN -- customer creation
  // (lightweight fields) is open to both roles, and this lookup never
  // touches cost/vendor/margin data.
  const sessionUser = await getSessionUser(request);
  if (!sessionUser) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const gst = request.nextUrl.searchParams.get('gst');
  if (!gst) {
    return NextResponse.json({ error: 'GST number required' }, { status: 400 });
  }

  // Basic format validation
  if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}[Z]{1}[0-9A-Z]{1}$/.test(gst)) {
    return NextResponse.json({ error: 'Invalid GST format' }, { status: 400 });
  }

  // The state code is encoded directly in the GSTIN itself (first two
  // digits) -- no need to trust the external lookup for this, and it's
  // available even if the lookup below fails.
  const stateCode = stateCodeFromGstin(gst);
  const state = stateNameFromCode(stateCode);

  const cached = cache.get(gst);
  if (cached && cached.expiresAt > Date.now()) {
    return NextResponse.json({ ...cached.data, state, state_code: stateCode });
  }

  const token = process.env.APIFY_API_TOKEN;
  if (!token) {
    console.error('APIFY_API_TOKEN is not set in environment variables');
    // Provider is down/unconfigured -- still return the state code we can
    // derive locally so the customer form isn't left completely empty.
    return NextResponse.json({ error: 'Server configuration error', state, state_code: stateCode }, { status: 500 });
  }

  try {
    // Apify's REST API directly (run, wait, return the dataset in one call):
    // the apify-client package can't be bundled by Turbopack ("Cannot find
    // module as expression is too dynamic", 2026-12-24), which broke every lookup.
    const res = await fetch(`https://api.apify.com/v2/acts/${GST_ACTOR}/run-sync-get-dataset-items?timeout=90`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ gstins: [gst], maxAttempts: 6, concurrency: 1, describeBusiness: false }),
      signal: AbortSignal.timeout(100_000),
    });
    if (!res.ok) throw new Error(`Apify answered HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    // The dataset ends with a "_type: summary" row; the lookup is the other one.
    const items = ((await res.json()) as GSTResponseItem[]).filter((it) => it && it._type !== 'summary');

    if (!items || items.length === 0) {
      return NextResponse.json({ error: 'No data found for this GST number', state, state_code: stateCode }, { status: 404 });
    }

    const data = items[0];
    if (data?.found && (data.tradeName || data.legalName)) {
      const result = {
        company_name: data.tradeName || data.legalName,
        status: data.status,
        address: data.principalAddress,
      };
      cache.set(gst, { data: result, expiresAt: Date.now() + CACHE_TTL_MS });
      return NextResponse.json({ ...result, state, state_code: stateCode });
    } else {
      console.error('GST lookup returned no taxpayer:', data?.error || data);
      return NextResponse.json({ error: data?.error ? `GST portal lookup failed: ${data.error}` : 'No taxpayer found for this GST number', state, state_code: stateCode }, { status: 404 });
    }
  } catch (error: any) {
    console.error('GST verification error:', error.message || error);
    return NextResponse.json({ error: 'Failed to verify GST', state, state_code: stateCode }, { status: 500 });
  }
}
