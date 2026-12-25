// The second language the person across the table may switch to: a hotel
// receptionist who answers in English one moment and Japanese the next.

/** Written the way the language list writes codes, or with a region. */
function base(code: string): string {
  return (code.split('-')[0] ?? '').toLowerCase();
}

/**
 * The configured second language, when it adds anything to this conversation.
 * Null when none is chosen and when it is one of the two languages already in
 * the room, which happens as soon as the pair is changed after choosing it.
 */
export function secondGuestLanguage(
  configured: string | undefined,
  owner: string,
  guest: string,
): string | null {
  if (!configured || !owner || !guest) return null;
  const code = base(configured);
  return code === base(owner) || code === base(guest) ? null : configured;
}
