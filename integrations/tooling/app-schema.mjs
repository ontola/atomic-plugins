/**
 * `app-schema` of a drive app's catalog entry: the columns of the app's rows.
 *
 * The rules are the host's (`planRowSchema` in atomic-server's
 * `browser/lib/src/app-columns.ts`, which uses `planOntology` and
 * `parseConstraint` there). A host drops the whole app from its page when they
 * are broken, so `apps.mjs check` refuses it first. Kept as a copy: those are
 * TypeScript, this script runs in plain Node, and the pinned atomic-server may
 * be from before `app-schema`. Change them together.
 */

const DATATYPE = 'https://atomicdata.dev/datatypes/';
const DATATYPES = new Set(
  [
    'atomicURL',
    'boolean',
    'date',
    'float',
    'integer',
    'markdown',
    'resourceArray',
    'slug',
    'string',
    'timestamp',
    'json',
    'uri',
    'lorodoc',
    'localizedText',
  ].map(name => `${DATATYPE}${name}`),
);

const MAX_PROPERTIES = 50;
const MAX_BYTES = 64 * 1024;
const MAX_CONSTRAINT_DEPTH = 16;

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const isObject = value =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = value => value === undefined || typeof value === 'string';
const isNumber = value => typeof value === 'number' && Number.isFinite(value);
const isCount = value => Number.isInteger(value) && value >= 0;

const list = (value, what) => {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${what} must be a list`);

  return value;
};

/** Every constraint keyword, with what its value must be. */
const KEYWORDS = {
  enum: Array.isArray,
  const: () => true,
  type: value => {
    const names = [value].flat();

    return (
      names.length > 0 &&
      names.every(name =>
        [
          'string',
          'number',
          'integer',
          'boolean',
          'null',
          'object',
          'array',
        ].includes(name),
      )
    );
  },
  properties: isObject,
  required: value =>
    Array.isArray(value) && value.every(name => typeof name === 'string'),
  additionalProperties: value => typeof value === 'boolean' || isObject(value),
  items: isObject,
  anyOf: value => Array.isArray(value) && value.length > 0,
  minimum: isNumber,
  maximum: isNumber,
  exclusiveMinimum: isNumber,
  exclusiveMaximum: isNumber,
  minLength: isCount,
  maxLength: isCount,
  minItems: isCount,
  maxItems: isCount,
  pattern: value => {
    try {
      return typeof value === 'string' && Boolean(new RegExp(value));
    } catch {
      return false;
    }
  },
  class: value => typeof value === 'string',
};

function checkConstraint(constraint, depth = 0) {
  if (depth > MAX_CONSTRAINT_DEPTH)
    throw new Error(`nests deeper than ${MAX_CONSTRAINT_DEPTH} levels`);
  if (!isObject(constraint)) throw new Error('must be an object');

  for (const [keyword, value] of Object.entries(constraint)) {
    if (!Object.hasOwn(KEYWORDS, keyword))
      throw new Error(`unknown keyword '${keyword}'`);
    if (!KEYWORDS[keyword](value))
      throw new Error(`invalid \`${keyword}\` ${JSON.stringify(value)}`);
    if (keyword === 'class' && depth > 0)
      throw new Error('`class` only applies to a property itself');
  }

  const { properties, additionalProperties, items, anyOf } = constraint;

  for (const nested of [
    ...Object.values(properties ?? {}),
    ...(isObject(additionalProperties) ? [additionalProperties] : []),
    ...(items ? [items] : []),
    ...(anyOf ?? []),
  ])
    checkConstraint(nested, depth + 1);
}

