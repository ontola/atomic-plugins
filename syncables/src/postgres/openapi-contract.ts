import { load } from 'js-yaml';

export interface OpenApiPin {
  url: string;
  sha256: string;
}

type ObjectValue = Record<string, unknown>;

function object(value: unknown): ObjectValue | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as ObjectValue)
    : undefined;
}

function own(value: ObjectValue | undefined, key: string): unknown {
  return value && Object.hasOwn(value, key) ? value[key] : undefined;
}

export function parseOpenApi(text: string): ObjectValue {
  const document = object(load(text));
  if (
    !document ||
    typeof document.openapi !== 'string' ||
    !object(document.paths)
  )
    throw new Error('Expected an OpenAPI document with paths');
  return document;
}

export function pointerSegments(pointer: string): string[] {
  if (pointer === '') return [];
  if (!pointer.startsWith('/') || /~(?![01])/.test(pointer))
    throw new Error('Expected a JSON Pointer');
  return pointer
    .slice(1)
    .split('/')
    .map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));
}

function escapePointer(segment: string): string {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1');
}

interface Location {
  value: unknown;
  pointer: string;
}

function child(location: Location, key: string): Location {
  const container = location.value;
  return {
    value:
      Array.isArray(container) && /^(0|[1-9][0-9]*)$/.test(key)
        ? (container[Number(key)] as unknown)
        : own(object(container), key),
    pointer: location.pointer + '/' + escapePointer(key),
  };
}

function follow(
  document: ObjectValue,
  location: Location,
): Location | undefined {
  const seen = new Set<string>();
  while (typeof own(object(location.value), '$ref') === 'string') {
    const ref = own(object(location.value), '$ref') as string;
    if (!ref.startsWith('#/') || seen.has(ref)) return undefined;
    seen.add(ref);
    try {
      location = pointerSegments(decodeURIComponent(ref.slice(1))).reduce(
        child,
        { value: document, pointer: '' },
      );
    } catch {
      return undefined;
    }
  }
  return object(location.value) ? location : undefined;
}

/** Find a declared schema address. Leave unresolved cases without a schema. */
export function responseSchemaPointer(
  document: ObjectValue,
  pathTemplate: string,
  method: string,
  status: number,
  contentType: string | undefined,
  segments: readonly string[],
  kinds: readonly ('object' | 'array' | 'scalar')[],
): string | undefined {
  const responses = [
    'paths',
    pathTemplate,
    method.toLowerCase(),
    'responses',
  ].reduce(child, { value: document, pointer: '' });
  const key = [
    String(status),
    String(status).slice(0, 1) + 'XX',
    'default',
  ].find((candidate) => child(responses, candidate).value !== undefined);
  if (!key) return undefined;
  const response = follow(document, child(responses, key));
  if (!response) return undefined;
  const content = child(response, 'content');
  const mediaTypes = Object.keys(object(content.value) ?? {});
  const media = contentType?.split(';')[0].trim().toLowerCase();
  const jsonTypes = mediaTypes.filter((type) =>
    /(?:\/json|\+json)$/i.test(type),
  );
  const type = media
    ? [media, media.split('/')[0] + '/*', '*/*'].find(
        (candidate) => child(content, candidate).value !== undefined,
      )
    : jsonTypes.length === 1
      ? jsonTypes[0]
      : undefined;
  if (!type) return undefined;
  let schema = follow(document, child(child(content, type), 'schema'));
  for (let index = 0; index < kinds.length; index++) {
    if (!schema) return undefined;
    const kind = kinds[index];
    const declared = child(schema, 'type').value;
    const types: unknown[] = Array.isArray(declared) ? declared : [declared];
    if (
      declared !== undefined &&
      !types.some((type) =>
        kind === 'scalar'
          ? type !== 'object' && type !== 'array'
          : type === kind,
      )
    )
      return undefined;
    if (index === segments.length) return schema.pointer;
    const segment = segments[index];
    // A child may be constrained by several schema branches. Leave it
    // unresolved when the path alone cannot establish its declared schema.
    const container = schema;
    if (
      [
        'allOf',
        'anyOf',
        'oneOf',
        'if',
        'patternProperties',
        'dependentSchemas',
        '$dynamicRef',
        '$recursiveRef',
      ].some((keyword) => child(container, keyword).value !== undefined)
    )
      return undefined;
    if (kind === 'array') {
      const items = child(schema, 'items');
      const tuple = Array.isArray(items.value)
        ? items
        : child(schema, 'prefixItems');
      const member = child(tuple, segment);
      const fallback = Array.isArray(items.value)
        ? child(schema, 'additionalItems')
        : items;
      schema = follow(document, member.value !== undefined ? member : fallback);
    } else {
      const property = child(child(schema, 'properties'), segment);
      schema = follow(
        document,
        property.value !== undefined
          ? property
          : child(schema, 'additionalProperties'),
      );
    }
  }
  return undefined;
}

export function openApiUrl(input: string): URL {
  const url = new URL(input);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error(
      'OpenAPI source must be an HTTPS URL without credentials, query, or fragment',
    );
  return url;
}

export async function fetchOpenApi(
  url: URL,
  limit: number,
  signal?: AbortSignal,
): Promise<string> {
  const timeout = AbortSignal.timeout(30_000);
  const response = await fetch(url, {
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error('OpenAPI fetch returned HTTP ' + response.status);
  }
  const stream = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await stream.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit)
        throw new Error('OpenAPI document exceeds the archive size limit');
      chunks.push(value);
    }
  } finally {
    await stream.cancel();
  }
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    Buffer.concat(chunks, size),
  );
}
