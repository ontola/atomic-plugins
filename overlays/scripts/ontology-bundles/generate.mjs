import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { blake3 } from "@noble/hashes/blake3.js";
import canonicalize from "canonicalize";
import { load, JSON_SCHEMA } from "js-yaml";
import {
  applyOverlay,
  deriveOntology,
  describeResourceFields,
  ontologyShortname,
  prepareDocument,
} from "syncables/browser";

const base = "https://integrations.atomic.place";
const pages = "https://ontola.github.io/atomic-plugins/overlays/";
const overlays = new URL("../../", import.meta.url);

export function digest(value, context) {
  return Buffer.from(
    blake3(Buffer.from(canonicalize(value)), { context: Buffer.from(context) }),
  ).toString("hex");
}

export function manifest(platform, document, sources) {
  if (!Object.keys(document.components?.crudResources ?? {}).length) return;
  const prepared = prepareDocument(document);
  const resources = prepared.components.crudResources;
  const classes = Object.create(null);
  const properties = Object.create(null);
  const definitions = Object.create(null);
  for (const [resource, declaration] of Object.entries(resources)) {
    const shortname = ontologyShortname(resource);
    if (Object.hasOwn(classes, shortname))
      throw new Error("Duplicate Class symbol: " + shortname);
    const ontology =
      base +
      "/ns/" +
      encodeURIComponent(platform) +
      "/" +
      encodeURIComponent(resource);
    // Derive each collection independently: equally named fields in sibling
    // collections can have different datatypes and always have distinct IDs.
    const scoped = {
      ...prepared,
      components: {
        ...prepared.components,
        crudResources: { [resource]: declaration },
      },
    };
    const { terms } = deriveOntology(scoped);
    const klass = terms.find((term) => term.kind === "class");
    const links = new Map(
      describeResourceFields(prepared, resource).map((link) => [
        link.property,
        link,
      ]),
    );
    const requires = [];
    const recommends = [];
    const relations = Object.create(null);
    const constraints = Object.create(null);
    const fields = Object.create(null);
    function collectFields(schema) {
      for (const [name, field] of Object.entries(schema?.properties ?? {})) {
        fields[ontologyShortname(name)] = { name, schema: field };
      }
      for (const branch of schema?.allOf ?? []) collectFields(branch);
    }
    collectFields(declaration.schema);
    for (const term of terms.filter((term) => term.kind === "property")) {
      const link = links.get(term.shortname);
      const datatype = link
        ? "https://atomicdata.dev/datatypes/" +
          (link.cardinality === "many" ? "resourceArray" : "atomicURL")
        : term.datatype;
      const identity = { ontology, shortname: term.shortname, datatype };
      if (link?.targets.length === 1)
        identity.classtype = "#" + ontologyShortname(link.targets[0].resource);
      const version = identity.classtype ? "v2" : "v1";
      const id =
        "atomic:prop:" +
        digest(identity, "atomic property identity " + version);
      const field = fields[term.shortname];
      properties[id] = {
        ...identity,
        field: link?.field ?? field.name,
        description: term.description,
      };
      if (!link && Array.isArray(field.schema.enum))
        constraints[id] = { enum: field.schema.enum };
      if (link) {
        relations[id] = {
          field: link.field,
          targets: link.targets
            .map((t) => ontologyShortname(t.resource))
            .sort(),
        };
        if (link.discriminator)
          relations[id].discriminator = link.discriminator;
      }
      // The importer can leave a derived link unresolved on a partial row.
      (klass.requires.includes(term.path) && !link
        ? requires
        : recommends
      ).push(id);
    }
    const identity = { ontology, shortname, requires: requires.sort() };
    const id = "atomic:class:" + digest(identity, "atomic class identity v1");
    classes[shortname] = id;
    definitions[id] = {
      ...identity,
      description: klass.description,
      recommends: recommends.sort(),
      constraints,
      relations,
    };
  }
  return {
    version: 1,
    platform,
    sources,
    classes,
    definitions: { classes: definitions, properties },
  };
}

async function source(url) {
  if (url.startsWith(pages))
    return load(
      await readFile(new URL(url.slice(pages.length), overlays), "utf8"),
      { schema: JSON_SCHEMA },
    );
  const response = await fetch(url);
  if (!response.ok) throw new Error(url + ": HTTP " + response.status);
  return load(await response.text(), { schema: JSON_SCHEMA });
}

async function generate(input, output) {
  const catalog = JSON.parse(await readFile(input, "utf8"));
  const directory = new URL("bundles/", overlays);
  await mkdir(directory, { recursive: true });
  for (const entry of catalog.platforms) {
    let doc = await source(entry.openapi);
    for (const url of entry.overlays ?? [])
      doc = applyOverlay(doc, await source(url));
    const sources = { openapi: entry.openapi, overlays: entry.overlays ?? [] };
    const bundle = manifest(entry.name, doc, sources);
    delete entry.ontologyBundle;
    if (!bundle) continue;
    const hash = digest(bundle, "atomic ontology bundle identity v1");
    const path = new URL(hash + ".json", directory);
    const bytes = canonicalize(bundle);
    try {
      await writeFile(path, bytes, { flag: "wx" });
    } catch (error) {
      if (error.code !== "EEXIST" || (await readFile(path, "utf8")) !== bytes)
        throw error;
    }
    entry.ontologyBundle = base + "/bundle/" + hash;
    console.log(entry.name, Object.keys(bundle.classes).length, hash);
  }
  const bytes = JSON.stringify(catalog, null, 2) + "\n";
  try {
    await writeFile(output, bytes, { flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST" || (await readFile(output, "utf8")) !== bytes)
      throw error;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  if (process.argv.length !== 4)
    throw new Error("Usage: node generate.mjs INPUT_CATALOG OUTPUT_CATALOG");
  await generate(process.argv[2], process.argv[3]);
}
