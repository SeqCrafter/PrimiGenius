use serde_json::{json, Value};
use std::{process::Stdio, time::Duration};
use tauri::{AppHandle, Manager, RunEvent, State};
use tokio::{io::{AsyncBufReadExt, BufReader}, process::{Child, Command}, sync::Mutex};

struct Backend { child: Child, port: u16, token: String }
struct Session { backend: Mutex<Option<Backend>>, http: reqwest::Client }

async fn start(app: &AppHandle) -> Result<Backend, String> {
    let data = std::env::var_os("PRIMIGENIUS_DATA_DIR").filter(|p| !p.is_empty()).map(std::path::PathBuf::from)
        .unwrap_or(app.path().app_data_dir().map_err(|e| e.to_string())?);
    std::fs::create_dir_all(&data).map_err(|e| e.to_string())?;
    let packaged = app.path().resource_dir().map_err(|e| e.to_string())?.join("backend/app");
    let development = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/backend/app");
    let executable = if cfg!(debug_assertions) && !packaged.is_file() { development } else { packaged };
    let token = uuid::Uuid::new_v4().simple().to_string();
    let mut child = Command::new(executable)
        .env("PRIMIGENIUS_APP_INSTALL_DIR", &data)
        .env("PRIMIGENIUS_CHANNEL", "stable")
        .env("PRIMIGENIUS_DESKTOP_TOKEN", &token)
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::inherit())
        .kill_on_drop(true).spawn().map_err(|e| format!("Could not start the Rust backend: {e}"))?;
    let mut lines = BufReader::new(child.stdout.take().ok_or("Missing backend stdout")?).lines();
    let port = tokio::time::timeout(Duration::from_secs(30), async {
        while let Some(line) = lines.next_line().await.map_err(|e| e.to_string())? {
            if let Some(port) = line.strip_prefix("PRIMIGENIUS_API_PORT=").and_then(|v| v.parse::<u16>().ok()).filter(|v| *v != 0) {
                return Ok(port);
            }
        }
        Err("Backend exited before reporting its port".to_owned())
    }).await.map_err(|_| "Backend startup timed out".to_owned())??;
    tauri::async_runtime::spawn(async move { while let Ok(Some(_)) = lines.next_line().await {} });
    Ok(Backend { child, port, token })
}

fn route(op: &str) -> Option<(&'static str, bool)> {
    Some(match op {
        "engine" => ("/check-podman", false),
        "paths" => ("/get-app-paths", false),
        "plugins" => ("/get-plugins", false),
        "install_plugin" => ("/install-plugin-panel", true),
        "run" => ("/run-plugin", true),
        "cancel" => ("/stop-container", true),
        "jobs" => ("/analysis/jobs", false),
        "logs" => ("/logs/history", false),
        "preview_open" => ("/preview/open", true),
        "preview_page" => ("/preview/page", true),
        "preview_close" => ("/preview/close", true),
        _ => return None,
    })
}

#[tauri::command]
async fn backend(app: AppHandle, state: State<'_, Session>, op: String, data: Option<Value>) -> Result<Value, String> {
    let (path, post) = route(&op).ok_or("Unsupported operation")?;
    let (port, token) = {
        let mut guard = state.backend.lock().await;
        let restart = match guard.as_mut() {
            None => true,
            Some(backend) => backend.child.try_wait().map_err(|e| e.to_string())?.is_some(),
        };
        if restart { *guard = Some(start(&app).await?); }
        let b = guard.as_ref().ok_or("Backend not started")?;
        (b.port, b.token.clone())
    };
    let url = format!("http://127.0.0.1:{port}{path}");
    let request = if post { state.http.post(url).json(&data.unwrap_or_else(|| json!({}))) }
        else if op == "logs" { state.http.get(url).query(&data.unwrap_or_else(|| json!({}))) }
        else { state.http.get(url) };
    let response = request.header("X-PrimiGenius-Desktop", token).send().await.map_err(|e| e.to_string())?;
    let status = response.status();
    let value: Value = response.json().await.map_err(|e| e.to_string())?;
    // /check-podman uses HTTP 200 with status:error for a negative readiness probe.
    // Keep that separate from HTTP/IPC failures (e.g. a backend that failed to start).
    if op == "engine" && status.is_success() {
        return match value.get("status").and_then(Value::as_str) {
            Some("success") => Ok(json!({ "ready": true })),
            Some("error") => Ok(json!({ "ready": false })),
            _ => Err("Invalid Podman readiness response".into()),
        };
    }
    if !status.is_success() || value.get("status").and_then(Value::as_str) == Some("error") {
        return Err(value.get("message").or_else(|| value.get("error")).and_then(Value::as_str).unwrap_or("Backend request failed").into());
    }
    Ok(value)
}

#[tauri::command]
async fn external_link(url: String) -> Result<(), String> {
    let parsed = url::Url::parse(&url).map_err(|_| "Invalid URL")?;
    if !matches!(parsed.scheme(), "https" | "http") || parsed.host_str().is_none()
        || !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Only HTTP(S) links are allowed".into());
    }
    // Do not navigate the privileged application window to remote pages.
    Command::new("xdg-open").arg(parsed.as_str())
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
        .spawn().map_err(|e|e.to_string())?;
    Ok(())
}

fn main() {
    let http = reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30)).build().expect("local HTTP client");
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Session { backend: Mutex::new(None), http })
        .invoke_handler(tauri::generate_handler![backend, external_link])
        .build(tauri::generate_context!())
        .expect("start PrimiGenius Ubuntu")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                let state = app.state::<Session>();
                tauri::async_runtime::block_on(async {
                    if let Some(mut server) = state.backend.lock().await.take() {
                        let url = format!("http://127.0.0.1:{}/podman/shutdown", server.port);
                        let _ = state.http.post(url).header("X-PrimiGenius-Desktop", &server.token)
                            .timeout(Duration::from_secs(12)).json(&json!({})).send().await;
                        let _ = server.child.kill().await;
                    }
                });
            }
        });
}
