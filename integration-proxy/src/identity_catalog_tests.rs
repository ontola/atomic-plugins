//! Composed-catalog fixtures (provenance in `tests/identity-catalog/sources.json`).
//!
//! These fixtures were pinned for the tenant-identity login that issue #54
//! removed. The identity operations they declare are no longer read; the
//! tests below keep asserting what the proxy still takes from them: the OAuth
//! provider and its scopes, composed from the real pinned sources.
use serde_json::json;

use crate::catalog::Catalog;
use crate::providers::SecurityScheme;

type MethodPath<'a> = (&'a str, &'a str);
type RouteSet<'a> = &'a [MethodPath<'a>];
/// Platform, scopes, and the `(path, query)` reads it must allow.
type ReadCase<'a> = (&'a str, &'a [&'a str], &'a [(&'a str, &'a str)]);

fn catalog(platform: &str, source: &str, selection: serde_json::Value) -> Catalog {
    Catalog::from_test_document(platform, serde_yaml::from_str(source).unwrap(), selection)
}

#[test]
fn composed_google_calendar_keeps_its_data_scopes() {
    let catalog = catalog(
        "google-calendar",
        include_str!("../tests/identity-catalog/google-calendar-composed.yaml"),
        // A leftover `tenantIdentity` selection is ignored, not an error.
        json!({
            "oauthSecurityScheme": "googleOffline",
            "tenantIdentity": {"operationId": "getGoogleAuthenticatedPrincipal", "namespace": "https://accounts.google.com"}
        }),
    );
    let provider = catalog.oauth_provider("google-calendar").unwrap();
    assert_eq!(
        provider.scopes,
        vec![
            "email",
            "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
            "https://www.googleapis.com/auth/calendar.events",
            "openid",
            "profile"
        ]
    );
}

/// The calls atomic-plugins' Calendar drive app (integrations/calendar/app/)
/// makes through the host relay, exactly as it makes them, against the same
/// checked-in composed document. `If-Match` itself is not a catalog question:
/// `upstream_request` forwards it for every allowed operation.
#[test]
fn composed_google_calendar_permits_the_calendar_app_operations() {
    let catalog = catalog(
        "google-calendar",
        include_str!("../tests/identity-catalog/google-calendar-composed.yaml"),
        json!({"oauthSecurityScheme": "googleOffline"}),
    );
    let events = "/calendar/v3/calendars/synthetic%40example.com/events";
    let allowed = [
        (
            "GET",
            "/calendar/v3/users/me/calendarList".to_string(),
            "maxResults=250&pageToken=next",
            false,
        ),
        (
            "GET",
            events.to_string(),
            "singleEvents=false&showDeleted=true&maxResults=250&pageToken=next",
            false,
        ),
        ("GET", format!("{events}/timed"), "", false),
        ("PATCH", format!("{events}/timed"), "sendUpdates=all", true),
    ];
    for (method, path, query, body) in &allowed {
        let target = catalog
            .allows("google-calendar", method, path)
            .unwrap_or_else(|| panic!("{method} {path} must be allowed"));
        assert_eq!(target.as_str(), "https://www.googleapis.com/calendar/v3");
        assert_eq!(
            catalog.required_headers("google-calendar", method, path),
            Some(vec![]),
            "{method} {path}"
        );
        catalog
            .validate_request(
                "google-calendar",
                method,
                path,
                Some(query),
                body.then_some("application/json"),
                *body,
            )
            .unwrap_or_else(|err| panic!("{method} {path}?{query}: {err}"));
    }

    // The declared enum is enforced; the relay path keeps the server's base.
    assert_eq!(
        catalog.validate_request(
            "google-calendar",
            "PATCH",
            &format!("{events}/timed"),
            Some("sendUpdates=everyone"),
            Some("application/json"),
            true,
        ),
        Err("query parameter value is not permitted")
    );
    assert!(catalog
        .allows("google-calendar", "GET", "/calendars/primary/events")
        .is_none());
}

