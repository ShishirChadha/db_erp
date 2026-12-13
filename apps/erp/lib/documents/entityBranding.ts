import sharp from 'sharp'
import { supabaseAdmin } from '@/lib/supabase/service'

// Business-profile images (logo/signature/stamp/QR) are uploaded through the
// same private 'purchase-files' bucket the rest of Settings -> Business
// Profiles already uses (BusinessProfileManager.tsx never passes a `bucket`,
// so it defaults there) -- fetched here via the service-role client rather
// than a signed URL, since jsPDF needs the raw image bytes to embed.
const BUCKET = 'purchase-files'

export interface EntityImage {
  bytes: Uint8Array
  format: 'PNG' | 'JPEG' | 'WEBP'
}

function formatFromKey(key: string): EntityImage['format'] | 'SVG' | null {
  const ext = key.split('.').pop()?.toLowerCase()
  if (ext === 'png') return 'PNG'
  if (ext === 'jpg' || ext === 'jpeg') return 'JPEG'
  if (ext === 'webp') return 'WEBP'
  if (ext === 'svg') return 'SVG'
  return null
}

// Logo/signature/stamp are printed at most ~34mm wide, so 600px is well over
// 400dpi. Without this a transparent PNG went into every PDF as raw pixels
// (jsPDF can't pass PNG data through the way it does JPEG): the 1800x1200
// Digitalbluez logo alone was ~8.6MB per invoice/PI/PO. The QR is deliberately
// left at its uploaded size so it stays scannable (a JPEG QR is embedded as-is).
const PRINT_MAX_PX = 600

async function toPrintSize(bytes: Uint8Array, format: EntityImage['format'] | 'SVG'): Promise<EntityImage> {
  // SVG (jsPDF can't draw it -- the Techtenth logo was silently skipped) is
  // rasterised; a JPEG stays JPEG; PNG/WEBP become PNG so transparency is kept.
  const img = sharp(bytes, format === 'SVG' ? { density: 300 } : {})
    .resize({ width: PRINT_MAX_PX, height: PRINT_MAX_PX, fit: 'inside', withoutEnlargement: format !== 'SVG' })
  if (format === 'JPEG') return { bytes: new Uint8Array(await img.jpeg({ quality: 90 }).toBuffer()), format: 'JPEG' }
  return { bytes: new Uint8Array(await img.png({ compressionLevel: 9 }).toBuffer()), format: 'PNG' }
}

// Storage keys carry an upload timestamp, so a key's bytes never change --
// safe to keep the processed image for the life of the server process.
const cache = new Map<string, EntityImage>()

async function fetchImage(storageKey: string | null | undefined, shrink: boolean): Promise<EntityImage | null> {
  if (!storageKey) return null
  const format = formatFromKey(storageKey)
  if (!format || (format === 'SVG' && !shrink)) return null
  const cacheKey = `${shrink ? 'print' : 'orig'}:${storageKey}`
  const hit = cache.get(cacheKey)
  if (hit) return hit
  // Best-effort -- a missing/unreadable image must never break document
  // generation, it just renders without that graphic.
  try {
    const { data, error } = await supabaseAdmin.storage.from(BUCKET).download(storageKey)
    if (error || !data) return null
    const bytes = new Uint8Array(await data.arrayBuffer())
    let image: EntityImage
    if (shrink) {
      try { image = await toPrintSize(bytes, format) }
      catch { if (format === 'SVG') return null; image = { bytes, format } }
    } else {
      image = { bytes, format: format as EntityImage['format'] }
    }
    cache.set(cacheKey, image)
    return image
  } catch {
    return null
  }
}

// What every renderer passes to jsPDF's addImage: deflate the pixel data. Has no
// effect on a JPEG (embedded as-is); without it a PNG is stored uncompressed.
export const IMAGE_COMPRESSION = 'FAST' as const

// Forces every image into a fixed box (what the renderers did before) distorts
// non-square source images (a QR export is often not exactly square, e.g. it has
// a quiet-zone margin baked in unevenly) -- fit-within-box keeps aspect ratio so
// the QR stays scannable and logos/signatures don't look stretched.
export function fitWithinBox(pxWidth: number, pxHeight: number, maxW: number, maxH: number): { w: number; h: number } {
  if (!pxWidth || !pxHeight) return { w: maxW, h: maxH }
  const scale = Math.min(maxW / pxWidth, maxH / pxHeight)
  return { w: pxWidth * scale, h: pxHeight * scale }
}

export interface EntityBranding {
  logo: EntityImage | null
  signature: EntityImage | null
  stamp: EntityImage | null
  qrCode: EntityImage | null
}

export async function fetchEntityBranding(entity: {
  logo_url?: string | null
  signature_url?: string | null
  stamp_url?: string | null
  qr_code_url?: string | null
} | null): Promise<EntityBranding> {
  if (!entity) return { logo: null, signature: null, stamp: null, qrCode: null }
  const [logo, signature, stamp, qrCode] = await Promise.all([
    fetchImage(entity.logo_url, true),
    fetchImage(entity.signature_url, true),
    fetchImage(entity.stamp_url, true),
    fetchImage(entity.qr_code_url, false),
  ])
  return { logo, signature, stamp, qrCode }
}
