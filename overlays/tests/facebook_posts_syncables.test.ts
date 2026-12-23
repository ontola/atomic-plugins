import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import {
  readPlatform,
  prepareDocument,
  type Transport,
} from "../../syncables/src/browser.js";
import type { OpenApiDocument } from "../../syncables/src/openapi/types.js";

// Facebook posts read through the actual catalog, pinned OAD and local overlay
// bytes. Synthetic responses; no provider is called. Run from syncables/ with
// `npx vitest run --root .. overlays/tests/facebook_posts_syncables.test.ts`.

const repo = fileURLToPath(new URL("../../", import.meta.url));
const document = prepareDocument(
  JSON.parse(
    execFileSync(
      "python3",
      ["overlays/tests/compose_gitlab_platform.py", "facebook"],
      {
        cwd: repo,
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
        env: {
          ...process.env,
          ONBOARDING_CATALOG_PATH: resolve(
            repo,
            "overlays/catalog/2026-12-23-linkedin-facebook.json",
          ),
        },
      },
    ),
  ) as OpenApiDocument,
);

it("follows next links by user id, past an empty page, until there is none", async () => {
  const next = (after: string) =>
    `https://graph.facebook.com/v27.0/1001/posts?limit=25&after=${after}`;
  const pages: Record<string, unknown> = {
    "": { data: [{ id: "1001_1", message: "One" }], paging: { next: next("a") } },
    a: { data: [], paging: { next: next("b") } },
    b: {
      data: [{ id: "1001_2", message: "Two" }],
      paging: { cursors: { after: "c" }, previous: next("a") },
    },
  };
  const requests: URL[] = [];
  const transport: Transport = async ({ url }) => {
    requests.push(url);
    return {
      status: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(pages[url.searchParams.get("after") ?? ""]),
    };
  };
  const result = await readPlatform(document, {
    platform: "facebook",
    constants: {},
    transport,
  });
  expect(result.errors).toEqual([]);
  expect(result.records.map(({ resource, id }) => [resource, id])).toEqual([
    ["facebookpost", "1001_1"],
    ["facebookpost", "1001_2"],
  ]);
  expect(requests.map((url) => url.pathname)).toEqual([
    "/v27.0/me/posts",
    "/v27.0/1001/posts",
    "/v27.0/1001/posts",
  ]);
  expect(requests[0].searchParams.get("fields")).toBe(
    "id,message,created_time,updated_time,permalink_url",
  );
});