#[test]
fn composed_github_issues_requests_the_repo_scope() {
    let catalog = catalog(
        "github-issues",
        include_str!("../tests/identity-catalog/github-issues-composed.yaml"),
        json!({"oauthSecurityScheme": "githubOAuth"}),
    );
    let provider = catalog.oauth_provider("github-issues").unwrap();
    assert_eq!(provider.scopes, vec!["repo"]);
}

#[tokio::test]
#[ignore = "downloads the pinned OAD sources the published catalog composes"]
async fn published_catalog_still_loads_with_tenant_identity_selections_present() {
    let catalog = Catalog::load_checked_in(&crate::build_http_client())
        .await
        .expect("published catalog must load through the runtime loader");
    for platform in ["google-calendar", "github-issues"] {
        assert!(
            catalog.oauth_provider(platform).is_ok(),
            "{platform} must still compose an OAuth provider"
        );
    }
}

/// Load the real composed Asana/Airtable catalog through the proxy's catalog
/// loader and OAuth profile parser. By default this uses the checked-in dated
/// catalog with exact local overlay bytes and immutable remote OAD pins. Set
/// `ASANA_AIRTABLE_CATALOG_URL` to repeat the same check against published Pages.
#[tokio::test]
#[ignore = "downloads pinned OAD sources; set ASANA_AIRTABLE_CATALOG_URL for the Pages run"]
async fn asana_airtable_profiles_are_read_only_and_proxy_compatible() {
    let client = crate::build_http_client();
    let catalog = if let Ok(url) = std::env::var("ASANA_AIRTABLE_CATALOG_URL") {
        Catalog::load(&url, &client).await
    } else {
        Catalog::load_checked_in_file(&client, "catalog/2026-10-08-asana-airtable.json").await
    }
    .expect("catalog and its immutable OAD/overlay pins must load");

    for (platform, expected_scopes) in [
        (
            "asana",
            vec![
                "projects:read",
                "tasks:read",
                "users:read",
                "workspaces:read",
            ],
        ),
        ("airtable", vec!["data.records:read", "schema.bases:read"]),
    ] {
        let provider = catalog
            .oauth_provider(platform)
            .unwrap_or_else(|error| panic!("{platform} profile must parse: {error}"));
        assert_eq!(
            provider.scopes, expected_scopes,
            "{platform} minimum scopes"
        );
        assert!(provider.use_pkce, "{platform} must use S256 PKCE");

        let (reads, writes): (RouteSet<'_>, RouteSet<'_>) = match platform {
            "asana" => (
                &[
                    ("GET", "/api/1.0/workspaces"),
                    ("GET", "/api/1.0/workspaces/ws-1/projects"),
                    ("GET", "/api/1.0/projects/p-1/tasks"),
                    ("GET", "/api/1.0/users"),
                ],
                &[
                    ("POST", "/api/1.0/workspaces"),
                    ("POST", "/api/1.0/projects/p-1/tasks"),
                    ("PUT", "/api/1.0/tasks/t-1"),
                    ("DELETE", "/api/1.0/tasks/t-1"),
                ],
            ),
            "airtable" => (
                &[
                    ("GET", "/v0/meta/bases"),
                    ("GET", "/v0/meta/bases/base-1/tables"),
                    ("GET", "/v0/base-1/Tasks"),
                    ("GET", "/v0/base-1/Tasks/rec-1"),
                ],
                &[
                    ("POST", "/v0/base-1/Tasks"),
                    ("PATCH", "/v0/base-1/Tasks/rec-1"),
                    ("DELETE", "/v0/base-1/Tasks/rec-1"),
                ],
            ),
            _ => unreachable!(),
        };
        for (method, path) in reads {
            assert!(
                catalog.allows(platform, method, path).is_some(),
                "{platform} profile must permit {method} {path}"
            );
        }
        for (method, path) in writes {
            assert!(
                catalog.allows(platform, method, path).is_none(),
                "{platform} profile must refuse {method} {path}"
            );
        }
    }

    // Exercise the proxy's configured-provider parser against both client
    // authentication methods Airtable advertises, using disposable test values.
    let names = [
        "OAUTH_AIRTABLE_CLIENT_ID",
        "OAUTH_AIRTABLE_CLIENT_SECRET",
        "OAUTH_AIRTABLE_CLIENT_AUTH_METHOD",
    ];
    let previous: Vec<_> = names.iter().map(std::env::var_os).collect();
    std::env::set_var(names[0], "runtime-test-client");
    std::env::set_var(names[1], "runtime-test-secret");
    for method in ["client_secret_basic", "none"] {
        std::env::set_var(names[2], method);
        let configured = crate::providers::Provider::configured(&catalog, "airtable")
            .unwrap_or_else(|error| panic!("Airtable {method} must parse: {error}"));
        match method {
            "client_secret_basic" => assert_eq!(
                configured.client_auth,
                crate::providers::ClientAuth::SecretBasic
            ),
            "none" => assert_eq!(configured.client_auth, crate::providers::ClientAuth::None),
            _ => unreachable!(),
        }
    }
    for (key, value) in names.iter().zip(previous) {
        match value {
            Some(value) => std::env::set_var(key, value),
            None => std::env::remove_var(key),
        }
    }
}

