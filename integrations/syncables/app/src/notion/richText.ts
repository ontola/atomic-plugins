// @wc-ignore-file
/**
 * Notion rich text <-> inline Markdown.
 *
 * Notion answers a title or rich text value as an array of rich text objects
 * (`plain_text`, `annotations`, `href`), and takes the same shape on a write.
 * Atomic holds one Markdown string. Reading keeps bold, italic,
 * strikethrough, inline code and links. Writing parses that same subset back.
 *
 * Not everything survives: underline and colour have no Markdown, and a
 * mention or an inline equation is more than its text. `richTextIsLossy`
 * says so, and the sync never writes a value back over such a cell (see
 * `lens.ts`): the person's edit stays in Atomic and is reported.
 */

export interface RichTextItem {
  type?: string;
  plain_text?: string;
  href?: string | null;
  text?: { content?: string; link?: { url?: string } | null };
  annotations?: {
    bold?: boolean;
    italic?: boolean;
    strikethrough?: boolean;
    underline?: boolean;
    code?: boolean;
    color?: string;
  };
}

const items = (value: unknown): RichTextItem[] =>
  Array.isArray(value)
    ? value.filter(
        (item): item is RichTextItem => !!item && typeof item === 'object',
      )
    : [];

const textOf = (item: RichTextItem): string =>
  typeof item.plain_text === 'string'
    ? item.plain_text
    : typeof item.text?.content === 'string'
      ? item.text.content
      : '';

const hrefOf = (item: RichTextItem): string | undefined => {
  const href = item.href ?? item.text?.link?.url;

  return typeof href === 'string' && href ? href : undefined;
};

/** The text alone, as Notion shows it: for a title, which is a name. */
export function richTextToPlain(value: unknown): string {
  return items(value).map(textOf).join('');
}

// `<` only where it may open a tag: `a < b` and `<3` stay as they are.
const SPECIAL = /([\\`*_~[\]]|<(?![\s\d=]))/g;
const escapeText = (text: string): string => text.replace(SPECIAL, '\\$1');

/** Whether Markdown cannot hold this value in full. */
export function richTextIsLossy(value: unknown): boolean {
  return items(value).some(
    item =>
      (item.type !== undefined && item.type !== 'text') ||
      item.annotations?.underline === true ||
      (item.annotations?.color !== undefined &&
        item.annotations.color !== 'default'),
  );
}

/** Whether the text alone is all of this value: a title is held as that. */
export function isPlainText(value: unknown): boolean {
  return (
    !richTextIsLossy(value) &&
    items(value).every(
      item =>
        !hrefOf(item) && !Object.values(item.annotations ?? {}).includes(true),
    )
  );
}

/** Inline Markdown for a rich text value. */
export function richTextToMarkdown(value: unknown): string {
  return items(value)
    .map(item => {
      const raw = textOf(item);
      if (!raw) return '';
      const a = item.annotations ?? {};
      // Markers hug the text: `** bold **` is not bold in Markdown.
      const lead = /^\s*/.exec(raw)![0];
      const trail = raw.length > lead.length ? /\s*$/.exec(raw)![0] : '';
      const core = raw.slice(lead.length, raw.length - trail.length);
      if (!core) return raw;
      // Inline code cannot hold a backtick; such text stays plain.
      let out =
        a.code && !core.includes('`') ? '`' + core + '`' : escapeText(core);
      if (a.bold) out = `**${out}**`;
      if (a.italic) out = `*${out}*`;
      if (a.strikethrough) out = `~~${out}~~`;
      const href = hrefOf(item);
      if (href) out = `[${out}](${encodeLink(href)})`;

      return lead + out + trail;
    })
    .reduce(
      // `!` right before a link would make an image of it.
      (before, next) =>
        before.endsWith('!') && next.startsWith('[')
          ? before.slice(0, -1) + '\\!' + next
          : before + next,
      '',
    );
}

interface Style {
  bold?: true;
  italic?: true;
  strikethrough?: true;
  code?: true;
  href?: string;
}

/**
 * Parses the inline subset `richTextToMarkdown` writes. Anything else stays
 * literal text, so no character a person typed is dropped.
 */
export function markdownToRichText(markdown: string): RichTextItem[] {
  const out: RichTextItem[] = [];

  const push = (content: string, style: Style) => {
    if (!content) return;
    const last = out[out.length - 1] as
      | (RichTextItem & { _style?: string })
      | undefined;
    const key = JSON.stringify(style);

    if (last && last._style === key) {
      last.text!.content += content;

      return;
    }

    const item: RichTextItem & { _style?: string } = {
      type: 'text',
      text: {
        content,
        ...(style.href ? { link: { url: style.href } } : {}),
      },
      annotations: {
        bold: !!style.bold,
        italic: !!style.italic,
        strikethrough: !!style.strikethrough,
        underline: false,
        code: !!style.code,
        color: 'default',
      },
    };
    Object.defineProperty(item, '_style', { value: key, enumerable: false });
    out.push(item);
  };

  const walk = (text: string, style: Style) => {
    let plain = '';

    const flush = () => {
      push(plain, style);
      plain = '';
    };

    for (let i = 0; i < text.length; ) {
      const rest = text.slice(i);

      if (
        rest[0] === '\\' &&
        rest.length > 1 &&
        /[\\`*_~[\]!<]/.test(rest[1]!)
      ) {
        plain += rest[1];
        i += 2;
        continue;
      }

      const code = /^`([^`]+)`/.exec(rest);

      if (code) {
        flush();
        push(code[1]!, { ...style, code: true });
        i += code[0].length;
        continue;
      }

      const link = /^\[((?:\\.|[^\]\\])+)\]\(([^()\s]+)\)/.exec(rest);

      if (link) {
        flush();
        walk(link[1]!, { ...style, href: decodeLink(link[2]!) });
        i += link[0].length;
        continue;
      }

      const marked = (
        [
          [/^\*\*(?=\S)((?:\\.|[^\\])+?)(?<=\S)\*\*/, 'bold'],
          [/^~~(?=\S)((?:\\.|[^\\])+?)(?<=\S)~~/, 'strikethrough'],
          [/^\*(?=\S)((?:\\.|[^\\*])+?)(?<=\S)\*(?!\*)/, 'italic'],
        ] as const
      ).find(([pattern]) => pattern.test(rest));

      if (marked) {
        const match = marked[0].exec(rest)!;
        flush();
        walk(match[1]!, { ...style, [marked[1]]: true });
        i += match[0].length;
        continue;
      }

      plain += rest[0];
      i += 1;
    }

    flush();
  };

  walk(markdown, {});

  return out;
}

/** A link target may not hold a parenthesis or a space in this subset. */
const encodeLink = (url: string): string =>
  url.replace(/[()]/g, c => (c === '(' ? '%28' : '%29')).replace(/\s/g, '%20');

const decodeLink = (url: string): string =>
  url.replace(/%28/g, '(').replace(/%29/g, ')');

/** Notion refuses a text item over 2000 characters; split, keeping the style. */
export function chunkRichText(value: RichTextItem[]): RichTextItem[] {
  return value.flatMap(item => {
    const content = item.text?.content ?? '';
    if (content.length <= 2000) return [item];
    const parts: RichTextItem[] = [];
    for (let i = 0; i < content.length; i += 2000)
      parts.push({
        ...item,
        text: { ...item.text, content: content.slice(i, i + 2000) },
      });

    return parts;
  });
}
