//! Machine-readable errors for signed API calls: `{"error": <code>,
//! "message": <text>}`. Clients branch on `error` (for example a plugin
//! frame asks its page for a new capability on `capability_expired`); the
//! message is for people and may change.
//! A classified credential renewal failure also has a fixed `reason`; other
//! errors and unclassified renewal paths omit it.
use axum::{
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Json,
};

/// Fixed, non-sensitive categories, never a provider's free-form response.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RefreshReason {
    MissingRefreshToken,
    ProviderRefused,
    Unavailable,
}

impl RefreshReason {
    fn code(self) -> &'static str {
        match self {
            Self::MissingRefreshToken => "missing_refresh_token",
            Self::ProviderRefused => "provider_refused",
            Self::Unavailable => "unavailable",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ApiError {
    // 401: who is calling could not be established.
    MissingSignature,
    UnsupportedSignatureVersion,
    InvalidAgent,
    AgentKeyMismatch,
    StaleTimestamp,
    BadSignature,
    Replayed,
    InvalidCapability,
    CapabilityExpired,
    CapabilityTooLong,
    WrongAudience,
    CapabilityKeyMismatch,
    UnsupportedAuthorization,
    InvalidToken,
    TokenScope,
    CredentialRefreshFailed,
    CredentialRefreshFailedWithReason(RefreshReason),
    InvalidTransferProof,
    // 403: the caller is known but not allowed.
    NotOwner,
    NotDelegated,
    CapabilityScope,
    AccessDenied(String),
    PlatformMismatch,
    /// The signer was retired by a key transfer (#410).
    AgentRetired,
    // 409
    /// The old owner still has open webhook subscriptions.
    TransferBlocked,
    /// The transfer would collide with what the new id already holds.
    TransferConflict,
    // 404
    UnknownConnection,
    /// The client-chosen connection id is taken (409).
    ConnectionExists,
    /// A transfer would re-key a connection whose token is being refreshed
    /// (409).
    RefreshInProgress,
    /// No `x-connection-key` on a request that needs the credential (401).
    ConnectionKeyRequired,
    /// The presented key or key grant is not usable here (403).
    InvalidConnectionKey,
    /// The request asked to be held to reads (`x-atomic-read-only`) and the
    /// catalog does not classify it as one (403).
    ReadOnly,
    // 400
    BadRequest(&'static str),
    InvalidHandoff,
    // 429: the proxy is pacing its own requests to the platform under the
    // provider's announced quota; retry after this long.
    ProviderQuota(std::time::Duration),
    // 5xx
    Unavailable,
    Internal,
}

impl ApiError {
    pub fn status(&self) -> StatusCode {
        use ApiError::*;
        match self {
            MissingSignature
            | UnsupportedSignatureVersion
            | InvalidAgent
            | AgentKeyMismatch
            | StaleTimestamp
            | BadSignature
            | Replayed
            | InvalidCapability
            | CapabilityExpired
            | CapabilityTooLong
            | WrongAudience
            | CapabilityKeyMismatch
            | InvalidToken
            | UnsupportedAuthorization
            | CredentialRefreshFailed
            | CredentialRefreshFailedWithReason(_)
            | InvalidTransferProof
            | ConnectionKeyRequired => StatusCode::UNAUTHORIZED,
            NotOwner | NotDelegated | CapabilityScope | TokenScope | AccessDenied(_)
            | PlatformMismatch | AgentRetired | InvalidConnectionKey | ReadOnly => {
                StatusCode::FORBIDDEN
            }
            TransferBlocked | TransferConflict | ConnectionExists | RefreshInProgress => {
                StatusCode::CONFLICT
            }
            UnknownConnection => StatusCode::NOT_FOUND,
            BadRequest(_) | InvalidHandoff => StatusCode::BAD_REQUEST,
            ProviderQuota(_) => StatusCode::TOO_MANY_REQUESTS,
            Unavailable => StatusCode::SERVICE_UNAVAILABLE,
            Internal => StatusCode::INTERNAL_SERVER_ERROR,
        }
    }

    pub fn code(&self) -> &'static str {
        use ApiError::*;
        match self {
            MissingSignature => "missing_signature",
            UnsupportedSignatureVersion => "unsupported_signature_version",
            InvalidAgent => "invalid_agent",
            AgentKeyMismatch => "agent_key_mismatch",
            StaleTimestamp => "stale_timestamp",
            BadSignature => "bad_signature",
            Replayed => "replayed",
            InvalidCapability => "invalid_capability",
            CapabilityExpired => "capability_expired",
            CapabilityTooLong => "capability_too_long",
            WrongAudience => "wrong_audience",
            CapabilityKeyMismatch => "capability_key_mismatch",
            UnsupportedAuthorization => "unsupported_authorization",
            InvalidToken => "invalid_token",
            TokenScope => "insufficient_scope",
            CredentialRefreshFailed | CredentialRefreshFailedWithReason(_) => {
                "credential_refresh_failed"
            }
            InvalidTransferProof => "invalid_transfer_proof",
            AgentRetired => "agent_retired",
            TransferBlocked => "transfer_blocked",
            TransferConflict => "transfer_conflict",
            NotOwner => "not_owner",
            NotDelegated => "not_delegated",
            CapabilityScope => "capability_scope",
            AccessDenied(_) => "access_denied",
            PlatformMismatch => "platform_mismatch",
            UnknownConnection => "unknown_connection",
            ConnectionExists => "connection_exists",
            RefreshInProgress => "refresh_in_progress",
            ConnectionKeyRequired => "connection_key_required",
            InvalidConnectionKey => "invalid_connection_key",
            ReadOnly => "read_only",
            BadRequest(_) => "bad_request",
            InvalidHandoff => "invalid_handoff",
            ProviderQuota(_) => "provider_quota",
            Unavailable => "unavailable",
            Internal => "internal",
        }
    }

    pub fn message(&self) -> String {
        use ApiError::*;
        match self {
            MissingSignature => "this endpoint requires an Atomic v2 request signature (x-atomic-agent, x-atomic-public-key, x-atomic-timestamp, x-atomic-signature)".into(),
            UnsupportedSignatureVersion => "x-atomic-signature-version must be 2".into(),
            InvalidAgent => "x-atomic-agent or x-atomic-public-key is not a valid atomic:agent id".into(),
            AgentKeyMismatch => "x-atomic-agent is not the agent of x-atomic-public-key".into(),
            StaleTimestamp => "x-atomic-timestamp is missing, malformed, or more than 5 minutes from the proxy's clock".into(),
            BadSignature => "x-atomic-signature does not verify over the atomic-request-v2 message".into(),
            Replayed => "this signed request was already used".into(),
            InvalidCapability => "the capability is malformed or not signed by the connection's owner".into(),
            CapabilityExpired => "the capability has expired; request a new one".into(),
            CapabilityTooLong => "the capability is valid for more than 15 minutes".into(),
            WrongAudience => "the capability is for a different proxy".into(),
            CapabilityKeyMismatch => "the request is not signed by the capability's cnf key".into(),
            UnsupportedAuthorization => "use an Atomic signature, Capability, or a Local Thought device access token; retired bearer connection codes are not accepted".into(),
            InvalidToken => "the Local Thought access token is invalid, expired or revoked".into(),
            TokenScope => "the client session does not grant this connection or operation".into(),
            CredentialRefreshFailed => "the provider refused to refresh this connection's token; connect again".into(),
            CredentialRefreshFailedWithReason(RefreshReason::MissingRefreshToken) => "this connection has no renewal credentials; review the provider's authorization requirements before reconnecting".into(),
            CredentialRefreshFailedWithReason(RefreshReason::ProviderRefused) => "the provider refused to renew this connection; connect again".into(),
            CredentialRefreshFailedWithReason(RefreshReason::Unavailable) => "the connection could not be renewed; try again later or contact the proxy operator".into(),
            InvalidTransferProof => "proof is not the new agent's signature over this transfer (old id, new id, this proxy's origin and this request's timestamp)".into(),
            AgentRetired => "this agent id was transferred to another one and can no longer own connections".into(),
            TransferBlocked => "the agent still has open webhook subscriptions; delete them before transferring".into(),
            TransferConflict => "the new agent already holds something the transfer would move (a runtime with the same agent); nothing was moved".into(),
            NotOwner => "only the connection's owner may do this".into(),
            NotDelegated => "the signing agent has no delegation for this connection".into(),
            CapabilityScope => "the capability is for a different connection or platform".into(),
            AccessDenied(reason) => format!("this agent may not use the proxy: {reason}"),
            PlatformMismatch => "the connection is for a different platform".into(),
            UnknownConnection => "no such connection; it was deleted, expired after 90 idle days, or never existed".into(),
            ConnectionExists => "a connection with this id already exists; choose another random id".into(),
            RefreshInProgress => "a token refresh is in progress for a connection this transfer would re-key; nothing was moved, retry in a few seconds".into(),
            ConnectionKeyRequired => "this request needs the connection's key in x-connection-key (k1.<key>, or an s1.<key grant> encrypted to this proxy); the proxy does not keep it".into(),
            InvalidConnectionKey => "x-connection-key is malformed, is a grant for another connection, caller or proxy, has expired, or is not this connection's key".into(),
            ReadOnly => "the request carries x-atomic-read-only and the catalog does not declare this method and path as a read".into(),
            BadRequest(message) => (*message).into(),
            InvalidHandoff => "invalid or expired connection code".into(),
            ProviderQuota(_) => "the proxy's requests to this platform are at the provider's announced quota for the proxy's address; retry after Retry-After seconds".into(),
            Unavailable => "the proxy's database is unavailable".into(),
            Internal => "internal error".into(),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let retry_after = match &self {
            ApiError::ProviderQuota(retry) => Some(retry.as_secs().max(1)),
            _ => None,
        };
        let bearer_error = match self {
            ApiError::InvalidToken => Some("Bearer error=\"invalid_token\""),
            ApiError::TokenScope => Some("Bearer error=\"insufficient_scope\""),
            _ => None,
        };
        let mut body = serde_json::json!({"error": self.code(), "message": self.message()});
        if let ApiError::CredentialRefreshFailedWithReason(reason) = &self {
            body["reason"] = reason.code().into();
        }
        let mut response = (self.status(), Json(body)).into_response();
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
        if let Some(error) = bearer_error {
            response
                .headers_mut()
                .insert(header::WWW_AUTHENTICATE, error.parse().unwrap());
        }
        if let Some(seconds) = retry_after {
            response
                .headers_mut()
                .insert(header::RETRY_AFTER, seconds.into());
        }
        response
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn refresh_reasons_keep_the_existing_wire_code_and_do_not_leak_to_other_errors() {
        for (reason, expected) in [
            (RefreshReason::MissingRefreshToken, "missing_refresh_token"),
            (RefreshReason::ProviderRefused, "provider_refused"),
            (RefreshReason::Unavailable, "unavailable"),
        ] {
            let response = ApiError::CredentialRefreshFailedWithReason(reason).into_response();
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
            let body = crate::test_support::body_json(response).await;
            assert_eq!(body["error"], "credential_refresh_failed");
            assert_eq!(body["reason"], expected);
            assert_eq!(body.as_object().unwrap().len(), 3);
        }
        for error in [
            ApiError::NotOwner,
            ApiError::InvalidConnectionKey,
            ApiError::CredentialRefreshFailed,
        ] {
            assert!(crate::test_support::body_json(error.into_response())
                .await
                .get("reason")
                .is_none());
        }
    }

    #[test]
    fn provider_quota_is_a_429_with_retry_after_in_whole_seconds() {
        for (retry, header) in [(1, "1"), (40, "40"), (0, "1")] {
            let response =
                ApiError::ProviderQuota(std::time::Duration::from_secs(retry)).into_response();
            assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
            assert_eq!(response.headers()[header::RETRY_AFTER], header);
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        }
        assert!(!ApiError::NotOwner
            .into_response()
            .headers()
            .contains_key(header::RETRY_AFTER));
    }
}