/// Load the candidate GitLab catalog through the proxy's real composition and
/// OAuth profile parser. This downloads its immutable OAD pin; set
/// GITLAB_CATALOG_URL after Pages publication to check the public copy.
#[tokio::test]
#[ignore = "downloads the pinned GitLab OAD sources; set GITLAB_CATALOG_URL for the Pages run"]
async fn gitlab_readonly_profile_is_scoped_and_proxy_compatible() {
    let client = crate::build_http_client();
    let catalog = if let Ok(url) = std::env::var("GITLAB_CATALOG_URL") {
        Catalog::load(&url, &client).await
    } else {
        Catalog::load_checked_in_file(&client, "catalog/2026-10-08-gitlab.json").await
    }
    .expect("GitLab catalog and its immutable OAD/overlay pins must load");

    let provider = catalog
        .oauth_provider("gitlab")
        .unwrap_or_else(|error| panic!("GitLab read-only profile must parse: {error}"));
    assert_eq!(provider.scopes, vec!["read_api"]);
    assert!(
        provider.use_pkce,
        "GitLab profile should use supported S256 PKCE"
    );

    for path in [
        "/api/v4/projects",
        "/api/v4/projects/41",
        "/api/v4/projects/41/issues",
        "/api/v4/projects/41/issues/2",
    ] {
        assert!(
            catalog.allows("gitlab", "GET", path).is_some(),
            "read_api profile must allow GET {path}"
        );
    }
    assert!(catalog
        .allows("gitlab", "POST", "/api/v4/projects")
        .is_none());
    assert!(catalog.allows("gitlab", "GET", "/api/v4/users").is_none());
    catalog
        .validate_request(
            "gitlab",
            "GET",
            "/api/v4/projects",
            Some("membership=true&per_page=100&page=2"),
            None,
            false,
        )
        .expect("the selected collection filters and pagination inputs must parse");
}

