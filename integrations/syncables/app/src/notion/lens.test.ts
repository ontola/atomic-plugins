import { describe, expect, it } from 'vitest';
import { displayText, notionTime, writeValue } from './lens.js';
import {
  fileUrls,
  forAtomic,
  hasUnknownTag,
  isNotionHosted,
  readPageMarkdown,
  rewriteUrls,
} from './markdown.js';
import {
  chunkRichText,
  markdownToRichText,
  richTextIsLossy,
  richTextToMarkdown,
  richTextToPlain,
} from './richText.js';

const run = (
  content: string,
  annotations: Record<string, unknown> = {},
  href?: string,
) => ({
  type: 'text',
  text: { content, link: href ? { url: href } : null },
  plain_text: content,
  annotations,
  href: href ?? null,
});

describe('rich text', () => {
  it('reads annotations and links as Markdown, and back', () => {
    const value = [
      run('Plain '),
      run('bold', { bold: true }),
      run(' '),
      run('code', { code: true }),
      run(' '),
      run('site', {}, 'https://example.com/a_(b)'),
    ];
    const markdown = richTextToMarkdown(value);

    expect(richTextToPlain(value)).toBe('Plain bold code site');
    expect(markdown).toBe(
      'Plain **bold** `code` [site](https://example.com/a_%28b%29)',
    );
    expect(richTextIsLossy(value)).toBe(false);
    expect(richTextToMarkdown(markdownToRichText(markdown))).toBe(markdown);
  });

  it('escapes Markdown characters of plain text, so they come back as text', () => {
    const value = [run('2 * 3 = 6 and [not a link]')];
    const markdown = richTextToMarkdown(value);

    expect(richTextToPlain(markdownToRichText(markdown))).toBe(
      '2 * 3 = 6 and [not a link]',
    );
  });

  it.each([
    ['Use <b>this</b>', 'Use \\<b>this\\</b>'],
    ['a < b, <3 and <= 4', 'a < b, <3 and <= 4'],
  ])('keeps a tag someone typed text: %j', (typed, expected) => {
    const markdown = richTextToMarkdown([run(typed)]);

    expect(markdown).toBe(expected);
    expect(markdownToRichText(markdown).map(item => item.text)).toEqual([
      { content: typed },
    ]);
  });

  it('keeps a tag text when Notion splits it over two runs', () => {
    expect(richTextToMarkdown([run('a <'), run('b>', { color: 'red' })])).toBe(
      'a \\<b>',
    );
  });

  it.each([
    ['Read this!', 'Read this\\![site](https://example.com/a)'],
    ['A \\!', 'A \\\\\\![site](https://example.com/a)'],
    ['Wow! ', 'Wow! [site](https://example.com/a)'],
  ])('keeps a link after %j a link, not an image', (before, expected) => {
    const value = [run(before), run('site', {}, 'https://example.com/a')];
    const markdown = richTextToMarkdown(value);
    const back = markdownToRichText(markdown);

    expect(markdown).toBe(expected);
    expect(back.map(item => item.text)).toEqual([
      { content: before },
      { content: 'site', link: { url: 'https://example.com/a' } },
    ]);
    expect(richTextToMarkdown(back)).toBe(markdown);
  });

  it('marks what Markdown cannot hold, so the cell is never written back', () => {
    expect(richTextIsLossy([run('red', { color: 'red' })])).toBe(true);
    expect(
      richTextIsLossy([
        {
          type: 'mention',
          mention: { type: 'user', user: { id: 'u' } },
          plain_text: '@Ann',
          annotations: {},
        },
      ]),
    ).toBe(true);
    expect(
      richTextIsLossy([
        {
          type: 'equation',
          equation: { expression: 'x' },
          plain_text: 'x',
          annotations: {},
        },
      ]),
    ).toBe(true);
  });

  it("splits text over Notion's 2000 character limit per item", () => {
    const chunks = chunkRichText([
      { type: 'text', text: { content: 'a'.repeat(4500) } },
    ]);

    expect(
      chunks.map(chunk => (chunk.text as { content: string }).content.length),
    ).toEqual([2000, 2000, 500]);
  });
});

