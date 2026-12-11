mod assets;
mod db;

use axum::extract::{ConnectInfo, Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use db::{Db, DbError};
use keycount_proto::{
    AccessPolicy, CompareResponse, DaysResponse, DeviceRecord, StatsResponse, SyncRequest,
    SyncResponse, UpdateDeviceRequest,
};
use serde::{Deserialize, Serialize};
use std::env;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::net::TcpListener;

#[derive(Clone)]
struct AppState {
    db: Db,
    token: Option<String>,
    web_dir: Option<PathBuf>,
}

struct Config {
    listen: String,
    db_path: PathBuf,
    token: Option<String>,
    web_dir: Option<PathBuf>,
}

#[derive(Debug, Serialize)]
struct ErrorBody {
    error: String,
}

#[derive(Debug, Serialize)]
struct StatusResponse {
    ok: bool,
    version: &'static str,
    today: String,
    devices_count: u64,
    days_count: u64,
    auth_required: bool,
    authenticated: bool,
    policy: AccessPolicy,
}

#[derive(Debug, Deserialize)]
struct DaysQuery {
    #[serde(alias = "device_id")]
    device: Option<String>,
}

#[derive(Debug, Deserialize)]
struct StatsQuery {
    #[serde(alias = "device_id")]
    device: Option<String>,
    range: Option<String>,
    day: Option<String>,
    from: Option<String>,
    to: Option<String>,
}

#[derive(Debug, Deserialize)]
struct CompareQuery {
    a: String,
    b: String,
    range: Option<String>,
    day: Option<String>,
    from: Option<String>,
    to: Option<String>,
}

struct ApiError {
    status: StatusCode,
    message: String,
}

impl ApiError {
    fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }

    fn unauthorized() -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "unauthorized")
    }

    fn not_found(msg: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_FOUND, msg)
    }

    fn internal(msg: impl Into<String>) -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, msg)
    }
}

impl From<DbError> for ApiError {
    fn from(err: DbError) -> Self {
        match err {
            DbError::InvalidInput(msg) => ApiError::new(StatusCode::BAD_REQUEST, msg),
            other => ApiError::internal(other.to_string()),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (
            self.status,
            Json(ErrorBody {
                error: self.message,
            }),
        )
            .into_response()
    }
}

fn default_db_path() -> PathBuf {
    if let Ok(xdg) = env::var("XDG_DATA_HOME") {
        let trimmed = xdg.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed)
                .join("keycount-hub")
                .join("keycount.db");
        }
    }
    if let Ok(home) = env::var("HOME") {
        let trimmed = home.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed)
                .join(".local")
                .join("share")
                .join("keycount-hub")
                .join("keycount.db");
        }
    }
    PathBuf::from("keycount.db")
}

fn non_empty_env(key: &str) -> Option<String> {
    env::var(key)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn parse_config() -> Result<Config, String> {
    let mut listen = non_empty_env("KEYCOUNT_HUB_LISTEN")
        .unwrap_or_else(|| "127.0.0.1:4321".to_string());
    let mut db_path = non_empty_env("KEYCOUNT_HUB_DB")
        .map(PathBuf::from)
        .unwrap_or_else(default_db_path);
    let mut token = non_empty_env("KEYCOUNT_HUB_TOKEN");
    let mut web_dir = non_empty_env("KEYCOUNT_WEB_DIR").map(PathBuf::from);

    let mut args = env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "-h" | "--help" => {
                print_usage();
                std::process::exit(0);
            }
            "--listen" => {
                listen = args
                    .next()
                    .ok_or_else(|| "missing value for --listen".to_string())?;
            }
            "--db" => {
                let v = args
                    .next()
                    .ok_or_else(|| "missing value for --db".to_string())?;
                db_path = PathBuf::from(v);
            }
            "--token" => {
                let v = args
                    .next()
                    .ok_or_else(|| "missing value for --token".to_string())?;
                let trimmed = v.trim().to_string();
                token = if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed)
                };
            }
            "--web-dir" => {
                let v = args
                    .next()
                    .ok_or_else(|| "missing value for --web-dir".to_string())?;
                let trimmed = v.trim().to_string();
                web_dir = if trimmed.is_empty() {
                    None
                } else {
                    Some(PathBuf::from(trimmed))
                };
            }
            other => {
                if let Some(v) = other.strip_prefix("--listen=") {
                    listen = v.to_string();
                } else if let Some(v) = other.strip_prefix("--db=") {
                    db_path = PathBuf::from(v);
                } else if let Some(v) = other.strip_prefix("--token=") {
                    let trimmed = v.trim().to_string();
                    token = if trimmed.is_empty() {
                        None
                    } else {
                        Some(trimmed)
                    };
                } else if let Some(v) = other.strip_prefix("--web-dir=") {
                    let trimmed = v.trim().to_string();
                    web_dir = if trimmed.is_empty() {
                        None
                    } else {
                        Some(PathBuf::from(trimmed))
                    };
                } else {
                    return Err(format!("unknown argument: {other}"));
                }
            }
        }
    }

    Ok(Config {
        listen,
        db_path,
        token,
        web_dir,
    })
}