/// Parse the Google Tasks read-only profile from the unpublished combined
/// candidate catalog. Set GITLAB_TASKS_CATALOG_URL after Pages publication to
/// exercise the public copy.
#[tokio::test]
#[ignore = "downloads the pinned candidate OAD sources; set GITLAB_TASKS_CATALOG_URL for the Pages run"]
async fn google_tasks_readonly_profile_is_scoped_and_proxy_compatible() {
    let client = crate::build_http_client();
    let catalog = if let Ok(url) = std::env::var("GITLAB_TASKS_CATALOG_URL") {
        Catalog::load(&url, &client).await
    } else {
        Catalog::load_checked_in_file(&client, "catalog/2026-10-08-gitlab-tasks.json").await
    }
    .expect("combined candidate catalog and its immutable OAD/overlay pins must load");

    let provider = catalog
        .oauth_provider("google-tasks")
        .unwrap_or_else(|error| panic!("Google Tasks read-only profile must parse: {error}"));
    assert_eq!(
        provider.scopes,
        vec!["https://www.googleapis.com/auth/tasks.readonly"]
    );
    assert!(
        provider.use_pkce,
        "Google Tasks profile should use S256 PKCE"
    );

    for path in [
        "/tasks/v1/users/@me/lists",
        "/tasks/v1/lists/list-1/tasks",
        "/tasks/v1/lists/list-1/tasks/task-1",
    ] {
        assert!(
            catalog.allows("google-tasks", "GET", path).is_some(),
            "read-only profile must allow GET {path}"
        );
    }
    assert!(catalog
        .allows("google-tasks", "POST", "/tasks/v1/lists/list-1/tasks")
        .is_none());
    assert!(catalog
        .allows(
            "google-tasks",
            "PATCH",
            "/tasks/v1/lists/list-1/tasks/task-1"
        )
        .is_none());
    assert!(catalog
        .allows(
            "google-tasks",
            "DELETE",
            "/tasks/v1/lists/list-1/tasks/task-1"
        )
        .is_none());
}

/// Prepared ClickUp catalog: proxy-only read restrictions, no invented provider
/// scope. Pagination is blocked pending openapi-extensions#25; this is not a
/// claim of complete import or live OAuth certification.
#[tokio::test]
#[ignore = "downloads pinned candidate sources; set CLICKUP_CATALOG_URL for Pages"]
async fn clickup_read_profile_is_proxy_compatible_without_invented_scopes() {
    let client = crate::build_http_client();
    let catalog = if let Ok(url) = std::env::var("CLICKUP_CATALOG_URL") {
        Catalog::load(&url, &client).await
    } else {
        Catalog::load_checked_in_file(&client, "catalog/2026-10-08-gitlab-tasks-clickup.json").await
    }
    .expect("prepared catalog pins must compose");
    let provider = catalog
        .oauth_provider("clickup")
        .expect("ClickUp OAuth metadata must parse");
    assert_eq!(provider.authorization_url, "https://app.clickup.com/api");
    assert_eq!(
        provider.token_url,
        "https://api.clickup.com/api/v2/oauth/token"
    );
    assert!(
        provider.scopes.is_empty(),
        "ClickUp declares no selectable scopes"
    );
    assert!(
        !provider.use_pkce,
        "PKCE support is not documented by ClickUp"
    );
    for path in [
        "/api/v2/team",
        "/api/v2/team/123/task",
        "/api/v2/task/task-1",
    ] {
        assert!(catalog.allows("clickup", "GET", path).is_some());
        for method in ["POST", "PUT", "PATCH", "DELETE"] {
            assert!(catalog.allows("clickup", method, path).is_none());
        }
    }
    assert!(catalog.allows("clickup", "GET", "/api/v2/user").is_none());
    catalog
        .validate_request(
            "clickup",
            "GET",
            "/api/v2/team/123/task",
            Some("page=0"),
            None,
            false,
        )
        .expect("zero-based page request must validate");
}

