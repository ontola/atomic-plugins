"""LinkedIn and Facebook in the 2026-12-23 catalog: composition only, no provider is called."""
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
CONSENT = json.loads((ROOT / "catalog/2026-11-20-calendar-reconnect-consent.json").read_text())
NOTION = json.loads((ROOT / "catalog/2026-12-22-storage-metadata-notion-complete.json").read_text())
LINKS = json.loads((ROOT / "catalog/2026-11-20-reference-links.json").read_text())


def validator(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), SPEC / name / "validate.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def scopes(document, platform):
    profile = platform_config(platform, CATALOG)["selection"]["authenticationProfile"]
    scheme = document["components"]["x-authentication-profiles"][profile]["securityScheme"]
    return set(document["components"]["securitySchemes"][scheme]["flows"]["authorizationCode"]["scopes"])


class LinkedInFacebookTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with tempfile.TemporaryDirectory() as directory:
            cls.linkedin, _ = compose("linkedin", Path(directory), CATALOG)
            cls.facebook, _ = compose("facebook", Path(directory), CATALOG)

    def test_the_catalog_joins_the_newest_entries_and_then_adds_platforms(self):
        expected = copy.deepcopy(CONSENT["platforms"])
        names = [entry["name"] for entry in expected]
        expected[names.index("github")] = platform_config("github", LINKS)
        expected[names.index("notion")] = platform_config("notion", NOTION)
        keep = platform_config("google-keep", {"platforms": expected})
        keep["overlays"][-1] = keep["overlays"][-1].replace("/authorization-help-", "/authorization-help-v2-")
        added = CATALOG["platforms"][len(expected):]
        self.assertEqual(CATALOG["platforms"][:len(expected)], expected)
        self.assertEqual([entry["name"] for entry in added], [
            "linkedin", "facebook", "gmail", "google-contacts", "interactive-brokers",
            "mastodon-social", "bluesky", "hackmd", "vimeo", "outlook", "onedrive"])

    def test_every_operation_is_a_read(self):
        for document in (self.linkedin, self.facebook):
            for path, item in document["paths"].items():
                self.assertEqual(set(item), {"get"}, path)

    def test_the_selected_profiles_ask_for_these_scopes_only(self):
        self.assertEqual(scopes(self.linkedin, "linkedin"), {"r_dma_portability_self_serve"})
        self.assertEqual(scopes(self.facebook, "facebook"), {"public_profile", "user_posts"})

    def test_the_third_party_profile_covers_the_same_operations(self):
        for path, item in self.linkedin["paths"].items():
            schemes = {name for requirement in item["get"]["security"] for name in requirement}
            self.assertEqual(schemes, {"linkedinMember", "linkedinThirdParty"}, path)
        self.assertEqual(set(self.linkedin["components"]["x-authentication-profiles"]),
                         {"linkedinMember", "linkedinThirdParty"})

    def test_linkedin_has_no_collection_while_its_paging_cannot_be_declared(self):
        # The change log's inclusive startTime is not a §4.3.3 cursor, and a
        # snapshot row has no id; a collection would silently be incomplete.
        self.assertNotIn("crudResources", self.linkedin["components"])
        self.assertNotIn("paginationSchemes", self.linkedin["components"])

    def test_the_extension_validators_pass(self):
        for name in ("pagination-schemes", "crud-causality"):
            validator(name).validate(copy.deepcopy(self.facebook))

    def test_the_principals_match_their_schema(self):
        schema = json.loads((SPEC / "authenticated-principal/schema.json").read_text())
        for document, path in ((self.linkedin, "/memberAuthorizations"), (self.facebook, "/me")):
            jsonschema.validate(document["paths"][path]["get"]["x-authenticated-principal"], schema)


if __name__ == "__main__":
    unittest.main()