fn print_usage() {
    println!(
        "keycount-hub {}\n\n\
         USAGE:\n\
         \tkeycount-hub [OPTIONS]\n\n\
         OPTIONS:\n\
         \t--listen <ADDR>     Bind address [env: KEYCOUNT_HUB_LISTEN, default: 127.0.0.1:4321]\n\
         \t--db <PATH>         SQLite database path [env: KEYCOUNT_HUB_DB]\n\
         \t--token <TOKEN>     Optional Bearer token for write endpoints [env: KEYCOUNT_HUB_TOKEN]\n\
         \t--web-dir <DIR>     Optional static frontend directory override [env: KEYCOUNT_WEB_DIR]\n\
         \t-h, --help          Show this help message",
        env!("CARGO_PKG_VERSION")
    );
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn is_bearer_authenticated(expected: Option<&str>, headers: &HeaderMap) -> bool {
    let Some(expected_token) = expected else {
        return false;
    };
    let Some(auth_val) = headers.get(header::AUTHORIZATION) else {
        return false;
    };
    let Ok(auth_str) = auth_val.to_str() else {
        return false;
    };
    let Some(provided) = auth_str.strip_prefix("Bearer ") else {
        return false;
    };
    constant_time_eq(provided.as_bytes(), expected_token.as_bytes())
}

fn check_bearer_auth(expected: Option<&str>, headers: &HeaderMap) -> Result<(), ApiError> {
    if expected.is_none() || is_bearer_authenticated(expected, headers) {
        Ok(())
    } else {
        Err(ApiError::unauthorized())
    }
}

fn extract_client_ip(headers: &HeaderMap, peer: SocketAddr) -> String {
    if let Some(cf_ip) = headers
        .get("cf-connecting-ip")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return cf_ip.to_string();
    }
    if let Some(xff) = headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return xff.to_string();
    }
    if let Some(real_ip) = headers
        .get("x-real-ip")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return real_ip.to_string();
    }
    peer.ip().to_string()
}

fn enforce_public_policy(
    policy: &AccessPolicy,
    authenticated: bool,
    client_ip: &str,
    endpoint: &str,
) -> Result<(), ApiError> {
    if authenticated {
        return Ok(());
    }
    if !policy.is_ip_allowed(client_ip) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "access denied by IP policy",
        ));
    }
    if !policy.is_endpoint_allowed(endpoint) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            format!("endpoint '{endpoint}' is restricted by access policy"),
        ));
    }
    Ok(())
}

fn enforce_range_policy(
    policy: &AccessPolicy,
    authenticated: bool,
    range: &str,
    day: Option<&str>,
    from: Option<&str>,
    to: Option<&str>,
) -> Result<(), ApiError> {
    if authenticated || policy.public_mode == "open" {
        return Ok(());
    }
    if day.is_some_and(|s| !s.trim().is_empty()) && !policy.allow_single_day {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "single-day queries are disabled by access policy",
        ));
    }
    if (from.is_some_and(|s| !s.trim().is_empty()) || to.is_some_and(|s| !s.trim().is_empty()))
        && !policy.allow_custom_range
    {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "custom date range queries are disabled by access policy",
        ));
    }
    if day.is_none()
        && from.is_none()
        && to.is_none()
        && !policy.allowed_ranges.iter().any(|r| r == range)
    {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            format!("range '{range}' is not allowed by access policy"),
        ));
    }
    Ok(())
}

async fn load_policy(db: &Db) -> Result<AccessPolicy, ApiError> {
    let db = db.clone();
    tokio::task::spawn_blocking(move || db.get_policy())
        .await
        .map_err(|err| ApiError::internal(format!("task join error: {err}")))?
        .map_err(Into::into)
}

