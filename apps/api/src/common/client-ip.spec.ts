// Подмена ровно для одного случая: нужно спросить, звали ли разбор, а не
// сколько он занял по часам. Остальные случаи работают с настоящей isIP.
jest.mock('node:net', () => {
  const real = jest.requireActual('node:net');
  return { ...real, isIP: jest.fn(real.isIP) };
});

import { isIP } from 'node:net';
import { clientIp } from './client-ip';

/**
 * Какому адресу можно верить.
 *
 * Правило в проекте уже было записано — в proxy-throttler.guard.ts: nginx
 * ДОПИСЫВАЕТ к X-Forwarded-For, поэтому первым в нём стоит то, что прислал
 * клиент; CF-Connecting-IP не вычищается перед проксированием и приходит от
 * клиента, если запрос добрался до источника другим путём. Доверять можно
 * только X-Real-IP: его ставит сам nginx из $remote_addr
 * (docker/nginx/default.conf, строка 56).
 *
 * Две рукописные копии рядом с этим правилом делали обратное. Этот набор
 * показан падающим против них — временный PR #48, 7 из 8 случаев, — и только
 * потом исправлен.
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

  it('не берёт подделку даже когда больше взять нечего', () => {
    // Важнее предыдущих двух: без X-Real-IP соблазн «ну хоть что-то» самый
    // сильный, а цена ошибки та же — выдуманный адрес в журнале.
    expect(clientIp(req({ 'cf-connecting-ip': '8.8.8.8' }))).toBeNull();
    expect(clientIp(req({ 'x-forwarded-for': '8.8.8.8' }))).toBeNull();
  });

  it('не отдаёт наружу длинную строку из заголовка', () => {
    // Ровно та форма, на которой ip-address встаёт: двоеточие уводит разбор
    // на путь IPv6, а длина там ничем не ограничена.
    const bomb = '::' + '0'.repeat(50_000);
    expect(clientIp(req({ 'cf-connecting-ip': bomb }))).toBeNull();
    expect(clientIp(req({ 'x-forwarded-for': bomb }))).toBeNull();
    expect(clientIp(req({ 'x-real-ip': bomb }))).toBeNull();
  });

  it('отказывает за длину раньше, чем начинает разбирать', () => {
    // Проверяется механизм, а не его временная тень.
    //
    // Первая версия этого случая мерила стенные часы и требовала меньше 5 мс.
    // Локально проходила, на общем бегунке CI упала (04.12.2026). Порог по
    // времени зависит от чужой нагрузки, то есть такой тест нестабилен по
    // природе — а нестабильный тест хуже отсутствующего: он учит не доверять
    // красному.
    //
    // Настоящее свойство, ради которого стоит ограничение длины: длинная
    // строка не доходит до разбора. Его и спрашиваем. Если однажды кто-то
    // уберёт ограничение и оставит одну isIP, этот случай покраснеет — и
    // покраснеет по делу, а не от загруженности машины.
    const huge = '::' + '0'.repeat(2_000_000);
    (isIP as jest.Mock).mockClear();

    expect(clientIp(req({ 'x-real-ip': huge }))).toBeNull();
    expect(isIP).not.toHaveBeenCalled();
  });

  it('до разбора доходит то, что на адрес похоже', () => {
    // Обратная сторона предыдущего: ограничение длины не должно оказаться
    // заглушкой, через которую не проходит вообще ничего.
    (isIP as jest.Mock).mockClear();

    expect(clientIp(req({ 'x-real-ip': '203.0.113.7' }))).toBe('203.0.113.7');
    expect(isIP).toHaveBeenCalledWith('203.0.113.7');
  });

  it('отказывает в том, что вообще не адрес', () => {
    for (const junk of ['localhost', '1.2.3', '999.1.1.1', 'не адрес', '', '  ', '0x7f.1', '2130706433']) {
      expect(clientIp(req({ 'x-real-ip': junk }))).toBeNull();
    }
  });

  it('берёт X-Real-IP, когда он есть и он адрес', () => {
    expect(clientIp(req({ 'x-real-ip': '203.0.113.7' }))).toBe('203.0.113.7');
    expect(clientIp(req({ 'x-real-ip': '2a01:4f8:1c1e:cc23::1' }))).toBe('2a01:4f8:1c1e:cc23::1');
    expect(clientIp(req({ 'x-real-ip': '  203.0.113.7  ' }))).toBe('203.0.113.7');
  });

  it('берёт первый, когда заголовок пришёл списком', () => {
    expect(clientIp(req({ 'x-real-ip': ['203.0.113.7', '8.8.8.8'] }))).toBe('203.0.113.7');
  });

  it('падает на адрес соединения, когда заголовка нет', () => {
    expect(clientIp(req({}, { ip: '203.0.113.7' }))).toBe('203.0.113.7');
    expect(clientIp(req({}, { socket: { remoteAddress: '203.0.113.7' } }))).toBe('203.0.113.7');
    expect(clientIp(req({}, { connection: { remoteAddress: '203.0.113.7' } }))).toBe('203.0.113.7');
  });

  it('не падает на мусорном X-Real-IP, если соединение говорит правду', () => {
    // Негодный заголовок не должен стирать настоящий адрес сокета.
    expect(clientIp(req({ 'x-real-ip': 'localhost' }, { ip: '203.0.113.7' }))).toBe('203.0.113.7');
  });

  it('разворачивает IPv4, завёрнутый в IPv6', () => {
    // Node отдаёт именно так, когда слушает на двух стеках, а geoip-lite
    // такую форму не понимает и молча не находит страну.
    expect(clientIp(req({ 'x-real-ip': '::ffff:203.0.113.7' }))).toBe('203.0.113.7');
    expect(clientIp(req({}, { socket: { remoteAddress: '::ffff:203.0.113.7' } }))).toBe('203.0.113.7');
  });

  it('не берёт адрес с зоной', () => {
    // Идентификатор зоны — вторая из двух записей про остановку разбора.
    expect(clientIp(req({ 'x-real-ip': 'fe80::1%eth0' }))).toBeNull();
  });

  it('не спотыкается на запросе без головы и хвоста', () => {
    expect(clientIp(undefined)).toBeNull();
    expect(clientIp({})).toBeNull();
    expect(clientIp(req({}))).toBeNull();
    expect(clientIp(req({ 'x-real-ip': 12345 }))).toBeNull();
  });
});
