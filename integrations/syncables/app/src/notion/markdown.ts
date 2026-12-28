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
 *
 * Atomic takes plain Markdown (CommonMark, GFM tables, `> [!NOTE]`), and
 * keeps any tag as literal text. `fromNotion` turns Notion's tags into that
 * before a body is stored, and `toNotion` writes a note back as a callout.
 * Neither is lossless, which is why a page is only written back when the
 * body Atomic holds equals what Notion sent (see `syncBodies`).
 */
import { isPlainObject } from '../util.js';

export interface PageMarkdown {
  markdown: string;
  /** Blocks that could not be fetched remain as `<unknown>` tags. */
  hasUnknown: boolean;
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
    queue.push(...unknownIds(part.body));
  }

  return {
    markdown,
    hasUnknown: hasUnknownTag(markdown),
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

/**
 * Whether a stored document still points at a file Notion hosts: as an image,
 * or as the link a server may keep in its place.
 */
export const holdsHostedFile = (markdown: string): boolean =>
  fileUrls(markdown).length > 0 ||
  [...markdown.matchAll(/\]\((https:\/\/[^)\s]+)\)/g)].some(match =>
    /[?&;]X-Amz-(?:Signature|Expires)=/.test(match[1]!),
  );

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

// ---- Notion's tags as plain Markdown ----

const TAG = /^<([A-Za-z][\w-]*)((?:\s[^<>]*?)?)\s*(\/?)>/;
const ATTRIBUTE = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const LINK_ATTRIBUTES = ['url', 'href', 'src', 'source'];
const FENCE = /^\s*(```|~~~)/;
/** Nested tags deeper than this stay as they are. */
const MAX_DEPTH = 40;

type Attributes = Map<string, string>;

/**
 * Looking for a closing tag costs the text that is searched. A page of
 * tags that never close would search the rest of it at every one, so the
 * work of one conversion is bounded; past the bound, tags stay as written.
 */
let work = 0;
const spend = (cost: number): boolean => (work -= cost) > 0;

function attributes(raw: string): Attributes {
  const found: Attributes = new Map();

  for (const match of raw.matchAll(ATTRIBUTE)) {
    const value = (match[2] ?? match[3] ?? '').replace(/&amp;/g, '&');
    const name = match[1]!.toLowerCase();
    if (value && !found.has(name)) found.set(name, value);
  }

  return found;
}

const first = (attrs: Attributes, names: string[]): string | undefined =>
  names.map(name => attrs.get(name)).find(Boolean);

const destination = (url: string): string =>
  url.replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29');

const link = (text: string, url: string): string =>
  `[${text.replace(/([[\]])/g, '\\$1')}](${destination(url)})`;

/** What a tag with no content still says: its label, linked when it points somewhere. */
function label(attrs: Attributes): string {
  const text = first(attrs, ['alt', 'title', 'name']);
  const href = first(attrs, LINK_ATTRIBUTES);

  return href ? link(text ?? href, href) : (text ?? '');
}

const image = (attrs: Attributes, title?: string): string => {
  const caption = title?.trim().replace(/"/g, "'");

  return `![${attrs.get('alt') ?? ''}](${destination(first(attrs, LINK_ATTRIBUTES)!)}${caption ? ` "${caption}"` : ''})`;
};

const isImage = (name: string, attrs: Attributes): boolean =>
  (name === 'img' || name === 'image') && !!first(attrs, LINK_ATTRIBUTES);

/**
 * Where the element opened just before `rest` closes: the offsets of its
 * `</name>` and of what follows. Counts nested elements of the same name.
 */
function findClose(rest: string, name: string): [number, number] | undefined {
  const pattern = new RegExp(`<${name}(?=[\\s>])[^<>]*?(/?)>|</${name}>`, 'gi');
  let depth = 1;

  for (const match of rest.matchAll(pattern)) {
    if (match[0].startsWith('</')) {
      depth -= 1;
      if (!depth) return [match.index, match.index + match[0].length];
    } else if (!match[1]) depth += 1;
  }

  return undefined;
}

const MARKS: Record<string, string> = {
  b: '**',
  strong: '**',
  i: '*',
  em: '*',
  s: '~~',
  del: '~~',
  strike: '~~',
};

/**
 * A line's tags as Markdown: a closed element is its content (a link when
 * the tag points somewhere, bold for `<b>` and so on), a self-closing one
 * its label. `<br>`, code spans and a tag that never closes stay as written.
 */
function inline(text: string, depth = 0): string {
  if (depth > MAX_DEPTH || !text.includes('<')) return text;
  let out = '';
  let at = 0;

  while (at < text.length) {
    const char = text[at]!;

    if (char === '\\') {
      out += text.slice(at, at + 2);
      at += 2;
      continue;
    }

    if (char === '`') {
      const ticks = /^`+/.exec(text.slice(at))![0];
      const end = text.indexOf(ticks, at + ticks.length);
      const stop = end < 0 ? at + ticks.length : end + ticks.length;
      out += text.slice(at, stop);
      at = stop;
      continue;
    }

    const tag = char === '<' ? TAG.exec(text.slice(at)) : null;
    const name = tag?.[1]!.toLowerCase();

    if (!tag || !name || name === 'br') {
      out += char;
      at += 1;
      continue;
    }

    const attrs = attributes(tag[2]!);
    const after = at + tag[0].length;

    if (tag[3]) {
      out += isImage(name, attrs)
        ? image(attrs, attrs.get('title'))
        : label(attrs);
      at = after;
      continue;
    }

    const close = spend(text.length - after)
      ? findClose(text.slice(after), tag[1]!)
      : undefined;

    if (!close) {
      out += char;
      at += 1;
      continue;
    }

    const raw = text.slice(after, after + close[0]);
    const href = first(attrs, LINK_ATTRIBUTES);
    const mark = MARKS[name];
    let inner = name === 'code' ? `\`${raw}\`` : inline(raw, depth + 1);
    if (mark && inner.trim()) inner = `${mark}${inner.trim()}${mark}`;
    if (isImage(name, attrs)) out += image(attrs, raw);
    else if (href)
      out += inner.trim() ? link(inner.trim(), href) : label(attrs);
    else out += inner;
    at = after + close[1];
  }

  return out;
}

