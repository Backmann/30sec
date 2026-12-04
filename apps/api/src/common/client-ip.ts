/**
 * ВРЕМЕННАЯ ВЕТКА. Здесь дословная копия боевой логики из
 * tracking.service.ts (строки 91–102 на origin/main), чтобы проверить, что
 * тест ловит настоящий дефект, а не свою же реализацию.
 */
export function clientIp(req: any): string | null {
  const cf = req.headers['cf-connecting-ip'];
  if (cf) return Array.isArray(cf) ? cf[0] : cf;
  const xff = req.headers['x-forwarded-for'];
  if (xff) {
    const first = (Array.isArray(xff) ? xff[0] : xff).split(',')[0].trim();
    return first || null;
  }
  const xri = req.headers['x-real-ip'];
  if (xri) return Array.isArray(xri) ? xri[0] : xri;
  return req.ip || req.connection?.remoteAddress || null;
}
