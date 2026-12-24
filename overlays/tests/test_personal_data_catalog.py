"""The platforms the 2026-12-23 catalog adds beside LinkedIn and Facebook: composition only."""
import copy
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

import jsonschema

from generate_identity_catalog_fixtures import ROOT, compose, platform_config

SPEC = ROOT.parent / "openapi-extensions/spec"
CATALOG = json.loads((ROOT / "catalog/2026-12-23-personal-data.json").read_text())
GOOGLE = "https://www.googleapis.com/auth/"
# Platform: the scopes it asks for, and its collections.
OAUTH = {
    "gmail": ({GOOGLE + "gmail.readonly"}, {"messages", "threads", "labels"}),
    "google-contacts": ({GOOGLE + "contacts.readonly"}, {"contacts", "contactGroups"}),
    "mastodon-social": (
        {"read:accounts", "read:statuses", "read:bookmarks", "read:favourites", "read:notifications"},
        {"posts", "followedAccounts", "followers", "bookmarks", "favourites", "notifications"}),
    "vimeo": ({"public", "private"}, set()),
    "outlook": ({"offline_access", "User.Read", "Mail.Read", "Contacts.Read", "Calendars.Read"},
                {"messages", "mailFolders", "contacts", "calendars", "events"}),
    "onedrive": ({"offline_access", "User.Read", "Files.Read"}, {"driveItems"}),
}
OTHER = {"interactive-brokers": set(), "bluesky": set(), "hackmd": {"notes", "teams", "teamNotes"}}


def validator(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), SPEC / name / "validate.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class PersonalDataCatalogTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with tempfile.TemporaryDirectory() as directory:
            cls.documents = {name: compose(name, Path(directory), CATALOG)[0] for name in (*OAUTH, *OTHER)}

    def selected(self, platform):
        """[(method, path, scopes)] of the operations the selected profile covers."""
        document = self.documents[platform]
        profile = platform_config(platform, CATALOG)["selection"]["authenticationProfile"]
        scheme = document["components"]["x-authentication-profiles"][profile]["securityScheme"]
        return [(method, path, set(requirement[scheme]))
                for path, item in document["paths"].items()
                for method, operation in item.items() if isinstance(operation, dict)
                for requirement in operation.get("security", []) if set(requirement) == {scheme}]

    def test_the_selected_operations_are_reads_with_these_scopes_only(self):
        for platform, (scopes, _) in OAUTH.items():
            with self.subTest(platform=platform):
                operations = self.selected(platform)
                self.assertEqual({method for method, _, _ in operations}, {"get"})
                self.assertEqual(set().union(*(asked for _, _, asked in operations)), scopes)

    def test_the_documents_without_a_profile_have_only_reads(self):
        for platform in OTHER:
            for path, item in self.documents[platform]["paths"].items():
                self.assertEqual(set(item), {"get"}, path)

    def test_the_collections(self):
        expected = {name: collections for name, (_, collections) in OAUTH.items()} | OTHER
        for platform, collections in expected.items():
            resources = self.documents[platform]["components"].get("crudResources", {})
            found = {name for resource in resources.values() for name in resource["collections"]}
            self.assertEqual(found, collections, platform)

    def test_mastodon_talks_to_mastodon_social_only(self):
        document = self.documents["mastodon-social"]
        self.assertEqual(document["servers"], [{"url": "https://mastodon.social"}])

    def test_bluesky_asks_for_no_credential(self):
        self.assertEqual(self.documents["bluesky"]["security"], [])

    def test_google_keep_says_before_sign_in_that_an_administrator_must_approve(self):
        with tempfile.TemporaryDirectory() as directory:
            document = compose("google-keep", Path(directory), CATALOG)[0]
        summary = document["components"]["securitySchemes"]["googleKeepOAuth"]["x-oauth-authorization-help"]["summary"]
        self.assertIn("administrator has approved", summary)
        self.assertIn("Personal Google accounts cannot connect", summary)

    def test_the_extension_validators_pass(self):
        for platform, document in self.documents.items():
            for name in ("pagination-schemes", "crud-causality"):
                with self.subTest(platform=platform, extension=name):
                    validator(name).validate(copy.deepcopy(document))

    def test_the_principals_match_their_schema(self):
        schema = json.loads((SPEC / "authenticated-principal/schema.json").read_text())
        for platform, path in (("mastodon-social", "/api/v1/accounts/verify_credentials"), ("hackmd", "/me"),
                               ("vimeo", "/me"), ("outlook", "/me"), ("onedrive", "/me")):
            operation = self.documents[platform]["paths"][path]["get"]
            jsonschema.validate(operation["x-authenticated-principal"], schema)


if __name__ == "__main__":
    unittest.main()