async fn status_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Result<Json<StatusResponse>, ApiError> {
    let db = state.db.clone();
    let (devices_count, days_count, policy) = tokio::task::spawn_blocking(move || {
        let (dev, days) = db.summary_counts()?;
        let policy = db.get_policy()?;
        Ok::<_, DbError>((dev, days, policy))
    })
    .await
    .map_err(|err| ApiError::internal(format!("task join error: {err}")))??;

    let authenticated = is_bearer_authenticated(state.token.as_deref(), &headers);

    Ok(Json(StatusResponse {
        ok: true,
        version: env!("CARGO_PKG_VERSION"),
        today: db::today(),
        devices_count,
        days_count,
        auth_required: state.token.is_some(),
        authenticated,
        policy,
    }))
}

async fn get_policy_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Result<Json<AccessPolicy>, ApiError> {
    check_bearer_auth(state.token.as_deref(), &headers)?;
    Ok(Json(load_policy(&state.db).await?))
}

async fn put_policy_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(policy): Json<AccessPolicy>,
) -> Result<Json<AccessPolicy>, ApiError> {
    check_bearer_auth(state.token.as_deref(), &headers)?;
    let db = state.db.clone();
    let saved = tokio::task::spawn_blocking(move || db.set_policy(policy))
        .await
        .map_err(|err| ApiError::internal(format!("task join error: {err}")))??;
    Ok(Json(saved))
}

async fn sync_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(req): Json<SyncRequest>,
) -> Result<Json<SyncResponse>, ApiError> {
    check_bearer_auth(state.token.as_deref(), &headers)?;

    let db = state.db.clone();
    let resp = tokio::task::spawn_blocking(move || db.sync_device(req))
        .await
        .map_err(|err| ApiError::internal(format!("task join error: {err}")))??;

    Ok(Json(resp))
}

async fn list_devices_handler(
    State(state): State<Arc<AppState>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Result<Json<Vec<DeviceRecord>>, ApiError> {
    let authenticated = is_bearer_authenticated(state.token.as_deref(), &headers);
    let policy = load_policy(&state.db).await?;
    let client_ip = extract_client_ip(&headers, peer);
    enforce_public_policy(&policy, authenticated, &client_ip, "devices")?;

    let db = state.db.clone();
    let mut devices = tokio::task::spawn_blocking(move || db.list_devices())
        .await
        .map_err(|err| ApiError::internal(format!("task join error: {err}")))??;

    if !authenticated && policy.public_mode == "restricted" {
        devices.retain(|d| policy.is_device_allowed(&d.id));
    }

    Ok(Json(devices))
}

async fn update_device_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(req): Json<UpdateDeviceRequest>,
) -> Result<Json<DeviceRecord>, ApiError> {
    check_bearer_auth(state.token.as_deref(), &headers)?;

    let db = state.db.clone();
    let updated = tokio::task::spawn_blocking(move || db.update_device(&id, req))
        .await
        .map_err(|err| ApiError::internal(format!("task join error: {err}")))??;

    match updated {
        Some(device) => Ok(Json(device)),
        None => Err(ApiError::not_found("device not found")),
    }
}

async fn list_days_handler(
    State(state): State<Arc<AppState>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(query): Query<DaysQuery>,
) -> Result<Json<DaysResponse>, ApiError> {
    let authenticated = is_bearer_authenticated(state.token.as_deref(), &headers);
    let policy = load_policy(&state.db).await?;
    let client_ip = extract_client_ip(&headers, peer);
    enforce_public_policy(&policy, authenticated, &client_ip, "days")?;
    if !authenticated && policy.public_mode == "restricted" {
        if let Some(dev) = query.device.as_deref().filter(|d| !d.is_empty() && *d != "all") {
            if !policy.is_device_allowed(dev) {
                return Err(ApiError::new(
                    StatusCode::FORBIDDEN,
                    "device is not allowed by access policy",
                ));
            }
        }
    }

    let db = state.db.clone();
    let device = query.device;
    let days = tokio::task::spawn_blocking(move || db.list_days(device.as_deref()))
        .await
        .map_err(|err| ApiError::internal(format!("task join error: {err}")))??;

    Ok(Json(DaysResponse {
        days,
        today: db::today(),
    }))
}

