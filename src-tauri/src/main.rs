use serde_json::{json, Value};
use std::{collections::HashMap, process::Stdio, time::Duration};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tokio::{io::{AsyncBufReadExt, BufReader}, process::{Child, Command}, sync::Mutex};

struct Backend { child: Child, port: u16, token: String }
struct CompatHost { child: Child, port: u16, backend_port: u16 }
struct Session {
    backend: Mutex<Option<Backend>>,
    host: Mutex<Option<CompatHost>>,
    editors: std::sync::Mutex<HashMap<String, Value>>,
    http: reqwest::Client,
}
fn data_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    std::env::var_os("PRIMIGENIUS_DATA_DIR").filter(|value| !value.is_empty())
        .map(std::path::PathBuf::from)
        .map(Ok)
        .unwrap_or_else(|| app.path().app_data_dir().map_err(|e| e.to_string()))
}
fn local_ui(url: &url::Url) -> bool {
    (url.scheme() == "tauri" && url.host_str() == Some("localhost")
        || url.scheme() == "http" && url.host_str() == Some("tauri.localhost"))
        && matches!(url.path(), "" | "/" | "/index.html" | "/editor.html")
}
fn allowed_navigation(url: &url::Url) -> bool {
    local_ui(url)
        || (url.scheme() == "tauri" && url.host_str() == Some("localhost") && matches!(url.path(),"/docx-frame.html"|"/special-frame.html"))
        || (url.scheme() == "about" && matches!(url.path(),"blank"|"srcdoc"))
        || (url.scheme() == "http" && url.host_str() == Some("127.0.0.1") && url.path().starts_with("/plugin-webapp/"))
}
fn trusted(window: &WebviewWindow) -> Result<(), String> {
    let url = window.url().map_err(|e| e.to_string())?;
    if local_ui(&url) && (window.label() == "main" || window.label().starts_with("editor-")) { Ok(()) }
    else { Err("Local PrimiGenius window required".into()) }
}
fn emit_desktop(app: &AppHandle, target: &str, name: &str, data: Value) {
    let _ = app.emit_to(target, "desktop-event", json!({"name":name,"data":data}));
}


async fn start(app: &AppHandle) -> Result<Backend, String> {
    let data = data_dir(app)?;
    std::fs::create_dir_all(&data).map_err(|e| e.to_string())?;
    let resource_dir = app.path().resource_dir().map_err(|e| e.to_string())?;
    let packaged = resource_dir.join("backend/app");
    let development = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/backend/app");
    let executable = if cfg!(debug_assertions) && !packaged.is_file() { development } else { packaged };
    let token = uuid::Uuid::new_v4().simple().to_string();
    let mut child = Command::new(executable)
        .env("PRIMIGENIUS_APP_INSTALL_DIR", &data)
        .env("PRIMIGENIUS_CHANNEL", "stable")
        .env("PRIMIGENIUS_DESKTOP_TOKEN", &token)
        .env("PRIMIGENIUS_TAURI_DESKTOP", "1")
        .env("PRIMIGENIUS_R_BUNDLE", std::env::var_os("PRIMIGENIUS_R_BUNDLE").unwrap_or_else(||resource_dir.join("r-environment").into_os_string()))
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
    let notify = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(body) = line.strip_prefix("PRIMIGENIUS_RUNTIME_STATE=") {
                if let Ok(status) = serde_json::from_str::<Value>(body) {
                    emit_desktop(&notify, "main", "runtime-state", status);
                }
            }
        }
    });
    Ok(Backend { child, port, token })
}

