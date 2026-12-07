// @wc-ignore-file
/**
 * A JSON POST to an AtomicServer route that requires a version 2 request
 * signature (atomic-server#1832): `/plugin-release`, `/plugin-release-pin`,
 * `/plugin-run`, `/app-write`, `/bind-drive` and the others listed in
 * atomic-server's `docs/src/authentication.md`. Those routes answer 401 to a
 * version 1 signature, a session cookie, or a replayed signature, so this
 * signs every call anew with `@tomic/lib`'s `signRequest`, over the
 * method, the full URL and exactly the body string it sends.
 *
 * Shared by the plugin end-to-end specs.
 */
import { type Agent, signRequest } from '@tomic/lib';

export interface SignedPostResult {
  status: number;
  contentType: string;
  text: string;
  /** The body parsed as JSON, or `undefined` when it isn't JSON. */
  json: unknown;
}

export async function signedPost(
  agent: Agent,
  url: string,
  body: unknown,
): Promise<SignedPostResult> {
  const method = 'POST';
  const jsonBody = JSON.stringify(body);
  const headers = await signRequest(
    url,
    agent,
    { 'Content-Type': 'application/json' },
    { method, body: jsonBody },
  );
  const response = await fetch(url, { method, headers, body: jsonBody });
  const text = await response.text();
  let json: unknown;

  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }

  return {
    status: response.status,
    contentType: response.headers.get('content-type') ?? '',
    text,
    json,
  };
}
