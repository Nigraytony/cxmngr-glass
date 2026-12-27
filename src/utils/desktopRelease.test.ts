import { describe, expect, it } from 'vitest'
import pkg from '../../package.json'
import { DESKTOP_DOWNLOADS, DESKTOP_VERSION, detectSystem } from './desktopRelease'

describe('desktop downloads', () => {
  it('offers the version the installers are built with', () => {
    expect(DESKTOP_VERSION).toBe(pkg.version)
    expect(DESKTOP_DOWNLOADS.mac.url).toContain(`/desktop-v${pkg.version}/CxMA-${pkg.version}-arm64.dmg`)
    expect(DESKTOP_DOWNLOADS.windows.url).toContain(`/desktop-v${pkg.version}/CxMA.Setup.${pkg.version}.exe`)
  })

  it('recognizes computers, and not phones or tablets', () => {
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'
    expect(detectSystem(mac)).toBe('mac')
    expect(detectSystem(mac, 5)).toBe(null)
    expect(detectSystem('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 10)).toBe('windows')
    expect(detectSystem('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)')).toBe(null)
    expect(detectSystem('Mozilla/5.0 (Linux; Android 16)')).toBe(null)
  })
})