async fn ensure_backend(app: &AppHandle, state: &Session) -> Result<(u16, String), String> {
    let mut guard = state.backend.lock().await;
    let restart = match guard.as_mut() {
        None => true,
        Some(backend) => backend.child.try_wait().map_err(|e| e.to_string())?.is_some(),
    };
    if restart { *guard = Some(start(app).await?); }
    let server = guard.as_ref().ok_or("Backend not started")?;
    Ok((server.port, server.token.clone()))
}
#[tauri::command]
async fn desktop_session(window: WebviewWindow, app: AppHandle, state: State<'_, Session>) -> Result<Value, String> {
    trusted(&window)?;
    let backend = ensure_backend(&app, &state).await;
    if window.label() == "main" && gui_smoke_enabled() {
        match &backend {
            Ok(_) => eprintln!("PG_GUI_BACKEND_READY"),
            Err(error) => eprintln!("PG_GUI_BACKEND_ERROR: {error}"),
        }
    }
    let (port, token) = backend?;
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    Ok(json!({"port":port,"token":token,"home":home}))
}
async fn host_port(app: &AppHandle, state: &Session, backend_port: u16, token: &str) -> Result<u16, String> {
    let mut guard = state.host.lock().await;
    if let Some(server) = guard.as_mut() {
        if server.backend_port == backend_port && server.child.try_wait().map_err(|e| e.to_string())?.is_none() {
            return Ok(server.port);
        }
    }
    *guard = None;
    let path = app.path().resource_dir().map_err(|e| e.to_string())?.join("compat/host.cjs");
    let mut child = Command::new("node").arg(path)
        .env("PG_HOST_DATA",data_dir(app)?)
        .env("PG_HOST_TOKEN",token)
        .env("PG_BACKEND_PORT",backend_port.to_string())
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::inherit())
        .kill_on_drop(true).spawn().map_err(|e| format!("Could not start the local compatibility host: {e}"))?;
    let mut lines = BufReader::new(child.stdout.take().ok_or("Missing compatibility host stdout")?).lines();
    let port = tokio::time::timeout(Duration::from_secs(10), async {
        while let Some(line) = lines.next_line().await.map_err(|e| e.to_string())? {
            if let Some(port) = line.strip_prefix("PG_HOST_PORT=").and_then(|v| v.parse::<u16>().ok()).filter(|p| *p != 0) {
                return Ok(port);
            }
        }
        Err("Compatibility host exited before reporting its port".to_owned())
    }).await.map_err(|_| "Compatibility host startup timed out".to_owned())??;
    let notify = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(body) = line.strip_prefix("PG_HOST_EVENT=") {
                if let Ok(event) = serde_json::from_str::<Value>(body) {
                    let _ = notify.emit_to("main", "desktop-event", event);
                }
            }
        }
    });
    *guard = Some(CompatHost { child, port, backend_port });
    Ok(port)
}
#[tauri::command]
async fn original_host(window: WebviewWindow, app: AppHandle, state: State<'_,Session>, name: String, args: Vec<Value>) -> Result<Value,String> {
    trusted(&window)?;
    if window.label() != "main" && !matches!(name.as_str(),"vector-save-file"|"vector-recovery"|"vector-export-pdf"|"host-fs-stat"|"file-read-bytes") {
        return Err("Main window required for this operation".into());
    }
    let (backend_port, token) = ensure_backend(&app,&state).await?;
    let port = host_port(&app,&state,backend_port,&token).await?;
    let value: Value = state.http.post(format!("http://127.0.0.1:{port}/rpc"))
        .header("X-PrimiGenius-Desktop",token).timeout(Duration::from_secs(1800))
        .json(&json!({"name":name,"args":args})).send().await.map_err(|e|e.to_string())?
        .error_for_status().map_err(|e|e.to_string())?.json().await.map_err(|e|e.to_string())?;
    if let Some(error)=value.get("error").and_then(Value::as_str) { return Err(error.into()); }
    Ok(value.get("value").cloned().unwrap_or(Value::Null))
}
#[tauri::command]
async fn desktop_open_path(window: WebviewWindow, path: std::path::PathBuf) -> Result<(), String> {
    trusted(&window)?;
    if !path.is_absolute() || !path.exists() { return Err("Local file or folder not found".into()); }
    Command::new("xdg-open").arg(path).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
        .spawn().map_err(|e|e.to_string())?;
    Ok(())
}
#[tauri::command]
async fn external_link(window: WebviewWindow, url: String) -> Result<(), String> {
    trusted(&window)?;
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

fn editor_label(key: &str) -> String {
    // Use the stored UUID label rather than interpreting user file paths as window labels.
    format!("editor-{key}")
}
#[tauri::command]
async fn editor_create(window: WebviewWindow, app: AppHandle, state: State<'_, Session>, payload: Value) -> Result<Value,String> {
    trusted(&window)?;
    if window.label() != "main" { return Err("Main window required".into()); }
    let key=payload.get("sessionKey").and_then(Value::as_str).filter(|s|!s.is_empty()&&s.len()<=4096).ok_or("Invalid editor session")?.to_owned();
    let svg=payload.get("svgText").and_then(Value::as_str).filter(|s|s.len()<=64*1024*1024).ok_or("Invalid editor SVG")?;
    if !svg.contains("<svg") { return Err("Expected SVG".into()); }
    let id=uuid::Uuid::new_v4().simple().to_string();
    let label=editor_label(&id);
    state.editors.lock().map_err(|e|e.to_string())?.insert(label.clone(),payload);
    let editor=match WebviewWindowBuilder::new(&app,&label,WebviewUrl::App("editor.html".into()))
        .title("PrimiGenius · Vector Editor").inner_size(1000.0,760.0).on_navigation(allowed_navigation).on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny).build() {
        Ok(editor)=>editor,
        Err(e)=>{ state.editors.lock().map_err(|err|err.to_string())?.remove(&label);return Err(e.to_string()); }
    };
    let notify=app.clone();
    editor.on_window_event(move |event| match event {
        WindowEvent::CloseRequested {api,..} => {api.prevent_close();emit_desktop(&notify,&label,"editor-request-close",Value::Null);}
        WindowEvent::Destroyed => {
            if let Ok(mut editors)=notify.state::<Session>().editors.lock() {editors.remove(&label);}
            emit_desktop(&notify,"main","editor-window-closed",json!(key));
        }
        _ => {}
    });
    Ok(json!({"ok":true}))
}
#[tauri::command]
async fn editor_initial(window: WebviewWindow,state:State<'_,Session>)->Result<Value,String>{
    trusted(&window)?;
    state.editors.lock().map_err(|e|e.to_string())?.get(window.label()).cloned().ok_or_else(||"Editor session unavailable".into())
}
#[tauri::command]
async fn editor_update(window:WebviewWindow,app:AppHandle,state:State<'_,Session>,payload:Value)->Result<Value,String>{
    trusted(&window)?;
    if window.label()!="main" {return Err("Main window required".into());}
    let mut editors=state.editors.lock().map_err(|e|e.to_string())?;
    for (label,data) in editors.iter_mut(){
        if data.get("sessionKey")!=payload.get("sessionKey"){continue;}
        let svg=payload.get("svgText").and_then(Value::as_str).filter(|svg|svg.len()<=64*1024*1024).ok_or("Invalid editor SVG")?;
        data["svgText"]=json!(svg);data["sourcePath"]=payload["sourcePath"].clone();
        emit_desktop(&app,label,"update-svg",json!([svg,payload["sourcePath"]]));
        return Ok(json!({"ok":true}));
    }
    Ok(json!({"ok":false}))
}
#[tauri::command]
async fn editor_lang(window:WebviewWindow,app:AppHandle,state:State<'_,Session>,lang:String)->Result<(),String>{
    trusted(&window)?;
    if window.label()!="main" || !matches!(lang.as_str(),"zh"|"en"){return Err("Invalid editor language".into());}
    for label in state.editors.lock().map_err(|e|e.to_string())?.keys() {emit_desktop(&app,label,"update-lang",json!(lang));}
    Ok(())
}
#[tauri::command]
async fn editor_close(window:WebviewWindow)->Result<(),String>{
    trusted(&window)?;
    if !window.label().starts_with("editor-"){return Err("Editor window required".into());}
    window.destroy().map_err(|e|e.to_string())
}