/// LinkedIn and Facebook as the proxy loads them: scopes, no PKCE, the reads
/// it forwards and the version header it adds for LinkedIn.
#[tokio::test]
#[ignore = "downloads the pinned OAD sources"]
async fn linkedin_and_facebook_profiles_are_read_only_and_proxy_compatible() {
    let client = crate::build_http_client();
    let catalog = Catalog::load_checked_in_file(&client, "catalog/2026-12-23-personal-data.json")
        .await
        .expect("catalog and its immutable OAD/overlay pins must load");
    let cases: [ReadCase<'_>; 2] = [
        (
            "linkedin",
            &["r_dma_portability_self_serve"],
            &[
                ("/rest/memberAuthorizations", "q=memberAndApplication"),
                (
                    "/rest/memberSnapshotData",
                    "q=criteria&domain=PROFILE&start=1",
                ),
                (
                    "/rest/memberChangeLogs",
                    "q=memberAndApplication&startTime=1&count=50",
                ),
            ],
        ),
        (
            "facebook",
            &["public_profile", "user_posts"],
            &[
                ("/v27.0/me", ""),
                ("/v27.0/me/posts", "fields=id,message"),
                ("/v27.0/1001/posts", "limit=25&after=cursor"),
            ],
        ),
    ];
    for (platform, scopes, reads) in cases {
        let provider = catalog
            .oauth_provider(platform)
            .unwrap_or_else(|error| panic!("{platform} profile must parse: {error}"));
        assert_eq!(provider.scopes, scopes, "{platform}");
        assert!(!provider.use_pkce, "{platform}");
        for (path, query) in reads {
            assert!(
                catalog.allows(platform, "GET", path).is_some(),
                "GET {path}"
            );
            assert!(
                catalog.allows(platform, "POST", path).is_none(),
                "POST {path}"
            );
            catalog
                .validate_request(platform, "GET", path, Some(query), None, false)
                .unwrap_or_else(|error| panic!("{path}?{query}: {error}"));
            let version = match platform {
                "linkedin" => vec![("Linkedin-Version".into(), "202312".into())],
                _ => vec![],
            };
            assert_eq!(
                catalog.required_headers(platform, "GET", path),
                Some(version),
                "{path}"
            );
        }
    }
    // Page tokens live under /me/accounts; it must stay out of reach.
    assert!(catalog
        .allows("facebook", "GET", "/v27.0/me/accounts")
        .is_none());
}

