use crate::{catalog::Catalog, config::Config};
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    env,
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Provider {
    pub authorization_url: String,
    pub token_url: String,
    pub scopes: Vec<String>,
    pub scope_descriptions: BTreeMap<String, String>,
    pub authorization_help: Option<AuthorizationHelp>,
    pub authorization_params: Vec<(String, String)>,
    pub use_pkce: bool,
    supported_client_auth: Option<Vec<String>>,
    token_operation: Option<TokenOperation>,
    refresh_operation: Option<TokenOperation>,
}

/// Optional, provider-authored help. Plain text only; it changes no authority.
#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AuthorizationHelp {
    pub summary: String,
    pub admin_approval: Option<AdminApproval>,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AdminApproval {
    pub description: String,
    pub documentation_url: String,
}

fn authorization_help(scheme: &Value) -> Result<Option<AuthorizationHelp>, String> {
    let Some(value) = scheme.get("x-oauth-authorization-help") else {
        return Ok(None);
    };
    let help: AuthorizationHelp =
        serde_json::from_value(value.clone()).map_err(|_| "invalid x-oauth-authorization-help")?;
    if help.summary.trim().is_empty() {
        return Err("OAuth authorization help summary must be nonempty".into());
    }
    if let Some(admin) = &help.admin_approval {
        if admin.description.trim().is_empty()
            || !url::Url::parse(&admin.documentation_url)
                .ok()
                .as_ref()
                .is_some_and(|url| plain_https(url) && url.fragment().is_none())
        {
            return Err(
                "OAuth admin help needs a description and credential-free HTTPS documentation URL"
                    .into(),
            );
        }
    }
    Ok(Some(help))
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct TokenOperation {
    json: bool,
    headers: Vec<(String, String)>,
    requires_basic: bool,
}

/// A static-secret OpenAPI `apiKey` security scheme: a declared parameter
/// name/location, filled in at proxy time from a browser-submitted secret.
/// There is no scopes concept and nothing to exchange or refresh.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ApiKeyScheme {
    /// The scheme's key in `components.securitySchemes`; a stored key is
    /// bound to it.
    pub scheme_name: String,
    pub name: String,
    pub location: ApiKeyLocation,
    /// The scheme's own `description`, shown as plain text next to the key
    /// field.
    pub description: Option<String>,
    /// `x-api-key-details.helpUrl`: where the person makes or finds a key
    /// (openapi-extensions/spec/api-key-details). Always `https`.
    pub help_url: Option<String>,
    /// `x-api-key-details.keyCheck`, resolved to a fixed URL.
    pub key_check: Option<KeyCheck>,
}

/// The operation called once with a pasted key, before it is sealed: a
/// parameterless `GET` on the document's own `https` server
/// (openapi-extensions/spec/api-key-details, section 4.2).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KeyCheck {
    pub url: url::Url,
    /// JSON Pointer into the response body selecting a display label.
    pub label_pointer: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ApiKeyLocation {
    Header,
    Query,
    Cookie,
}

/// Where a stored API key was declared to go when it was entered: the
/// scheme's `in` and `name` (a header name lower-cased, since header names
/// are case-insensitive). A stored key is bound to it.
#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
pub struct ApiKeyPlacement {
    #[serde(rename = "in")]
    pub location: String,
    pub name: String,
}

impl ApiKeyScheme {
    pub fn placement(&self) -> ApiKeyPlacement {
        let (location, name) = match self.location {
            ApiKeyLocation::Header => ("header", self.name.to_ascii_lowercase()),
            ApiKeyLocation::Query => ("query", self.name.clone()),
            ApiKeyLocation::Cookie => ("cookie", self.name.clone()),
        };
        ApiKeyPlacement {
            location: location.into(),
            name,
        }
    }
}

impl ApiKeyScheme {
    /// Read API-key capabilities from the composed document, never from platform names.
    pub fn from_document(document: &Value, selected_scheme: Option<&str>) -> Result<Self, String> {
        let schemes = document
            .pointer("/components/securitySchemes")
            .and_then(Value::as_object)
            .ok_or("missing security schemes")?;
        let candidates: Vec<_> = schemes
            .iter()
            .filter(|(_, scheme)| scheme.get("type").and_then(Value::as_str) == Some("apiKey"))
            .collect();
        let (scheme_name, scheme) = match selected_scheme {
            Some(selected) => candidates
                .iter()
                .find(|(name, _)| name.as_str() == selected)
                .copied()
                .ok_or("selected API key security scheme is not an apiKey scheme")?,
            None => match candidates.as_slice() {
                [candidate] => *candidate,
                _ => return Err(
                    "apiKeySecurityScheme selection is required when multiple apiKey schemes exist"
                        .into(),
                ),
            },
        };
        let name = scheme
            .get("name")
            .and_then(Value::as_str)
            .filter(|name| !name.is_empty())
            .ok_or("apiKey scheme must declare a non-empty name")?;
        let location = match scheme.get("in").and_then(Value::as_str) {
            Some("header") => ApiKeyLocation::Header,
            Some("query") => ApiKeyLocation::Query,
            Some("cookie") => ApiKeyLocation::Cookie,
            _ => return Err("apiKey scheme must declare a supported 'in' location".into()),
        };
        let (help_url, key_check) = api_key_details(document, scheme_name, scheme, false)?;
        Ok(Self {
            scheme_name: scheme_name.clone(),
            name: name.to_owned(),
            location,
            description: scheme
                .get("description")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|text| !text.is_empty())
                .map(str::to_owned),
            help_url,
            key_check,
        })
    }
}

/// Reads `x-api-key-details` (openapi-extensions/spec/api-key-details).
/// An invalid declaration is an error, not ignored: the consent page must
/// not silently drop a key check the document asks for. `basic` allows the
/// `basicCredentials` member, which only an `http` `basic` scheme may have;
/// [`HttpScheme::from_document`] reads it.
fn api_key_details(
    document: &Value,
    scheme_name: &str,
    scheme: &Value,
    basic: bool,
) -> Result<(Option<String>, Option<KeyCheck>), String> {
    let Some(details) = scheme.get("x-api-key-details") else {
        return Ok((None, None));
    };
    let details = details
        .as_object()
        .ok_or("x-api-key-details must be an object")?;
    if details
        .keys()
        .any(|key| key != "helpUrl" && key != "keyCheck" && !(basic && key == "basicCredentials"))
    {
        return Err("x-api-key-details has an unknown member".into());
    }
    let help_url = match details.get("helpUrl") {
        None => None,
        Some(value) => Some(
            value
                .as_str()
                .and_then(|value| url::Url::parse(value).ok())
                .filter(plain_https)
                .ok_or("x-api-key-details.helpUrl must be an https URL without userinfo")?
                .to_string(),
        ),
    };
    let key_check = match details.get("keyCheck") {
        None => None,
        Some(check) => Some(key_check(document, scheme_name, check)?),
    };
    Ok((help_url, key_check))
}

fn plain_https(url: &url::Url) -> bool {
    url.scheme() == "https"
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none()
}

fn key_check(document: &Value, scheme_name: &str, check: &Value) -> Result<KeyCheck, String> {
    let check = check
        .as_object()
        .ok_or("x-api-key-details.keyCheck must be an object")?;
    if check
        .keys()
        .any(|key| key != "operationId" && key != "label")
    {
        return Err("x-api-key-details.keyCheck has an unknown member".into());
    }
    let operation_id = check
        .get("operationId")
        .and_then(Value::as_str)
        .ok_or("x-api-key-details.keyCheck.operationId must be a string")?;
    let label_pointer = match check.get("label") {
        None => None,
        Some(label) => Some(
            label
                .as_str()
                .and_then(|label| label.strip_prefix("$response.body#"))
                .filter(|pointer| pointer.is_empty() || pointer.starts_with('/'))
                .ok_or("x-api-key-details.keyCheck.label must be a $response.body# expression")?
                .to_owned(),
        ),
    };
    let paths = document
        .get("paths")
        .and_then(Value::as_object)
        .ok_or("key check: document has no paths")?;
    let mut found = paths.iter().flat_map(|(path, item)| {
        [
            "get", "put", "post", "delete", "options", "head", "patch", "trace",
        ]
        .into_iter()
        .filter_map(move |method| {
            let operation = item.get(method)?;
            (operation.get("operationId").and_then(Value::as_str) == Some(operation_id))
                .then_some((path, item, method, operation))
        })
    });
    let (path, item, method, operation) = found
        .next()
        .ok_or("key check: operationId does not resolve")?;
    if found.next().is_some() {
        return Err("key check: operationId is not unique".into());
    }
    if method != "get" {
        return Err("key check: operation must use GET".into());
    }
    let declares_parameters = |value: &Value| {
        value
            .get("parameters")
            .and_then(Value::as_array)
            .is_some_and(|parameters| !parameters.is_empty())
    };
    if path.contains(['{', '}'])
        || declares_parameters(item)
        || declares_parameters(operation)
        || operation.get("requestBody").is_some()
    {
        return Err("key check: operation must take no parameters or body".into());
    }
    if !covers(document, operation, scheme_name) {
        return Err("key check: operation must require this security scheme".into());
    }
    let server = document
        .get("servers")
        .and_then(Value::as_array)
        .and_then(|servers| servers.first())
        .and_then(|server| server.get("url"))
        .and_then(Value::as_str)
        .ok_or("key check: document has no server")?;
    let mut url = url::Url::parse(server)
        .ok()
        .filter(|url| plain_https(url) && url.query().is_none() && !server.contains(['{', '}']))
        .ok_or("key check: the document's server must be a plain https URL")?;
    url.set_path(&format!("{}{}", url.path().trim_end_matches('/'), path));
    Ok(KeyCheck { url, label_pointer })
}

/// An OpenAPI `http` security scheme with `scheme: bearer` or
/// `scheme: basic`: a personal access token (or a token inside a Basic
/// credential) pasted on the consent page, sealed like an API key, and sent
/// in the `Authorization` header. Like an API key it has no scopes and
/// nothing to exchange or refresh.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HttpScheme {
    /// The scheme's key in `components.securitySchemes`; a stored token is
    /// bound to it.
    pub name: String,
    pub auth: HttpAuth,
    /// The scheme's own `description`, shown as plain text next to the
    /// token field.
    pub description: Option<String>,
    /// `x-api-key-details.helpUrl`, as for an API key. Always `https`.
    pub help_url: Option<String>,
    /// `x-api-key-details.keyCheck`, resolved to a fixed URL.
    pub key_check: Option<KeyCheck>,
}

/// How an `http` scheme carries the pasted token.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum HttpAuth {
    /// `Authorization: Bearer <token>`.
    Bearer,
    /// `Authorization: Basic base64(username:password)`, laid out by the
    /// scheme's `x-api-key-details.basicCredentials`.
    Basic(BasicCredentials),
}

/// Where the pasted token goes in a Basic credential, and what the other
/// half is (openapi-extensions/spec/api-key-details, section 4.3). There is
/// deliberately no layout in which the person types a password other than
/// the token itself.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BasicCredentials {
    /// The token is the username; the password is this fixed value (it may
    /// be empty).
    UsernameToken { password: String },
    /// The token is the password; the username is this fixed value.
    PasswordToken { username: String },
    /// The token is the password; the person types the username (an email
    /// address, an account name) in a field with this label.
    PasswordTokenAskingUsername { label: String },
}

/// What a stored Basic credential is bound to: the declared layout without
/// its display label, so relabelling the username field keeps connections
/// working while any change to where the token goes, or to a fixed half,
/// asks the person to connect again.
#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(tag = "token", rename_all = "snake_case")]
pub enum BasicLayout {
    /// The token is the username, with this fixed password.
    Username { password: String },
    /// The token is the password, with this fixed username, or with one the
    /// person typed (`None`).
    Password { username: Option<String> },
}

impl BasicCredentials {
    pub fn layout(&self) -> BasicLayout {
        match self {
            Self::UsernameToken { password } => BasicLayout::Username {
                password: password.clone(),
            },
            Self::PasswordToken { username } => BasicLayout::Password {
                username: Some(username.clone()),
            },
            Self::PasswordTokenAskingUsername { .. } => BasicLayout::Password { username: None },
        }
    }
}

/// The longest declared username field label, in characters.
const MAX_USERNAME_LABEL: usize = 100;

