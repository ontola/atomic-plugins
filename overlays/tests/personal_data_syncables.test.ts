import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  readPlatform,
  prepareDocument,
  type Transport,
} from "../../syncables/src/browser.js";
import type { OpenApiDocument } from "../../syncables/src/openapi/types.js";

// The collections of the 2026-12-23 catalog read through the actual catalog,
// pinned OADs and local overlay bytes. Synthetic responses; no provider is
// called. Run from syncables/ with
// `npx vitest run --root .. overlays/tests/personal_data_syncables.test.ts`.

const repo = fileURLToPath(new URL("../../", import.meta.url));
const compose = (platform: string) =>
  prepareDocument(
    JSON.parse(
      execFileSync(
        "python3",
        ["overlays/tests/compose_gitlab_platform.py", platform],
        {
          cwd: repo,
          encoding: "utf8",
          maxBuffer: 64 * 1024 * 1024,
          env: {
            ...process.env,
            ONBOARDING_CATALOG_PATH: resolve(
              repo,
              "overlays/catalog/2026-12-23-personal-data.json",
            ),
          },
        },
      ),
    ) as OpenApiDocument,
  );

/** A page per decoded path and query; an unexpected request fails the read. */
type Pages = Record<string, { body: unknown; link?: string }>;

async function read(
  platform: string,
  pages: Pages,
  constants: Record<string, string> = {},
) {
  const transport: Transport = async ({ url }) => {
    const key = decodeURIComponent(url.pathname + url.search);
    const page = pages[key];
    if (!page) throw new Error(`unexpected request ${key}`);
    return {
      status: 200,
      headers: {
        "content-type": "application/json",
        ...(page.link ? { link: page.link } : {}),
      },
      body: JSON.stringify(page.body),
    };
  };
  const result = await readPlatform(compose(platform), {
    platform,
    constants,
    transport,
  });
  expect(result.errors).toEqual([]);
  return result.records.map(({ resource, id }) => `${resource} ${id}`).sort();
}

describe("personal data catalog", () => {
  it("reads Gmail ids page by page, past a page without messages", async () => {
    const root = "/gmail/v1/users/me";
    expect(
      await read("gmail", {
        [`${root}/messages?maxResults=500`]: {
          body: { messages: [{ id: "m1", threadId: "t1" }], nextPageToken: "a" },
        },
        [`${root}/messages?maxResults=500&pageToken=a`]: {
          body: { nextPageToken: "b" },
        },
        [`${root}/messages?maxResults=500&pageToken=b`]: {
          body: { messages: [{ id: "m2", threadId: "t1" }] },
        },
        [`${root}/threads?maxResults=500`]: {
          body: { threads: [{ id: "t1", snippet: "Hi" }] },
        },
        [`${root}/labels`]: { body: { labels: [{ id: "INBOX" }] } },
      }),
    ).toEqual(["label INBOX", "message m1", "message m2", "thread t1"]);
  });

  it("reads Google contacts with their fields, by resource name", async () => {
    const requests = "personFields=names,nicknames,emailAddresses,phoneNumbers,addresses,organizations,birthdays,events,relations,urls,imClients,biographies,userDefined,memberships,metadata&pageSize=1000";
    expect(
      await read("google-contacts", {
        [`/v1/people/me/connections?${requests}`]: {
          body: { connections: [{ resourceName: "people/c1" }], nextPageToken: "a" },
        },
        [`/v1/people/me/connections?${requests}&pageToken=a`]: {
          body: { connections: [{ resourceName: "people/c2" }] },
        },
        "/v1/contactGroups": {
          body: { contactGroups: [{ resourceName: "contactGroups/friends" }] },
        },
      }),
    ).toEqual([
      "contact people/c1",
      "contact people/c2",
      "contactgroup contactGroups/friends",
    ]);
  });

  it("reads Mastodon lists by Link header and keeps the same post apart per list", async () => {
    const account = "/api/v1/accounts/7";
    const next = "/api/v1/bookmarks?limit=40&max_id=99";
    expect(
      await read(
        "mastodon-social",
        {
          [`${account}/statuses?limit=40`]: {
            body: [{ id: "1" }],
            link: `<https://mastodon.social${account}/statuses?limit=40&max_id=1>; rel="next"`,
          },
          [`${account}/statuses?limit=40&max_id=1`]: { body: [] },
          [`${account}/following?limit=80`]: { body: [{ id: "8" }] },
          [`${account}/followers?limit=80`]: { body: [{ id: "8" }] },
          "/api/v1/bookmarks?limit=40": {
            body: [{ id: "1" }],
            link: `<https://mastodon.social${next}>; rel="next", <https://mastodon.social/api/v1/bookmarks?min_id=5>; rel="prev"`,
          },
          [next]: { body: [{ id: "2" }] },
          "/api/v1/favourites?limit=40": { body: [{ id: "1" }] },
          "/api/v1/notifications?limit=40": {
            body: [
              {
                id: "30",
                type: "follow",
                created_at: "2026-12-23T10:00:00.000Z",
                account: { id: "8" },
              },
            ],
          },
        },
        { id: "7" },
      ),
    ).toEqual([
      "bookmark 1",
      "bookmark 2",
      "favourite 1",
      "follower 8",
      "following 8",
      "notification 30",
      "post 1",
    ]);
  });

  it("reads HackMD team notes by the team's path", async () => {
    const times = { createdAt: 1, lastChangedAt: 2 };
    expect(
      await read("hackmd", {
        "/v1/notes": { body: [{ id: "n1", title: "Mine", ...times }] },
        "/v1/teams": { body: [{ id: "uuid", name: "Team", path: "team-a" }] },
        "/v1/teams/team-a/notes": { body: [{ id: "n2", title: "Ours", ...times }] },
      }),
    ).toEqual(["note n1", "team team-a", "teamnote n2"]);
  });

  it("follows @odata.nextLink in Outlook", async () => {
    const more = "/v1.0/me/messages?$top=50&$skip=50";
    expect(
      await read("outlook", {
        "/v1.0/me/messages?$top=50": {
          body: {
            value: [{ id: "m1" }],
            "@odata.nextLink": `https://graph.microsoft.com${more}`,
          },
        },
        [more]: { body: { value: [{ id: "m2" }] } },
        "/v1.0/me/mailFolders?$top=100": { body: { value: [{ id: "f1" }] } },
        "/v1.0/me/contacts?$top=100": { body: { value: [{ id: "c1" }] } },
        "/v1.0/me/calendars?$top=100": { body: { value: [{ id: "k1" }] } },
        "/v1.0/me/events?$top=50": { body: { value: [{ id: "e1" }] } },
      }),
    ).toEqual([
      "calendar k1",
      "contact c1",
      "event e1",
      "mailfolder f1",
      "message m1",
      "message m2",
    ]);
  });

  it("reads the whole OneDrive until the delta link", async () => {
    const more = "/v1.0/me/drive/root/delta(token='a')";
    expect(
      await read("onedrive", {
        "/v1.0/me/drive/root/delta": {
          body: {
            value: [{ id: "root" }],
            "@odata.nextLink": `https://graph.microsoft.com${more}`,
          },
        },
        [more]: {
          body: {
            value: [{ id: "file" }],
            "@odata.deltaLink":
              "https://graph.microsoft.com/v1.0/me/drive/root/delta(token='b')",
          },
        },
      }),
    ).toEqual(["driveitem file", "driveitem root"]);
  });
});
