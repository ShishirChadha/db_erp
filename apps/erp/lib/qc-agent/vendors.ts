// Makers with no public update catalog: Auto Check / Troubleshoot use Windows
// Update for them and point the technician at the maker's own support page
// (most take the serial number to find the exact model's drivers).

export const VENDOR_LABEL: Record<string, string> = { lenovo: 'Lenovo', hp: 'HP', dell: 'Dell' }

const SUPPORT: { re: RegExp; name: string; url: string }[] = [
  { re: /asus/i, name: 'ASUS', url: 'https://www.asus.com/support/download-center/' },
  { re: /acer/i, name: 'Acer', url: 'https://www.acer.com/in-en/support/drivers-and-manuals' },
  { re: /micro-star|msi/i, name: 'MSI', url: 'https://www.msi.com/support/download' },
  { re: /samsung/i, name: 'Samsung', url: 'https://www.samsung.com/in/support/' },
  { re: /microsoft/i, name: 'Microsoft Surface', url: 'https://support.microsoft.com/surface' },
  { re: /toshiba|dynabook/i, name: 'Dynabook (Toshiba)', url: 'https://support.dynabook.com/' },
  { re: /fujitsu/i, name: 'Fujitsu', url: 'https://support.ts.fujitsu.com/' },
  { re: /lg electronics|^lg/i, name: 'LG', url: 'https://www.lg.com/in/support/software-firmware' },
  { re: /sony|vaio/i, name: 'VAIO', url: 'https://us.vaio.com/pages/support' },
  { re: /gigabyte|aorus/i, name: 'Gigabyte', url: 'https://www.gigabyte.com/Support' },
  { re: /intel/i, name: 'Intel', url: 'https://www.intel.com/content/www/us/en/support/detect.html' },
]

/** The maker's driver support page for a manufacturer string, if we know it. */
export function supportLink(manufacturer: string | null | undefined): { name: string; url: string } | null {
  const m = String(manufacturer || '')
  const hit = SUPPORT.find((s) => s.re.test(m))
  return hit ? { name: hit.name, url: hit.url } : null
}