impl HttpScheme {
    /// Reads a `bearer` or `basic` `http` scheme from the composed document.
    /// Without `selected_scheme`, the document must declare exactly one.
    pub fn from_document(document: &Value, selected_scheme: Option<&str>) -> Result<Self, String> {
        let schemes = document
            .pointer("/components/securitySchemes")
            .and_then(Value::as_object)
            .ok_or("missing security schemes")?;
        let candidates: Vec<_> = schemes
            .iter()
            .filter(|(_, scheme)| http_auth_scheme(scheme).is_some())
            .collect();
        let (scheme_name, scheme) = match selected_scheme {
            Some(selected) => candidates
                .iter()
                .find(|(name, _)| name.as_str() == selected)
                .copied()
                .ok_or("selected http security scheme is not a bearer or basic http scheme")?,
            None => match candidates.as_slice() {
                [candidate] => *candidate,
                _ => {
                    return Err(
                        "httpSecurityScheme selection is required unless exactly one bearer or basic http scheme exists"
                            .into(),
                    )
                }
            },
        };
        let basic = http_auth_scheme(scheme) == Some("basic");
        let (help_url, key_check) = api_key_details(document, scheme_name, scheme, basic)?;
        let auth = if basic {
            HttpAuth::Basic(basic_credentials(
                scheme.pointer("/x-api-key-details/basicCredentials"),
            )?)
        } else {
            HttpAuth::Bearer
        };
        Ok(Self {
            name: scheme_name.clone(),
            auth,
            description: scheme
                .get("description")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|text| !text.is_empty())
                .map(str::to_owned),
            help_url,
            key_check,
        })
    }
}

/// `"bearer"` or `"basic"` for an `http` scheme of either kind (the
/// `scheme` value is case-insensitive, RFC 9110 section 11.1), else `None`.
fn http_auth_scheme(scheme: &Value) -> Option<&'static str> {
    if scheme.get("type").and_then(Value::as_str) != Some("http") {
        return None;
    }
    let name = scheme.get("scheme").and_then(Value::as_str)?;
    ["bearer", "basic"]
        .into_iter()
        .find(|known| name.eq_ignore_ascii_case(known))
}

/// Reads `x-api-key-details.basicCredentials`. A Basic scheme without it is
/// refused: nothing would then say that the password is a token rather than
/// the person's account password.
fn basic_credentials(declared: Option<&Value>) -> Result<BasicCredentials, String> {
    let declared = declared
        .ok_or("a basic http scheme needs x-api-key-details.basicCredentials")?
        .as_object()
        .ok_or("x-api-key-details.basicCredentials must be an object")?;
    if declared.keys().any(|key| {
        !matches!(
            key.as_str(),
            "token" | "username" | "usernameLabel" | "password"
        )
    }) {
        return Err("x-api-key-details.basicCredentials has an unknown member".into());
    }
    let string = |key: &str| -> Result<Option<&str>, String> {
        match declared.get(key) {
            None => Ok(None),
            Some(value) => value
                .as_str()
                .filter(|value| !value.chars().any(char::is_control))
                .map(Some)
                .ok_or_else(|| {
                    format!(
                        "x-api-key-details.basicCredentials.{key} must be a string without control characters"
                    )
                }),
        }
    };
    match (
        string("token")?,
        string("username")?,
        string("usernameLabel")?,
        string("password")?,
    ) {
        (Some("username"), None, None, Some(password)) => Ok(BasicCredentials::UsernameToken {
            password: password.to_owned(),
        }),
        (Some("password"), Some(username), None, None)
            if !username.is_empty() && !username.contains(':') =>
        {
            Ok(BasicCredentials::PasswordToken {
                username: username.to_owned(),
            })
        }
        (Some("password"), None, Some(label), None)
            if !label.trim().is_empty() && label.chars().count() <= MAX_USERNAME_LABEL =>
        {
            Ok(BasicCredentials::PasswordTokenAskingUsername {
                label: label.trim().to_owned(),
            })
        }
        _ => Err(
            "x-api-key-details.basicCredentials must be {token: username, password} or {token: password} with exactly one of username (without ':') or usernameLabel"
                .into(),
        ),
    }
}

/// Which kind of credential a catalog platform's composed document declares.
/// Resolved generically from the document's `securitySchemes`, never from the
/// platform's name.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SecurityScheme {
    OAuth(Provider),
    ApiKey(ApiKeyScheme),
    /// A `bearer` or `basic` `http` scheme: a pasted token.
    Http(HttpScheme),
    /// The document explicitly requires no security: top-level
    /// `security: []`, no declared security scheme, and no operation that
    /// requires one. Connecting takes consent only, stores no provider
    /// credential, and forwards requests with none.
    NoCredential,
}

impl SecurityScheme {
    /// Without an authentication profile, a document declares one kind of
    /// user credential. An `http` scheme counts only when the document
    /// declares neither `oauth2` nor `apiKey`: OAuth documents often declare
    /// `http` `basic` for their token endpoint's client authentication, and
    /// such documents resolve exactly as they did before `http` schemes were
    /// supported. A profile can still name an `http` scheme of such a
    /// document ([`SecurityScheme::for_profile`]).
    pub fn from_document(
        document: &Value,
        oauth_selected: Option<&str>,
        api_key_selected: Option<&str>,
        http_selected: Option<&str>,
    ) -> Result<Self, String> {
        if declares_no_security(document) {
            return Ok(Self::NoCredential);
        }
        let schemes = document
            .pointer("/components/securitySchemes")
            .and_then(Value::as_object)
            .ok_or("missing security schemes")?;
        let types: BTreeSet<&str> = schemes
            .values()
            .filter_map(|scheme| scheme.get("type").and_then(Value::as_str))
            .collect();
        match (types.contains("oauth2"), types.contains("apiKey")) {
            (true, false) => Provider::from_document(document, oauth_selected).map(Self::OAuth),
            (false, true) => {
                ApiKeyScheme::from_document(document, api_key_selected).map(Self::ApiKey)
            }
            (true, true) => Err(
                "platform declares both oauth2 and apiKey security schemes; mixed-kind catalogs are not supported"
                    .into(),
            ),
            (false, false)
                if schemes
                    .values()
                    .any(|scheme| scheme.get("type").and_then(Value::as_str) == Some("http")) =>
            {
                HttpScheme::from_document(document, http_selected).map(Self::Http)
            }
            (false, false) => Err("no supported security scheme found".into()),
        }
    }
}

impl SecurityScheme {
    /// Resolves the authentication profile the trusted catalog selection
    /// names (`x-authentication-profiles`,
    /// openapi-extensions/spec/authentication-profiles). Unlike
    /// [`SecurityScheme::from_document`], the document may declare several
    /// kinds of scheme: the profile's one scheme is used, and only for the
    /// operations it covers ([`covers`]). An unresolvable profile is an
    /// error, never a fallback to another scheme.
    pub fn for_profile(document: &Value, profile: &str) -> Result<Self, String> {
        let scheme_name = profile_scheme(document, profile)?;
        let scheme = document
            .pointer("/components/securitySchemes")
            .and_then(|schemes| schemes.get(scheme_name))
            .ok_or("authentication profile names an undeclared security scheme")?;
        if covered_operations(document, scheme_name) == 0 {
            return Err("authentication profile covers no operation".into());
        }
        match scheme.get("type").and_then(Value::as_str) {
            Some("oauth2") => {
                Provider::resolve(document, Some(scheme_name), Coverage::Profile).map(Self::OAuth)
            }
            Some("apiKey") => {
                ApiKeyScheme::from_document(document, Some(scheme_name)).map(Self::ApiKey)
            }
            Some("http") if http_auth_scheme(scheme).is_some() => {
                HttpScheme::from_document(document, Some(scheme_name)).map(Self::Http)
            }
            _ => Err("authentication profile's security scheme kind is not supported".into()),
        }
    }
}

/// The security scheme of `document`'s authentication profile `profile`
/// (openapi-extensions/spec/authentication-profiles, section 4.2). Checks the
/// declaration's shape; the scheme's existence and kind are the caller's.
pub fn profile_scheme<'a>(document: &'a Value, profile: &str) -> Result<&'a str, String> {
    let profiles = document
        .pointer("/components/x-authentication-profiles")
        .ok_or("document declares no authentication profiles")?
        .as_object()
        .ok_or("x-authentication-profiles must be an object")?;
    let declared = profiles
        .get(profile)
        .ok_or("selected authentication profile is not declared")?
        .as_object()
        .ok_or("an authentication profile must be an object")?;
    if declared
        .keys()
        .any(|key| key != "securityScheme" && key != "description")
    {
        return Err("authentication profile has an unknown member".into());
    }
    if declared
        .get("description")
        .is_some_and(|description| !description.is_string())
    {
        return Err("authentication profile description must be a string".into());
    }
    declared
        .get("securityScheme")
        .and_then(Value::as_str)
        .filter(|name| !name.is_empty())
        .ok_or_else(|| "authentication profile securityScheme must be a string".into())
}

/// Whether `scheme_name` alone authenticates `operation`: its effective
/// security (its own `security`, else the document's) has a requirement
/// whose only member is that scheme. An anonymous alternative (`{}`) next
/// to it does not matter; a requirement that combines it with another
/// scheme does not count.
pub fn covers(document: &Value, operation: &Value, scheme_name: &str) -> bool {
    operation
        .get("security")
        .or_else(|| document.get("security"))
        .and_then(Value::as_array)
        .is_some_and(|requirements| {
            requirements.iter().any(|requirement| {
                requirement
                    .as_object()
                    .is_some_and(|members| members.len() == 1 && members.contains_key(scheme_name))
            })
        })
}

const OPERATION_METHODS: [&str; 8] = [
    "get", "put", "post", "delete", "options", "head", "patch", "trace",
];

fn covered_operations(document: &Value, scheme_name: &str) -> usize {
    document
        .get("paths")
        .and_then(Value::as_object)
        .into_iter()
        .flat_map(|paths| paths.values())
        .flat_map(|item| {
            OPERATION_METHODS
                .iter()
                .filter_map(move |method| item.get(*method))
        })
        .filter(|operation| covers(document, operation, scheme_name))
        .count()
}

/// Which operations an OAuth scheme's scopes are derived from.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Coverage {
    /// Every operation must accept the scheme (or anonymous access); any
    /// other requirement makes the document unsupported.
    Every,
    /// Only the operations the scheme covers count; the selected
    /// authentication profile refuses the others per request.
    Profile,
}

/// Whether `document` opts out of security explicitly, as OpenAPI spells
/// it: a top-level `security` that is an empty array. Anything else that
/// mentions security (a declared scheme, or an operation with a non-empty
/// `security`) keeps the platform out of this kind, so a document that only
/// forgot its auth overlay is refused rather than connected without
/// credentials.
fn declares_no_security(document: &Value) -> bool {
    let top_level_empty = document
        .get("security")
        .and_then(Value::as_array)
        .is_some_and(Vec::is_empty);
    let no_schemes = document
        .pointer("/components/securitySchemes")
        .and_then(Value::as_object)
        .is_none_or(serde_json::Map::is_empty);
    let no_operation_security = document
        .get("paths")
        .and_then(Value::as_object)
        .into_iter()
        .flat_map(|paths| paths.values())
        .filter_map(Value::as_object)
        .flat_map(|item| item.values())
        .filter_map(|operation| operation.get("security"))
        .all(|security| security.as_array().is_some_and(Vec::is_empty));
    top_level_empty && no_schemes && no_operation_security
}

impl Provider {
    /// Read API capabilities from the composed document, never from platform names.
    pub fn from_document(document: &Value, selected_scheme: Option<&str>) -> Result<Self, String> {
        Self::resolve(document, selected_scheme, Coverage::Every)
    }

