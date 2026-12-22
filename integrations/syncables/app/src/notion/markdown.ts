// @wc-ignore-file
/**
 * A Notion page's content as Markdown (`GET /pages/{id}/markdown`,
 * Notion-flavored Markdown v2), and the files in it.
 *
 * - A page over Notion's record limit, or with blocks the connection may not
 *   see, comes back `truncated`, with an `<unknown url=".." />` tag per
 *   missing block and their ids in `unknown_block_ids`. Passing such an id to
 *   the same endpoint answers the block's subtree, or 404 when it is not
 *   shared. What can be fetched replaces its tag; what cannot stays a tag.
 * - The URL of a Notion-hosted image, file, video, audio or PDF is
 *   pre-signed and stops working about an hour after the read. `fileUrls`
 *   finds them, so the sync can copy each file into Atomic and point the
 *   Markdown there (`rewriteUrls`).
 *
 * A page whose Markdown still holds an `<unknown` tag is never written back:
 * replacing its content would delete the blocks behind the tags.
 */
import { isPlainObject } from '../util.js';

export interface PageMarkdown {
  markdown: string;
  /** Blocks that could not be fetched remain as `<unknown>` tags. */
  hasUnknown: boolean;
  /** Blocks Notion left out and a further read answered. */
  resolved: number;
  /** Blocks that stay unknown: not shared, or past the per-page cap. */
  unresolved: number;
}

export interface MarkdownRead {
  status: number;
  body: unknown;
}

/** The most unknown blocks fetched for one page, nested ones included. */
export const MAX_UNKNOWN_BLOCKS = 40;

const UNKNOWN_TAG = /<unknown\b[^>]*?\/?>(?:\s*<\/unknown>)?/g;

export const hasUnknownTag = (markdown: string): boolean =>
  /<unknown\b/.test(markdown);

const compact = (id: string): string => id.replace(/-/g, '').toLowerCase();

/**
 * Reads a page's Markdown, and the subtrees of the blocks Notion left out.
 * `read(id)` performs `GET /pages/{id}/markdown?markdown_version=v2`.
 */
export async function readPageMarkdown(
  pageId: string,
  read: (id: string) => Promise<MarkdownRead>,
): Promise<PageMarkdown> {
  const first = await read(pageId);
  if (first.status < 200 || first.status >= 300 || !isPlainObject(first.body))
    throw new Error(`The page content could not be read (${first.status})`);
  let markdown =
    typeof first.body.markdown === 'string' ? first.body.markdown : '';
  const queue = unknownIds(first.body);
  const seen = new Set<string>();
  let resolved = 0;
  let unresolved = 0;

  while (queue.length) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);

    if (seen.size > MAX_UNKNOWN_BLOCKS) {
      unresolved += 1;
      continue;
    }

    const part = await read(id);

    // 404 object_not_found: the block is not shared with the connection.
    if (part.status < 200 || part.status >= 300 || !isPlainObject(part.body)) {
      unresolved += 1;
      continue;
    }

    const text =
      typeof part.body.markdown === 'string' ? part.body.markdown : '';
    let placed = false;
    markdown = markdown.replace(UNKNOWN_TAG, tag => {
      if (placed || !compact(tag).includes(compact(id))) return tag;
      placed = true;

      return text;
    });
    // A tag that does not name its block: Notion's own example appends.
    if (!placed) markdown += (markdown.endsWith('\n') ? '\n' : '\n\n') + text;
    resolved += 1;
    queue.push(...unknownIds(part.body));
  }

  return {
    markdown,
    hasUnknown: hasUnknownTag(markdown),
    resolved,
    unresolved,
  };
}

function unknownIds(body: Record<string, unknown>): string[] {
  return Array.isArray(body.unknown_block_ids)
    ? body.unknown_block_ids.filter(
        (id): id is string => typeof id === 'string' && !!id,
      )
    : [];
}

/** Whether a URL is a file Notion hosts: pre-signed, so it expires. */
export function isNotionHosted(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;

    return (
      parsed.searchParams.has('X-Amz-Signature') ||
      parsed.searchParams.has('X-Amz-Expires') ||
      /(^|\.)(notion\.so|notion-static\.com|notionusercontent\.com)$/.test(
        parsed.hostname,
      )
    );
  } catch {
    return false;
  }
}

const IMAGE = /!\[[^\]]*\]\((https:\/\/[^)\s]+)\)/g;
const SOURCE =
  /<(?:file|video|audio|pdf|image)\b[^>]*?\bsource="(https:\/\/[^"]+)"/g;

/** The URLs of Notion-hosted files in a page's Markdown, each once. */
export function fileUrls(markdown: string): string[] {
  const found = new Set<string>();

  for (const pattern of [IMAGE, SOURCE])
    for (const match of markdown.matchAll(pattern)) {
      const url = match[1]!.replace(/&amp;/g, '&');
      if (isNotionHosted(url)) found.add(match[1]!);
    }

  return [...found];
}

/** The Markdown with each URL of `replacements` (as written in it) replaced. */
export function rewriteUrls(
  markdown: string,
  replacements: ReadonlyMap<string, string>,
): string {
  let out = markdown;
  for (const [from, to] of replacements) out = out.split(from).join(to);

  return out;
}

/**
 * The Markdown Atomic gets: an `<unknown>` tag becomes a link to the block
 * in Notion, so the page says where its missing part is.
 */
export function forAtomic(markdown: string): string {
  return markdown.replace(UNKNOWN_TAG, tag => {
    const url = /\burl="([^"]+)"/.exec(tag)?.[1];

    return url
      ? `[This part of the page is only available in Notion](${url})`
      : '*This part of the page is only available in Notion.*';
  });
}

/** A file name from a URL's path, for a file that names none. */
export function fileName(url: string): string {
  try {
    const last = new URL(url.replace(/&amp;/g, '&')).pathname
      .split('/')
      .filter(Boolean)
      .pop();

    return last ? decodeURIComponent(last) : 'file';
  } catch {
    return 'file';
  }
}

/** Markdown as compared across a round trip: line ends and outer blank lines aside. */
export const normalizeMarkdown = (markdown: string): string =>
  markdown
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
