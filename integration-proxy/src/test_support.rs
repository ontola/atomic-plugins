//! Shared test helpers: an `AppState` without real I/O, and requests signed
//! the way an Atomic client signs them.
use crate::agent_id::test_signer::Agent;
use crate::AppState;

pub const BASE_URL: &str = "https://proxy.example";
pub const PUBLIC_ORIGIN: &str = "https://proxy.example";

pub fn state(security: Option<crate::security::Security>) -> AppState {
    AppState {
        http_client: crate::build_http_client(),
        key: axum_extra::extract::cookie::Key::generate(),
        base_url: BASE_URL.into(),
        public_origin: PUBLIC_ORIGIN.into(),
        catalog: crate::catalog::Catalog::for_test("github-issues"),
        device: Default::default(),
        security,
        access: std::sync::Arc::new(crate::access::AllowAll),
        operator: crate::templates::Operator::new(
            crate::config::DEFAULT_OPERATOR_NAME,
            None,
            &crate::config::public_host(BASE_URL),
        ),
        // Off, so tests that make many key checks are not limited by
        // earlier runs; the limit's own tests turn it on.
        key_check_limit: 0,
        key_check_window: crate::KEY_CHECK_WINDOW,
        trust_forwarded_for: crate::config::TrustForwardedFor::None,
        return_origins: None,
        webhooks: None,
        pacer: std::sync::Arc::default(),
        test_upstream: None,
    }
}

pub fn router_without_database() -> axum::Router {
    crate::router(state(None))
}

pub async fn security() -> crate::security::Security {
    crate::security::Security::connect(
        &crate::security::tests::test_database_url(),
        crate::security::tests::TEST_KEY,
    )
    .await
    .expect("connect to TEST_DATABASE_URL")
}

/// A request to `path` (path and query) signed by `agent` for this state's
/// public base URL, now.
pub fn signed_request(
    state: &AppState,
    agent: &Agent,
    method: &str,
    path: &str,
    body: Vec<u8>,
) -> axum::http::Request<axum::body::Body> {
    signed_request_at(state, agent, method, path, body, unique_now_ms())
}

pub fn signed_request_at(
    state: &AppState,
    agent: &Agent,
    method: &str,
    path: &str,
    body: Vec<u8>,
    timestamp_ms: u64,
) -> axum::http::Request<axum::body::Body> {
    let url = crate::signature::signed_url(&state.base_url, path);
    build(agent, method, path, &url, body, timestamp_ms)
}

/// A request to `path` whose signature covers `url` instead of the proxy's
/// configured public URL.
pub fn signed_request_for_url(
    agent: &Agent,
    method: &str,
    path: &str,
    url: &str,
    body: Vec<u8>,
) -> axum::http::Request<axum::body::Body> {
    build(agent, method, path, url, body, unique_now_ms())
}

/// A signed request presenting `connection_key` (any `x-connection-key`
/// value, or none) instead of the test connections' key.
pub fn signed_request_with_key(
    state: &AppState,
    agent: &Agent,
    method: &str,
    path: &str,
    body: Vec<u8>,
    connection_key: Option<&str>,
) -> axum::http::Request<axum::body::Body> {
    let url = crate::signature::signed_url(&state.base_url, path);
    build_with_key(
        agent,
        method,
        path,
        &url,
        body,
        unique_now_ms(),
        connection_key,
    )
}

fn build(
    agent: &Agent,
    method: &str,
    path: &str,
    url: &str,
    body: Vec<u8>,
    timestamp_ms: u64,
) -> axum::http::Request<axum::body::Body> {
    build_with_key(
        agent,
        method,
        path,
        url,
        body,
        timestamp_ms,
        Some(&test_connection_key()),
    )
}

fn build_with_key(
    agent: &Agent,
    method: &str,
    path: &str,
    url: &str,
    body: Vec<u8>,
    timestamp_ms: u64,
    connection_key: Option<&str>,
) -> axum::http::Request<axum::body::Body> {
    let mut builder = axum::http::Request::builder()
        .method(method)
        .uri(path)
        .header("content-type", "application/json")
        .extension(BodyCopy(body.clone()));
    // By default every signed test request presents the key test
    // connections are sealed under, as a client that holds it would;
    // routes that need no key ignore it.
    for (name, value) in crate::signature::test_headers_with_key(
        agent,
        method,
        url,
        timestamp_ms,
        &body,
        connection_key,
    ) {
        builder = builder.header(name, value);
    }
    builder.body(axum::body::Body::from(body)).unwrap()
}

/// The `x-connection-key` value (`k1.` form) for connections made by
/// `Security::create_connection`.
pub fn test_connection_key() -> String {
    format!(
        "k1.{}",
        crate::security::ConnectionKey::for_tests().to_base64_for_tests()
    )
}

