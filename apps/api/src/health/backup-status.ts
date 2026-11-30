/**
 * What the admin screen is allowed to say about backups.
 *
 * It used to say `ok: true` unconditionally, with a note that the files live
 * on the host and the admin may check them over SSH. That is the worst answer
 * a lamp can give: green while nothing is checked tells the operator to stop
 * looking. The backups themselves turned out to be in good order — daily at
 * 03:00, encrypted, copied to the Storage Box and verified weekly — which
 * makes the lie gratuitous as well as dangerous: the truth was available and
 * the screen chose not to carry it.
 *
 * The API container cannot see the host's backup directory, and should not:
 * mounting the dumps into the application to read a timestamp would trade a
 * real secret for a cosmetic one. Instead a host-side script writes one small
 * JSON file — see scripts/write-backup-status.sh — and only that file is
 * mounted, read-only.
 *
 * This module is the whole decision, kept pure so every verdict below is
 * asserted rather than hoped for. Reading the file is the caller's job.
 */

export type BackupState =
  /** A dump of plausible size, recent enough. */
  | 'fresh'
  /** A dump, but older than a daily schedule can explain. */
  | 'stale'
  /** The run itself reported failure. */
  | 'failed'
  /** A dump so small it cannot be one — the classic silent breakage. */
  | 'tiny'
  /** The file is there and makes no sense. */
  | 'unreadable'
  /** Nobody has written the file. Not good news, and not bad news either. */
  | 'unknown';

export interface BackupReport {
  ok: boolean;
  state: BackupState;
  note: string;
  file?: string;
  bytes?: number;
  ageHours?: number;
  offsite?: boolean;
  finishedAt?: string;
}

/**
 * The dump runs daily at 03:00. Anything older than a day and a half means a
 * run was missed, whatever the reason — and the half is there so a slow night
 * does not cry wolf.
 */
export const STALE_AFTER_HOURS = 36;

/**
 * A gzipped, encrypted dump of this database is ~190 KB. A kilobyte is not a
 * dump; it is a pg_dump that failed and still wrote a header. The server's own
 * verify script learned to check the size for exactly this reason.
 */
export const MIN_PLAUSIBLE_BYTES = 1024;

interface RawStatus {
  ok?: unknown;
  finishedAt?: unknown;
  bytes?: unknown;
  file?: unknown;
  offsite?: unknown;
}

function hours(ms: number): number {
  return Math.round((ms / 3_600_000) * 10) / 10;
}

function megabytes(bytes: number): string {
  return `${Math.round((bytes / 1_048_576) * 100) / 100} МБ`;
}

/**
 * Turns the contents of the status file into what the screen may claim.
 *
 * `raw` is the file's text, or null when there is no file. `now` is passed in
 * rather than read from the clock so the verdicts can be tested.
 */
export function readBackupStatus(raw: string | null | undefined, now: number): BackupReport {
  if (raw == null || raw.trim() === '') {
    return {
      ok: false,
      state: 'unknown',
      note: 'нет сведений: статус бэкапа никто не записал',
    };
  }

  let parsed: RawStatus;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, state: 'unreadable', note: 'файл состояния бэкапа не читается' };
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, state: 'unreadable', note: 'файл состояния бэкапа не читается' };
  }

  const file = typeof parsed.file === 'string' ? parsed.file : undefined;
  const bytes = typeof parsed.bytes === 'number' && Number.isFinite(parsed.bytes) ? parsed.bytes : undefined;
  const offsite = typeof parsed.offsite === 'boolean' ? parsed.offsite : undefined;
  const finishedAt = typeof parsed.finishedAt === 'string' ? parsed.finishedAt : undefined;

  if (parsed.ok === false) {
    // The writer says why when it knows why ("no dump found"), and that
    // sentence is more use to the operator than a generic failure.
    const reason = typeof (parsed as any).reason === 'string' ? (parsed as any).reason : '';
    return {
      ok: false,
      state: 'failed',
      note: reason
        ? `бэкап не в порядке: ${reason}`
        : 'последний прогон бэкапа завершился ошибкой',
      file,
      bytes,
      offsite,
      finishedAt,
    };
  }

  const finishedMs = finishedAt ? Date.parse(finishedAt) : NaN;
  if (!Number.isFinite(finishedMs)) {
    return {
      ok: false,
      state: 'unreadable',
      note: 'в файле состояния нет времени последнего дампа',
      file,
      bytes,
      offsite,
    };
  }

  // A clock running ahead on the host must not read as a backup from the
  // future; it reads as "just now", which is the honest end of the error.
  const ageHours = Math.max(0, hours(now - finishedMs));
  const common = { file, bytes, offsite, finishedAt, ageHours };

  if (bytes !== undefined && bytes < MIN_PLAUSIBLE_BYTES) {
    return {
      ...common,
      ok: false,
      state: 'tiny',
      note: `дамп подозрительно мал: ${bytes} Б — это не дамп`,
    };
  }

  if (ageHours > STALE_AFTER_HOURS) {
    return {
      ...common,
      ok: false,
      state: 'stale',
      note: `последний дамп ${ageHours} ч назад — суточный прогон пропущен`,
    };
  }

  const size = bytes === undefined ? '' : `, ${megabytes(bytes)}`;
  const away =
    offsite === true
      ? ', копия вне сервера подтверждена'
      : offsite === false
        ? ', но копия вне сервера НЕ подтверждена'
        : '';

  return {
    ...common,
    ok: true,
    state: 'fresh',
    note: `последний дамп ${ageHours} ч назад${size}${away}`,
  };
}
