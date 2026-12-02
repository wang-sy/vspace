/** Only allow an in-site path after authentication. */
export function safeNext(next: string | undefined | null): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || /[\\\t\r\n]/.test(next)) return '/';
  return next;
}
