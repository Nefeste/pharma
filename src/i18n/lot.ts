/** Один формат номера для поиска в расчётном потоке и подписи в окне. */
export function lotCode(lang: 'ru' | 'en', y: number, m: number, n: number) {
  return `${lang === 'ru' ? 'П' : 'L'}-${String(y).padStart(2, '0')}${String(m).padStart(2, '0')}-${String(n).padStart(4, '0')}`;
}