    fn resolve(
        document: &Value,
        selected_scheme: Option<&str>,
        coverage: Coverage,
    ) -> Result<Self, String> {
        let schemes = document
            .pointer("/components/securitySchemes")
            .and_then(Value::as_object)
            .ok_or("missing security schemes")?;
        let candidates: Vec<_> = schemes
            .iter()
            .filter_map(|(name, scheme)| {
                (scheme.get("type")?.as_str()? == "oauth2").then(|| {
                    scheme
                        .pointer("/flows/authorizationCode")
                        .map(|flow| (name, flow))
                })?
            })
            .collect();
        let (scheme_name, flow) = match selected_scheme {
            Some(selected) => candidates
                .iter()
                .find(|(name, _)| name.as_str() == selected)
                .copied()
                .ok_or("selected OAuth security scheme is not an authorization-code scheme")?,
            None => match candidates.as_slice() {
                [candidate] => *candidate,
                _ => return Err(
                    "oauthSecurityScheme selection is required when multiple authorization-code schemes exist"
                        .into(),
                ),
            },
        };
        let scheme = &schemes[scheme_name];
        validate_supported_authentication_details(scheme)?;
        let endpoint = |key: &str| -> Result<String, String> {
            let value = flow
                .get(key)
                .and_then(Value::as_str)
                .ok_or("missing OAuth endpoint")?;
            let url = url::Url::parse(value).map_err(|_| "invalid OAuth endpoint")?;
            if url.scheme() != "https"
                || url.host_str().is_none()
                || !url.username().is_empty()
                || url.password().is_some()
                || url.fragment().is_some()
            {
                return Err("OAuth endpoints must be credential-free HTTPS URLs".into());
            }
            Ok(value.into())
        };
        let declared = flow
            .get("scopes")
            .and_then(Value::as_object)
            .ok_or("missing OAuth scopes")?;
        let mut scopes = BTreeSet::new();
        let mut add_requirements = |requirements: Option<&Value>| -> Result<(), String> {
            let Some(requirements) = requirements else {
                return Ok(());
            };
            let requirements = requirements
                .as_array()
                .ok_or("invalid security requirements")?;
            // Alternatives are OR; choose a supported single-scheme alternative.
            let requirement = requirements.iter().find(|r| {
                r.as_object()
                    .is_some_and(|r| r.len() == 1 && r.contains_key(scheme_name))
            });
            let anonymous = requirements.is_empty()
                || requirements
                    .iter()
                    .any(|r| r.as_object().is_some_and(|r| r.is_empty()));
            let requirement = match (coverage, requirement) {
                // A profile asks for the scopes of every operation it sends
                // the token to, anonymous alternative or not, and of no
                // other: uncovered operations are refused per request.
                (Coverage::Profile, Some(requirement)) => requirement,
                (Coverage::Profile, None) => return Ok(()),
                (Coverage::Every, _) if anonymous => return Ok(()),
                (Coverage::Every, requirement) => requirement
                    .ok_or("operation requires an unsupported authentication combination")?,
            };
            for scope in requirement[scheme_name]
                .as_array()
                .ok_or("invalid scope requirements")?
            {
                let scope = scope.as_str().ok_or("invalid OAuth scope")?;
                if !declared.contains_key(scope) {
                    return Err("required OAuth scope is not declared".into());
                }
                scopes.insert(scope.to_string());
            }
            Ok(())
        };
        if let Some(paths) = document.get("paths").and_then(Value::as_object) {
            let helper_refs = ["tokenEndpointOperation", "refreshEndpointOperation"]
                .iter()
                .filter_map(|key| authentication_details(scheme)?.get(*key)?.as_str())
                .collect::<BTreeSet<_>>();
            for (path_name, path) in paths
                .iter()
                .filter_map(|(n, p)| p.as_object().map(|p| (n, p)))
            {
                for method in OPERATION_METHODS {
                    if let Some(operation) = path.get(method) {
                        let pointer = format!(
                            "#/paths/{}/{}",
                            path_name.replace('~', "~0").replace('/', "~1"),
                            method
                        );
                        if helper_refs.contains(pointer.as_str()) {
                            continue;
                        }
                        add_requirements(
                            operation
                                .get("security")
                                .or_else(|| document.get("security")),
                        )?;
                    }
                }
            }
        }
        let authorization_url = endpoint("authorizationUrl")?;
        let token_url = endpoint("tokenUrl")?;
        let authorization_params = authorization_params(document, scheme)?;
        validate_authorization_url(&authorization_url, &authorization_params)?;
        Ok(Self {
            authorization_url: authorization_url.clone(),
            token_url: token_url.clone(),
            scope_descriptions: scopes
                .iter()
                .map(|name| {
                    (
                        name.clone(),
                        declared[name].as_str().unwrap_or_default().to_owned(),
                    )
                })
                .collect(),
            scopes: scopes.into_iter().collect(),
            authorization_help: authorization_help(scheme)?,
            authorization_params,
            use_pkce: pkce_behavior(scheme)?,
            supported_client_auth: supported_client_auth(scheme)?,
            token_operation: operation_details(
                document,
                scheme,
                "tokenEndpointOperation",
                &token_url,
            )?,
            refresh_operation: operation_details(
                document,
                scheme,
                "refreshEndpointOperation",
                &token_url,
            )?,
        })
    }

    fn select_client_auth(&self, configured: Option<&str>) -> Result<ClientAuth, String> {
        let requires_basic = self
            .token_operation
            .as_ref()
            .is_some_and(|op| op.requires_basic)
            || self
                .refresh_operation
                .as_ref()
                .is_some_and(|op| op.requires_basic);
        let client_auth = match configured {
            Some(method) => ClientAuth::parse(method)?,
            None => match &self.supported_client_auth {
                Some(methods) => methods.iter().filter_map(|method| ClientAuth::parse(method).ok())
                    .find(|method| !requires_basic || *method == ClientAuth::SecretBasic)
                    .ok_or("no advertised client authentication method is supported by the proxy and token operations")?,
                None if requires_basic => ClientAuth::SecretBasic,
                None => ClientAuth::SecretPost,
            },
        };
        if requires_basic && client_auth != ClientAuth::SecretBasic {
            return Err("OAuth token operation requires client_secret_basic".into());
        }
        if self
            .supported_client_auth
            .as_ref()
            .is_some_and(|supported| {
                !supported
                    .iter()
                    .any(|method| method == client_auth.registered_name())
            })
        {
            return Err("configured client authentication method is not supported by the authorization server".into());
        }
        Ok(client_auth)
    }

    pub fn configured(catalog: &Catalog, name: &str) -> Result<ConfiguredProvider, String> {
        Ok(Self::configured_clients(catalog, name)?.active)
    }

    /// Resolve the registration bound into an opened credential or OAuth context.
    /// An absent binding is legacy data; a present, unknown binding never falls
    /// back to the active registration.
    pub(crate) fn configured_for_client(
        catalog: &Catalog,
        name: &str,
        client_id: Option<&str>,
    ) -> Result<ConfiguredProvider, String> {
        Self::configured_clients(catalog, name)?.select(client_id)
    }

    fn configured_clients(catalog: &Catalog, name: &str) -> Result<ClientRegistrations, String> {
        let provider = catalog.oauth_provider(name)?;
        let prefix = Config::provider_env_prefix(name)?;
        ClientRegistrations::load(provider, &prefix, |key| env::var(key).ok())
    }
}

/// Deployment registration data, separate from provider-authored metadata.
/// Neither this registry nor its errors format credentials or JSON input.
struct ClientRegistrations {
    active: ConfiguredProvider,
    previous: BTreeMap<String, ConfiguredProvider>,
    legacy_client_id: Option<String>,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct PreviousClient {
    client_id: String,
    #[serde(default)]
    client_secret: Option<String>,
    client_auth_method: String,
}

impl ClientRegistrations {
    fn load(
        provider: Provider,
        prefix: &str,
        get: impl Fn(&str) -> Option<String>,
    ) -> Result<Self, String> {
        let client_id = get(&format!("{prefix}_CLIENT_ID"))
            .ok_or_else(|| format!("{prefix}_CLIENT_ID must be set"))?;
        let method = get(&format!("{prefix}_CLIENT_AUTH_METHOD"));
        let client_auth = provider.select_client_auth(method.as_deref())?;
        let client_secret = if client_auth == ClientAuth::None {
            String::new()
        } else {
            get(&format!("{prefix}_CLIENT_SECRET"))
                .ok_or_else(|| format!("{prefix}_CLIENT_SECRET must be set"))?
        };
        let active = ConfiguredProvider {
            provider,
            client_id,
            client_secret,
            client_auth,
        };
        let invalid = || format!("{prefix}_PREVIOUS_CLIENTS is invalid");
        let previous: Vec<PreviousClient> = match get(&format!("{prefix}_PREVIOUS_CLIENTS")) {
            Some(value) if value.len() <= 64 * 1024 => {
                serde_json::from_str(&value).map_err(|_| invalid())?
            }
            Some(_) => return Err(invalid()),
            None => Vec::new(),
        };
        if previous.len() > 16 {
            return Err(invalid());
        }
        let mut clients = BTreeMap::new();
        for old in previous {
            if old.client_id.is_empty()
                || old.client_id.len() > 4096
                || old.client_id.chars().any(char::is_control)
                || old.client_id == active.client_id
                || clients.contains_key(&old.client_id)
            {
                return Err(invalid());
            }
            let client_auth = active
                .provider
                .select_client_auth(Some(&old.client_auth_method))
                .map_err(|_| invalid())?;
            let client_secret = match (client_auth.clone(), old.client_secret) {
                (ClientAuth::None, None) => String::new(),
                (ClientAuth::None, Some(secret)) if secret.is_empty() => String::new(),
                (ClientAuth::None, Some(_)) => return Err(invalid()),
                (_, Some(secret)) if !secret.is_empty() => secret,
                _ => return Err(invalid()),
            };
            clients.insert(
                old.client_id.clone(),
                ConfiguredProvider {
                    provider: active.provider.clone(),
                    client_id: old.client_id,
                    client_secret,
                    client_auth,
                },
            );
        }
        let legacy_client_id = get(&format!("{prefix}_LEGACY_CLIENT_ID"));
        if !clients.is_empty() && legacy_client_id.is_none() {
            return Err(format!(
                "{prefix}_LEGACY_CLIENT_ID is required with previous clients"
            ));
        }
        if legacy_client_id
            .as_ref()
            .is_some_and(|id| id != &active.client_id && !clients.contains_key(id))
        {
            return Err(format!("{prefix}_LEGACY_CLIENT_ID is not registered"));
        }
        Ok(Self {
            active,
            previous: clients,
            legacy_client_id,
        })
    }

