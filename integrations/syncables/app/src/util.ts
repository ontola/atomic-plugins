// @wc-ignore-file
/** Small helpers the module used to import from `@tomic/lib` and the data browser. */

export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export const isLoopbackHost = (hostname: string) =>
  LOOPBACK.has(hostname) || hostname.endsWith('.localhost');

export const isHttpsOrLoopback = (url: URL) =>
  url.protocol === 'https:' ||
  (url.protocol === 'http:' && isLoopbackHost(url.hostname));

/** The part of a store resource `readStoredFlatSource` reads. */
export interface ReadableResource {
  error?: unknown;
  get(property: string): unknown;
}
