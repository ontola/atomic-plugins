//! The proxy on a real port, in front of a local stand-in for a provider.
//!
//! The binary cannot be pointed at one: catalog sources are HTTPS only, a
//! request goes to the `servers` URL of the composed document, and the TLS
//! roots are compiled in. So an end-to-end test of a host against this proxy
//! (atomic-plugins `integrations/syncables/e2e`) starts this test instead:
//!
//! ```sh
//! HARNESS_PORT=19472 HARNESS_UPSTREAM=http://127.0.0.1:19473 \
//! HARNESS_CATALOG=catalog/2026-12-22-storage-metadata-notion-complete.json \
//! TEST_DATABASE_URL=postgres://… cargo test local_harness -- --ignored --nocapture
//! ```
//!
//! It is everything [`crate::serve`] serves: the router, the PostgreSQL
//! store, signatures, key grants, the catalog composed from the checked-in
//! `overlays/` (as `Catalog::load_checked_in_file` does for every catalog
//! test). Only where the provider is differs, through the hook the other
//! tests use: with `test_upstream` set, a forwarded request keeps its path
//! and query and goes to that origin, and token requests go to its `/token`.
//! Nothing here is compiled into the binary.

#[tokio::test]
#[ignore = "serves until killed; needs HARNESS_PORT, HARNESS_UPSTREAM and TEST_DATABASE_URL"]
async fn serve_a_checked_in_catalog_in_front_of_a_local_upstream() {
    let (Ok(port), Ok(upstream)) = (
        std::env::var("HARNESS_PORT"),
        std::env::var("HARNESS_UPSTREAM"),
    ) else {
        // `--include-ignored` in CI: nothing to serve.
        return;
    };
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .try_init();
    let base_url =
        std::env::var("HARNESS_BASE_URL").unwrap_or_else(|_| format!("http://127.0.0.1:{port}"));
    let file = std::env::var("HARNESS_CATALOG")
        .unwrap_or_else(|_| crate::config::DEFAULT_CATALOG_FILE.to_owned());
    let mut state = crate::test_support::state(Some(crate::test_support::security().await));
    state.catalog = crate::catalog::Catalog::load_checked_in_file(&state.http_client, &file)
        .await
        .expect("the checked-in catalog composes");
    state.public_origin = url::Url::parse(&base_url)
        .expect("HARNESS_BASE_URL is a URL")
        .origin()
        .ascii_serialization();
    state.operator = crate::templates::Operator::new(
        crate::config::DEFAULT_OPERATOR_NAME,
        None,
        &crate::config::public_host(&base_url),
    );
    state.base_url = base_url;
    state.test_upstream = Some(upstream);
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port.parse::<u16>().unwrap()))
        .await
        .expect("HARNESS_PORT is free");
    for name in state.catalog.names() {
        if let Err(problem) = state
            .catalog
            .security_scheme(&name)
            .and_then(|scheme| match scheme {
                crate::providers::SecurityScheme::OAuth(_) => {
                    crate::providers::Provider::configured(&state.catalog, &name).map(|_| ())
                }
                _ => Ok(()),
            })
        {
            println!("harness: {name} cannot be connected: {problem}");
        }
    }
    println!("harness: serving {file} on {}", state.base_url);
    axum::serve(
        listener,
        crate::router(state).into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .await
    .unwrap();
}
