// @wc-ignore-file
/**
 * Packages Syncables as a view-only plugin (ontola/atomic-server#2982):
 * `plugin.json` with the `custom-view` permission, and the `ui.js` that
 * `build.mjs` bundles. No `plugin.wasm`: what runs on the server is the `run`
 * export of the same `ui.js` (`background` below), once a person turns it on.
 * Every Installation of the Release shares this one `ui.js`, and a
 * table shows it as a tab through a View whose `view-kind` is the
 * Installation (ontola/atomic-server#2974). `viewClasses`
 * (ontola/atomic-server#3019) makes the view the default page of a Platform
 * and a Principal; a Collection is a Table and keeps the host's table page.
 *
 *   node integrations/syncables/app/package.mjs [--outfile path]
 *
 * The zip is written byte-for-byte deterministic (stored entries, fixed
 * timestamps), so the same source gives the same Release id.
 */
import { crc32 } from 'node:zlib';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from './build.mjs';
import { coreClassId } from '../../../ontology-kit/syncables-core.mjs';

const path = relative => fileURLToPath(new URL(relative, import.meta.url));

/** The `plugin.json` of the package, from this app's `package.json`. */
export function pluginJson() {
  const pkg = JSON.parse(readFileSync(path('package.json'), 'utf8'));

  return {
    namespace: 'ontola',
    name: 'syncables',
    version: pkg.version,
    description:
      'Sync a collection from an integration service into an Atomic table.',
    author: 'Ontola',
    permissions: [
      {
        permission: 'custom-view',
        reason:
          'It shows a connected service and its accounts, and a Sync tab on each synced table with its saved filters and sync runs.',
      },
    ],
    viewClasses: ['platform', 'principal', 'collection'].map(name =>
      coreClassId(name),
    ),
    // Background runs (atomic-server, "Background runs"): the host calls the
    // `run` export of this same `ui.js` for an account a person turned it on
    // for. A host that does not know the field ignores it.
    background: {
      intervalSeconds: 300,
      reason:
        'It syncs the tables and pages of this account while the page is closed.',
      proxy: {
        // What counts as a read is not said here: without the person's
        // consent to write, the proxy holds every request to the reads its
        // catalog declares (Notion's search and query are a POST).
        writeReason:
          'Edits you make here (cells, new rows, page content) are sent there.',
      },
      // Where Notion keeps uploaded files; a run may download from no other
      // host. An exact match, so a host Notion adds has to be added here: the
      // sync then warns with its name.
      importHosts: [
        'prod-files-secure.s3.us-west-2.amazonaws.com',
        's3.us-west-2.amazonaws.com',
      ],
    },
  };
}

/** A zip of `files` with stored (uncompressed) entries and fixed timestamps. */
export function storedZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  // 1980-01-01 00:00, the earliest DOS date: fixed so the bytes never change.
  const time = 0;
  const date = (0 << 9) | (1 << 5) | 1;

  for (const [name, content] of files) {
    const nameBytes = Buffer.from(name, 'utf8');
    const data = Buffer.from(content);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBytes, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }

  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, directory, end]);
}

/** The package bytes: `plugin.json` and the bundled `ui.js`. */
export async function packagePlugin({ outfile } = {}) {
  const { text } = await build();
  const zip = storedZip([
    ['plugin.json', `${JSON.stringify(pluginJson(), null, 2)}\n`],
    ['ui.js', text],
  ]);

  if (outfile) {
    mkdirSync(dirname(outfile), { recursive: true });
    writeFileSync(outfile, zip);
  }

  return zip;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf('--outfile');
  const outfile = at > 0 ? process.argv[at + 1] : path('dist/syncables.zip');
  const zip = await packagePlugin({ outfile });
  console.info(`${outfile}: ${zip.length} bytes`);
}