    fn select(self, client_id: Option<&str>) -> Result<ConfiguredProvider, String> {
        let selected = client_id
            .or(self.legacy_client_id.as_deref())
            .unwrap_or(&self.active.client_id);
        if selected == self.active.client_id {
            Ok(self.active)
        } else {
            self.previous
                .get(selected)
                .cloned()
                .ok_or_else(|| "OAuth client registration is unavailable".into())
        }
    }
}

const RESERVED_AUTHORIZATION_PARAMETERS: &[&str] = &[
    "client_id",
    "client_secret",
    "redirect_uri",
    "response_type",
    "scope",
    "state",
    "code",
    "code_challenge",
    "code_challenge_method",
    "code_verifier",
];

fn authentication_details(scheme: &Value) -> Option<&Value> {
    scheme.get("x-oauth-authentication-details")
}

fn validate_supported_authentication_details(scheme: &Value) -> Result<(), String> {
    if scheme.get("oauth2MetadataUrl").is_some() {
        return Err("oauth2MetadataUrl discovery is not supported by this proxy".into());
    }
    let Some(details) = authentication_details(scheme) else {
        return Ok(());
    };
    let _details = details
        .as_object()
        .ok_or("OAuth authentication details must be an object")?;
    Ok(())
}

fn operation_details(
    document: &Value,
    scheme: &Value,
    key: &str,
    endpoint: &str,
) -> Result<Option<TokenOperation>, String> {
    let Some(reference) = authentication_details(scheme)
        .and_then(|d| d.get(key))
        .and_then(Value::as_str)
    else {
        return Ok(None);
    };
    let pointer = reference
        .strip_prefix('#')
        .ok_or("OAuth operation references must be local")?;
    if !pointer.ends_with("/post") {
        return Err("OAuth token operation must use POST".into());
    }
    let operation = document
        .pointer(pointer)
        .ok_or("OAuth operation reference does not resolve")?;
    let requires_basic = operation
        .get("security")
        .and_then(Value::as_array)
        .map(|reqs| {
            !reqs.is_empty()
                && reqs.iter().all(|r| {
                    r.as_object().is_some_and(|obj| {
                        obj.keys().any(|name| {
                            document
                                .pointer(&format!("/components/securitySchemes/{name}"))
                                .is_some_and(|s| {
                                    s.get("type").and_then(Value::as_str) == Some("http")
                                        && s.get("scheme")
                                            .and_then(Value::as_str)
                                            .is_some_and(|v| v.eq_ignore_ascii_case("basic"))
                                })
                        })
                    })
                })
        })
        .unwrap_or(false);
    let actual = operation_endpoint(document, &format!("#{pointer}"))
        .ok_or("OAuth operation reference is not a path operation")?;
    if actual != endpoint {
        return Err("OAuth token operation URL does not match OAuth endpoint".into());
    }
    let body = operation
        .get("requestBody")
        .and_then(|b| b.get("content"))
        .and_then(Value::as_object)
        .ok_or("OAuth token operation must declare request content")?;
    let json = body.contains_key("application/json");
    if !json && !body.contains_key("application/x-www-form-urlencoded") {
        return Err("OAuth token operation uses unsupported content type".into());
    }
    let mut headers = Vec::new();
    if let Some(parameters) = operation.get("parameters").and_then(Value::as_array) {
        for parameter in parameters {
            let parameter = if let Some(reference) = parameter.get("$ref").and_then(Value::as_str) {
                let pointer = reference
                    .strip_prefix('#')
                    .ok_or("OAuth parameter references must be local")?;
                document
                    .pointer(pointer)
                    .ok_or("OAuth parameter reference does not resolve")?
            } else {
                parameter
            };
            if parameter.get("in").and_then(Value::as_str) != Some("header") {
                continue;
            }
            let name = parameter
                .get("name")
                .and_then(Value::as_str)
                .ok_or("OAuth header parameter has no name")?;
            if name.eq_ignore_ascii_case("authorization") || name.eq_ignore_ascii_case("host") {
                return Err("OAuth operation cannot override protected headers".into());
            }
            let value = parameter
                .get("schema")
                .and_then(|s| s.get("default"))
                .or_else(|| {
                    parameter
                        .get("schema")
                        .and_then(|s| s.get("enum"))
                        .and_then(|e| e.as_array())
                        .filter(|a| a.len() == 1)
                        .and_then(|a| a.first())
                })
                .and_then(Value::as_str)
                .ok_or("OAuth header parameter needs a string default or singleton enum")?;
            headers.push((name.to_owned(), value.to_owned()));
        }
    }
    Ok(Some(TokenOperation {
        json,
        headers,
        requires_basic,
    }))
}

fn operation_endpoint(document: &Value, pointer: &str) -> Option<String> {
    let server = document
        .get("servers")?
        .as_array()?
        .first()?
        .get("url")?
        .as_str()?;
    let mut base = url::Url::parse(server).ok()?;
    for (path, item) in document.get("paths")?.as_object()? {
        for method in [
            "get", "put", "post", "delete", "options", "head", "patch", "trace",
        ] {
            let escaped = path.replace('~', "~0").replace('/', "~1");
            if format!("#/paths/{escaped}/{method}") == pointer && item.get(method).is_some() {
                base.set_path(&format!("{}{}", base.path().trim_end_matches('/'), path));
                return Some(base.to_string().trim_end_matches('/').to_owned());
            }
        }
    }
    None
}

fn supported_client_auth(scheme: &Value) -> Result<Option<Vec<String>>, String> {
    let Some(details) = authentication_details(scheme) else {
        return Ok(None);
    };
    let details = details
        .as_object()
        .ok_or("OAuth authentication details must be an object")?;
    let Some(metadata) = details.get("authorizationServerMetadata") else {
        return Ok(None);
    };
    let metadata = metadata
        .as_object()
        .ok_or("authorization server metadata must be an object")?;
    let Some(value) = metadata.get("token_endpoint_auth_methods_supported") else {
        return Ok(None);
    };
    let methods = value
        .as_array()
        .ok_or("invalid token endpoint authentication methods")?;
    if methods.is_empty() {
        return Err("token endpoint authentication methods must not be empty".into());
    }
    let parsed = methods
        .iter()
        .map(|method| {
            method
                .as_str()
                .map(str::to_owned)
                .ok_or_else(|| "invalid token endpoint authentication method".to_string())
        })
        .collect::<Result<Vec<_>, _>>()?;
    if parsed.iter().collect::<BTreeSet<_>>().len() != methods.len() {
        return Err("duplicate token endpoint authentication method".into());
    }
    Ok(Some(parsed))
}

fn pkce_behavior(scheme: &Value) -> Result<bool, String> {
    let Some(details) = authentication_details(scheme) else {
        // Preserve the proxy's established secure behavior when metadata is absent.
        return Ok(true);
    };
    let details = details
        .as_object()
        .ok_or("OAuth authentication details must be an object")?;
    if details
        .get("authorizationServerMetadata")
        .is_some_and(|metadata| !metadata.is_object())
    {
        return Err("authorization server metadata must be an object".into());
    }
    let methods_value = details
        .get("authorizationServerMetadata")
        .and_then(|metadata| metadata.get("code_challenge_methods_supported"));
    let methods = methods_value
        .map(|value| {
            let values = value
                .as_array()
                .ok_or("PKCE challenge methods must be an array")?;
            values
                .iter()
                .map(|value| value.as_str().ok_or("invalid PKCE challenge method"))
                .collect::<Result<Vec<_>, _>>()
        })
        .transpose()?;
    let pkce = details
        .get("authorizationCode")
        .and_then(|value| value.get("pkce"));
    let requirement = match pkce {
        Some(Value::Object(pkce)) => pkce
            .get("requirement")
            .and_then(Value::as_str)
            .ok_or("PKCE requirement must be a string")
            .map(Some)?,
        Some(_) => return Err("PKCE requirements must be an object".into()),
        None => None,
    };
    if requirement == Some("conditional") {
        let pkce = pkce.unwrap();
        if !pkce
            .get("requiredFor")
            .and_then(Value::as_array)
            .is_some_and(|values| {
                !values.is_empty() && values.iter().all(|value| value.is_string())
            })
            || pkce
                .get("description")
                .and_then(Value::as_str)
                .is_none_or(|value| value.trim().is_empty())
        {
            return Err("conditional PKCE requires requiredFor and description".into());
        }
    }
    if !matches!(
        requirement,
        None | Some("required" | "optional" | "conditional" | "unsupported")
    ) {
        return Err("invalid PKCE requirement".into());
    }
    if requirement == Some("unsupported") {
        if methods.is_some_and(|methods| !methods.is_empty()) {
            return Err("unsupported PKCE contradicts declared challenge methods".into());
        }
        return Ok(false);
    }
    if methods
        .as_ref()
        .is_some_and(|methods| !methods.contains(&"S256"))
    {
        return Err(
            "S256 is required by the proxy but is not supported by the authorization server".into(),
        );
    }
    if requirement.is_some() && methods.as_ref().is_none_or(|methods| methods.is_empty()) {
        return Err("PKCE requirement has no declared challenge methods".into());
    }
    Ok(true)
}

fn validate_authorization_url(
    authorization_url: &str,
    authorization_params: &[(String, String)],
) -> Result<(), String> {
    let url = url::Url::parse(authorization_url).map_err(|_| "invalid OAuth endpoint")?;
    let fixed: BTreeSet<_> = authorization_params
        .iter()
        .map(|(key, _)| key.as_str())
        .collect();
    if url.query_pairs().any(|(key, _)| {
        RESERVED_AUTHORIZATION_PARAMETERS.contains(&key.as_ref()) || fixed.contains(key.as_ref())
    }) {
        return Err("authorization URL query conflicts with generated OAuth parameters".into());
    }
    Ok(())
}

fn authorization_params(document: &Value, scheme: &Value) -> Result<Vec<(String, String)>, String> {
    let Some(parameters) = authentication_details(scheme)
        .and_then(|details| details.pointer("/authorizationCode/profile/parameters"))
    else {
        return Ok(Vec::new());
    };
    let parameters = parameters
        .as_array()
        .ok_or("invalid authorization parameters")?;
    let mut output = Vec::new();
    let mut names = BTreeSet::new();
    let mut emitted_names = BTreeSet::new();
    for entry in parameters {
        let parameter = entry
            .get("parameter")
            .ok_or("missing authorization parameter")?;
        let parameter = resolve_parameter(document, parameter)?;
        let name = parameter
            .get("name")
            .and_then(Value::as_str)
            .ok_or("authorization parameter has no name")?;
        if parameter.get("in").and_then(Value::as_str) != Some("query")
            || RESERVED_AUTHORIZATION_PARAMETERS.contains(&name)
            || !names.insert(name.to_owned())
        {
            return Err("invalid or duplicate authorization query parameter".into());
        }
        let value = entry
            .get("value")
            .ok_or("authorization parameter has no value")?;
        validate_schema(value, parameter.get("schema"))?;
        let mut serialized = Vec::new();
        serialize_parameter(name, value, parameter, &mut serialized)?;
        let local_names: BTreeSet<_> = serialized.iter().map(|(key, _)| key.clone()).collect();
        if local_names.iter().any(|key| emitted_names.contains(key)) {
            return Err("authorization parameters serialize to duplicate query names".into());
        }
        emitted_names.extend(local_names);
        output.extend(serialized);
    }
    Ok(output)
}

fn resolve_parameter<'a>(document: &'a Value, parameter: &'a Value) -> Result<&'a Value, String> {
    let Some(reference) = parameter.get("$ref").and_then(Value::as_str) else {
        return Ok(parameter);
    };
    let pointer = reference
        .strip_prefix('#')
        .ok_or("authorization parameter references must be local")?;
    document
        .pointer(pointer)
        .ok_or_else(|| "authorization parameter reference does not resolve".into())
}

fn validate_schema(value: &Value, schema: Option<&Value>) -> Result<(), String> {
    let Some(schema) = schema.and_then(Value::as_object) else {
        return Err("authorization parameter schema is required".into());
    };
    const SUPPORTED: &[&str] = &[
        "type",
        "enum",
        "items",
        "properties",
        "required",
        "additionalProperties",
        "title",
        "description",
        "default",
        "example",
        "examples",
        "deprecated",
        "readOnly",
        "writeOnly",
    ];
    if schema.keys().any(|key| !SUPPORTED.contains(&key.as_str())) {
        return Err("authorization parameter schema uses unsupported keywords".into());
    }
    let valid_type = match schema.get("type").and_then(Value::as_str) {
        Some("string") => value.is_string(),
        Some("boolean") => value.is_boolean(),
        Some("integer") => value.as_i64().is_some() || value.as_u64().is_some(),
        Some("number") => value.is_number(),
        Some("array") => {
            let values = value.as_array();
            values.is_some()
                && schema.get("items").is_some()
                && values.is_some_and(|values| {
                    values
                        .iter()
                        .all(|value| validate_schema(value, schema.get("items")).is_ok())
                })
        }
        Some("object") => {
            let Some(value) = value.as_object() else {
                return Err("authorization parameter value does not match its schema".into());
            };
            let properties = schema
                .get("properties")
                .and_then(Value::as_object)
                .ok_or("object authorization parameter requires properties")?;
            let required = schema
                .get("required")
                .map(|required| {
                    required
                        .as_array()
                        .ok_or("object schema required must be an array")?
                        .iter()
                        .map(|value| value.as_str().ok_or("invalid required property"))
                        .collect::<Result<Vec<_>, _>>()
                })
                .transpose()?
                .unwrap_or_default();
            let allows_additional =
                schema.get("additionalProperties").and_then(Value::as_bool) != Some(false);
            let known = value.iter().all(|(key, value)| {
                properties
                    .get(key)
                    .map(|schema| validate_schema(value, Some(schema)).is_ok())
                    .unwrap_or(allows_additional)
            });
            required.iter().all(|key| value.contains_key(*key))
                && (allows_additional || value.keys().all(|key| properties.contains_key(key)))
                && known
        }
        _ => false,
    };
    if !valid_type
        || schema
            .get("enum")
            .and_then(Value::as_array)
            .is_some_and(|values| !values.contains(value))
    {
        return Err("authorization parameter value does not match its schema".into());
    }
    Ok(())
}

fn scalar(value: &Value) -> Result<String, String> {
    match value {
        Value::String(value) => Ok(value.clone()),
        Value::Bool(value) => Ok(value.to_string()),
        Value::Number(value) => Ok(value.to_string()),
        _ => Err("authorization parameter contains a non-scalar value".into()),
    }
}

fn serialize_parameter(
    name: &str,
    value: &Value,
    parameter: &Value,
    output: &mut Vec<(String, String)>,
) -> Result<(), String> {
    let style = parameter
        .get("style")
        .and_then(Value::as_str)
        .unwrap_or("form");
    let explode = parameter
        .get("explode")
        .and_then(Value::as_bool)
        .unwrap_or(style == "form");
    match value {
        Value::Array(values) => {
            let values = values.iter().map(scalar).collect::<Result<Vec<_>, _>>()?;
            if style == "form" && explode {
                output.extend(values.into_iter().map(|value| (name.to_owned(), value)));
            } else {
                let delimiter = match style {
                    "form" => ",",
                    "spaceDelimited" => " ",
                    "pipeDelimited" => "|",
                    _ => return Err("unsupported authorization parameter serialization".into()),
                };
                output.push((name.to_owned(), values.join(delimiter)));
            }
        }
        Value::Object(values) => {
            if style == "deepObject" {
                for (key, value) in values {
                    output.push((format!("{name}[{key}]"), scalar(value)?));
                }
            } else if style == "form" && explode {
                for (key, value) in values {
                    if RESERVED_AUTHORIZATION_PARAMETERS.contains(&key.as_str()) {
                        return Err(
                            "authorization object parameter expands to a reserved name".into()
                        );
                    }
                    output.push((key.clone(), scalar(value)?));
                }
            } else if style == "form" {
                let mut flattened = Vec::new();
                for (key, value) in values {
                    flattened.push(key.clone());
                    flattened.push(scalar(value)?);
                }
                output.push((name.to_owned(), flattened.join(",")));
            } else {
                return Err("unsupported authorization parameter serialization".into());
            }
        }
        _ if style == "form" => output.push((name.to_owned(), scalar(value)?)),
        _ => return Err("unsupported authorization parameter serialization".into()),
    }
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ClientAuth {
    None,
    SecretPost,
    SecretBasic,
}
impl ClientAuth {
    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "none" => Ok(Self::None),
            "client_secret_post" => Ok(Self::SecretPost),
            "client_secret_basic" => Ok(Self::SecretBasic),
            _ => Err("unsupported client authentication method".into()),
        }
    }
    fn registered_name(&self) -> &'static str {
        match self {
            Self::None => "none",
            Self::SecretPost => "client_secret_post",
            Self::SecretBasic => "client_secret_basic",
        }
    }
}
#[derive(Clone)]
pub struct ConfiguredProvider {
    pub provider: Provider,
    pub client_id: String,
    pub client_secret: String,
    pub client_auth: ClientAuth,
}
impl std::fmt::Debug for ConfiguredProvider {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ConfiguredProvider")
            .field("client_auth", &self.client_auth)
            .finish_non_exhaustive()
    }
}
impl ConfiguredProvider {
    pub fn token_request(
        &self,
        client: &reqwest::Client,
        params: &[(&str, &str)],
    ) -> reqwest::RequestBuilder {
        let mut form = params.to_vec();
        let mut request = client.post(&self.provider.token_url);
        if self.client_auth == ClientAuth::SecretBasic {
            // RFC 6749 section 2.3.1 requires form encoding before HTTP Basic encoding.
            let encode = |value: &str| {
                url::form_urlencoded::byte_serialize(value.as_bytes()).collect::<String>()
            };
            request =
                request.basic_auth(encode(&self.client_id), Some(encode(&self.client_secret)));
        } else {
            form.push(("client_id", &self.client_id));
            if self.client_auth == ClientAuth::SecretPost {
                form.push(("client_secret", &self.client_secret));
            }
        }
        let operation = if params
            .iter()
            .any(|(key, value)| *key == "grant_type" && *value == "refresh_token")
        {
            self.provider
                .refresh_operation
                .as_ref()
                .or(self.provider.token_operation.as_ref())
        } else {
            self.provider.token_operation.as_ref()
        };
        if let Some(operation) = operation {
            if operation.requires_basic && self.client_auth != ClientAuth::SecretBasic {
                return request;
            }
            for (name, value) in &operation.headers {
                request = request.header(name, value);
            }
            if operation.json {
                let body = form
                    .into_iter()
                    .map(|(k, v)| (k.to_owned(), serde_json::Value::String(v.to_owned())))
                    .collect::<serde_json::Map<_, _>>();
                return request.json(&body).header("accept", "application/json");
            }
        }
        request.form(&form).header("accept", "application/json")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn document() -> Value {
        serde_json::json!({"components":{"securitySchemes":{"auth":{"type":"oauth2","flows":{"authorizationCode":{
            "authorizationUrl":"https://auth.example/authorize","tokenUrl":"https://auth.example/token",
            "scopes":{"read":"Read","write":"Write","unused":"Optional"}}}}}},
            "security":[{"auth":["read"]}],"paths":{"/records":{"get":{},"post":{"security":[{"auth":["write"]}]}}}})
    }

    fn client_settings() -> BTreeMap<String, String> {
        BTreeMap::from([
            ("OAUTH_EXAMPLE_CLIENT_ID".into(), "active-client".into()),
            ("OAUTH_EXAMPLE_CLIENT_SECRET".into(), "active-secret".into()),
        ])
    }

    fn load_clients(settings: &BTreeMap<String, String>) -> Result<ClientRegistrations, String> {
        ClientRegistrations::load(
            Provider::from_document(&document(), None).unwrap(),
            "OAUTH_EXAMPLE",
            |key| settings.get(key).cloned(),
        )
    }

    #[test]
    fn oauth_registration_bindings_select_current_retained_and_explicit_legacy_clients() {
        let mut settings = client_settings();
        // No rotation configuration preserves the previous unbound-row behavior.
        assert_eq!(
            load_clients(&settings)
                .unwrap()
                .select(None)
                .unwrap()
                .client_id,
            "active-client"
        );
        settings.insert(
            "OAUTH_EXAMPLE_PREVIOUS_CLIENTS".into(),
            serde_json::json!([
                {"client_id":"older-client", "client_secret":"older-secret", "client_auth_method":"client_secret_basic"},
                {"client_id":"legacy-public-client", "client_auth_method":"none"}
            ]).to_string(),
        );
        settings.insert(
            "OAUTH_EXAMPLE_LEGACY_CLIENT_ID".into(),
            "older-client".into(),
        );
        let older = load_clients(&settings).unwrap().select(None).unwrap();
        assert_eq!(older.client_id, "older-client");
        assert_eq!(older.client_secret, "older-secret");
        assert_eq!(older.client_auth, ClientAuth::SecretBasic);
        assert_eq!(
            load_clients(&settings)
                .unwrap()
                .select(Some("older-client"))
                .unwrap()
                .client_id,
            "older-client"
        );
        let public = load_clients(&settings)
            .unwrap()
            .select(Some("legacy-public-client"))
            .unwrap();
        assert_eq!(public.client_auth, ClientAuth::None);
        assert!(public.client_secret.is_empty());
        let current = load_clients(&settings)
            .unwrap()
            .select(Some("active-client"))
            .unwrap();
        assert_eq!(current.client_secret, "active-secret");
        assert_eq!(current.client_auth, ClientAuth::SecretPost);
        assert!(load_clients(&settings)
            .unwrap()
            .select(Some("unknown-client"))
            .is_err());
        let debug = format!("{current:?}");
        assert!(!debug.contains("active-secret"));
        assert!(!debug.contains("active-client"));
    }

    #[test]
    fn invalid_oauth_registration_configuration_never_echoes_credential_values() {
        let marker = "do-not-echo-registration-secret";
        let valid = serde_json::json!({"client_id":"retired-client","client_secret":marker,"client_auth_method":"client_secret_post"});
        let invalid_registries = [
            serde_json::json!({"unexpected":marker}),
            serde_json::json!([{"client_id":"retired-client","client_secret":marker,"client_auth_method":"client_secret_post","unknown":true}]),
            serde_json::json!([valid.clone(), valid.clone()]),
            serde_json::json!([{"client_id":"active-client","client_secret":marker,"client_auth_method":"client_secret_post"}]),
            serde_json::json!([{"client_id":"","client_secret":marker,"client_auth_method":"client_secret_post"}]),
            serde_json::json!([{"client_id":"retired-client","client_auth_method":"client_secret_post"}]),
            serde_json::json!([{"client_id":"retired-client","client_secret":marker,"client_auth_method":"none"}]),
            serde_json::json!([{"client_id":"retired-client","client_secret":marker,"client_auth_method":"private_key_jwt"}]),
            serde_json::json!(vec![valid.clone(); 17]),
        ];
        for registry in invalid_registries {
            let mut settings = client_settings();
            settings.insert(
                "OAUTH_EXAMPLE_PREVIOUS_CLIENTS".into(),
                registry.to_string(),
            );
            settings.insert(
                "OAUTH_EXAMPLE_LEGACY_CLIENT_ID".into(),
                "retired-client".into(),
            );
            let error = load_clients(&settings)
                .err()
                .expect("invalid registry must fail");
            assert!(!error.contains(marker));
            assert!(!error.contains("retired-client"));
        }
        let mut settings = client_settings();
        settings.insert(
            "OAUTH_EXAMPLE_PREVIOUS_CLIENTS".into(),
            format!("[\"{}\"]", marker.repeat(3000)),
        );
        assert!(load_clients(&settings).is_err());
        settings.insert(
            "OAUTH_EXAMPLE_PREVIOUS_CLIENTS".into(),
            serde_json::json!([valid]).to_string(),
        );
        assert!(
            load_clients(&settings).is_err(),
            "retained clients require an explicit legacy fallback"
        );
        settings.insert(
            "OAUTH_EXAMPLE_LEGACY_CLIENT_ID".into(),
            "unregistered-client".into(),
        );
        let error = load_clients(&settings).err().unwrap();
        assert!(!error.contains("unregistered-client"));
        assert!(!error.contains(marker));
    }

    #[test]
    fn retained_oauth_client_authentication_must_match_provider_metadata() {
        let mut doc = document();
        doc["components"]["securitySchemes"]["auth"]["x-oauth-authentication-details"] = serde_json::json!({
            "authorizationServerMetadata":{"token_endpoint_auth_methods_supported":["client_secret_basic"]}
        });
        let mut settings = client_settings();
        settings.insert(
            "OAUTH_EXAMPLE_LEGACY_CLIENT_ID".into(),
            "retired-client".into(),
        );
        settings.insert("OAUTH_EXAMPLE_PREVIOUS_CLIENTS".into(), serde_json::json!([
            {"client_id":"retired-client","client_secret":"retired-secret","client_auth_method":"client_secret_post"}
        ]).to_string());
        assert!(ClientRegistrations::load(
            Provider::from_document(&doc, None).unwrap(),
            "OAUTH_EXAMPLE",
            |key| settings.get(key).cloned()
        )
        .is_err());
    }
    #[test]
    fn required_scopes_follow_operation_overrides_without_requesting_all_supported_scopes() {
        let mut doc = document();
        assert_eq!(
            Provider::from_document(&doc, None).unwrap().scopes,
            ["read", "write"]
        );
        doc["paths"]["/records"]["post"]["security"] = serde_json::json!([]);
        assert_eq!(
            Provider::from_document(&doc, None).unwrap().scopes,
            ["read"]
        );
        doc["paths"]["/records"]["get"]["security"] = serde_json::json!([{}]);
        assert!(Provider::from_document(&doc, None)
            .unwrap()
            .scopes
            .is_empty());
    }
    #[test]
    fn rejects_invalid_endpoints_ambiguous_schemes_and_unknown_scopes() {
        for endpoint in [
            "http://auth.example/token",
            "https://secret@auth.example/token",
            "https://auth.example/token#fragment",
        ] {
            let mut doc = document();
            doc["components"]["securitySchemes"]["auth"]["flows"]["authorizationCode"]
                ["tokenUrl"] = endpoint.into();
            assert!(Provider::from_document(&doc, None).is_err());
        }
        let mut doc = document();
        doc["security"] = serde_json::json!([{"auth":["undeclared"]}]);
        assert!(Provider::from_document(&doc, None).is_err());
        let mut doc = document();
        doc["components"]["securitySchemes"]["second"] =
            doc["components"]["securitySchemes"]["auth"].clone();
        assert!(Provider::from_document(&doc, None).is_err());
    }
    #[test]
    fn trusted_scheme_selection_applies_fixed_parameters_and_pkce_capability() {
        let mut doc = document();
        doc["components"]["parameters"] = serde_json::json!({
            "accessType": {
                "name": "access_type", "in": "query",
                "schema": {"type": "string", "enum": ["online", "offline"]}
            },
            "audience": {
                "name": "audience", "in": "query", "style": "form", "explode": true,
                "schema": {"type": "array", "items": {"type": "string"}}
            }
        });
        let mut offline = doc["components"]["securitySchemes"]["auth"].clone();
        offline["x-oauth-authentication-details"] = serde_json::json!({
            "authorizationServerMetadata": {
                "token_endpoint_auth_methods_supported": ["client_secret_post"],
            },
            "authorizationCode": {
                "pkce": {"requirement": "unsupported"},
                "profile": {"parameters": [
                    {"parameter": {"$ref": "#/components/parameters/accessType"}, "value": "offline"},
                    {"parameter": {"$ref": "#/components/parameters/audience"}, "value": ["one", "two"]}
                ]}
            }
        });
        doc["components"]["securitySchemes"]["offline"] = offline;
        doc["security"] = serde_json::json!([{"offline":["read"]}]);
        doc["paths"]["/records"]["post"]["security"] = serde_json::json!([{"offline":["write"]}]);
        let provider = Provider::from_document(&doc, Some("offline")).unwrap();
        assert_eq!(
            provider.authorization_params,
            [
                ("access_type".into(), "offline".into()),
                ("audience".into(), "one".into()),
                ("audience".into(), "two".into())
            ]
        );
        assert!(!provider.use_pkce);
        assert_eq!(
            provider.supported_client_auth.unwrap(),
            vec!["client_secret_post".to_string()]
        );
        assert!(Provider::from_document(&doc, None).is_err());
        assert!(Provider::from_document(&doc, Some("missing")).is_err());
    }
    #[test]
    fn rejects_reserved_fixed_parameters_and_incompatible_pkce_metadata() {
        let mut doc = document();
        doc["components"]["securitySchemes"]["auth"]["x-oauth-authentication-details"] = serde_json::json!({
            "authorizationCode": {
                "profile": {"parameters": [{
                    "parameter": {"name": "code_verifier", "in": "query", "schema": {"type": "string"}},
                    "value": "fixed"
                }]}
            }
        });
        assert!(Provider::from_document(&doc, None).is_err());

        doc["components"]["securitySchemes"]["auth"]["x-oauth-authentication-details"] = serde_json::json!({
            "authorizationServerMetadata": {"code_challenge_methods_supported": ["plain"]},
            "authorizationCode": {"pkce": {"requirement": "required"}}
        });
        assert!(Provider::from_document(&doc, None).is_err());

        for details in [
            serde_json::json!({
                "authorizationServerMetadata": {"code_challenge_methods_supported": ["plain"]}
            }),
            serde_json::json!({
                "authorizationServerMetadata": {"code_challenge_methods_supported": ["S256"]},
                "authorizationCode": {"pkce": {"requirement": "unsupported"}}
            }),
            serde_json::json!({
                "authorizationServerMetadata": {"code_challenge_methods_supported": ["S256"]},
                "authorizationCode": {"pkce": {"requirement": "conditional"}}
            }),
            serde_json::json!({
                "authorizationCode": {"pkce": "required"}
            }),
        ] {
            let mut doc = document();
            doc["components"]["securitySchemes"]["auth"]["x-oauth-authentication-details"] =
                details;
            assert!(Provider::from_document(&doc, None).is_err());
        }
    }

    #[test]
    fn rejects_authorization_query_collisions_and_unvalidated_schema_keywords() {
        let mut doc = document();
        doc["components"]["securitySchemes"]["auth"]["flows"]["authorizationCode"]
            ["authorizationUrl"] = "https://auth.example/authorize?state=fixed".into();
        assert!(Provider::from_document(&doc, None).is_err());

        let mut doc = document();
        doc["components"]["securitySchemes"]["auth"]["x-oauth-authentication-details"] = serde_json::json!({"authorizationCode":{"profile":{"parameters":[
            {"parameter":{"name":"options","in":"query","style":"form","explode":true,
                "schema":{"type":"object","properties":{"access_type":{"type":"string"}}}},
             "value":{"access_type":"offline"}},
            {"parameter":{"name":"access_type","in":"query","schema":{"type":"string"}},
             "value":"online"}
        ]}}});
        assert!(Provider::from_document(&doc, None).is_err());

        let mut doc = document();
        doc["components"]["securitySchemes"]["auth"]["x-oauth-authentication-details"] = serde_json::json!({"authorizationCode":{"profile":{"parameters":[{
            "parameter":{"name":"prompt","in":"query",
                "schema":{"type":"string","minLength":3}},
            "value":"consent"
        }]}}});
        assert!(Provider::from_document(&doc, None).is_err());

        let mut doc = document();
        doc["components"]["securitySchemes"]["auth"]["x-oauth-authentication-details"] = serde_json::json!({"authorizationCode":{"profile":{"parameters":[{
            "parameter":{"name":"audience","in":"query",
                "schema":{"type":"array","items":{"type":"integer"}}},
            "value":["not-an-integer"]
        }]}}});
        assert!(Provider::from_document(&doc, None).is_err());
    }

    #[test]
    fn rejects_unimplemented_discovery_but_accepts_token_operation_semantics() {
        let mut doc = document();
        doc["components"]["securitySchemes"]["auth"]["oauth2MetadataUrl"] =
            "https://auth.example/.well-known/oauth-authorization-server".into();
        assert!(Provider::from_document(&doc, None).is_err());

        let mut doc = document();
        doc["servers"] = serde_json::json!([{"url":"https://auth.example"}]);
        doc["paths"]["/token"] = serde_json::json!({"post": {
            "requestBody": {"content": {"application/json": {"schema": {"type": "object"}}}},
            "parameters": [{"name": "Notion-Version", "in": "header", "schema": {"type":"string", "enum":["2026-03-11"]}}]
        }});
        doc["components"]["securitySchemes"]["auth"]["x-oauth-authentication-details"] = serde_json::json!({"tokenEndpointOperation": "#/paths/~1token/post", "refreshEndpointOperation": "#/paths/~1token/post"});
        let provider = Provider::from_document(&doc, None).unwrap();
        let configured = ConfiguredProvider {
            provider,
            client_id: "client".into(),
            client_secret: "secret".into(),
            client_auth: ClientAuth::SecretBasic,
        };
        let request = configured
            .token_request(
                &reqwest::Client::new(),
                &[("grant_type", "authorization_code"), ("code", "abc")],
            )
            .build()
            .unwrap();
        assert_eq!(request.headers()["content-type"], "application/json");
        assert_eq!(request.headers()["notion-version"], "2026-03-11");
        assert!(
            String::from_utf8(request.body().unwrap().as_bytes().unwrap().to_vec())
                .unwrap()
                .contains("\"code\":\"abc\"")
        );
        doc["components"]["securitySchemes"]["auth"]["x-oauth-authentication-details"]
            ["tokenEndpointOperation"] = "#/paths/~1records/get".into();
        assert!(Provider::from_document(&doc, None).is_err());
    }
    #[test]
    fn default_client_auth_uses_metadata_order_and_preserves_overrides() {
        let mut doc = document();
        doc["components"]["securitySchemes"]["auth"]["x-oauth-authentication-details"] = serde_json::json!({
            "authorizationServerMetadata": {
                "token_endpoint_auth_methods_supported": ["none", "client_secret_basic", "client_secret_post"]
            }
        });
        let provider = Provider::from_document(&doc, None).unwrap();
        assert_eq!(provider.select_client_auth(None).unwrap(), ClientAuth::None);
        assert_eq!(
            provider
                .select_client_auth(Some("client_secret_basic"))
                .unwrap(),
            ClientAuth::SecretBasic
        );
        assert!(provider.select_client_auth(Some("unknown")).is_err());
    }

    #[test]
    fn default_client_auth_skips_unimplemented_methods_but_rejects_no_match() {
        let mut doc = document();
        for (methods, expected) in [
            (
                serde_json::json!(["private_key_jwt", "client_secret_basic", "none"]),
                Some(ClientAuth::SecretBasic),
            ),
            (
                serde_json::json!(["client_secret_basic"]),
                Some(ClientAuth::SecretBasic),
            ),
            (serde_json::json!(["private_key_jwt"]), None),
        ] {
            doc["components"]["securitySchemes"]["auth"]["x-oauth-authentication-details"] = serde_json::json!({
                "authorizationServerMetadata": {"token_endpoint_auth_methods_supported": methods}
            });
            let provider = Provider::from_document(&doc, None).unwrap();
            assert_eq!(provider.select_client_auth(None).ok(), expected);
            assert!(provider
                .select_client_auth(Some("client_secret_post"))
                .is_err());
        }
    }

    #[test]
    fn default_client_auth_respects_token_operations_and_legacy_fallback() {
        let mut provider = Provider::from_document(&document(), None).unwrap();
        assert_eq!(
            provider.select_client_auth(None).unwrap(),
            ClientAuth::SecretPost
        );
        provider.refresh_operation = Some(TokenOperation {
            json: true,
            headers: vec![],
            requires_basic: true,
        });
        assert_eq!(
            provider.select_client_auth(None).unwrap(),
            ClientAuth::SecretBasic
        );
        provider.supported_client_auth = Some(vec!["none".into(), "client_secret_basic".into()]);
        assert_eq!(
            provider.select_client_auth(None).unwrap(),
            ClientAuth::SecretBasic
        );
        assert!(provider.select_client_auth(Some("none")).is_err());
        provider.supported_client_auth = Some(vec!["none".into()]);
        assert!(provider.select_client_auth(None).is_err());
    }

    #[test]
    fn client_registration_selects_token_authentication_for_exchange_and_refresh() {
        use base64::Engine;
        for client_auth in [
            ClientAuth::None,
            ClientAuth::SecretPost,
            ClientAuth::SecretBasic,
        ] {
            let provider = ConfiguredProvider {
                provider: Provider::from_document(&document(), None).unwrap(),
                client_id: "client:id".into(),
                client_secret: "secret+value".into(),
                client_auth: client_auth.clone(),
            };
            for grant in ["authorization_code", "refresh_token"] {
                let request = provider
                    .token_request(&reqwest::Client::new(), &[("grant_type", grant)])
                    .build()
                    .unwrap();
                let form: std::collections::HashMap<_, _> =
                    url::form_urlencoded::parse(request.body().unwrap().as_bytes().unwrap())
                        .into_owned()
                        .collect();
                assert_eq!(form.get("grant_type").unwrap(), grant);
                assert_eq!(
                    form.contains_key("client_secret"),
                    client_auth == ClientAuth::SecretPost
                );
                assert_eq!(
                    form.contains_key("client_id"),
                    client_auth != ClientAuth::SecretBasic
                );
                if client_auth == ClientAuth::SecretBasic {
                    let header = request.headers()["authorization"].to_str().unwrap();
                    assert_eq!(
                        base64::engine::general_purpose::STANDARD
                            .decode(header.strip_prefix("Basic ").unwrap())
                            .unwrap(),
                        b"client%3Aid:secret%2Bvalue"
                    );
                } else {
                    assert!(!request.headers().contains_key("authorization"));
                }
            }
        }
        assert!(ClientAuth::parse("unknown").is_err());
    }

    fn api_key_document() -> Value {
        serde_json::json!({"components":{"securitySchemes":{"clockifyApiKey":{
            "type":"apiKey","in":"header","name":"X-Api-Key"}}},
            "security":[{"clockifyApiKey":[]}],
            "paths":{"/workspaces":{"get":{}}}})
    }

    #[test]
    fn api_key_scheme_reads_declared_name_and_location() {
        let scheme = ApiKeyScheme::from_document(&api_key_document(), None).unwrap();
        assert_eq!(scheme.name, "X-Api-Key");
        assert_eq!(scheme.location, ApiKeyLocation::Header);
    }

    #[test]
    fn api_key_scheme_supports_query_and_cookie_locations() {
        for (location, expected) in [
            ("query", ApiKeyLocation::Query),
            ("cookie", ApiKeyLocation::Cookie),
        ] {
            let mut doc = api_key_document();
            doc["components"]["securitySchemes"]["clockifyApiKey"]["in"] = location.into();
            assert_eq!(
                ApiKeyScheme::from_document(&doc, None).unwrap().location,
                expected
            );
        }
    }

    #[test]
    fn api_key_scheme_rejects_missing_name_unsupported_location_and_ambiguous_selection() {
        let mut doc = api_key_document();
        doc["components"]["securitySchemes"]["clockifyApiKey"]["name"] = "".into();
        assert!(ApiKeyScheme::from_document(&doc, None).is_err());

        let mut doc = api_key_document();
        doc["components"]["securitySchemes"]["clockifyApiKey"]["in"] = "body".into();
        assert!(ApiKeyScheme::from_document(&doc, None).is_err());

        let mut doc = api_key_document();
        doc["components"]["securitySchemes"]["second"] =
            doc["components"]["securitySchemes"]["clockifyApiKey"].clone();
        assert!(ApiKeyScheme::from_document(&doc, None).is_err());
        assert!(ApiKeyScheme::from_document(&doc, Some("missing")).is_err());
        assert_eq!(
            ApiKeyScheme::from_document(&doc, Some("second"))
                .unwrap()
                .name,
            "X-Api-Key"
        );
    }

    fn api_key_details_document() -> Value {
        serde_json::json!({
            "servers": [{"url": "https://api.service.example/api"}],
            "components": {"securitySchemes": {"serviceKey": {
                "type": "apiKey", "in": "header", "name": "X-Api-Key",
                "description": "  A personal key, from Settings.  ",
                "x-api-key-details": {
                    "helpUrl": "https://service.example/help/api-keys",
                    "keyCheck": {"operationId": "getMe", "label": "$response.body#/email"}
                }
            }}},
            "paths": {
                "/v1/user": {"get": {"operationId": "getMe", "security": [{"serviceKey": []}]}},
                "/v1/items": {"get": {"operationId": "listItems", "security": [{"serviceKey": []}]}}
            }
        })
    }

    #[test]
    fn api_key_details_give_a_help_link_and_a_fixed_key_check() {
        let scheme = ApiKeyScheme::from_document(&api_key_details_document(), None).unwrap();
        assert_eq!(
            scheme.description.as_deref(),
            Some("A personal key, from Settings.")
        );
        assert_eq!(
            scheme.help_url.as_deref(),
            Some("https://service.example/help/api-keys")
        );
        let check = scheme.key_check.unwrap();
        assert_eq!(
            check.url.as_str(),
            "https://api.service.example/api/v1/user"
        );
        assert_eq!(check.label_pointer.as_deref(), Some("/email"));

        // Both fields are optional; a scheme without the extension has neither.
        let scheme = ApiKeyScheme::from_document(&api_key_document(), None).unwrap();
        assert_eq!(
            (scheme.description, scheme.help_url, scheme.key_check),
            (None, None, None)
        );
        let mut doc = api_key_details_document();
        doc["components"]["securitySchemes"]["serviceKey"]["x-api-key-details"]["keyCheck"]
            .as_object_mut()
            .unwrap()
            .remove("label");
        let scheme = ApiKeyScheme::from_document(&doc, None).unwrap();
        assert_eq!(scheme.key_check.unwrap().label_pointer, None);

        // The document's top-level security counts when the operation has none.
        let mut doc = api_key_details_document();
        doc["security"] = serde_json::json!([{"serviceKey": []}]);
        doc["paths"]["/v1/user"]["get"]
            .as_object_mut()
            .unwrap()
            .remove("security");
        assert!(ApiKeyScheme::from_document(&doc, None)
            .unwrap()
            .key_check
            .is_some());
    }

    #[test]
    fn api_key_details_refuse_unsafe_or_unresolvable_declarations() {
        let details = "/components/securitySchemes/serviceKey/x-api-key-details";
        type Change = Box<dyn Fn(&mut Value)>;
        let cases: Vec<(&str, Change)> = vec![
            (
                "http help link",
                Box::new(move |doc| {
                    doc.pointer_mut(details).unwrap()["helpUrl"] =
                        "http://service.example/help".into()
                }),
            ),
            (
                "javascript help link",
                Box::new(move |doc| {
                    doc.pointer_mut(details).unwrap()["helpUrl"] = "javascript:alert(1)".into()
                }),
            ),
            (
                "help link with userinfo",
                Box::new(move |doc| {
                    doc.pointer_mut(details).unwrap()["helpUrl"] =
                        "https://a:b@service.example/".into()
                }),
            ),
            (
                "unknown member",
                Box::new(move |doc| doc.pointer_mut(details).unwrap()["redirect"] = true.into()),
            ),
            (
                "unknown check member",
                Box::new(move |doc| {
                    doc.pointer_mut(details).unwrap()["keyCheck"]["method"] = "POST".into()
                }),
            ),
            (
                "missing operation",
                Box::new(move |doc| {
                    doc.pointer_mut(details).unwrap()["keyCheck"]["operationId"] = "nope".into()
                }),
            ),
            (
                "label from the request",
                Box::new(move |doc| {
                    doc.pointer_mut(details).unwrap()["keyCheck"]["label"] =
                        "$request.header.X-Api-Key".into()
                }),
            ),
            (
                "POST check",
                Box::new(|doc| {
                    let get = doc["paths"]["/v1/user"]["get"].take();
                    doc["paths"]["/v1/user"] = serde_json::json!({"post": get});
                }),
            ),
            (
                "templated path",
                Box::new(|doc| {
                    let item = doc["paths"]["/v1/user"].take();
                    doc["paths"].as_object_mut().unwrap().remove("/v1/user");
                    doc["paths"]["/v1/users/{id}"] = item;
                }),
            ),
            (
                "query parameter",
                Box::new(|doc| {
                    doc["paths"]["/v1/user"]["get"]["parameters"] =
                        serde_json::json!([{"name": "redirect", "in": "query"}]);
                }),
            ),
            (
                "path-level parameter",
                Box::new(|doc| {
                    doc["paths"]["/v1/user"]["parameters"] =
                        serde_json::json!([{"name": "X-Other", "in": "header"}]);
                }),
            ),
            (
                "request body",
                Box::new(|doc| {
                    doc["paths"]["/v1/user"]["get"]["requestBody"] = serde_json::json!({});
                }),
            ),
            (
                "not secured by the scheme",
                Box::new(|doc| {
                    doc["paths"]["/v1/user"]["get"]["security"] = serde_json::json!([]);
                }),
            ),
            (
                "secured together with another scheme",
                Box::new(|doc| {
                    doc["paths"]["/v1/user"]["get"]["security"] =
                        serde_json::json!([{"serviceKey": [], "other": []}]);
                }),
            ),
            (
                "duplicate operationId",
                Box::new(|doc| {
                    doc["paths"]["/v1/items"]["get"]["operationId"] = "getMe".into();
                }),
            ),
            (
                "http server",
                Box::new(|doc| {
                    doc["servers"][0]["url"] = "http://api.service.example/api".into();
                }),
            ),
            (
                "templated server",
                Box::new(|doc| {
                    doc["servers"][0]["url"] = "https://{region}.service.example/api".into();
                }),
            ),
            (
                "no server",
                Box::new(|doc| {
                    doc.as_object_mut().unwrap().remove("servers");
                }),
            ),
        ];
        for (name, change) in cases {
            let mut doc = api_key_details_document();
            change(&mut doc);
            assert!(
                ApiKeyScheme::from_document(&doc, None).is_err(),
                "{name} should be refused"
            );
        }
    }

    #[test]
    fn security_scheme_dispatches_generically_on_declared_type() {
        assert!(matches!(
            SecurityScheme::from_document(&document(), None, None, None).unwrap(),
            SecurityScheme::OAuth(_)
        ));
        assert!(matches!(
            SecurityScheme::from_document(&api_key_document(), None, None, None).unwrap(),
            SecurityScheme::ApiKey(_)
        ));
    }

    #[test]
    fn security_scheme_rejects_mixed_or_absent_scheme_types() {
        let mut mixed = document();
        mixed["components"]["securitySchemes"]["clockifyApiKey"] =
            api_key_document()["components"]["securitySchemes"]["clockifyApiKey"].clone();
        assert!(SecurityScheme::from_document(&mixed, None, None, None).is_err());

        let neither = serde_json::json!({"components":{"securitySchemes":{"basic":{
            "type":"http","scheme":"basic"}}}});
        assert!(SecurityScheme::from_document(&neither, None, None, None).is_err());
    }

    /// A document whose one scheme is `scheme`, with a key check
    /// (openapi-extensions/spec/api-key-details).
    fn http_document(scheme: Value) -> Value {
        let mut scheme = scheme;
        scheme["description"] = "  A personal access token, from Settings.  ".into();
        scheme["x-api-key-details"]["helpUrl"] = "https://service.example/help/tokens".into();
        scheme["x-api-key-details"]["keyCheck"] =
            serde_json::json!({"operationId": "getMe", "label": "$response.body#/email"});
        serde_json::json!({
            "servers": [{"url": "https://api.service.example/api"}],
            "components": {"securitySchemes": {"serviceToken": scheme}},
            "security": [{"serviceToken": []}],
            "paths": {
                "/v1/user": {"get": {"operationId": "getMe"}},
                "/v1/items": {"get": {}}
            }
        })
    }

    fn basic_layout(layout: Value) -> Value {
        serde_json::json!({"type": "http", "scheme": "basic",
            "x-api-key-details": {"basicCredentials": layout}})
    }

    fn resolve(document: &Value) -> Result<HttpScheme, String> {
        match SecurityScheme::from_document(document, None, None, None)? {
            SecurityScheme::Http(scheme) => Ok(scheme),
            other => panic!("expected an http scheme, got {other:?}"),
        }
    }

    #[test]
    fn bearer_and_basic_http_schemes_resolve_with_their_help_and_key_check() {
        for name in ["bearer", "Bearer", "BEARER"] {
            let scheme = resolve(&http_document(
                serde_json::json!({"type": "http", "scheme": name}),
            ))
            .unwrap();
            assert_eq!(scheme.auth, HttpAuth::Bearer, "{name}");
            assert_eq!(
                scheme.description.as_deref(),
                Some("A personal access token, from Settings.")
            );
            assert_eq!(
                scheme.help_url.as_deref(),
                Some("https://service.example/help/tokens")
            );
            let check = scheme.key_check.unwrap();
            assert_eq!(
                check.url.as_str(),
                "https://api.service.example/api/v1/user"
            );
            assert_eq!(check.label_pointer.as_deref(), Some("/email"));
        }
        for (layout, expected) in [
            (
                serde_json::json!({"token": "username", "password": "api_token"}),
                BasicCredentials::UsernameToken {
                    password: "api_token".into(),
                },
            ),
            (
                serde_json::json!({"token": "username", "password": ""}),
                BasicCredentials::UsernameToken {
                    password: String::new(),
                },
            ),
            (
                serde_json::json!({"token": "password", "username": "api"}),
                BasicCredentials::PasswordToken {
                    username: "api".into(),
                },
            ),
            (
                serde_json::json!({"token": "password", "usernameLabel": " Email address "}),
                BasicCredentials::PasswordTokenAskingUsername {
                    label: "Email address".into(),
                },
            ),
        ] {
            let scheme = resolve(&http_document(basic_layout(layout.clone()))).unwrap();
            assert_eq!(scheme.auth, HttpAuth::Basic(expected), "{layout}");
        }
        // Help and key check are optional, as for an API key.
        let bare = serde_json::json!({
            "components": {"securitySchemes": {"t": {"type": "http", "scheme": "bearer"}}},
            "security": [{"t": []}], "paths": {"/items": {"get": {}}}
        });
        let scheme = resolve(&bare).unwrap();
        assert_eq!(
            (scheme.description, scheme.help_url, scheme.key_check),
            (None, None, None)
        );
    }

    #[test]
    fn a_basic_scheme_is_refused_unless_its_token_layout_is_declared() {
        let refused = |scheme: Value| resolve(&http_document(scheme)).unwrap_err();
        // No basicCredentials: nothing says the password is not the
        // person's account password.
        assert!(
            refused(serde_json::json!({"type": "http", "scheme": "basic"}))
                .contains("basicCredentials")
        );
        for layout in [
            serde_json::json!("username"),
            serde_json::json!({}),
            serde_json::json!({"token": "username"}),
            serde_json::json!({"token": "username", "password": "x", "username": "y"}),
            serde_json::json!({"token": "username", "password": 1}),
            serde_json::json!({"token": "password"}),
            // The person never types a password other than the token.
            serde_json::json!({"token": "password", "password": "x"}),
            serde_json::json!({"token": "password", "passwordLabel": "Password"}),
            serde_json::json!({"token": "password", "username": "a", "usernameLabel": "b"}),
            serde_json::json!({"token": "password", "username": ""}),
            serde_json::json!({"token": "password", "username": "a:b"}),
            serde_json::json!({"token": "password", "usernameLabel": "  "}),
            serde_json::json!({"token": "password", "usernameLabel": "x".repeat(101)}),
            serde_json::json!({"token": "password", "usernameLabel": "Email\n"}),
            serde_json::json!({"token": "username", "password": "a\u{0}b"}),
            serde_json::json!({"token": "both", "password": "x"}),
            serde_json::json!({"token": "username", "password": "x", "extra": true}),
        ] {
            assert!(
                !refused(basic_layout(layout.clone())).is_empty(),
                "{layout}"
            );
        }
        // basicCredentials belongs to a basic scheme only.
        let mut bearer = serde_json::json!({"type": "http", "scheme": "bearer"});
        bearer["x-api-key-details"]["basicCredentials"] =
            serde_json::json!({"token": "username", "password": ""});
        assert!(refused(bearer).contains("unknown member"));
        let mut api_key = api_key_details_document();
        api_key["components"]["securitySchemes"]["serviceKey"]["x-api-key-details"]
            ["basicCredentials"] = serde_json::json!({"token": "username", "password": ""});
        assert!(ApiKeyScheme::from_document(&api_key, None).is_err());
        // An unsafe key check is refused for http schemes as for API keys.
        let mut document = http_document(serde_json::json!({"type": "http", "scheme": "bearer"}));
        document["paths"]["/v1/user"]["get"]["security"] = serde_json::json!([{}]);
        assert!(resolve(&document)
            .unwrap_err()
            .contains("require this security scheme"));
    }

    #[test]
    fn http_schemes_count_only_where_no_oauth_or_api_key_scheme_is_declared() {
        // An OAuth document that declares http basic (for client
        // authentication at its token endpoint, say) resolves as before.
        let mut oauth = document();
        oauth["components"]["securitySchemes"]["clientBasic"] =
            serde_json::json!({"type": "http", "scheme": "basic"});
        assert!(matches!(
            SecurityScheme::from_document(&oauth, None, None, None),
            Ok(SecurityScheme::OAuth(_))
        ));
        let mut api_key = api_key_document();
        api_key["components"]["securitySchemes"]["pat"] =
            serde_json::json!({"type": "http", "scheme": "bearer"});
        assert!(matches!(
            SecurityScheme::from_document(&api_key, None, None, Some("pat")),
            Ok(SecurityScheme::ApiKey(_))
        ));
        // Two http schemes need a selection, which must name one of them.
        let mut two = http_document(serde_json::json!({"type": "http", "scheme": "bearer"}));
        two["components"]["securitySchemes"]["other"] =
            basic_layout(serde_json::json!({"token": "username", "password": ""}));
        assert!(SecurityScheme::from_document(&two, None, None, None)
            .unwrap_err()
            .contains("httpSecurityScheme"));
        assert!(matches!(
            SecurityScheme::from_document(&two, None, None, Some("other")),
            Ok(SecurityScheme::Http(HttpScheme {
                auth: HttpAuth::Basic(_),
                ..
            }))
        ));
        assert!(SecurityScheme::from_document(&two, None, None, Some("missing")).is_err());
        // Other http schemes are not supported.
        for name in ["digest", "negotiate", "hoba"] {
            let only = serde_json::json!({
                "components": {"securitySchemes": {"t": {"type": "http", "scheme": name}}},
                "security": [{"t": []}], "paths": {"/items": {"get": {}}}
            });
            assert!(
                SecurityScheme::from_document(&only, None, None, None).is_err(),
                "{name}"
            );
        }
    }

    #[test]
    fn an_http_profile_resolves_to_its_scheme_and_covers_only_its_operations() {
        let mut document = mixed();
        document["components"]["securitySchemes"]["pat"] =
            serde_json::json!({"type": "http", "scheme": "bearer"});
        document["components"]["x-authentication-profiles"]["pat"] =
            serde_json::json!({"securityScheme": "pat"});
        // No operation accepts it yet: the profile covers nothing.
        assert!(SecurityScheme::for_profile(&document, "pat").is_err());
        document["paths"]["/users/@me"]["get"]["security"] =
            serde_json::json!([{"botToken": []}, {"pat": []}]);
        assert!(matches!(
            SecurityScheme::for_profile(&document, "pat"),
            Ok(SecurityScheme::Http(HttpScheme {
                auth: HttpAuth::Bearer,
                ..
            }))
        ));
        let covered =
            |path: &str, method: &str| covers(&document, &document["paths"][path][method], "pat");
        assert!(covered("/users/@me", "get"));
        assert!(!covered("/users/@me/guilds", "get"));
        assert!(!covered("/channels/{id}/messages", "get"));
        // Without a profile the document is still mixed-kind, and refused.
        assert!(SecurityScheme::from_document(&document, None, None, Some("pat")).is_err());
        // A basic profile still needs its token layout.
        document["components"]["securitySchemes"]["pat"] =
            serde_json::json!({"type": "http", "scheme": "basic"});
        assert!(SecurityScheme::for_profile(&document, "pat")
            .unwrap_err()
            .contains("basicCredentials"));
    }

    fn mixed() -> Value {
        crate::test_support::mixed_profiles_document("https://api.example/v1")
    }

    #[test]
    fn a_mixed_kind_document_without_a_profile_selection_is_refused() {
        // Declaring profiles enables nothing: without a selection the
        // document resolves exactly as before, and two kinds are refused,
        // whichever scheme selections are given.
        for (oauth, api_key) in [
            (None, None),
            (Some("userOAuth"), None),
            (None, Some("botToken")),
            (Some("userOAuth"), Some("botToken")),
        ] {
            assert!(
                SecurityScheme::from_document(&mixed(), oauth, api_key, None)
                    .unwrap_err()
                    .contains("mixed-kind"),
                "{oauth:?} {api_key:?}"
            );
        }
        // Nor does a strict OAuth resolution skip the bot-only operations.
        assert!(Provider::from_document(&mixed(), Some("userOAuth")).is_err());
    }

    #[test]
    fn a_user_profile_asks_only_for_the_scopes_of_the_operations_it_covers() {
        let SecurityScheme::OAuth(provider) =
            SecurityScheme::for_profile(&mixed(), "user").unwrap()
        else {
            panic!("user profile must resolve to OAuth");
        };
        // Not `unused` (only in the combined requirement) and nothing of the
        // implicit scheme.
        assert_eq!(provider.scopes, ["guilds", "identify"]);
        assert_eq!(provider.authorization_url, "https://auth.example/authorize");
        assert_eq!(provider.token_url, "https://auth.example/token");
        let document = mixed();
        let covered = |path: &str, method: &str| {
            covers(&document, &document["paths"][path][method], "userOAuth")
        };
        assert!(covered("/users/@me", "get"));
        assert!(covered("/users/@me/guilds", "get"));
        for (path, method) in [
            ("/channels/{id}/messages", "get"),
            ("/channels/{id}/messages", "post"),
            ("/public", "get"),
            ("/combined", "get"),
            ("/implicit", "get"),
        ] {
            assert!(!covered(path, method), "{method} {path}");
        }
        // An anonymous alternative next to the scheme still counts as covered,
        // and its scopes are asked for.
        let mut anonymous = mixed();
        anonymous["paths"]["/public"]["get"]["security"] =
            serde_json::json!([{}, {"userOAuth": ["unused"]}]);
        let SecurityScheme::OAuth(provider) =
            SecurityScheme::for_profile(&anonymous, "user").unwrap()
        else {
            panic!("user profile must resolve to OAuth");
        };
        assert_eq!(provider.scopes, ["guilds", "identify", "unused"]);
    }

    #[test]
    fn a_bot_profile_resolves_to_its_api_key_scheme() {
        let SecurityScheme::ApiKey(scheme) = SecurityScheme::for_profile(&mixed(), "bot").unwrap()
        else {
            panic!("bot profile must resolve to an apiKey scheme");
        };
        assert_eq!(scheme.name, "Authorization");
        assert_eq!(scheme.location, ApiKeyLocation::Header);
        let document = mixed();
        let covered = |path: &str, method: &str| {
            covers(&document, &document["paths"][path][method], "botToken")
        };
        assert!(covered("/users/@me", "get"));
        assert!(covered("/channels/{id}/messages", "get"));
        assert!(covered("/channels/{id}/messages", "post"));
        assert!(!covered("/users/@me/guilds", "get"));
        assert!(!covered("/combined", "get"));
        assert!(!covered("/public", "get"));
    }

    #[test]
    fn an_unresolvable_profile_is_refused_never_replaced() {
        let refused = |change: &dyn Fn(&mut Value), profile: &str| {
            let mut document = mixed();
            change(&mut document);
            SecurityScheme::for_profile(&document, profile).unwrap_err()
        };
        type Change = Box<dyn Fn(&mut Value)>;
        let profiles = "/components/x-authentication-profiles";
        let cases: Vec<(&str, Change, &str)> = vec![
            ("unknown profile", Box::new(|_| {}), "nobody"),
            (
                "no profiles declared",
                Box::new(|d| {
                    d["components"]
                        .as_object_mut()
                        .unwrap()
                        .remove("x-authentication-profiles");
                }),
                "user",
            ),
            (
                "profiles not an object",
                Box::new(|d| d["components"]["x-authentication-profiles"] = serde_json::json!([])),
                "user",
            ),
            (
                "unknown member",
                Box::new(move |d| {
                    d.pointer_mut(profiles).unwrap()["user"]["scopes"] = serde_json::json!(["x"])
                }),
                "user",
            ),
            (
                "non-string description",
                Box::new(move |d| {
                    d.pointer_mut(profiles).unwrap()["user"]["description"] = serde_json::json!(1)
                }),
                "user",
            ),
            (
                "missing scheme",
                Box::new(move |d| d.pointer_mut(profiles).unwrap()["user"] = serde_json::json!({})),
                "user",
            ),
            (
                "undeclared scheme",
                Box::new(move |d| {
                    d.pointer_mut(profiles).unwrap()["user"]["securityScheme"] =
                        serde_json::json!("missing")
                }),
                "user",
            ),
            (
                "implicit-only OAuth scheme",
                Box::new(move |d| {
                    d.pointer_mut(profiles).unwrap()["user"]["securityScheme"] =
                        serde_json::json!("implicitOAuth")
                }),
                "user",
            ),
            (
                "unsupported scheme kind",
                Box::new(move |d| {
                    d["components"]["securitySchemes"]["basic"] =
                        serde_json::json!({"type": "http", "scheme": "digest"});
                    d["paths"]["/public"]["get"]["security"] = serde_json::json!([{"basic": []}]);
                    d.pointer_mut(profiles).unwrap()["user"]["securityScheme"] =
                        serde_json::json!("basic")
                }),
                "user",
            ),
            (
                "covers no operation",
                Box::new(|d| {
                    d["paths"]["/users/@me"]["get"]["security"] =
                        serde_json::json!([{"botToken": []}]);
                    d["paths"]["/users/@me/guilds"]["get"]["security"] =
                        serde_json::json!([{"botToken": []}]);
                }),
                "user",
            ),
            (
                "undeclared scope",
                Box::new(|d| {
                    d["paths"]["/users/@me/guilds"]["get"]["security"] =
                        serde_json::json!([{"userOAuth": ["admin"]}]);
                }),
                "user",
            ),
        ];
        for (name, change, profile) in cases {
            let error = refused(&*change, profile);
            assert!(!error.is_empty(), "{name}");
        }
    }

    fn no_security_document() -> Value {
        serde_json::json!({"servers":[{"url":"https://pets.example/api"}],
            "security":[], "paths":{"/pets":{"get":{}}}})
    }

    #[test]
    fn an_explicit_empty_security_requirement_needs_no_credential() {
        assert_eq!(
            SecurityScheme::from_document(&no_security_document(), None, None, None),
            Ok(SecurityScheme::NoCredential)
        );
        // An empty scheme map and per-operation `security: []` are still none.
        let mut doc = no_security_document();
        doc["components"] = serde_json::json!({"securitySchemes": {}});
        doc["paths"]["/pets"]["get"]["security"] = serde_json::json!([]);
        assert_eq!(
            SecurityScheme::from_document(&doc, None, None, None),
            Ok(SecurityScheme::NoCredential)
        );
    }

    #[test]
    fn a_document_that_does_not_opt_out_explicitly_still_needs_a_scheme() {
        // No `security` at all: e.g. a base document whose auth overlay is
        // missing. Refused, never connected without credentials.
        let mut silent = no_security_document();
        silent.as_object_mut().unwrap().remove("security");
        assert!(SecurityScheme::from_document(&silent, None, None, None).is_err());
        // `security: []` next to a declared scheme is not an opt-out.
        let mut declared = api_key_document();
        declared["security"] = serde_json::json!([]);
        assert!(matches!(
            SecurityScheme::from_document(&declared, None, None, None),
            Ok(SecurityScheme::ApiKey(_))
        ));
        // Nor is one operation that requires a scheme.
        let mut operation = no_security_document();
        operation["paths"]["/pets"]["get"]["security"] = serde_json::json!([{"key": []}]);
        assert!(SecurityScheme::from_document(&operation, None, None, None).is_err());
        // A non-array top-level `security` is not an opt-out either.
        let mut malformed = no_security_document();
        malformed["security"] = serde_json::json!({});
        assert!(SecurityScheme::from_document(&malformed, None, None, None).is_err());
    }

    #[test]
    fn composed_notion_fixture_builds_json_token_request() {
        let document: Value = serde_yaml::from_str(include_str!(
            "../../integrations/syncables/app/src/fixtures/notion-complete-catalog.json"
        ))
        .unwrap();
        let provider = Provider::from_document(&document, Some("notionOAuth")).unwrap();
        let client_auth = provider.select_client_auth(None).unwrap();
        assert_eq!(client_auth, ClientAuth::SecretBasic);
        let configured = ConfiguredProvider {
            provider,
            client_id: "id".into(),
            client_secret: "secret".into(),
            client_auth,
        };
        let request = configured
            .token_request(
                &reqwest::Client::new(),
                &[
                    ("grant_type", "authorization_code"),
                    ("code", "abc"),
                    ("redirect_uri", "https://example/cb"),
                ],
            )
            .build()
            .unwrap();
        assert_eq!(request.headers()["content-type"], "application/json");
        assert_eq!(request.headers()["notion-version"], "2026-03-11");
        assert!(
            String::from_utf8(request.body().unwrap().as_bytes().unwrap().to_vec())
                .unwrap()
                .contains("\"grant_type\":\"authorization_code\"")
        );
    }
}