describe('values', () => {
  it('reads dates without a time as UTC midnight', () => {
    expect(notionTime('2026-12-24')).toBe(Date.parse('2026-12-24T00:00:00Z'));
    expect(notionTime('2026-12-24T09:30:00.000+01:00')).toBe(
      Date.parse('2026-12-24T08:30:00Z'),
    );
    expect(notionTime(null)).toBeUndefined();
  });

  it('shows formulas, rollups and ids as Notion would', () => {
    expect(displayText('formula', { type: 'string', string: 'ok' })).toBe('ok');
    expect(displayText('formula', { type: 'boolean', boolean: true })).toBe(
      'true',
    );
    expect(
      displayText('formula', {
        type: 'date',
        date: { start: '2026-01-01', end: '2026-01-02' },
      }),
    ).toBe('2026-01-01 → 2026-01-02');
    expect(displayText('rollup', { type: 'number', number: 4 })).toBe('4');
    expect(displayText('unique_id', { prefix: null, number: 12 })).toBe('12');
    expect(displayText('verification', { state: 'verified' })).toBe('verified');
  });

  it('writes only the types a client may set', () => {
    const text = { kind: 'text', value: 'x' } as const;

    expect(
      writeValue({ type: 'formula', writable: false }, text),
    ).toBeUndefined();
    expect(
      writeValue({ type: 'number', writable: true }, text),
    ).toBeUndefined();
    expect(
      writeValue(
        { type: 'number', writable: true },
        { kind: 'number', value: undefined },
      ),
    ).toEqual({ number: null });
    expect(
      writeValue(
        { type: 'email', writable: true },
        { kind: 'text', value: undefined },
      ),
    ).toEqual({ email: null });
    expect(
      writeValue(
        { type: 'select', writable: true },
        { kind: 'options', value: [] },
      ),
    ).toEqual({ select: null });
    // A Tag a person made in Atomic has no Notion id: Notion makes the option by name.
    expect(
      writeValue(
        { type: 'multi_select', writable: true },
        { kind: 'options', value: [{ name: 'New' }] },
      ),
    ).toEqual({
      multi_select: [{ name: 'New' }],
    });
    expect(
      writeValue(
        { type: 'date', writable: true },
        { kind: 'date', start: undefined, end: undefined, dateOnly: true },
      ),
    ).toEqual({ date: null });
    expect(
      writeValue(
        { type: 'date', writable: true },
        {
          kind: 'date',
          start: Date.parse('2026-12-24T00:00:00Z'),
          end: undefined,
          dateOnly: true,
        },
      ),
    ).toEqual({ date: { start: '2026-12-24', end: null } });
  });
});

describe('page markdown', () => {
  const hosted =
    'https://prod-files-secure.s3.us-west-2.amazonaws.com/a/b/pic.png?X-Amz-Signature=1&amp;X-Amz-Expires=3600';

  it('finds the files Notion hosts, and leaves other links alone', () => {
    const markdown = `![a](${hosted})\n![b](https://example.com/b.png)\n<file source="https://file.notion.so/f/doc.pdf?x=1">doc</file>\n`;

    expect(fileUrls(markdown)).toEqual([
      hosted,
      'https://file.notion.so/f/doc.pdf?x=1',
    ]);
    expect(isNotionHosted('https://example.com/b.png')).toBe(false);
    expect(isNotionHosted('http://file.notion.so/f')).toBe(false);
    expect(
      rewriteUrls(markdown, new Map([[hosted, 'https://drive.example/f/1']])),
    ).toContain('![a](https://drive.example/f/1)');
  });

  it('turns an unreadable block into a link to Notion', () => {
    expect(hasUnknownTag('a <unknown url="https://n.so/x#1"/> b')).toBe(true);
    expect(forAtomic('a <unknown url="https://n.so/x#1"/> b')).toBe(
      'a [This part of the page is only available in Notion](https://n.so/x#1) b',
    );
    expect(hasUnknownTag('a unknown b')).toBe(false);
  });

  it('reads nested left-out blocks, and stops at a block it may not read', async () => {
    const answers: Record<string, unknown> = {
      page: {
        markdown: 'A\n<unknown url="u#b1" alt="b1"/>\n',
        unknown_block_ids: ['b1'],
      },
      b1: {
        markdown: 'B\n<unknown url="u#b2" alt="b2"/>',
        unknown_block_ids: ['b2'],
      },
    };
    const read = await readPageMarkdown('page', async id =>
      answers[id]
        ? { status: 200, body: answers[id] }
        : { status: 404, body: {} },
    );

    expect(read).toEqual({
      markdown: 'A\nB\n<unknown url="u#b2" alt="b2"/>\n',
      hasUnknown: true,
      unresolved: 1,
    });
    await expect(
      readPageMarkdown('gone', async () => ({ status: 404, body: {} })),
    ).rejects.toThrow('404');
  });
});
