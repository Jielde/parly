// Dates the interface shows inside a sentence ("available until …").

/** A calendar date as the data carries it: '2027-04-30'. */
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * A calendar date written out for a reader of `language`: '30 avril 2027',
 * '30. April 2027', '2027年4月30日'.
 *
 * The date is a day on the calendar, not a moment, so it is built and
 * formatted in UTC — in the phone's own zone '2027-04-30' would be the 29th
 * anywhere west of Greenwich. A value that is not a date, or an engine
 * without the formatter, gets the text back as it came: a machine date is
 * still better than none.
 */
export function formatLongDate(isoDate: string, language: string): string {
  const parts = ISO_DATE.exec(isoDate);
  if (!parts) return isoDate;
  const date = new Date(Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])));
  try {
    return new Intl.DateTimeFormat(language, {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      timeZone: 'UTC',
    }).format(date);
  } catch {
    return isoDate;
  }
}

/** A moment as the reader's clock and calendar show it: '25 décembre 21:08'.
 *  The year appears only when it is not this one. */
export function formatMoment(at: number, language: string, now: number = Date.now()): string {
  const date = new Date(at);
  const thisYear = date.getFullYear() === new Date(now).getFullYear();
  try {
    return new Intl.DateTimeFormat(language, {
      year: thisYear ? undefined : 'numeric',
      month: 'long',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 16).replace('T', ' ');
  }
}
