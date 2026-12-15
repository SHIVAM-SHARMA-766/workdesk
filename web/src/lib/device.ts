// "Chrome on Linux" from a browser's user-agent string. Order matters: most
// browsers also claim to be Chrome or Safari.
const BROWSERS: [RegExp, string][] = [
  [/Edg(e|A|iOS)?\//, 'Edge'], [/OPR\/|Opera/, 'Opera'], [/SamsungBrowser\//, 'Samsung Internet'], [/Vivaldi\//, 'Vivaldi'],
  [/Firefox\/|FxiOS\//, 'Firefox'], [/HeadlessChrome\//, 'Headless Chrome'], [/Chrome\/|CriOS\/|Chromium\//, 'Chrome'], [/Safari\//, 'Safari'],
]
const SYSTEMS: [RegExp, string][] = [
  [/iPhone|iPod/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/Mac OS X|Macintosh/, 'Mac'], [/CrOS/, 'ChromeOS'], [/Linux|X11/, 'Linux'],
]

export function deviceName(ua: string): string {
  const b = BROWSERS.find(([re]) => re.test(ua))?.[1]
  const s = SYSTEMS.find(([re]) => re.test(ua))?.[1]
  return b && s ? `${b} on ${s}` : b ?? s ?? 'Unknown browser'
}

export const isMobile = (ua: string) => /iPhone|iPod|iPad|Android|Mobile/.test(ua)
