import { clientIp } from './client-ip';

/**
 * Какому адресу можно верить.
 *
 * Правило в проекте уже записано — в proxy-throttler.guard.ts, строки 12–18:
 * X-Forwarded-For nginx ДОПИСЫВАЕТ, поэтому первым в нём стоит то, что
 * прислал клиент; CF-Connecting-IP подделывается прямым подключением к
 * источнику. Доверять можно только X-Real-IP, который nginx ставит сам из
 * $remote_addr (docker/nginx/default.conf, строка 56).
 *
 * Две копии этого правила — в tracking.service.ts и feedback.controller.ts —
 * читают ровно запрещённые заголовки, и первыми. Последствия два: строка из
 * заголовка уходит в geoip.lookup() и дальше в ip-address@5.9.4, где две
 * записи об уязвимостях — «одна длинная строка останавливает процесс»; и
 * любой может записать себе в журнал сеансов любой адрес и любую страну.
 */
const req = (headers: Record<string, any>, rest: Record<string, any> = {}) =>
  ({ headers, ...rest }) as any;

describe('чей адрес мы записываем', () => {
  it('не верит CF-Connecting-IP от клиента', () => {
    expect(clientIp(req({ 'cf-connecting-ip': '8.8.8.8', 'x-real-ip': '203.0.113.7' })))
      .toBe('203.0.113.7');
  });

  it('не верит первому адресу в X-Forwarded-For', () => {
    expect(clientIp(req({ 'x-forwarded-for': '8.8.8.8, 203.0.113.7', 'x-real-ip': '203.0.113.7' })))
      .toBe('203.0.113.7');
  });

  it('не отдаёт наружу длинную строку из заголовка', () => {
    // Ровно та форма, на которой ip-address встаёт: двоеточие уводит разбор
    // на путь IPv6, а длина там ничем не ограничена.
    const bomb = '::' + '0'.repeat(50_000);
    expect(clientIp(req({ 'cf-connecting-ip': bomb }))).toBeNull();
    expect(clientIp(req({ 'x-forwarded-for': bomb }))).toBeNull();
    expect(clientIp(req({ 'x-real-ip': bomb }))).toBeNull();
  });

  it('отказывает в том, что вообще не адрес', () => {
    for (const junk of ['localhost', '1.2.3', '999.1.1.1', 'не адрес', '', '  ']) {
      expect(clientIp(req({ 'x-real-ip': junk }))).toBeNull();
    }
  });

  it('берёт X-Real-IP, когда он есть и он адрес', () => {
    expect(clientIp(req({ 'x-real-ip': '203.0.113.7' }))).toBe('203.0.113.7');
    expect(clientIp(req({ 'x-real-ip': '2a01:4f8:1c1e:cc23::1' }))).toBe('2a01:4f8:1c1e:cc23::1');
  });

  it('падает на адрес соединения, когда заголовка нет', () => {
    expect(clientIp(req({}, { ip: '203.0.113.7' }))).toBe('203.0.113.7');
    expect(clientIp(req({}, { socket: { remoteAddress: '203.0.113.7' } }))).toBe('203.0.113.7');
  });

  it('разворачивает IPv4, завёрнутый в IPv6', () => {
    // Node отдаёт именно так, когда слушает на двух стеках, а geoip-lite
    // такую форму не понимает и молча не находит страну.
    expect(clientIp(req({ 'x-real-ip': '::ffff:203.0.113.7' }))).toBe('203.0.113.7');
  });

  it('не берёт адрес с зоной', () => {
    // Идентификатор зоны — вторая из двух записей про остановку разбора.
    expect(clientIp(req({ 'x-real-ip': 'fe80::1%eth0' }))).toBeNull();
  });
});
