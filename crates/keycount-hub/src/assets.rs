use axum::body::Body;
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use rust_embed::RustEmbed;
use std::path::{Component, Path, PathBuf};

#[derive(RustEmbed)]
#[folder = "../../web/dist/public"]
struct EmbeddedAssets;

pub fn serve_static(web_dir: Option<&Path>, uri_path: &str) -> Response {
    let trimmed = uri_path.trim_start_matches('/');

    // Never serve index.html for unmatched API routes.
    if trimmed == "api" || trimmed.starts_with("api/") {
        return (
            StatusCode::NOT_FOUND,
            [(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/json"),
            )],
            r#"{"error":"not found"}"#,
        )
            .into_response();
    }

    let rel_path = if trimmed.is_empty() {
        "index.html"
    } else {
        trimmed
    };

    if has_invalid_path_components(rel_path) {
        return StatusCode::NOT_FOUND.into_response();
    }

    if let Some(dir) = web_dir {
        serve_from_disk(dir, rel_path)
    } else {
        serve_embedded(rel_path)
    }
}

fn has_invalid_path_components(rel_path: &str) -> bool {
    if rel_path.contains('\0') || rel_path.contains('\\') {
        return true;
    }
    for comp in Path::new(rel_path).components() {
        match comp {
            Component::Normal(_) => {}
            _ => return true,
        }
    }
    false
}

fn serve_from_disk(web_dir: &Path, rel_path: &str) -> Response {
    let Ok(canon_root) = std::fs::canonicalize(web_dir) else {
        return StatusCode::NOT_FOUND.into_response();
    };

    if let Some(resp) = try_read_disk_file(&canon_root, rel_path) {
        return resp;
    }

    if rel_path != "index.html" {
        if let Some(resp) = try_read_disk_file(&canon_root, "index.html") {
            return resp;
        }
    }

    StatusCode::NOT_FOUND.into_response()
}

fn try_read_disk_file(canon_root: &Path, rel_path: &str) -> Option<Response> {
    let mut safe_rel = PathBuf::new();
    for comp in Path::new(rel_path).components() {
        match comp {
            Component::Normal(seg) => safe_rel.push(seg),
            _ => return None,
        }
    }

    let candidate = canon_root.join(&safe_rel);
    let canon_candidate = std::fs::canonicalize(&candidate).ok()?;
    if !canon_candidate.starts_with(canon_root) || !canon_candidate.is_file() {
        return None;
    }

    let bytes = std::fs::read(&canon_candidate).ok()?;
    Some(build_asset_response(rel_path, bytes))
}

fn serve_embedded(rel_path: &str) -> Response {
    if let Some(file) = EmbeddedAssets::get(rel_path) {
        return build_asset_response(rel_path, file.data.into_owned());
    }

    if rel_path != "index.html" {
        if let Some(index) = EmbeddedAssets::get("index.html") {
            return build_asset_response("index.html", index.data.into_owned());
        }
    }

    StatusCode::NOT_FOUND.into_response()
}

fn build_asset_response(path: &str, bytes: Vec<u8>) -> Response {
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    let cache_control = if path.ends_with(".html") {
        "no-cache"
    } else {
        "public, max-age=3600"
    };

    let mut resp = Response::new(Body::from(bytes));
    *resp.status_mut() = StatusCode::OK;
    if let Ok(ct) = HeaderValue::from_str(mime.as_ref()) {
        resp.headers_mut().insert(header::CONTENT_TYPE, ct);
    }
    resp.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(cache_control),
    );
    resp
}
