// The desktop installers offered on /download. They are assets of the GitHub
// release `desktop-v<version>`: publish that release before the website that
// names it, or the links lead nowhere.
export const DESKTOP_VERSION = '0.4.0'

const asset = (file: string) =>
  `https://github.com/Nigraytony/cxmngr-glass/releases/download/desktop-v${DESKTOP_VERSION}/${file}`

export type DesktopSystem = 'mac' | 'windows'

export const DESKTOP_DOWNLOADS: Record<DesktopSystem, { label: string; needs: string; url: string }> = {
  mac: { label: 'Mac', needs: 'Apple chip (M1 or later)', url: asset(`CxMA-${DESKTOP_VERSION}-arm64.dmg`) },
  // GitHub replaces the spaces in "CxMA Setup x.y.z.exe" with dots.
  windows: { label: 'Windows', needs: 'Windows 10 or 11, 64-bit', url: asset(`CxMA.Setup.${DESKTOP_VERSION}.exe`) },
}

/** The visitor's computer, or null on phones, tablets and other systems. */
export function detectSystem(userAgent: string, touchPoints = 0): DesktopSystem | null {
  if (/iPhone|iPad|Android/i.test(userAgent)) return null
  // iPads present themselves as Macs, but have a touch screen.
  if (/Macintosh/.test(userAgent)) return touchPoints > 1 ? null : 'mac'
  return /Windows NT/.test(userAgent) ? 'windows' : null
}
