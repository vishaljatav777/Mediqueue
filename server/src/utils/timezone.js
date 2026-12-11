const CANONICAL_IANA_PATTERN = /^(UTC|[A-Za-z_]+\/[A-Za-z0-9_+-]+(\/[A-Za-z0-9_+-]+)?)$/;

export function isValidIanaTimeZone(timeZone) {
  if (typeof timeZone !== 'string') {
    return false;
  }
  const trimmed = timeZone.trim();
  if (!CANONICAL_IANA_PATTERN.test(trimmed)) {
    return false;
  }
  try {
    Intl.DateTimeFormat('en-CA', { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

export function formatQueueDate(date, timeZone) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new Error('Invalid Date passed to formatQueueDate');
  }
  if (!isValidIanaTimeZone(timeZone)) {
    throw new Error(`Invalid IANA timezone: ${timeZone}`);
  }
  return Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}
