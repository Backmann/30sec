import {
  readBackupStatus,
  MIN_PLAUSIBLE_BYTES,
  STALE_AFTER_HOURS,
} from './backup-status';

/**
 * The lamp that used to be green no matter what.
 *
 * Every case here is a way the backup can be broken while the files still
 * look present from a distance — which is how a backup is usually discovered
 * to be broken: on the day it is needed.
 */
describe('what the admin screen may say about backups', () => {
  const NOW = Date.parse('2026-11-30T12:00:00Z');
  const hoursAgo = (n: number) => new Date(NOW - n * 3_600_000).toISOString();

  const good = (over: Record<string, unknown> = {}) =>
    JSON.stringify({
      ok: true,
      finishedAt: hoursAgo(9),
      bytes: 195_238,
      file: '30sec_20261130_030001.sql.gz.gpg',
      offsite: true,
      ...over,
    });

  it('says it does not know when nobody has written the file', () => {
    // The important half: "I do not know" is not "everything is fine".
    for (const nothing of [null, undefined, '', '   ']) {
      const report = readBackupStatus(nothing, NOW);
      expect(report.state).toBe('unknown');
      expect(report.ok).toBe(false);
    }
  });

  it('refuses to guess from a file it cannot parse', () => {
    for (const rubbish of ['{', 'null', '[]', 'не json']) {
      const report = readBackupStatus(rubbish, NOW);
      expect(report.state).toBe('unreadable');
      expect(report.ok).toBe(false);
    }
  });

  it('reports a fresh dump, and carries the facts the operator wants', () => {
    const report = readBackupStatus(good(), NOW);

    expect(report.ok).toBe(true);
    expect(report.state).toBe('fresh');
    expect(report.ageHours).toBe(9);
    expect(report.bytes).toBe(195_238);
    expect(report.file).toBe('30sec_20261130_030001.sql.gz.gpg');
    expect(report.note).toContain('9 ч назад');
  });

  it('goes red when a daily run has been missed', () => {
    const justInside = readBackupStatus(good({ finishedAt: hoursAgo(STALE_AFTER_HOURS - 1) }), NOW);
    expect(justInside.ok).toBe(true);

    const past = readBackupStatus(good({ finishedAt: hoursAgo(STALE_AFTER_HOURS + 1) }), NOW);
    expect(past.ok).toBe(false);
    expect(past.state).toBe('stale');
    expect(past.note).toContain('пропущен');
  });

  it('catches the dump that exists and is empty', () => {
    // pg_dump can fail and still leave a file. Size is what finds it, and the
    // server's own weekly verify checks the same thing for the same reason.
    const report = readBackupStatus(good({ bytes: MIN_PLAUSIBLE_BYTES - 1 }), NOW);
    expect(report.ok).toBe(false);
    expect(report.state).toBe('tiny');
  });

  it('believes the run when it says it failed, however recent it is', () => {
    const report = readBackupStatus(good({ ok: false, finishedAt: hoursAgo(0.2) }), NOW);
    expect(report.ok).toBe(false);
    expect(report.state).toBe('failed');
  });

  it('refuses a file with no time in it', () => {
    const report = readBackupStatus(good({ finishedAt: undefined }), NOW);
    expect(report.ok).toBe(false);
    expect(report.state).toBe('unreadable');

    const nonsense = readBackupStatus(good({ finishedAt: 'вчера' }), NOW);
    expect(nonsense.state).toBe('unreadable');
  });

  it('reads a backup from the future as "just now" rather than as fresh for days', () => {
    // A host clock an hour ahead must not become a negative age that then
    // passes every staleness check for the next day and a half.
    const report = readBackupStatus(good({ finishedAt: hoursAgo(-3) }), NOW);
    expect(report.ageHours).toBe(0);
    expect(report.ok).toBe(true);
  });

  it('says plainly when the copy off the server is not confirmed', () => {
    // The dump is fine, so the lamp stays green — but a backup that never
    // left the machine does not survive losing the machine, and the sentence
    // has to say so.
    const report = readBackupStatus(good({ offsite: false }), NOW);
    expect(report.ok).toBe(true);
    expect(report.note).toContain('НЕ подтверждена');

    // And the confirmed case must not accidentally read as the denial: "НЕ
    // подтверждена" contains "подтверждена", so only the absence of the "НЕ"
    // tells the two apart.
    expect(readBackupStatus(good({ offsite: true }), NOW).note).not.toContain('НЕ подтверждена');
  });
});
