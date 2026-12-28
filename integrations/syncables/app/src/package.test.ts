// @wc-ignore-file
import { describe, expect, it } from 'vitest';
import { inflateRawSync } from 'node:zlib';
// @ts-expect-error: a plain .mjs build script without types
import { pluginJson, storedZip } from '../package.mjs';

/** Reads the entries of a zip from its central directory. */
function entries(zip: Buffer): Map<string, string> {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const out = new Map<string, string>();

  for (let i = 0; i < count; i++) {
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const extra = zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    const local = zip.readUInt32LE(at + 42);
    const start =
      local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + size);
    out.set(
      name,
      (method === 0 ? data : inflateRawSync(data)).toString('utf8'),
    );
    at += 46 + nameLength + extra;
  }

  return out;
}

describe('the Syncables package', () => {
  it('asks for the custom-view permission and nothing else', () => {
    const json = pluginJson();

    expect(json.namespace).toBe('ontola');
    expect(json.name).toBe('syncables');
    expect(json.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(
      json.permissions.map((p: { permission: string }) => p.permission),
    ).toEqual(['custom-view']);
    // The default view of these classes (ontola/atomic-server#3019).
    expect(json.viewClasses).toEqual([
      'https://atomicdata.dev/syncables/v1/classes/platform',
      'https://atomicdata.dev/syncables/v1/classes/principal',
      'https://atomicdata.dev/syncables/v1/classes/collection',
    ]);
  });

  it('names the hosts a background run may copy files from', () => {
    const hosts: string[] = pluginJson().background.importHosts;

    expect(hosts).toContain('prod-files-secure.s3.us-west-2.amazonaws.com');
    // The server refuses the package for anything but a plain host name.
    for (const host of hosts)
      expect(new URL(`https://${host}/`).host).toBe(host);
  });

  it('zips plugin.json and ui.js, with no plugin.wasm', () => {
    const zip = storedZip([
      ['plugin.json', JSON.stringify(pluginJson())],
      ['ui.js', 'export default {};'],
    ]);
    const files = entries(zip);

    expect([...files.keys()]).toEqual(['plugin.json', 'ui.js']);
    expect(JSON.parse(files.get('plugin.json')!).name).toBe('syncables');
    expect(files.get('ui.js')).toBe('export default {};');
  });

  it('gives the same bytes for the same files', () => {
    const files: [string, string][] = [['ui.js', 'x']];

    expect(storedZip(files).equals(storedZip(files))).toBe(true);
  });
});