/// The other platforms of the same catalog as the proxy loads them: the
/// credential each asks for, and the reads it forwards.
#[tokio::test]
#[ignore = "downloads the pinned OAD sources"]
async fn personal_data_platforms_are_read_only_and_proxy_compatible() {
    let client = crate::build_http_client();
    let catalog = Catalog::load_checked_in_file(&client, "catalog/2026-12-23-personal-data.json")
        .await
        .expect("catalog and its immutable OAD/overlay pins must load");
    const GMAIL: &str = "https://www.googleapis.com/auth/gmail.readonly";
    const CONTACTS: &str = "https://www.googleapis.com/auth/contacts.readonly";
    // The scopes are empty for a platform that takes a pasted token or nothing.
    let cases: [ReadCase<'_>; 9] = [
        (
            "gmail",
            &[GMAIL],
            &[
                ("/gmail/v1/users/me/messages", "maxResults=500&pageToken=a"),
                ("/gmail/v1/users/me/messages/m1", "format=full"),
                ("/gmail/v1/users/me/messages/m1/attachments/a1", ""),
                ("/gmail/v1/users/me/threads", "maxResults=500"),
                ("/gmail/v1/users/me/labels", ""),
            ],
        ),
        (
            "google-contacts",
            &[CONTACTS],
            &[
                (
                    "/v1/people/me/connections",
                    "personFields=names,emailAddresses&pageSize=1000",
                ),
                ("/v1/people/c1", "personFields=names"),
                ("/v1/contactGroups", ""),
            ],
        ),
        (
            "mastodon-social",
            &[
                "read:accounts",
                "read:bookmarks",
                "read:favourites",
                "read:notifications",
                "read:statuses",
            ],
            &[
                ("/api/v1/accounts/verify_credentials", ""),
                ("/api/v1/accounts/7/statuses", "limit=40&max_id=1"),
                ("/api/v1/accounts/7/following", "limit=80"),
                ("/api/v1/bookmarks", "limit=40&max_id=1"),
                ("/api/v1/favourites", "limit=40"),
                ("/api/v1/notifications", "limit=40"),
            ],
        ),
        (
            "vimeo",
            &["private", "public"],
            &[
                ("/me/videos", "page=2&per_page=100"),
                ("/me/projects/1/videos", ""),
                ("/videos/123", ""),
            ],
        ),
        (
            "outlook",
            &[
                "Calendars.Read",
                "Contacts.Read",
                "Mail.Read",
                "User.Read",
                "offline_access",
            ],
            &[
                ("/v1.0/me/messages", "%24top=50&%24skip=50"),
                ("/v1.0/me/messages/AAMk", ""),
                ("/v1.0/me/events", "$top=50"),
                ("/v1.0/me/contacts", ""),
            ],
        ),
        (
            "onedrive",
            &["Files.Read", "User.Read", "offline_access"],
            &[
                ("/v1.0/me/drive/root/delta", "token=a"),
                ("/v1.0/me/drive/root/delta(token='a')", ""),
                ("/v1.0/me/drive/items/01ABC", ""),
            ],
        ),
        (
            "interactive-brokers",
            &[],
            &[
                (
                    "/AccountManagement/FlexWebService/SendRequest",
                    "q=123456&v=3",
                ),
                (
                    "/AccountManagement/FlexWebService/GetStatement",
                    "q=1234567890&v=3",
                ),
            ],
        ),
        (
            "bluesky",
            &[],
            &[(
                "/xrpc/com.atproto.repo.listRecords",
                "repo=bsky.app&collection=app.bsky.feed.post&limit=100&cursor=a",
            )],
        ),
        (
            "hackmd",
            &[],
            &[
                ("/v1/notes", ""),
                ("/v1/notes/n1", ""),
                ("/v1/teams/team-a/notes", ""),
            ],
        ),
    ];
    for (platform, scopes, reads) in cases {
        let scheme = catalog
            .security_scheme(platform)
            .unwrap_or_else(|error| panic!("{platform} must resolve: {error}"));
        match (platform, scheme) {
            ("interactive-brokers", SecurityScheme::ApiKey(key)) => {
                assert!(key.help_url.is_some() && key.key_check.is_none());
            }
            ("bluesky", SecurityScheme::NoCredential) => {}
            ("hackmd", SecurityScheme::Http(token)) => assert!(token.key_check.is_some()),
            (_, SecurityScheme::OAuth(provider)) => {
                let mut asked = provider.scopes.clone();
                asked.sort_unstable();
                assert_eq!(asked, scopes, "{platform}");
                assert_eq!(provider.use_pkce, platform != "vimeo", "{platform}");
            }
            _ => panic!("{platform} asks for another kind of credential"),
        }
        for (path, query) in reads {
            assert!(
                catalog.allows(platform, "GET", path).is_some(),
                "GET {path}"
            );
            for method in ["POST", "PUT", "PATCH", "DELETE"] {
                assert!(
                    catalog.allows(platform, method, path).is_none(),
                    "{method} {path}"
                );
            }
            catalog
                .validate_request(platform, "GET", path, Some(query), None, false)
                .unwrap_or_else(|error| panic!("{path}?{query}: {error}"));
        }
    }
    let version = "application/vnd.vimeo.*+json;version=3.4";
    assert_eq!(
        catalog.required_headers("vimeo", "GET", "/me/videos"),
        Some(vec![("Accept".into(), version.into())])
    );
    // Reads outside the selected profiles stay out of reach.
    for (platform, path) in [
        ("gmail", "/gmail/v1/users/me/settings/forwardingAddresses"),
        ("google-contacts", "/v1/otherContacts"),
        ("mastodon-social", "/api/v1/conversations"),
        ("outlook", "/v1.0/me/drive"),
        ("onedrive", "/v1.0/me/messages"),
    ] {
        assert!(catalog.allows(platform, "GET", path).is_none(), "{path}");
    }
}
