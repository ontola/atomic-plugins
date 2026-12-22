"""The Notion entry of the 2026-12-22 catalogs composes a whole workspace.

`catalog/2026-12-22-notion-complete.json` and
`catalog/2026-12-22-storage-metadata-notion-complete.json` change only the
Notion entry of the catalog each is based on. The composed document must
describe page properties against their data source (Runtime Schemas), the
Markdown content endpoints, the users list, pages outside data sources, and
page writes. The Syncables plugin's tests read the same composition from a
checked-in fixture, which must not drift from it.

The overlay bytes are read locally; only the pinned OAD is downloaded. No
provider is called.
"""
import copy
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

from generate_identity_catalog_fixtures import ROOT, compose, platform_config

NOTION = "APIs/notion.com/2026-03-11/"
PIN = "0c8e229623efdcc1d4ab50111d17bcca3214a899"
CATALOGS = {
    "catalog/2026-12-22-notion-complete.json": "catalog/2026-11-20-reference-links.json",
    "catalog/2026-12-22-storage-metadata-notion-complete.json": "catalog/2026-11-16-storage-metadata.json",
}
OVERLAYS = ["auth", "identity", "pagination-v3", "operations", "crud-causality-v2",
            "completeness-v2", "write-preconditions-v2", "throttling-v3"]
FIXTURE = ROOT.parent / "integrations/syncables/app/src/fixtures/notion-complete-catalog.json"
# Every property type of Notion's page property values reference.
TYPES = {"title", "rich_text", "number", "checkbox", "url", "email", "phone_number",
         "select", "status", "multi_select", "date", "people", "relation", "files",
         "formula", "rollup", "unique_id", "verification", "place", "button",
         "created_time", "last_edited_time", "created_by", "last_edited_by"}


def validator(extension):
    spec = importlib.util.spec_from_file_location(
        extension.replace("-", "_") + "_validate",
        ROOT.parent / "openapi-extensions" / "spec" / extension / "validate.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class NotionCompleteTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.documents = {}
        with tempfile.TemporaryDirectory() as cache:
            for name in CATALOGS:
                catalog = json.loads((ROOT / name).read_text())
                cls.documents[name], _ = compose("notion", Path(cache), catalog)
        cls.document = cls.documents["catalog/2026-12-22-notion-complete.json"]

    def test_each_catalog_changes_only_the_notion_overlays(self):
        for name, base in CATALOGS.items():
            with self.subTest(catalog=name):
                catalog = json.loads((ROOT / name).read_text())
                previous = json.loads((ROOT / base).read_text())
                notion = platform_config("notion", catalog)
                prefix = "https://ontola.github.io/atomic-plugins/overlays/" + NOTION
                self.assertEqual(
                    notion["overlays"],
                    [f"{prefix}{kind}-{PIN}-overlay.yaml" for kind in OVERLAYS])
                restored = copy.deepcopy(catalog)
                platform_config("notion", restored)["overlays"] = platform_config("notion", previous)["overlays"]
                self.assertEqual(restored, previous)

    def test_both_catalogs_compose_the_same_notion_document(self):
        first, second = self.documents.values()
        self.assertEqual(first, second)

    def test_the_plugin_fixture_is_this_composition(self):
        # json round trip: the fixture holds what the proxy would serve.
        composed = json.loads(json.dumps(self.document, default=lambda value: value.isoformat()))
        self.assertEqual(json.loads(FIXTURE.read_text()), composed)

    def test_operations_a_workspace_sync_needs_are_present(self):
        paths = self.document["paths"]
        for path, method in [
            ("/search", "post"), ("/users", "get"), ("/users/me", "get"), ("/users/{user_id}", "get"),
            ("/data_sources/{data_source_id}", "get"), ("/data_sources/{data_source_id}/query", "post"),
            ("/pages", "post"), ("/pages/{page_id}", "get"), ("/pages/{page_id}", "patch"),
            ("/pages/{page_id}/markdown", "get"), ("/pages/{page_id}/markdown", "patch"),
        ]:
            with self.subTest(path=path, method=method):
                self.assertIn(method, paths[path])
        self.assertIn({"$ref": "#/components/parameters/MarkdownVersion"},
                      paths["/pages/{page_id}/markdown"]["get"]["parameters"])
        version = self.document["components"]["parameters"]["MarkdownVersion"]
        self.assertEqual(version["name"], "markdown_version")
        self.assertTrue(version["required"])
        self.assertEqual(version["schema"]["enum"], ["v2"])
        self.assertEqual(paths["/users"]["get"]["x-pagination"], [{"scheme": "queryCursorPages"}])

    def test_resources_collections_and_writes(self):
        resources = self.document["components"]["crudResources"]
        self.assertEqual(sorted(resources), ["data_source", "page", "user"])
        page = resources["page"]
        self.assertEqual(sorted(page["collections"]), ["pages", "workspace_pages"])
        self.assertEqual(page["collections"]["workspace_pages"]["x-list-body"]["filter"],
                         {"property": "object", "value": "page"})
        self.assertEqual(page["collections"]["pages"]["x-completeness"]["absent"], "removed")
        # Search "is not guaranteed to return everything": no completeness there.
        self.assertNotIn("x-completeness", page["collections"]["workspace_pages"])
        self.assertEqual(page["references"]["data_source"]["required"], False)
        paths = self.document["paths"]
        update = paths["/pages/{page_id}"]["patch"]
        self.assertEqual(update["x-crud"]["action"], "update")
        self.assertEqual(update["x-crud"]["patchFormat"], "custom")
        self.assertEqual(update["x-write-precondition"]["kind"], "readVerify")
        self.assertEqual(paths["/pages"]["post"]["x-crud"]["action"], "create")
        self.assertIn("x-throttling", self.document)

    def test_runtime_schema_covers_every_property_type_and_validates(self):
        runtime = self.document["components"]["crudResources"]["page"]["x-runtime-schema"]
        self.assertEqual(set(runtime["types"]), TYPES)
        self.assertEqual(runtime["describedBy"]["reference"], "data_source")
        self.assertEqual(runtime["match"], "id")
        for kind in ("select", "status", "multi_select"):
            self.assertEqual(runtime["types"][kind]["options"]["valueId"], "id")
        validator("runtime-schemas").validate(self.document)

    def test_no_overlay_points_at_the_deleted_notion_drive_app(self):
        for kind in OVERLAYS:
            text = (ROOT / f"{NOTION}{kind}-{PIN}-overlay.yaml").read_text()
            self.assertNotIn("integrations/notion/app", text.replace("v1\n# names integrations/notion/app/send.ts", ""), kind)


if __name__ == "__main__":
    unittest.main()