const indentOf = (line: string): string => /^[ \t]*/.exec(line)![0];

/** The lines without the indentation they all share. */
function dedent(lines: string[]): string[] {
  const shared = Math.min(
    ...lines.filter(line => line.trim()).map(line => indentOf(line).length),
  );

  return Number.isFinite(shared)
    ? lines.map(line => line.slice(shared))
    : lines;
}

/** `<table><tr><td>` as a GFM pipe table; the first row is its header. */
function pipeTable(inner: string): string[] | undefined {
  const rows = [...inner.matchAll(/<tr(?:\s[^>]*)?>([\s\S]*?)<\/tr>/gi)]
    .map(row =>
      [
        ...row[1]!.matchAll(/<(?:td|th)(?:\s[^>]*)?>([\s\S]*?)<\/(?:td|th)>/gi),
      ].map(cell =>
        inline(cell[1]!.split(/\s+/).filter(Boolean).join(' ')).replace(
          /\|/g,
          '\\|',
        ),
      ),
    )
    .filter(cells => cells.length);
  if (!rows.length) return undefined;
  const width = Math.max(...rows.map(cells => cells.length));
  const line = (cells: string[]) =>
    `| ${Array.from({ length: width }, (_, i) => cells[i] ?? '').join(' | ')} |`;

  return [
    line(rows[0]!),
    line(Array.from({ length: width }, () => '---')),
    ...rows.slice(1).map(line),
  ];
}

const note = (lines: string[]): string[] => [
  '> [!NOTE]',
  ...lines.map(line => (line ? `> ${line}` : '>')),
];

