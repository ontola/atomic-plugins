//! The provider side of connecting: sending the browser to the provider's
//! authorization endpoint, and its callback. The callback exchanges the code
//! for a token and hands it to the browser as a short-lived, PKCE-bound
//! handoff (see `connect.rs`); it never establishes who the user is, which
//! `/connect/redeem`'s signature does.
use crate::{providers::Provider, AppState};
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Redirect, Response},
};
use axum_extra::extract::PrivateCookieJar;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use url::Url;

#[derive(Deserialize)]
pub struct Callback {
    code: Option<String>,
    error: Option<String>,
    state: String,
}
#[derive(Deserialize)]
struct Token {
    access_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    expires_in: Option<u64>,
}
fn error() -> Response {
    crate::connect::protected((
        StatusCode::BAD_REQUEST,
        "OAuth request could not be completed",
    ))
}

/// Answers a failed callback and logs the step that failed, since every step
/// gives the browser the same answer. Never log the code, the state or what
/// the provider said: `step` and `reason` are fixed words.
fn failed(
    platform: &str,
    step: &str,
    status: Option<StatusCode>,
    reason: Option<&str>,
) -> Response {
    tracing::warn!(
        platform,
        step,
        status = status.map(|status| status.as_u16()),
        reason,
        "OAuth callback failed"
    );
    error()
}

/// The RFC 6749 section 5.2 error code a token endpoint's error body names,
/// if any. Dropbox adds text after the code (`invalid_client: ...`).
fn token_error_code(body: &[u8]) -> Option<&'static str> {
    let body: serde_json::Value = serde_json::from_slice(body).ok()?;
    let error = body.get("error")?.as_str()?;
    [
        "invalid_client",
        "invalid_grant",
        "invalid_request",
        "invalid_scope",
        "unauthorized_client",
        "unsupported_grant_type",
    ]
    .into_iter()
    .find(|code| error.split(':').next() == Some(code))
}

fn append_provider_authorization(url: &mut Url, provider: &Provider, challenge: &str) {
    for (key, value) in &provider.authorization_params {
        url.query_pairs_mut().append_pair(key, value);
    }
    if provider.use_pkce {
        url.query_pairs_mut()
            .append_pair("code_challenge", challenge)
            .append_pair("code_challenge_method", "S256");
    }
}

fn callback_url(state: &AppState, name: &str) -> String {
    format!(
        "{}/oauth/{name}/callback",
        state.base_url.trim_end_matches('/')
    )
}

/// The provider authorization URL for `name`, with a new single-use state
/// row carrying the sealed `connect::OAuthContext`.
pub async fn begin(
    state: &AppState,
    name: &str,
    context: &crate::connect::OAuthContext,
) -> Result<String, ()> {
    let provider = Provider::configured(&state.catalog, name).map_err(|_| ())?;
    let security = state.security.as_ref().ok_or(())?;
    let bound_context = crate::connect::OAuthContext {
        request: context.request.clone(),
        binding: context.binding.clone(),
        client_id: Some(provider.client_id.clone()),
    };
    let context = security
        .seal(
            &serde_json::to_vec(&bound_context).map_err(|_| ())?,
            crate::connect::OAUTH_CONTEXT_AAD,
        )
        .map_err(|_| ())?;
    let oauth_state = crate::connect::random();
    let verifier = crate::connect::random();
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    security
        .store_connect_state(
            &oauth_state,
            &crate::security::ConnectState {
                platform: name.into(),
                verifier,
                context,
            },
        )
        .await
        .map_err(|_| ())?;
    let mut url = Url::parse(&provider.provider.authorization_url).map_err(|_| ())?;
    url.query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", &provider.client_id)
        .append_pair("redirect_uri", &callback_url(state, name))
        .append_pair("scope", &provider.provider.scopes.join(" "))
        .append_pair("state", &oauth_state);
    append_provider_authorization(&mut url, &provider.provider, &challenge);
    Ok(url.into())
}

