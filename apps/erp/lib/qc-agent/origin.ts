// The address a laptop being checked must reach. When the ERP is opened on a
// dev/office machine (localhost or a LAN IP), the laptop can't reach that, so
// the commands always point at the public ERP instead. Codes live in the same
// database either way.
export const PUBLIC_ERP_ORIGIN = 'https://erp.digitalbluez.com'

/** The ERP opened on this computer itself (the dev server) -- only this computer can reach it. */
export function isLocalhostOrigin(origin: string | undefined | null): boolean {
  try { const h = new URL(String(origin)).hostname; return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]' } catch { return false }
}

/**
 * Where the pen-drive WRITER (run on the computer making the pen drive) fetches
 * its files: the dev server itself when the line was made there (to test
 * unpushed changes on a pen drive), else the public ERP. The files' own baked-in
 * address is always the public ERP -- laptops can't reach a dev machine.
 */
export function writerFilesOrigin(origin: string | undefined | null): string {
  return isLocalhostOrigin(origin) ? String(origin).replace(/\/$/, '') : publicOrigin(origin)
}

export function publicOrigin(origin: string | undefined | null): string {
  try {
    const h = new URL(String(origin)).hostname
    if (h === 'localhost' || h.endsWith('.local') || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.)/.test(h) || h === '::1' || h === '[::1]') return PUBLIC_ERP_ORIGIN
    return String(origin).replace(/\/$/, '')
  } catch { return PUBLIC_ERP_ORIGIN }
}

/** The fixed Windows line, the same for every laptop. Keeps https:// because
 *  Windows PowerShell 5.1 (.NET Framework) won't follow the http->https 308. */
export function windowsCommand(origin: string | undefined | null): string {
  return `irm ${publicOrigin(origin)}/q/go | iex`
}

/** The Mac Terminal line, without the scheme (curl -L follows the https redirect). */
export function macCommand(origin: string): string {
  return `curl -L ${origin.replace(/^https?:\/\//, '')}/mac | bash`
}
