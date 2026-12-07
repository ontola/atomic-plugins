/** Encode or decode a single RFC 6901 JSON Pointer token. */
export const escapePointer = (token: string): string =>
  token.replaceAll('~', '~0').replaceAll('/', '~1');

export const unescapePointer = (token: string): string =>
  token.replaceAll('~1', '/').replaceAll('~0', '~');