fn gui_smoke_enabled() -> bool {
    std::env::var_os("PRIMIGENIUS_GUI_SMOKE").as_deref() == Some(std::ffi::OsStr::new("1"))
}

fn main() {
    let http = reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30)).build().expect("local HTTP client");
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Session { backend: Mutex::new(None), host: Mutex::new(None), editors: Default::default(), http })
        .setup(|app| {
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("PrimiGenius").inner_size(1280.0, 820.0).visible(false)
                .on_navigation(|url| {
                    let allowed = allowed_navigation(url);
                    if gui_smoke_enabled() {
                        eprintln!("PG_GUI_NAVIGATION allowed={allowed} scheme={} host={:?} path={}", url.scheme(), url.host_str(), url.path());
                    }
                    allowed
                })
                .on_page_load(|_, payload| {
                    if gui_smoke_enabled() { eprintln!("PG_GUI_PAGE_LOAD path={}", payload.url().path()); }
                })
                .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny).build()?;
            window.show()?;
            if gui_smoke_enabled() { eprintln!("PG_GUI_WINDOW_SHOWN"); }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![external_link, desktop_session, desktop_open_path, original_host, editor_create, editor_initial, editor_update, editor_lang, editor_close])
        .build(tauri::generate_context!())
        .expect("start PrimiGenius Ubuntu")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                let state = app.state::<Session>();
                tauri::async_runtime::block_on(async {
                    if let Some(mut host) = state.host.lock().await.take() {
                        drop(host.child.stdin.take());
                        if tokio::time::timeout(Duration::from_secs(2),host.child.wait()).await.is_err() { let _ = host.child.kill().await; }
                    }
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