/** Throws with the reason when a host would refuse `schema`. */
export function checkAppSchema(schema) {
  if (!isObject(schema) || !Array.isArray(schema.classes))
    throw new Error('must be an object with `classes`');
  if (Buffer.byteLength(JSON.stringify(schema)) > MAX_BYTES)
    throw new Error('is larger than 64 KiB');
  if (schema.classes.length !== 1)
    throw new Error(
      `has ${schema.classes.length} classes, and needs exactly one: the class of the app's rows`,
    );

  const [rowClass] = schema.classes;
  if (!isObject(rowClass)) throw new Error('the class must be an object');
  if (typeof rowClass.shortname !== 'string' || !SLUG.test(rowClass.shortname))
    throw new Error(
      `invalid class shortname ${JSON.stringify(rowClass.shortname)}`,
    );

  const own = list(rowClass.properties, '`properties` of the class');
  const datatypes = new Map();

  for (const property of [...list(schema.properties, '`properties`'), ...own]) {
    if (!isObject(property)) throw new Error('a property must be an object');
    const { shortname, datatype } = property;

    if (typeof shortname !== 'string' || !SLUG.test(shortname))
      throw new Error(
        `invalid property shortname ${JSON.stringify(shortname)}`,
      );
    if (shortname === 'name')
      throw new Error("every row already has a 'name', so leave it out");
    if (!DATATYPES.has(datatype))
      throw new Error(
        `unknown datatype ${JSON.stringify(datatype)} for '${shortname}'`,
      );
    if (datatypes.has(shortname) && datatypes.get(shortname) !== datatype)
      throw new Error(`'${shortname}' is declared with two datatypes`);
    datatypes.set(shortname, datatype);
  }

  if (datatypes.size > MAX_PROPERTIES)
    throw new Error(
      `has ${datatypes.size} properties, at most ${MAX_PROPERTIES}`,
    );

  for (const term of [
    rowClass,
    ...list(schema.properties, '`properties`'),
    ...own,
  ])
    if (![term.name, term.description, term.classtype].every(isText))
      throw new Error(`names and descriptions of '${term.shortname}' are text`);

  const requires = list(rowClass.requires, '`requires`');
  const recommends = list(rowClass.recommends, '`recommends`');

  for (const name of [...requires, ...recommends])
    if (!datatypes.has(name))
      throw new Error(`${JSON.stringify(name)} is not a declared property`);

  for (const name of requires)
    if (recommends.includes(name))
      throw new Error(`'${name}' is both required and recommended`);

  if (rowClass.constraints === undefined) return;
  if (!isObject(rowClass.constraints))
    throw new Error('`constraints` must be an object');
  const columns = [...requires, ...recommends, ...own.map(p => p.shortname)];

  for (const [name, constraint] of Object.entries(rowClass.constraints)) {
    if (!columns.includes(name))
      throw new Error(
        `a constraint on '${name}', which is not a property of the class`,
      );

    try {
      checkConstraint(constraint);
    } catch (error) {
      throw new Error(`the constraint on '${name}': ${error.message}`, {
        cause: error,
      });
    }

    const target = constraint.class;
    if (
      typeof target === 'string' &&
      !target.includes(':') &&
      target !== rowClass.shortname
    )
      throw new Error(
        `the constraint on '${name}' names class '${target}', which is not in this schema`,
      );
  }
}

/** The datatype of each column, by shortname, of a schema that is valid. */
function columnTypes(schema) {
  return new Map(
    [...(schema.properties ?? []), ...(schema.classes[0].properties ?? [])].map(
      ({ shortname, datatype }) => [shortname, datatype],
    ),
  );
}

/**
 * The columns whose datatype differs between a published schema and the one
 * here. A host refuses such an update, so everyone who has the app would be
 * stuck on the version they have. Nothing is said of a schema that is invalid.
 */
export function changedColumns(before, now) {
  try {
    checkAppSchema(before);
    checkAppSchema(now);
  } catch {
    return [];
  }

  const types = columnTypes(now);

  return [...columnTypes(before)]
    .filter(([name, datatype]) => (types.get(name) ?? datatype) !== datatype)
    .map(([name, datatype]) => ({
      name,
      before: datatype.slice(DATATYPE.length),
      now: types.get(name).slice(DATATYPE.length),
    }));
}