/// Distinct per call, so two otherwise identical requests signed in the same
/// millisecond are not mistaken for a replay of each other.
pub fn unique_now_ms() -> u64 {
    static OFFSET: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    crate::now_ms() - 60_000 + OFFSET.fetch_add(1, std::sync::atomic::Ordering::SeqCst) % 60_000
}

/// Synthetic OAuth registrations with a different environment prefix per
/// fixture, so tests never rotate another test's or an operator's registration.
pub struct OAuthTestEnvironment {
    pub platform: String,
    prefix: String,
    previous: std::collections::BTreeMap<String, Option<std::ffi::OsString>>,
}

impl OAuthTestEnvironment {
    pub fn new() -> Self {
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let platform = format!(
            "client-binding-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        );
        Self {
            prefix: crate::config::Config::provider_env_prefix(&platform).unwrap(),
            platform,
            previous: Default::default(),
        }
    }

    pub fn set(&mut self, suffix: &str, value: &str) {
        let name = format!("{}_{}", self.prefix, suffix);
        self.previous
            .entry(name.clone())
            .or_insert_with(|| std::env::var_os(&name));
        std::env::set_var(name, value);
    }
}

impl Drop for OAuthTestEnvironment {
    fn drop(&mut self) {
        for (name, previous) in &self.previous {
            match previous {
                Some(value) => std::env::set_var(name, value),
                None => std::env::remove_var(name),
            }
        }
    }
}

/// The same request again, headers and all. Only for requests built by this
/// module, whose bodies are known: the clone carries the original's body.
pub fn clone_request(
    request: &axum::http::Request<axum::body::Body>,
) -> axum::http::Request<axum::body::Body> {
    let mut builder = axum::http::Request::builder()
        .method(request.method().clone())
        .uri(request.uri().clone());
    for (name, value) in request.headers() {
        builder = builder.header(name, value);
    }
    let body = request
        .extensions()
        .get::<BodyCopy>()
        .map(|copy| copy.0.clone())
        .unwrap_or_default();
    let mut clone = builder.body(axum::body::Body::from(body.clone())).unwrap();
    clone.extensions_mut().insert(BodyCopy(body));
    clone
}

#[derive(Clone)]
struct BodyCopy(Vec<u8>);

pub async fn body_json(response: axum::response::Response) -> serde_json::Value {
    let bytes = axum::body::to_bytes(response.into_body(), 1 << 20)
        .await
        .unwrap();
    serde_json::from_slice(&bytes)
        .unwrap_or_else(|_| panic!("not JSON: {}", String::from_utf8_lossy(&bytes)))
}

/// A synthetic document that declares two credential kinds, the way a bot
/// platform with OAuth user consent does (atomic-plugins#258), with the
/// authentication profiles of
/// openapi-extensions/spec/authentication-profiles. Invented data only.
///
/// - `GET /users/@me`: either credential (`identify` for the user);
/// - `GET /users/@me/guilds`: the user only (`guilds`);
/// - `GET /channels/{id}/messages`: the bot only;
/// - `POST /channels/{id}/messages`: anonymous or the bot;
/// - `GET /public`: anonymous only;
/// - `GET /combined`: bot and user together (unsupported);
/// - `GET /implicit`: an implicit-flow scheme only.
pub fn mixed_profiles_document(server: &str) -> serde_json::Value {
    serde_json::json!({
        "servers": [{"url": server}],
        "components": {
            "securitySchemes": {
                "botToken": {"type": "apiKey", "in": "header", "name": "Authorization"},
                "userOAuth": {"type": "oauth2", "flows": {"authorizationCode": {
                    "authorizationUrl": "https://auth.example/authorize",
                    "tokenUrl": "https://auth.example/token",
                    "scopes": {"identify": "Profile", "guilds": "Guilds", "unused": "Unused"}
                }}},
                "implicitOAuth": {"type": "oauth2", "flows": {"implicit": {
                    "authorizationUrl": "https://auth.example/authorize",
                    "scopes": {"everything": "Everything"}
                }}}
            },
            "x-authentication-profiles": {
                "user": {"securityScheme": "userOAuth", "description": "The person."},
                "bot": {"securityScheme": "botToken"}
            }
        },
        "paths": {
            "/users/@me": {"get": {"security": [{"botToken": []}, {"userOAuth": ["identify"]}]}},
            "/users/@me/guilds": {"get": {"security": [{"userOAuth": ["guilds"]}]}},
            "/channels/{id}/messages": {
                "get": {"security": [{"botToken": []}]},
                "post": {"security": [{}, {"botToken": []}]}
            },
            "/public": {"get": {"security": [{}]}},
            "/combined": {"get": {"security": [{"botToken": [], "userOAuth": ["unused"]}]}},
            "/implicit": {"get": {"security": [{"implicitOAuth": ["everything"]}]}}
        }
    })
}