function blocks(lines: string[], depth: number): string[] {
  const out: string[] = [];
  let fence: string | undefined;

  /** A block of its own, whatever stands next to it. */
  const block = (indent: string, made: string[]) => {
    if (!made.length) return;
    if (out.length && out.at(-1)!.trim()) out.push('');
    out.push(...made.map(line => (line ? indent + line : line)), '');
  };

  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at]!;
    const marker = FENCE.exec(line)?.[1];

    if (fence ? marker === fence : marker) {
      fence = fence ? undefined : marker;
      out.push(line);
      continue;
    }

    const trimmed = line.trim();
    const tag = fence || depth > MAX_DEPTH ? null : TAG.exec(trimmed);

    if (!tag) {
      out.push(fence ? line : inline(line));
      continue;
    }

    const indent = indentOf(line);
    const name = tag[1]!.toLowerCase();
    const attrs = attributes(tag[2]!);
    const rest = trimmed.slice(tag[0].length);

    // `<name …/>` alone on its line.
    if (tag[3] && !rest) {
      const made = isImage(name, attrs)
        ? image(attrs, attrs.get('title') ?? attrs.get('caption'))
        : label(attrs);
      block(indent, made ? [made] : []);
      continue;
    }

    // `<name …>text</name>` alone on its line.
    const close =
      tag[3] || !spend(rest.length) ? undefined : findClose(rest, tag[1]!);

    if (close && !rest.slice(close[1]).trim()) {
      const inner = rest.slice(0, close[0]).trim();
      const table = name === 'table' ? pipeTable(inner) : undefined;
      if (isImage(name, attrs)) block(indent, [image(attrs, inner)]);
      else if (table) block(indent, table);
      else if (name === 'callout') block(indent, note([inline(inner)]));
      else out.push(inline(line));
      continue;
    }

    // `<name …>` alone, closed on a later line.
    let end = -1;

    if (!tag[3] && !rest) {
      let open = 1;

      for (let later = at + 1; later < lines.length && end < 0; later += 1) {
        const text = lines[later]!.trim();
        if (!spend(text.length + 1)) break;
        const again = TAG.exec(text);
        if (
          again &&
          again[1]!.toLowerCase() === name &&
          !again[3] &&
          !findClose(text.slice(again[0].length), name)
        )
          open += 1;
        else if (text.toLowerCase() === `</${name}>` && !(open -= 1))
          end = later;
      }
    }

    if (end < 0) {
      out.push(inline(line));
      continue;
    }

    const inner = dedent(lines.slice(at + 1, end));
    const table = name === 'table' ? pipeTable(inner.join('\n')) : undefined;
    const pointer = name === 'callout' || name === 'table' ? '' : label(attrs);
    const content = table ?? blocks(inner, depth + 1);
    block(
      indent,
      name === 'callout'
        ? note(content)
        : [...(pointer ? [pointer, ''] : []), ...content],
    );
    at = end;
  }

  while (out.length && !out.at(-1)!.trim()) out.pop();

  return out;
}

/**
 * Notion-flavoured Markdown as plain Markdown. A callout becomes a note
 * (`> [!NOTE]`), an HTML table a pipe table, an image tag an image, a tag
 * that points somewhere a link, and any other element (`<toggle>`,
 * `<columns>`, `<span color>`) its content. A tag that never closes, and
 * anything in a code block, stays as written. No text is dropped.
 */
export function fromNotion(markdown: string): string {
  work = 1_000_000 + 16 * markdown.length;

  const text = markdown.replace(/\r\n/g, '\n');
  const body = text.replace(/\n+$/, '');

  return blocks(body.split('\n'), 0).join('\n') + text.slice(body.length);
}

/** Plain Markdown for Notion: a note (`> [!NOTE]`) is a callout there. */
export function toNotion(markdown: string): string {
  const out: string[] = [];
  let fence: string | undefined;
  const lines = markdown.split('\n');

  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at]!;
    const marker = FENCE.exec(line)?.[1];
    if (fence ? marker === fence : marker) fence = fence ? undefined : marker;

    if (fence || !/^>\s*\[!NOTE\]\s*$/i.test(line)) {
      out.push(line);
      continue;
    }

    out.push('<callout>');
    while (lines[at + 1]?.startsWith('>'))
      out.push(`\t${lines[(at += 1)]!.replace(/^> ?/, '')}`.trimEnd());
    out.push('</callout>');
  }

  return out.join('\n');
}
