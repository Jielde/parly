// languageList — what the language picker shows, and in what order.
//
// Pure, so the ordering and the search can be tested without mounting a
// sheet. The picker used to group by script family ("Latin", "CJK",
// "Devanagari / Bengali"): categories that mean something to a typographer
// and put Japanese thirtieth of thirty-two. Now it is a short group of the
// languages this phone is likely to want, then one list in the alphabetical
// order of the reader's own language.

import type { Language } from '../../app/types';

export interface PickerRow {
  readonly language: Language;
  /** The language's name in the reader's language ("Japonais"). */
  readonly label: string;
}

export interface PickerList {
  /** The shortcuts, in the order they were asked for. Empty while searching. */
  readonly suggested: readonly PickerRow[];
  /** Every language on offer (the suggested ones included), sorted by label. */
  readonly all: readonly PickerRow[];
}

export interface PickerListInput {
  readonly languages: readonly Language[];
  /** Name of a language in the reader's language, if the interface has one. */
  readonly nameOf: (code: string) => string | undefined;
  /** The other speaker's language: never offered. */
  readonly excludeCode?: string;
  /** Codes to pin on top, most wanted first. Unknown, excluded and repeated
   *  codes are dropped, so callers can pass what they have. */
  readonly suggestedCodes: readonly string[];
  readonly filter: string;
  /** Language whose alphabetical order sorts the list. */
  readonly locale: string;
}

// Accents are not what anybody types into a search box: "francais" and
// "espanol" must find their language.
function searchKey(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}

function compareLabels(a: string, b: string, locale: string): number {
  try {
    return a.localeCompare(b, locale);
  } catch {
    // A locale tag the engine refuses must not cost the list its order.
    return a < b ? -1 : a > b ? 1 : 0;
  }
}

export function buildPickerList(input: PickerListInput): PickerList {
  const offered: readonly PickerRow[] = input.languages
    .filter(language => language.code !== input.excludeCode)
    .map(language => ({ language, label: input.nameOf(language.code) ?? language.name }));

  const needle = searchKey(input.filter);
  const matches = (row: PickerRow): boolean =>
    needle === '' ||
    searchKey(row.label).includes(needle) ||
    searchKey(row.language.name).includes(needle) ||
    searchKey(row.language.endonym).includes(needle) ||
    row.language.code === needle;

  const all = offered
    .filter(matches)
    .sort((a, b) => compareLabels(a.label, b.label, input.locale));

  // Shortcuts are for an untouched list; a search result is already short.
  if (needle !== '') return { suggested: [], all };

  const suggested: PickerRow[] = [];
  for (const code of input.suggestedCodes) {
    const row = offered.find(r => r.language.code === code);
    if (row && !suggested.includes(row)) suggested.push(row);
  }
  return { suggested, all };
}