async fn stats_handler(
    State(state): State<Arc<AppState>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(query): Query<StatsQuery>,
) -> Result<Json<StatsResponse>, ApiError> {
    let authenticated = is_bearer_authenticated(state.token.as_deref(), &headers);
    let policy = load_policy(&state.db).await?;
    let client_ip = extract_client_ip(&headers, peer);
    enforce_public_policy(&policy, authenticated, &client_ip, "stats")?;

    let range = query.range.unwrap_or_else(|| "today".to_string());
    enforce_range_policy(
        &policy,
        authenticated,
        &range,
        query.day.as_deref(),
        query.from.as_deref(),
        query.to.as_deref(),
    )?;
    if !authenticated && policy.public_mode == "restricted" {
        if let Some(dev) = query.device.as_deref().filter(|d| !d.is_empty() && *d != "all") {
            if !policy.is_device_allowed(dev) {
                return Err(ApiError::new(
                    StatusCode::FORBIDDEN,
                    "device is not allowed by access policy",
                ));
            }
        }
    }

    let db = state.db.clone();
    let today = db::today();

    let mut stats = tokio::task::spawn_blocking(move || {
        db.query_stats(
            query.device.as_deref(),
            &range,
            query.day.as_deref(),
            query.from.as_deref(),
            query.to.as_deref(),
            &today,
        )
    })
    .await
    .map_err(|err| ApiError::internal(format!("task join error: {err}")))??;

    if !authenticated && policy.public_mode == "restricted" && !policy.include_daily_trend {
        stats.daily.clear();
    }

    Ok(Json(stats))
}

async fn compare_handler(
    State(state): State<Arc<AppState>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(query): Query<CompareQuery>,
) -> Result<Json<CompareResponse>, ApiError> {
    let authenticated = is_bearer_authenticated(state.token.as_deref(), &headers);
    let policy = load_policy(&state.db).await?;
    let client_ip = extract_client_ip(&headers, peer);
    enforce_public_policy(&policy, authenticated, &client_ip, "compare")?;

    let range = query.range.unwrap_or_else(|| "today".to_string());
    enforce_range_policy(
        &policy,
        authenticated,
        &range,
        query.day.as_deref(),
        query.from.as_deref(),
        query.to.as_deref(),
    )?;
    if !authenticated
        && policy.public_mode == "restricted"
        && (!policy.is_device_allowed(&query.a) || !policy.is_device_allowed(&query.b))
    {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "one or more devices are not allowed by access policy",
        ));
    }

    let db = state.db.clone();
    let today = db::today();

    let cmp = tokio::task::spawn_blocking(move || {
        db.query_compare(
            &query.a,
            &query.b,
            &range,
            query.day.as_deref(),
            query.from.as_deref(),
            query.to.as_deref(),
            &today,
        )
    })
    .await
    .map_err(|err| ApiError::internal(format!("task join error: {err}")))??;

    match cmp {
        Some(mut resp) => {
            if !authenticated && policy.public_mode == "restricted" && !policy.include_daily_trend {
                resp.a.daily.clear();
                resp.b.daily.clear();
            }
            Ok(Json(resp))
        }
        None => Err(ApiError::not_found("device not found")),
    }
}

async fn static_handler(State(state): State<Arc<AppState>>, uri: Uri) -> Response {
    assets::serve_static(state.web_dir.as_deref(), uri.path())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        } else {
            std::future::pending::<()>().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}

fn build_router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/api/status", get(status_handler))
        .route("/api/admin/policy", get(get_policy_handler).put(put_policy_handler))
        .route("/api/v1/sync", post(sync_handler))
        .route("/api/devices", get(list_devices_handler))
        .route("/api/devices/{id}", patch(update_device_handler))
        .route("/api/days", get(list_days_handler))
        .route("/api/stats", get(stats_handler))
        .route("/api/compare", get(compare_handler))
        .fallback(static_handler)
        .with_state(state)
}

#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() {
    let config = match parse_config() {
        Ok(cfg) => cfg,
        Err(err) => {
            eprintln!("error: {err}");
            std::process::exit(2);
        }
    };

    let addr: SocketAddr = match config.listen.parse() {
        Ok(addr) => addr,
        Err(err) => {
            eprintln!("error: invalid listen address '{}': {err}", config.listen);
            std::process::exit(2);
        }
    };

    let db = match Db::open(&config.db_path) {
        Ok(db) => db,
        Err(err) => {
            eprintln!(
                "error: failed to open database '{}': {err}",
                config.db_path.display()
            );
            std::process::exit(1);
        }
    };

    let state = Arc::new(AppState {
        db,
        token: config.token,
        web_dir: config.web_dir,
    });

    let listener = match TcpListener::bind(addr).await {
        Ok(l) => l,
        Err(err) => {
            eprintln!("error: failed to bind {addr}: {err}");
            std::process::exit(1);
        }
    };

    eprintln!(
        "keycount-hub listening on http://{addr} (db: {})",
        config.db_path.display()
    );

    let app = build_router(state);
    if let Err(err) = axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown_signal())
    .await
    {
        eprintln!("error: server failed: {err}");
        std::process::exit(1);
    }
}
