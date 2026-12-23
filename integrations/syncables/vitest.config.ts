// @wc-ignore-file
export default {
  root: new URL('.', import.meta.url).pathname,
  resolve: {
    alias: {
      vitest: new URL(
        '../../browser/node_modules/vitest/dist/index.js',
        import.meta.url,
      ).pathname,
      // The Notion sync reads runtime schemas through `readSelection`, which
      // is not in a published syncables release yet: its source, as
      // app/build.mjs bundles it (and issue-tracker's inbox does).
      'syncables/browser': new URL(
        '../../syncables/src/browser.ts',
        import.meta.url,
      ).pathname,
    },
  },
  test: { include: ['app/src/**/*.test.ts'] },
};
