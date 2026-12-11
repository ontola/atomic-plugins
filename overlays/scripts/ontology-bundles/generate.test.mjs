import test from "node:test";
import assert from "node:assert/strict";
import { digest, manifest } from "./generate.mjs";

test("matches Atomic Property and Class identity vectors", () => {
  const prop = {
    ontology: "https://atomicdata.dev/ontology/core",
    shortname: "name",
    datatype: "https://atomicdata.dev/datatypes/string",
  };
  assert.equal(
    digest(prop, "atomic property identity v1"),
    "2476b0c536e851a71bc0c1991bf3746c9370085c3e6e52a0dd8255e61be1a862",
  );
  const klass = {
    ontology: "atomic:ontologyGenesis",
    shortname: "task",
    requires: [],
  };
  assert.equal(
    digest(klass, "atomic class identity v1"),
    "32ea82da62c4bb016fd04dd163819ed3a67c444c131c2e8c7195a245ffa4838b",
  );
});

test("fields are collection-scoped and recommendations only version the bundle", () => {
  const schema = {
    properties: { title: { type: "string" } },
    required: ["title"],
  };
  const doc = {
    components: { crudResources: { issue: { schema }, payment: { schema } } },
  };
  const build = () => manifest("fixture", doc, {});
  const first = build();
  const issue = first.definitions.classes[first.classes.issue];
  const payment = first.definitions.classes[first.classes.payment];
  assert.notDeepEqual(issue.requires, payment.requires);
  schema.properties.optional = { type: "integer" };
  const second = build();
  assert.deepEqual(first.classes, second.classes);
  assert.notEqual(
    digest(first, "atomic ontology bundle identity v1"),
    digest(second, "atomic ontology bundle identity v1"),
  );
  schema.required.push("optional");
  assert.notEqual(build().classes.issue, second.classes.issue);
});
