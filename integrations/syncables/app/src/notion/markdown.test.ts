import { describe, expect, it } from 'vitest';
import { fromNotion, normalizeMarkdown, toNotion } from './markdown.js';

describe("Notion's tags as plain Markdown", () => {
  it('writes a callout as a note, with what follows as its own block', () => {
    expect(
      fromNotion(
        '<callout icon="💡" color="blue">\n\tMind **this**\n\n\t- and this\n</callout>\nafter',
      ),
    ).toBe('> [!NOTE]\n> Mind **this**\n>\n> - and this\n\nafter');
    expect(fromNotion('<callout>One line</callout>')).toBe(
      '> [!NOTE]\n> One line',
    );
  });

  it('keeps the content of a toggle, of columns and of any other element', () => {
    expect(
      fromNotion(
        '<toggle>\n\tHidden **text**\n\t<toggle>\n\t\tDeeper\n\t</toggle>\n</toggle>\n<details>\n<summary>Title</summary>\n\tBody\n</details>\n<columns>\n\t<column>\n\t\tLeft\n\t</column>\n\t<column>\n\t\tRight\n\t</column>\n</columns>',
      ),
    ).toBe('Hidden **text**\n\nDeeper\n\nTitle\n\tBody\n\nLeft\n\nRight');
  });

  it('links what points somewhere', () => {
    expect(
      fromNotion(
        '<page url="https://e.example/p">A page</page>\n<unknown url="https://e.example/u" alt="bookmark"/>\n<file src="https://e.example/f.pdf"></file>\nSee <mention-page url="https://e.example/m">this</mention-page> and <span color="red">red **text**</span><br>next\n<empty-block/>\n<database url="https://e.example/d">\n\tInside\n</database>',
      ),
    ).toBe(
      '[A page](https://e.example/p)\n\n[bookmark](https://e.example/u)\n\n[https://e.example/f.pdf](https://e.example/f.pdf)\nSee [this](https://e.example/m) and red **text**<br>next\n\n[https://e.example/d](https://e.example/d)\n\nInside',
    );
  });

  it('writes image tags as images and an HTML table as a pipe table', () => {
    expect(
      fromNotion(
        '<image source="https://e.example/i.png">A caption</image>\n<img src="https://e.example/j.png" alt="J"/>\n<table header-row="true">\n\t<tr>\n\t\t<td>Name</td>\n\t\t<td>Count</td>\n\t</tr>\n\t<tr>\n\t\t<td>a | b</td>\n\t\t<td><b>1</b></td>\n\t</tr>\n</table>',
      ),
    ).toBe(
      '![](https://e.example/i.png "A caption")\n\n![J](https://e.example/j.png)\n\n| Name | Count |\n| --- | --- |\n| a \\| b | **1** |',
    );
  });

  it('leaves code, an unclosed tag and plain Markdown as they are', () => {
    const plain =
      '# Title\n\nA `<callout>` in code, Vec<String> and 1 < 2.\n\n```html\n<callout>\n\tkept\n</callout>\n```\n\n- [ ] a task\n\n| a | b |\n| --- | --- |\n| 1 | 2 |';
    expect(fromNotion(plain)).toBe(plain);
    expect(fromNotion('<toggle>\nnever closed')).toBe('<toggle>\nnever closed');
  });

  it('keeps a tag in a list item under that item', () => {
    expect(fromNotion('- item\n\t<callout>\n\t\tNote\n\t</callout>')).toBe(
      '- item\n\n\t> [!NOTE]\n\t> Note',
    );
  });

  it('does not hang on hostile nesting', () => {
    const deep = '<a>\n'.repeat(5000) + '</a>\n'.repeat(5000);
    expect(fromNotion(deep).length).toBeGreaterThan(0);
    expect(fromNotion('<b>'.repeat(20000))).toContain('<b>');
  });

  // The write-back guard of the sync: a page is only pushed when the body
  // Atomic holds equals what Notion sent. A converted page never does.
  it.each([
    '<callout icon="💡">\n\tMind this\n</callout>',
    '<toggle>\n\tHidden\n</toggle>',
    '<table>\n<tr>\n<td>a</td>\n</tr>\n</table>',
    'See <mention-page url="https://e.example/m">this</mention-page>',
  ])(
    'changes a page with a Notion tag, so it is never written back: %s',
    notion => {
      expect(normalizeMarkdown(fromNotion(notion))).not.toBe(
        normalizeMarkdown(notion),
      );
    },
  );
});

describe('plain Markdown for Notion', () => {
  it('writes a note as a callout and nothing else differently', () => {
    expect(
      toNotion('before\n\n> [!NOTE]\n> Mind **this**\n>\n> - too\n\n> a quote'),
    ).toBe(
      'before\n\n<callout>\n\tMind **this**\n\n\t- too\n</callout>\n\n> a quote',
    );
    expect(toNotion('```\n> [!NOTE]\n```')).toBe('```\n> [!NOTE]\n```');
  });
});