pub async fn callback(
    Path(name): Path<String>,
    State(state): State<AppState>,
    Query(query): Query<Callback>,
    jar: PrivateCookieJar,
) -> Response {
    crate::connect::protected(callback_response(name, state, query, jar).await)
}

async fn callback_response(
    name: String,
    state: AppState,
    query: Callback,
    jar: PrivateCookieJar,
) -> Response {
    let Some(security) = &state.security else {
        return error();
    };
    let Ok(Some(stored)) = security.take_connect_state(&query.state).await else {
        // `name` is still whatever the URL says, so it is not logged.
        return failed("unknown", "state unknown, used or expired", None, None);
    };
    if stored.platform != name {
        return failed(&stored.platform, "callback of another platform", None, None);
    }
    // Validate the browser binding before looking at a cancellation or
    // exchanging the code: only the browser that approved the consent
    // screen may complete it.
    let Some(context) = crate::connect::oauth_context(security, &stored.context, &jar) else {
        return failed(&name, "not the browser that started it", None, None);
    };
    if context.request.platform != name {
        return error();
    }
    if query.error.is_some() || query.code.is_none() {
        let Ok(mut redirect) = Url::parse(&context.request.redirect_uri) else {
            return error();
        };
        redirect
            .query_pairs_mut()
            .append_pair("error", "access_denied");
        return (
            crate::connect::clear_provider_cookie(jar),
            Redirect::to(redirect.as_str()),
        )
            .into_response();
    }
    let Ok(provider) =
        Provider::configured_for_client(&state.catalog, &name, context.client_id.as_deref())
    else {
        return failed(&name, "client not configured", None, None);
    };
    #[cfg(test)]
    let provider = {
        let mut provider = provider;
        if let Some(upstream) = &state.test_upstream {
            provider.provider.token_url = format!("{}/token", upstream.trim_end_matches('/'));
        }
        provider
    };
    let code = query.code.unwrap();
    let callback = callback_url(&state, &name);
    let mut params = vec![
        ("grant_type", "authorization_code"),
        ("code", code.as_str()),
        ("redirect_uri", callback.as_str()),
    ];
    if provider.provider.use_pkce {
        params.push(("code_verifier", stored.verifier.as_str()));
    }
    let response = match provider
        .token_request(&state.http_client, &params)
        .send()
        .await
    {
        Ok(r) => r,
        Err(_) => return failed(&name, "token endpoint unreachable", None, None),
    };
    let status = response.status();
    let Ok(body) = response.bytes().await else {
        return failed(&name, "token answer cut off", Some(status), None);
    };
    if status.is_client_error() || status.is_server_error() {
        let reason = token_error_code(&body);
        return failed(&name, "token exchange refused", Some(status), reason);
    }
    let Ok(token) = serde_json::from_slice::<Token>(&body) else {
        // GitHub refuses a code or client with status 200.
        let reason = token_error_code(&body);
        return failed(&name, "no token in the answer", Some(status), reason);
    };
    let credential = crate::proxy::StoredCredential::OAuth {
        provider: name.clone(),
        client_id: Some(provider.client_id.clone()),
        access_token: token.access_token,
        refresh_token: token.refresh_token,
        expires_at: token.expires_in.map(|seconds| crate::now_secs() + seconds),
    };
    match crate::connect::handoff(security, &context.request, credential).await {
        Ok(code) => {
            crate::connect::finish_with_connection_code(jar, &context.request.redirect_uri, &code)
        }
        Err(()) => failed(&name, "could not store the connection", None, None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_token_error_is_logged_as_a_known_code_only() {
        let code = |body: &str| token_error_code(body.as_bytes());
        assert_eq!(
            code(r#"{"error":"invalid_client: Invalid client_id or client_secret"}"#),
            Some("invalid_client")
        );
        assert_eq!(
            code(r#"{"error":"invalid_grant","error_description":"secret text"}"#),
            Some("invalid_grant")
        );
        for other in [
            r#"{"error":"secret text"}"#,
            r#"{"error":{"code":1}}"#,
            "<html>",
        ] {
            assert_eq!(code(other), None);
        }
    }

    fn document(requirement: &str) -> serde_json::Value {
        let mut document = serde_json::json!({
            "components": {
                "parameters": {"accessType": {
                    "name": "access_type", "in": "query",
                    "schema": {"type": "string", "enum": ["offline"]}
                }},
                "securitySchemes": {"auth": {
                    "type": "oauth2",
                    "x-oauth-authentication-details": {
                        "authorizationServerMetadata": {
                            "code_challenge_methods_supported": ["S256"]
                        },
                        "authorizationCode": {
                            "pkce": {"requirement": requirement},
                            "profile": {"parameters": [{
                                "parameter": {"$ref": "#/components/parameters/accessType"},
                                "value": "offline"
                            }]}
                        }
                    },
                    "flows": {"authorizationCode": {
                        "authorizationUrl": "https://auth.example/authorize",
                        "tokenUrl": "https://auth.example/token",
                        "scopes": {"read": "Read"}
                    }}
                }}
            },
            "security": [{"auth": ["read"]}],
            "paths": {}
        });
        if requirement == "unsupported" {
            document["components"]["securitySchemes"]["auth"]["x-oauth-authentication-details"]
                ["authorizationServerMetadata"]
                .as_object_mut()
                .unwrap()
                .remove("code_challenge_methods_supported");
        }
        document
    }

    #[test]
    fn authorization_details_add_trusted_profile_values_and_only_supported_pkce() {
        for (requirement, expects_pkce) in [("required", true), ("unsupported", false)] {
            let provider = Provider::from_document(&document(requirement), None).unwrap();
            let mut url = Url::parse(&provider.authorization_url).unwrap();
            append_provider_authorization(&mut url, &provider, "challenge");
            let pairs: Vec<_> = url.query_pairs().into_owned().collect();
            assert!(pairs.contains(&("access_type".into(), "offline".into())));
            assert_eq!(
                pairs.iter().any(|(key, _)| key == "code_challenge"),
                expects_pkce
            );
            assert_eq!(
                pairs.iter().any(|(key, _)| key == "code_challenge_method"),
                expects_pkce
            );
        }
    }

    #[test]
    fn explicit_consent_preserves_the_generated_oauth_parameters() {
        let mut doc = document("required");
        doc["paths"] = serde_json::json!({"/records":{"get":{}}});
        doc.pointer_mut("/components/securitySchemes/auth/x-oauth-authentication-details/authorizationCode/profile/parameters")
            .unwrap().as_array_mut().unwrap().push(serde_json::json!({
                "parameter":{"name":"prompt","in":"query","schema":{"type":"string","enum":["consent"]}},
                "value":"consent"
            }));
        let provider = Provider::from_document(&doc, None).unwrap();
        let mut url = Url::parse("https://auth.example/authorize?client_id=fixture-client&redirect_uri=https%3A%2F%2Fproxy.example%2Foauth%2Fexample%2Fcallback&response_type=code&scope=read&state=fixture-state").unwrap();
        let before: Vec<_> = url.query_pairs().into_owned().collect();
        append_provider_authorization(&mut url, &provider, "fixture-challenge");
        let pairs: Vec<_> = url.query_pairs().into_owned().collect();
        for pair in before {
            assert_eq!(pairs.iter().filter(|value| **value == pair).count(), 1);
        }
        for pair in [
            ("access_type", "offline"),
            ("prompt", "consent"),
            ("code_challenge", "fixture-challenge"),
            ("code_challenge_method", "S256"),
        ] {
            assert_eq!(
                pairs
                    .iter()
                    .filter(|(name, value)| name == pair.0 && value == pair.1)
                    .count(),
                1
            );
        }
        assert_eq!(pairs.len(), 9);
        assert_eq!(provider.scopes, ["read"]);
    }
}
