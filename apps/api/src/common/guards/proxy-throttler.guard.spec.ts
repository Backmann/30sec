import { ProxyThrottlerGuard } from './proxy-throttler.guard';

/**
 * Ключ ограничения частоты.
 *
 * Два провала, между которыми этот guard и стоит, тянут в противоположные
 * стороны, и проверять надо оба.
 *
 * Если ключ один для всех, лимит становится общим: пять неудачных входов
 * одного человека однажды заперли весь сайт, а бюджет запросов делила вся
 * комната — именно поэтому `RATE_LIMIT_LIMIT` пришлось поднять с 60 до 240.
 *
 * Если ключ берётся из заголовка, который клиент пишет сам, лимита нет вовсе:
 * можно выдавать новый ключ на каждый запрос. Это и было до правки — заголовок
 * шёл в ключ без всякой проверки.
 */
describe('ключ ограничения частоты', () => {
  // getTracker защищён; обращаемся как к члену класса, а не через as any на
  // весь guard — иначе опечатка в имени метода пройдёт молча.
  const tracker = (req: unknown) =>
    (new ProxyThrottlerGuard(null as any, null as any, null as any) as unknown as {
      getTracker(r: unknown): Promise<string>;
    }).getTracker(req);

  it('различает клиентов по X-Real-IP', async () => {
    await expect(tracker({ headers: { 'x-real-ip': '203.0.113.7' } })).resolves.toBe('203.0.113.7');
    await expect(tracker({ headers: { 'x-real-ip': '203.0.113.8' } })).resolves.toBe('203.0.113.8');
  });

  it('не даёт выдать себе новый ключ поддельным заголовком', async () => {
    const forged = await Promise.all(
      ['8.8.8.8', '1.1.1.1', '9.9.9.9'].map((fake) =>
        tracker({ headers: { 'cf-connecting-ip': fake, 'x-forwarded-for': fake }, ip: '203.0.113.7' }),
      ),
    );
    // Все три запроса — один клиент, значит один ключ.
    expect(new Set(forged).size).toBe(1);
    expect(forged[0]).toBe('203.0.113.7');
  });

  it('не делает ключом мусор произвольной длины', async () => {
    const key = await tracker({ headers: { 'x-real-ip': 'A'.repeat(100_000) }, ip: '203.0.113.7' });
    expect(key).toBe('203.0.113.7');
  });

  it('называет неизвестное неизвестным, а не пустой строкой', async () => {
    await expect(tracker({ headers: {} })).resolves.toBe('unknown');
  });
});
