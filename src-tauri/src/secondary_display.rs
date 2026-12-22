use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
#[cfg_attr(not(target_os = "macos"), allow(unused_imports))]
use std::ffi::{c_void, CStr};
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicU64, AtomicUsize, Ordering},
    Arc, Mutex, OnceLock,
};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SecondaryDisplayOptions {
    #[serde(default = "default_width")]
    pub width: u32,
    #[serde(default = "default_height")]
    pub height: u32,
    #[serde(default)]
    pub hi_dpi: bool,
    #[serde(default = "default_fps")]
    pub target_fps: u32,
    #[serde(default = "default_quality")]
    pub quality: f64,
    #[serde(default)]
    pub mirror_main: bool,
    #[serde(default)]
    pub preferred_port: u16,
}

fn default_width() -> u32 {
    1920
}
fn default_height() -> u32 {
    1200
}
fn default_fps() -> u32 {
    45
}
fn default_quality() -> f64 {
    0.72
}

impl Default for SecondaryDisplayOptions {
    fn default() -> Self {
        Self {
            width: default_width(),
            height: default_height(),
            hi_dpi: true,
            target_fps: default_fps(),
            quality: default_quality(),
            mirror_main: false,
            preferred_port: 0,
        }
    }
}

impl SecondaryDisplayOptions {
    pub fn normalized(mut self) -> Self {
        self.width = self.width.clamp(640, 3840);
        self.height = self.height.clamp(480, 2400);
        self.target_fps = self.target_fps.clamp(15, 60);
        self.quality = self.quality.clamp(0.3, 0.92);
        self
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SecondaryDisplayStatus {
    pub running: bool,
    pub supported: bool,
    pub permission_granted: bool,
    pub mirror_main: bool,
    pub width: u32,
    pub height: u32,
    pub hi_dpi: bool,
    pub target_fps: u32,
    pub port: u16,
    pub token: String,
    pub viewer_url: String,
    pub viewer_urls: Vec<String>,
    pub viewer_count: usize,
    pub frames_sent: u64,
    pub display_id: u32,
    pub last_error: Option<String>,
}

#[cfg(target_os = "macos")]
mod mac_ffi {
    use std::ffi::c_void;
    use std::os::raw::c_char;

    pub type FrameCallback = extern "C" fn(*const u8, usize, u32, u32, *mut c_void);

    extern "C" {
        pub fn kvmflow_screen_capture_preflight(request_prompt: bool) -> bool;
        pub fn kvmflow_vdisplay_start(
            width: u32,
            height: u32,
            hi_dpi: bool,
            target_fps: u32,
            jpeg_quality: f64,
            mirror_main: bool,
            on_frame: FrameCallback,
            ctx: *mut c_void,
            err_buf: *mut c_char,
            err_len: usize,
        ) -> *mut c_void;
        pub fn kvmflow_vdisplay_stop(handle: *mut c_void);
        pub fn kvmflow_vdisplay_display_id(handle: *mut c_void) -> u32;
        pub fn kvmflow_vdisplay_inject_pointer(
            handle: *mut c_void,
            kind: u32,
            norm_x: f64,
            norm_y: f64,
            button: i32,
            delta_x: i32,
            delta_y: i32,
        );
        pub fn kvmflow_vdisplay_inject_text(handle: *mut c_void, utf8_text: *const c_char);
        pub fn kvmflow_vdisplay_inject_special_key(handle: *mut c_void, mac_keycode: u16);
    }
}

struct FrameBroadcaster {
    tx: watch::Sender<Option<Arc<Vec<u8>>>>,
    frames_sent: AtomicU64,
}

#[cfg(target_os = "macos")]
extern "C" fn on_native_frame(
    jpeg_ptr: *const u8,
    len: usize,
    _width: u32,
    _height: u32,
    ctx: *mut c_void,
) {
    if jpeg_ptr.is_null() || len == 0 || ctx.is_null() {
        return;
    }
    let broadcaster = unsafe { &*(ctx as *const FrameBroadcaster) };
    let slice = unsafe { std::slice::from_raw_parts(jpeg_ptr, len) };
    let frame = Arc::new(slice.to_vec());
    let _ = broadcaster.tx.send(Some(frame));
    broadcaster.frames_sent.fetch_add(1, Ordering::Relaxed);
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum ClientInputMessage {
    Pointer {
        kind: u32,
        x: f64,
        y: f64,
        #[serde(default)]
        button: i32,
        #[serde(default)]
        dx: i32,
        #[serde(default)]
        dy: i32,
    },
    Text {
        value: String,
    },
    Key {
        code: String,
    },
}

struct ActiveSession {
    options: SecondaryDisplayOptions,
    port: u16,
    token: String,
    display_id: u32,
    viewer_count: Arc<AtomicUsize>,
    broadcaster: Arc<FrameBroadcaster>,
    broadcaster_raw: *mut FrameBroadcaster,
    native_handle: usize,
    stop_tx: Option<watch::Sender<bool>>,
    server_thread: Option<std::thread::JoinHandle<()>>,
}

unsafe impl Send for ActiveSession {}

impl Drop for ActiveSession {
    fn drop(&mut self) {
        if let Some(tx) = self.stop_tx.take() {
            let _ = tx.send(true);
        }
        // Always join the HTTP/WebSocket server thread (which drains all
        // spawned tasks as its runtime exits) BEFORE freeing the native session
        // pointer so active WebSocket input handlers cannot use-after-free.
        if let Some(handle) = self.server_thread.take() {
            let _ = handle.join();
        }
        #[cfg(target_os = "macos")]
        if self.native_handle != 0 {
            unsafe {
                mac_ffi::kvmflow_vdisplay_stop(self.native_handle as *mut c_void);
            }
            self.native_handle = 0;
        }
        if !self.broadcaster_raw.is_null() {
            unsafe {
                drop(Arc::from_raw(self.broadcaster_raw));
            }
            self.broadcaster_raw = std::ptr::null_mut();
        }
    }
}

struct ManagerState {
    session: Option<ActiveSession>,
    last_error: Option<String>,
}

static MANAGER: OnceLock<Mutex<ManagerState>> = OnceLock::new();

fn manager() -> &'static Mutex<ManagerState> {
    MANAGER.get_or_init(|| {
        Mutex::new(ManagerState {
            session: None,
            last_error: None,
        })
    })
}

pub fn screen_capture_permission_granted(prompt: bool) -> bool {
    #[cfg(target_os = "macos")]
    {
        unsafe { mac_ffi::kvmflow_screen_capture_preflight(prompt) }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = prompt;
        false
    }
}

pub fn status(primary_lan_ip: &str) -> SecondaryDisplayStatus {
    let permission_granted = screen_capture_permission_granted(false);
    let Ok(guard) = manager().lock() else {
        return SecondaryDisplayStatus {
            running: false,
            supported: cfg!(target_os = "macos"),
            permission_granted,
            mirror_main: false,
            width: 1920,
            height: 1200,
            hi_dpi: true,
            target_fps: 45,
            port: 0,
            token: String::new(),
            viewer_url: String::new(),
            viewer_urls: Vec::new(),
            viewer_count: 0,
            frames_sent: 0,
            display_id: 0,
            last_error: Some("Secondary display state lock poisoned".into()),
        };
    };

    if let Some(session) = guard.session.as_ref() {
        let urls = build_viewer_urls(primary_lan_ip, session.port, &session.token);
        let viewer_url = urls.first().cloned().unwrap_or_default();
        return SecondaryDisplayStatus {
            running: true,
            supported: cfg!(target_os = "macos"),
            permission_granted,
            mirror_main: session.options.mirror_main,
            width: session.options.width,
            height: session.options.height,
            hi_dpi: session.options.hi_dpi,
            target_fps: session.options.target_fps,
            port: session.port,
            token: session.token.clone(),
            viewer_url,
            viewer_urls: urls,
            viewer_count: session.viewer_count.load(Ordering::Relaxed),
            frames_sent: session.broadcaster.frames_sent.load(Ordering::Relaxed),
            display_id: session.display_id,
            last_error: None,
        };
    }

    SecondaryDisplayStatus {
        running: false,
        supported: cfg!(target_os = "macos"),
        permission_granted,
        mirror_main: false,
        width: 1920,
        height: 1200,
        hi_dpi: true,
        target_fps: 45,
        port: 0,
        token: String::new(),
        viewer_url: String::new(),
        viewer_urls: Vec::new(),
        viewer_count: 0,
        frames_sent: 0,
        display_id: 0,
        last_error: guard.last_error.clone(),
    }
}

pub fn start(
    options: SecondaryDisplayOptions,
    primary_lan_ip: &str,
    upload_dir: Option<PathBuf>,
) -> Result<SecondaryDisplayStatus, String> {
    let options = options.normalized();
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (options, primary_lan_ip, upload_dir);
        return Err("无线虚拟副屏主机端目前仅支持 macOS（Windows 端可作为副屏接收端观看，或等待后续 IddCx 驱动支持）。".into());
    }

    #[cfg(target_os = "macos")]
    {
        stop_internal();

        let (frame_tx, frame_rx) = watch::channel::<Option<Arc<Vec<u8>>>>(None);
        let broadcaster = Arc::new(FrameBroadcaster {
            tx: frame_tx,
            frames_sent: AtomicU64::new(0),
        });
        let broadcaster_raw = Arc::into_raw(Arc::clone(&broadcaster)) as *mut FrameBroadcaster;

        let mut err_buf = [0_i8; 512];
        let native_ptr = unsafe {
            mac_ffi::kvmflow_vdisplay_start(
                options.width,
                options.height,
                options.hi_dpi,
                options.target_fps,
                options.quality,
                options.mirror_main,
                on_native_frame,
                broadcaster_raw as *mut c_void,
                err_buf.as_mut_ptr(),
                err_buf.len(),
            )
        };
        if native_ptr.is_null() {
            unsafe {
                drop(Arc::from_raw(broadcaster_raw));
            }
            let message = unsafe { CStr::from_ptr(err_buf.as_ptr()) }
                .to_string_lossy()
                .trim()
                .to_string();
            let err = if message.is_empty() {
                "启动无线副屏失败。".to_string()
            } else {
                message
            };
            if let Ok(mut guard) = manager().lock() {
                guard.last_error = Some(err.clone());
            }
            return Err(err);
        }

        let display_id = unsafe { mac_ffi::kvmflow_vdisplay_display_id(native_ptr) };
        let native_handle = native_ptr as usize;
        let token = generate_session_token();
        let viewer_count = Arc::new(AtomicUsize::new(0));

        let bind_port = if options.preferred_port >= 1024 {
            options.preferred_port
        } else {
            47845
        };
        let std_listener = std::net::TcpListener::bind(("0.0.0.0", bind_port))
            .or_else(|_| std::net::TcpListener::bind(("0.0.0.0", 0)))
            .map_err(|error| {
                unsafe { mac_ffi::kvmflow_vdisplay_stop(native_ptr) };
                unsafe { drop(Arc::from_raw(broadcaster_raw)) };
                format!("启动副屏 HTTP/WebSocket 端口失败：{error}")
            })?;
        std_listener
            .set_nonblocking(true)
            .map_err(|error| format!("设置非阻塞端口失败：{error}"))?;
        let actual_port = std_listener
            .local_addr()
            .map(|addr| addr.port())
            .unwrap_or(bind_port);

        let (stop_tx, stop_rx) = watch::channel(false);
        let thread_token = token.clone();
        let thread_viewer_count = Arc::clone(&viewer_count);
        let thread_options = options.clone();
        let server_thread = std::thread::Builder::new()
            .name("kvmflow-secondary-display".into())
            .spawn(move || {
                let Ok(rt) = tokio::runtime::Builder::new_multi_thread()
                    .worker_threads(2)
                    .enable_all()
                    .build()
                else {
                    return;
                };
                rt.block_on(async move {
                    let Ok(listener) = TcpListener::from_std(std_listener) else {
                        return;
                    };
                    run_http_ws_server(
                        listener,
                        thread_token,
                        thread_options,
                        frame_rx,
                        thread_viewer_count,
                        native_handle,
                        upload_dir,
                        stop_rx,
                    )
                    .await;
                });
            })
            .map_err(|error| {
                unsafe { mac_ffi::kvmflow_vdisplay_stop(native_ptr) };
                unsafe { drop(Arc::from_raw(broadcaster_raw)) };
                format!("启动副屏服务线程失败：{error}")
            })?;

        if let Ok(mut guard) = manager().lock() {
            guard.last_error = None;
            guard.session = Some(ActiveSession {
                options,
                port: actual_port,
                token,
                display_id,
                viewer_count,
                broadcaster,
                broadcaster_raw,
                native_handle,
                stop_tx: Some(stop_tx),
                server_thread: Some(server_thread),
            });
        }

        Ok(status(primary_lan_ip))
    }
}

pub fn stop(primary_lan_ip: &str) -> SecondaryDisplayStatus {
    stop_internal();
    status(primary_lan_ip)
}

fn stop_internal() {
    if let Ok(mut guard) = manager().lock() {
        drop(guard.session.take());
    }
}

pub(crate) fn generate_session_token() -> String {
    let mut bytes = [0_u8; 4];
    let _ = ring::rand::SystemRandom::new();
    use ring::rand::SecureRandom;
    let rng = ring::rand::SystemRandom::new();
    let _ = rng.fill(&mut bytes);
    bytes.iter().map(|b| format!("{:02x}", b)).collect()
}

fn build_viewer_urls(primary_lan_ip: &str, port: u16, token: &str) -> Vec<String> {
    if port == 0 {
        return Vec::new();
    }
    let mut ips = Vec::new();
    let clean_primary = primary_lan_ip.trim();
    if !clean_primary.is_empty() && clean_primary != "127.0.0.1" && clean_primary != "localhost" {
        ips.push(clean_primary.to_string());
    }
    if let Ok(ifaces) = if_addrs::get_if_addrs() {
        for iface in ifaces {
            if iface.is_loopback() {
                continue;
            }
            if let IpAddr::V4(v4) = iface.ip() {
                let s = v4.to_string();
                if !s.starts_with("169.254.") && !ips.contains(&s) {
                    ips.push(s);
                }
            }
        }
    }
    if ips.is_empty() {
        ips.push("127.0.0.1".into());
    }
    ips.into_iter()
        .map(|ip| format!("http://{ip}:{port}/?token={token}"))
        .collect()
}

async fn run_http_ws_server(
    listener: TcpListener,
    token: String,
    options: SecondaryDisplayOptions,
    frame_rx: watch::Receiver<Option<Arc<Vec<u8>>>>,
    viewer_count: Arc<AtomicUsize>,
    native_handle: usize,
    upload_dir: Option<PathBuf>,
    stop_rx: watch::Receiver<bool>,
) {
    loop {
        if *stop_rx.borrow() {
            break;
        }
        match tokio::time::timeout(std::time::Duration::from_millis(150), listener.accept()).await {
            Err(_) => continue,
            Ok(Ok((stream, _peer_addr))) => {
                let token = token.clone();
                let options = options.clone();
                let rx = frame_rx.clone();
                let count = Arc::clone(&viewer_count);
                let dir = upload_dir.clone();
                let client_stop = stop_rx.clone();
                tokio::spawn(async move {
                    let _ = handle_connection(stream, token, options, rx, count, native_handle, dir, client_stop).await;
                });
            }
            Ok(Err(_)) => break,
        }
    }
}

async fn handle_connection(
    stream: TcpStream,
    expected_token: String,
    options: SecondaryDisplayOptions,
    frame_rx: watch::Receiver<Option<Arc<Vec<u8>>>>,
    viewer_count: Arc<AtomicUsize>,
    native_handle: usize,
    upload_dir: Option<PathBuf>,
    stop_rx: watch::Receiver<bool>,
) -> std::io::Result<()> {
    let _ = stream.set_nodelay(true);
    let mut reader = BufReader::new(stream);
    let header_timeout = std::time::Duration::from_secs(10);
    let mut request_line = String::new();
    let read_req = tokio::time::timeout(header_timeout, reader.read_line(&mut request_line))
        .await
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::TimedOut, "http request timeout"))??;
    if read_req == 0 || request_line.len() > 8192 {
        return Ok(());
    }
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_target = parts.next().unwrap_or("/");

    let mut headers = HashMap::new();
    for _ in 0..64 {
        let mut line = String::new();
        let n = tokio::time::timeout(header_timeout, reader.read_line(&mut line))
            .await
            .map_err(|_| std::io::Error::new(std::io::ErrorKind::TimedOut, "http header timeout"))??;
        if n == 0 || line.len() > 8192 {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            break;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    let (path, query) = raw_target
        .split_once('?')
        .unwrap_or((raw_target, ""));
    let token_param = extract_query_param(query, "token").unwrap_or_default();

    if method == "POST" && path == "/api/upload" {
        if token_param != expected_token {
            let mut stream = reader.into_inner();
            stream
                .write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                .await?;
            return Ok(());
        }
        const MAX_UPLOAD_BYTES: usize = 100 * 1024 * 1024;
        let content_len = headers
            .get("content-length")
            .and_then(|v| v.parse::<usize>().ok())
            .unwrap_or(0);
        if content_len == 0 || content_len > MAX_UPLOAD_BYTES {
            let mut stream = reader.into_inner();
            stream
                .write_all(b"HTTP/1.1 413 Payload Too Large\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                .await?;
            return Ok(());
        }
        let mut body = vec![0_u8; content_len];
        tokio::time::timeout(
            std::time::Duration::from_secs(60),
            reader.read_exact(&mut body),
        )
        .await
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::TimedOut, "http upload timeout"))??;
        let raw_name = extract_query_param(query, "name").unwrap_or_default();
        let saved_name = save_mobile_upload(upload_dir.as_deref(), &raw_name, &body);
        let mut stream = reader.into_inner();
        match saved_name {
            Ok(name) => {
                let json = serde_json::json!({ "ok": true, "savedName": name }).to_string();
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    json.len(),
                    json
                );
                stream.write_all(resp.as_bytes()).await?;
            }
            Err(error) => {
                let json = serde_json::json!({ "ok": false, "error": error }).to_string();
                let resp = format!(
                    "HTTP/1.1 500 Internal Server Error\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    json.len(),
                    json
                );
                stream.write_all(resp.as_bytes()).await?;
            }
        }
        return Ok(());
    }

    if method != "GET" {
        let mut stream = reader.into_inner();
        stream
            .write_all(b"HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .await?;
        return Ok(());
    }

    if path == "/api/status" {
        let authorized = token_param == expected_token;
        let body = serde_json::json!({
            "running": true,
            "mirrorMain": options.mirror_main,
            "width": options.width,
            "height": options.height,
            "authorized": authorized,
        })
        .to_string();
        let mut stream = reader.into_inner();
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=utf-8\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        );
        stream.write_all(resp.as_bytes()).await?;
        return Ok(());
    }

    if token_param != expected_token {
        let html = unauthorized_html();
        let mut stream = reader.into_inner();
        let resp = format!(
            "HTTP/1.1 403 Forbidden\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            html.len(),
            html
        );
        stream.write_all(resp.as_bytes()).await?;
        return Ok(());
    }

    if path == "/ws" {
        let Some(ws_key) = headers.get("sec-websocket-key") else {
            let mut stream = reader.into_inner();
            stream
                .write_all(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                .await?;
            return Ok(());
        };
        let accept = compute_ws_accept(ws_key);
        let mut stream = reader.into_inner();
        let upgrade = format!(
            "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
        );
        stream.write_all(upgrade.as_bytes()).await?;
        serve_ws_client(stream, frame_rx, viewer_count, native_handle, stop_rx).await?;
        return Ok(());
    }

    let html = viewer_html(&expected_token, &options);
    let mut stream = reader.into_inner();
    let resp = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        html.len(),
        html
    );
    stream.write_all(resp.as_bytes()).await?;
    Ok(())
}

async fn serve_ws_client(
    stream: TcpStream,
    mut frame_rx: watch::Receiver<Option<Arc<Vec<u8>>>>,
    viewer_count: Arc<AtomicUsize>,
    native_handle: usize,
    stop_rx: watch::Receiver<bool>,
) -> std::io::Result<()> {
    struct ViewerGuard(Arc<AtomicUsize>);
    impl Drop for ViewerGuard {
        fn drop(&mut self) {
            self.0.fetch_sub(1, Ordering::Relaxed);
        }
    }
    viewer_count.fetch_add(1, Ordering::Relaxed);
    let _guard = ViewerGuard(viewer_count);

    let (mut read_half, mut write_half) = stream.into_split();

    let writer_task = tokio::spawn(async move {
        // Immediately push current cached frame if available
        let initial = frame_rx.borrow().clone();
        if let Some(frame) = initial {
            if write_ws_frame(&mut write_half, 0x2, &frame).await.is_err() {
                return;
            }
        }
        while frame_rx.changed().await.is_ok() {
            let next_frame = frame_rx.borrow().clone();
            if let Some(frame) = next_frame {
                if write_ws_frame(&mut write_half, 0x2, &frame).await.is_err() {
                    break;
                }
            }
        }
    });

    while !*stop_rx.borrow() {
        match tokio::time::timeout(
            std::time::Duration::from_millis(200),
            read_half.as_ref().readable(),
        )
        .await
        {
            Err(_) => continue,
            Ok(Err(_)) => break,
            Ok(Ok(())) => match read_ws_frame(&mut read_half).await {
                Ok(Some((opcode, payload))) => match opcode {
                    0x8 => break, // Close
                    0x9 => {
                        // Ping ignored on split; browser handles keepalive cleanly
                    }
                    0x1 => {
                        if let Ok(text) = std::str::from_utf8(&payload) {
                            if let Ok(msg) = serde_json::from_str::<ClientInputMessage>(text) {
                                handle_client_input(native_handle, msg);
                            }
                        }
                    }
                    _ => {}
                },
                _ => break,
            },
        }
    }

    writer_task.abort();
    Ok(())
}

fn handle_client_input(native_handle: usize, msg: ClientInputMessage) {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (native_handle, msg);
    }
    #[cfg(target_os = "macos")]
    {
        let handle = native_handle as *mut c_void;
        if handle.is_null() {
            return;
        }
        match msg {
            ClientInputMessage::Pointer {
                kind,
                x,
                y,
                button,
                dx,
                dy,
            } => unsafe {
                mac_ffi::kvmflow_vdisplay_inject_pointer(handle, kind, x, y, button, dx, dy);
            },
            ClientInputMessage::Text { value } => {
                if let Ok(cstr) = std::ffi::CString::new(value) {
                    unsafe {
                        mac_ffi::kvmflow_vdisplay_inject_text(handle, cstr.as_ptr());
                    }
                }
            }
            ClientInputMessage::Key { code } => {
                if let Some(mac_vk) = web_key_to_mac_keycode(&code) {
                    unsafe {
                        mac_ffi::kvmflow_vdisplay_inject_special_key(handle, mac_vk);
                    }
                }
            }
        }
    }
}

#[cfg(target_os = "macos")]
fn web_key_to_mac_keycode(code: &str) -> Option<u16> {
    Some(match code {
        "Backspace" => 51,
        "Tab" => 48,
        "Enter" => 36,
        "Escape" => 53,
        "Space" => 49,
        "ArrowLeft" => 123,
        "ArrowRight" => 124,
        "ArrowDown" => 125,
        "ArrowUp" => 126,
        "Delete" => 117,
        _ => return None,
    })
}

pub(crate) fn extract_query_param(query: &str, name: &str) -> Option<String> {
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == name {
                return Some(v.to_string());
            }
        }
    }
    None
}

pub(crate) fn compute_ws_accept(sec_key: &str) -> String {
    const GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    let mut input = Vec::with_capacity(sec_key.len() + GUID.len());
    input.extend_from_slice(sec_key.trim().as_bytes());
    input.extend_from_slice(GUID.as_bytes());
    let digest = ring::digest::digest(&ring::digest::SHA1_FOR_LEGACY_USE_ONLY, &input);
    base64::engine::general_purpose::STANDARD.encode(digest.as_ref())
}

pub(crate) async fn write_ws_frame<W: tokio::io::AsyncWrite + Unpin>(
    writer: &mut W,
    opcode: u8,
    payload: &[u8],
) -> std::io::Result<()> {
    let mut header = Vec::with_capacity(10);
    header.push(0x80 | (opcode & 0x0F));
    let len = payload.len();
    if len <= 125 {
        header.push(len as u8);
    } else if len <= u16::MAX as usize {
        header.push(126);
        header.extend_from_slice(&(len as u16).to_be_bytes());
    } else {
        header.push(127);
        header.extend_from_slice(&(len as u64).to_be_bytes());
    }
    writer.write_all(&header).await?;
    writer.write_all(payload).await?;
    writer.flush().await
}

pub(crate) async fn read_ws_frame<R: tokio::io::AsyncRead + Unpin>(
    reader: &mut R,
) -> std::io::Result<Option<(u8, Vec<u8>)>> {
    let mut head = [0_u8; 2];
    if reader.read_exact(&mut head).await.is_err() {
        return Ok(None);
    }
    let opcode = head[0] & 0x0F;
    let masked = (head[1] & 0x80) != 0;
    let len_byte = head[1] & 0x7F;
    let len: usize = if len_byte <= 125 {
        len_byte as usize
    } else if len_byte == 126 {
        let mut ext = [0_u8; 2];
        reader.read_exact(&mut ext).await?;
        u16::from_be_bytes(ext) as usize
    } else {
        let mut ext = [0_u8; 8];
        reader.read_exact(&mut ext).await?;
        let full = u64::from_be_bytes(ext);
        if full > 1_048_576 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "ws frame too large",
            ));
        }
        full as usize
    };
    if len > 1_048_576 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "ws payload exceeds limit",
        ));
    }
    let mut mask = [0_u8; 4];
    if masked {
        reader.read_exact(&mut mask).await?;
    }
    let mut payload = vec![0_u8; len];
    reader.read_exact(&mut payload).await?;
    if masked {
        for (i, byte) in payload.iter_mut().enumerate() {
            *byte ^= mask[i % 4];
        }
    }
    Ok(Some((opcode, payload)))
}

fn percent_decode_lossy(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn save_mobile_upload(upload_dir: Option<&Path>, raw_name: &str, data: &[u8]) -> Result<String, String> {
    let dir = upload_dir.ok_or_else(|| "接收目录未配置。".to_string())?;
    std::fs::create_dir_all(dir).map_err(|e| format!("创建目录失败: {e}"))?;
    let decoded = percent_decode_lossy(raw_name);
    let clean_name = Path::new(&decoded)
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| s.replace(['/', '\\', '\0'], "_"))
        .filter(|s| !s.is_empty() && !s.starts_with('.'))
        .unwrap_or_else(|| "mobile-upload.bin".to_string());

    let mut target = dir.join(&clean_name);
    if target.exists() {
        let stem = Path::new(&clean_name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("file");
        let ext = Path::new(&clean_name)
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("");
        for idx in 1..=999 {
            let candidate = if ext.is_empty() {
                format!("{stem} ({idx})")
            } else {
                format!("{stem} ({idx}).{ext}")
            };
            let path = dir.join(&candidate);
            if !path.exists() {
                target = path;
                break;
            }
        }
    }
    std::fs::write(&target, data).map_err(|e| format!("写入文件失败: {e}"))?;
    Ok(target
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(&clean_name)
        .to_string())
}

fn unauthorized_html() -> String {
    r#"<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>KVMFlow 无线副屏</title>
<style>body{margin:0;height:100vh;display:grid;place-items:center;background:#11141c;color:#f3f4f6;font-family:-apple-system,sans-serif}form{display:grid;gap:12px;width:280px;padding:20px;border-radius:14px;background:#1a1f2c;border:1px solid #ffffff1a}input,button{height:38px;border-radius:9px;border:1px solid #ffffff22;background:#0e1118;color:#fff;padding:0 12px;font-size:14px}button{background:#0a84ff;border:none;font-weight:600;cursor:pointer}</style>
<form method="GET" action="/"><strong style="font-size:16px">KVMFlow 无线副屏</strong><span style="font-size:12px;color:#9ca3af">请输入或重新扫描桌面端生成的访问令牌</span><input name="token" placeholder="访问令牌" required><button type="submit">连接副屏</button></form></html>"#.into()
}

fn viewer_html(token: &str, options: &SecondaryDisplayOptions) -> String {
    let mode_label = if options.mirror_main { "镜像屏幕" } else { "无线扩展屏" };
    format!(
        r#"<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<title>KVMFlow {mode_label}</title>
<style>
  html,body{{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#000;touch-action:none;overscroll-behavior:none;user-select:none;-webkit-user-select:none;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}}
  #stage{{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:#000}}
  canvas{{width:100%;height:100%;object-fit:contain;display:block;touch-action:none}}
  #hud{{position:fixed;top:max(10px,env(safe-area-inset-top));left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:8px;padding:6px 10px;border-radius:999px;background:rgba(18,22,31,0.78);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);border:1px solid rgba(255,255,255,0.14);color:#f3f4f6;font-size:12px;z-index:20;transition:opacity 200ms ease}}
  #hud.hidden{{opacity:0.18}}
  #hud button{{height:26px;padding:0 10px;border-radius:999px;border:1px solid rgba(255,255,255,0.14);background:rgba(255,255,255,0.08);color:#fff;font-size:11.5px;cursor:pointer;white-space:nowrap}}
  #hud button.active{{background:#0a84ff;border-color:#0a84ff}}
  #dot{{width:8px;height:8px;border-radius:99px;background:#ef4444}}
  #dot.live{{background:#10b981;box-shadow:0 0 8px #10b981}}
  #kbd-input{{position:fixed;left:-9999px;top:0;opacity:0}}
  #kbd-bar{{position:fixed;bottom:max(14px,env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);display:none;align-items:center;gap:6px;padding:6px 10px;border-radius:14px;background:rgba(18,22,31,0.84);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);border:1px solid rgba(255,255,255,0.14);z-index:25;max-width:95vw;overflow-x:auto}}
  #kbd-bar.open{{display:flex}}
  #kbd-bar button{{height:30px;padding:0 10px;border-radius:8px;border:1px solid rgba(255,255,255,0.14);background:rgba(255,255,255,0.08);color:#fff;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap}}
</style>
</head>
<body>
<div id="stage"><canvas id="cv"></canvas></div>
<div id="hud">
  <span id="dot"></span>
  <span id="stat">连接中…</span>
  <button id="mode-btn" type="button">触控直点</button>
  <button id="rclick-btn" type="button">右键</button>
  <button id="upload-btn" type="button">传文件</button>
  <button id="kbd-btn" type="button">键盘</button>
  <button id="zoom-btn" type="button" style="display:none">1.0×</button>
  <button id="fs-btn" type="button">全屏</button>
</div>
<div id="kbd-bar">
  <button type="button" data-k="Escape">Esc</button>
  <button type="button" data-k="Tab">Tab</button>
  <button type="button" data-k="Backspace">⌫</button>
  <button type="button" data-k="Enter">⏎</button>
  <button type="button" data-k="ArrowLeft">←</button>
  <button type="button" data-k="ArrowUp">↑</button>
  <button type="button" data-k="ArrowDown">↓</button>
  <button type="button" data-k="ArrowRight">→</button>
</div>
<input id="file-up" type="file" multiple style="display:none" />
<input id="kbd-input" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" />
<script>
(function(){{
  const TOKEN = {token_json};
  const cv = document.getElementById('cv');
  const ctx = cv.getContext('2d', {{ alpha: false }});
  const hud = document.getElementById('hud');
  const dot = document.getElementById('dot');
  const stat = document.getElementById('stat');
  const modeBtn = document.getElementById('mode-btn');
  const rclickBtn = document.getElementById('rclick-btn');
  const uploadBtn = document.getElementById('upload-btn');
  const fileUp = document.getElementById('file-up');
  const zoomBtn = document.getElementById('zoom-btn');
  const kbdBtn = document.getElementById('kbd-btn');
  const kbdBar = document.getElementById('kbd-bar');
  const fsBtn = document.getElementById('fs-btn');
  const kbdInput = document.getElementById('kbd-input');

  let ws = null;
  let trackpadMode = false;
  let padNorm = {{ x: 0.5, y: 0.5 }};
  let lastTouch = null;
  let twoFingerLastY = null;
  let pinchStartDist = null;
  let pinchBaseScale = 1.0;
  let zoomScale = 1.0;
  let longPressTimer = null;
  let longPressFired = false;
  let pointerStart = null;
  let downMoved = false;
  let frames = 0;
  let rxBytes = 0;
  let fpsTimer = Date.now();
  let hudTimer = null;
  let busyDecode = false;
  let pendingBlob = null;

  function applyZoom(next) {{
    zoomScale = Math.max(1.0, Math.min(2.6, next));
    cv.style.transform = zoomScale > 1.02 ? `scale(${{zoomScale.toFixed(2)}})` : '';
    zoomBtn.style.display = zoomScale > 1.02 ? '' : 'none';
    zoomBtn.textContent = `${{zoomScale.toFixed(1)}}×`;
  }}

  function bumpHud() {{
    hud.classList.remove('hidden');
    clearTimeout(hudTimer);
    hudTimer = setTimeout(() => hud.classList.add('hidden'), 3400);
  }}
  bumpHud();

  modeBtn.onclick = () => {{
    trackpadMode = !trackpadMode;
    modeBtn.textContent = trackpadMode ? '触控板模式' : '触控直点';
    modeBtn.classList.toggle('active', trackpadMode);
    bumpHud();
  }};

  rclickBtn.onclick = () => {{
    sendJson({{ type: 'pointer', kind: 1, x: padNorm.x, y: padNorm.y, button: 2 }});
    setTimeout(() => sendJson({{ type: 'pointer', kind: 2, x: padNorm.x, y: padNorm.y, button: 2 }}), 35);
    bumpHud();
  }};

  uploadBtn.onclick = () => {{
    fileUp.click();
    bumpHud();
  }};

  fileUp.addEventListener('change', async () => {{
    const files = Array.from(fileUp.files || []);
    if (!files.length) return;
    uploadBtn.disabled = true;
    for (let i = 0; i < files.length; i++) {{
      const f = files[i];
      stat.textContent = `发送中 ${{i + 1}}/${{files.length}}: ${{f.name}}`;
      try {{
        await fetch(`/api/upload?token=${{encodeURIComponent(TOKEN)}}&name=${{encodeURIComponent(f.name)}}`, {{
          method: 'POST',
          body: f,
        }});
      }} catch (_e) {{}}
    }}
    fileUp.value = '';
    uploadBtn.disabled = false;
    stat.textContent = `已传输 ${{files.length}} 个文件到电脑`;
    bumpHud();
  }});

  zoomBtn.onclick = () => {{ applyZoom(1.0); bumpHud(); }};

  kbdBtn.onclick = () => {{
    const nextOpen = !kbdBar.classList.contains('open');
    kbdBar.classList.toggle('open', nextOpen);
    kbdBtn.classList.toggle('active', nextOpen);
    if (nextOpen) kbdInput.focus();
    bumpHud();
  }};

  kbdBar.querySelectorAll('button[data-k]').forEach((btn) => {{
    btn.addEventListener('click', () => {{
      const code = btn.getAttribute('data-k');
      if (code) sendJson({{ type: 'key', code }});
      bumpHud();
    }});
  }});

  fsBtn.onclick = () => {{
    if (!document.fullscreenElement) {{
      document.documentElement.requestFullscreen?.().catch(() => {{}});
    }} else {{
      document.exitFullscreen?.().catch(() => {{}});
    }}
    bumpHud();
  }};

  function sendJson(obj) {{
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
  }}

  kbdInput.addEventListener('input', () => {{
    const val = kbdInput.value;
    if (val) {{
      sendJson({{ type: 'text', value: val }});
      kbdInput.value = '';
    }}
  }});

  window.addEventListener('keydown', (e) => {{
    if (['Backspace','Tab','Enter','Escape','ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Delete'].includes(e.key)) {{
      e.preventDefault();
      sendJson({{ type: 'key', code: e.key }});
    }}
  }});

  function videoRect() {{
    const rect = cv.getBoundingClientRect();
    const cw = rect.width || window.innerWidth;
    const ch = rect.height || window.innerHeight;
    const vw = cv.width || 1920;
    const vh = cv.height || 1200;
    const scale = Math.min(cw / vw, ch / vh);
    const rw = vw * scale, rh = vh * scale;
    return {{ left: rect.left + (cw - rw) / 2, top: rect.top + (ch - rh) / 2, width: rw, height: rh }};
  }}

  function clientToNorm(cx, cy) {{
    const r = videoRect();
    const x = Math.max(0, Math.min(1, (cx - r.left) / Math.max(1, r.width)));
    const y = Math.max(0, Math.min(1, (cy - r.top) / Math.max(1, r.height)));
    return {{ x, y }};
  }}

  let dragging = false;
  cv.addEventListener('pointerdown', (e) => {{
    bumpHud();
    clearTimeout(longPressTimer);
    longPressFired = false;
    pointerStart = {{ x: e.clientX, y: e.clientY }};
    if (e.pointerType !== 'mouse') {{
      longPressTimer = setTimeout(() => {{
        longPressFired = true;
        dragging = false;
        sendJson({{ type: 'pointer', kind: 1, x: padNorm.x, y: padNorm.y, button: 2 }});
        sendJson({{ type: 'pointer', kind: 2, x: padNorm.x, y: padNorm.y, button: 2 }});
      }}, 540);
    }}
    if (e.pointerType === 'mouse' || !trackpadMode) {{
      const p = clientToNorm(e.clientX, e.clientY);
      padNorm = p;
      dragging = true;
      sendJson({{ type: 'pointer', kind: 1, x: p.x, y: p.y, button: e.button || 0 }});
    }} else {{
      lastTouch = {{ x: e.clientX, y: e.clientY }};
      downMoved = false;
    }}
  }});

  cv.addEventListener('pointermove', (e) => {{
    if (pointerStart && Math.hypot(e.clientX - pointerStart.x, e.clientY - pointerStart.y) > 10) {{
      clearTimeout(longPressTimer);
    }}
    if (longPressFired) return;
    if (e.pointerType === 'mouse' || !trackpadMode) {{
      const p = clientToNorm(e.clientX, e.clientY);
      padNorm = p;
      sendJson({{ type: 'pointer', kind: dragging ? 3 : 0, x: p.x, y: p.y, button: e.button || 0 }});
    }} else if (lastTouch) {{
      const dx = e.clientX - lastTouch.x;
      const dy = e.clientY - lastTouch.y;
      if (Math.hypot(dx, dy) > 2) downMoved = true;
      lastTouch = {{ x: e.clientX, y: e.clientY }};
      const r = videoRect();
      padNorm.x = Math.max(0, Math.min(1, padNorm.x + dx / Math.max(200, r.width)));
      padNorm.y = Math.max(0, Math.min(1, padNorm.y + dy / Math.max(200, r.height)));
      sendJson({{ type: 'pointer', kind: 0, x: padNorm.x, y: padNorm.y, button: 0 }});
    }}
  }});

  cv.addEventListener('pointerup', (e) => {{
    clearTimeout(longPressTimer);
    pointerStart = null;
    if (longPressFired) {{
      dragging = false;
      lastTouch = null;
      return;
    }}
    if (e.pointerType === 'mouse' || !trackpadMode) {{
      const p = clientToNorm(e.clientX, e.clientY);
      dragging = false;
      sendJson({{ type: 'pointer', kind: 2, x: p.x, y: p.y, button: e.button || 0 }});
    }} else {{
      if (!downMoved) {{
        sendJson({{ type: 'pointer', kind: 1, x: padNorm.x, y: padNorm.y, button: 0 }});
        sendJson({{ type: 'pointer', kind: 2, x: padNorm.x, y: padNorm.y, button: 0 }});
      }}
      lastTouch = null;
    }}
  }});

  cv.addEventListener('touchstart', (e) => {{
    if (e.touches.length === 2) {{
      clearTimeout(longPressTimer);
      pinchStartDist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      pinchBaseScale = zoomScale;
      twoFingerLastY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
    }}
  }}, {{ passive: true }});

  cv.addEventListener('touchmove', (e) => {{
    if (e.touches.length === 2) {{
      e.preventDefault();
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      if (pinchStartDist && Math.abs(dist - pinchStartDist) > 18) {{
        applyZoom(pinchBaseScale * (dist / pinchStartDist));
      }} else {{
        const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        if (twoFingerLastY !== null) {{
          const dy = Math.round((midY - twoFingerLastY) * 1.4);
          if (dy !== 0) sendJson({{ type: 'pointer', kind: 4, x: padNorm.x, y: padNorm.y, dx: 0, dy }});
        }}
        twoFingerLastY = midY;
      }}
    }} else {{
      twoFingerLastY = null;
      pinchStartDist = null;
    }}
  }}, {{ passive: false }});

  cv.addEventListener('touchend', () => {{
    twoFingerLastY = null;
    pinchStartDist = null;
  }});

  cv.addEventListener('wheel', (e) => {{
    e.preventDefault();
    const p = clientToNorm(e.clientX, e.clientY);
    sendJson({{ type: 'pointer', kind: 4, x: p.x, y: p.y, dx: Math.round(-e.deltaX), dy: Math.round(-e.deltaY) }});
  }}, {{ passive: false }});

  async function renderLoop(blob) {{
    if (busyDecode) {{ pendingBlob = blob; return; }}
    busyDecode = true;
    try {{
      rxBytes += blob.size || 0;
      if (window.createImageBitmap) {{
        const bmp = await createImageBitmap(blob);
        if (cv.width !== bmp.width || cv.height !== bmp.height) {{
          cv.width = bmp.width;
          cv.height = bmp.height;
        }}
        ctx.drawImage(bmp, 0, 0);
        bmp.close();
      }} else {{
        const url = URL.createObjectURL(blob);
        try {{
          const img = new Image();
          img.src = url;
          await img.decode();
          if (cv.width !== img.naturalWidth || cv.height !== img.naturalHeight) {{
            cv.width = img.naturalWidth;
            cv.height = img.naturalHeight;
          }}
          ctx.drawImage(img, 0, 0);
        }} finally {{
          URL.revokeObjectURL(url);
        }}
      }}
      frames++;
      const now = Date.now();
      if (now - fpsTimer >= 1000) {{
        const mbps = ((rxBytes * 8) / 1000000).toFixed(1);
        stat.textContent = `${{cv.width}}×${{cv.height}} · ${{frames}} fps · ${{mbps}} Mbps`;
        frames = 0;
        rxBytes = 0;
        fpsTimer = now;
      }}
    }} finally {{
      busyDecode = false;
      if (pendingBlob) {{
        const next = pendingBlob;
        pendingBlob = null;
        void renderLoop(next);
      }}
    }}
  }}

  function connect() {{
    const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    ws = new WebSocket(`${{proto}}${{location.host}}/ws?token=${{encodeURIComponent(TOKEN)}}`);
    ws.binaryType = 'blob';
    ws.onopen = () => {{ dot.classList.add('live'); stat.textContent = '已连接 · 等待画面…'; }};
    ws.onmessage = (e) => {{ if (e.data instanceof Blob) void renderLoop(e.data); }};
    ws.onclose = () => {{
      dot.classList.remove('live');
      stat.textContent = '连接断开，重连中…';
      setTimeout(connect, 1200);
    }};
  }}
  connect();
}})();
</script>
</body>
</html>"#,
        token_json = serde_json::to_string(token).unwrap_or_else(|_| "\"\"".into())
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ws_accept_key_matches_rfc6455_vector() {
        assert_eq!(
            compute_ws_accept("dGhlIHNhbXBsZSBub25jZQ=="),
            "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
        );
    }

    #[test]
    fn ws_frame_round_trip_decodes_masked_client_payload() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let payload = br#"{"type":"key","code":"Enter"}"#;
            let mask = [0x12_u8, 0x34, 0x56, 0x78];
            let mut raw = vec![0x81_u8, 0x80 | (payload.len() as u8)];
            raw.extend_from_slice(&mask);
            for (i, b) in payload.iter().enumerate() {
                raw.push(b ^ mask[i % 4]);
            }
            let mut cursor = std::io::Cursor::new(raw);
            let decoded = read_ws_frame(&mut cursor).await.unwrap().unwrap();
            assert_eq!(decoded.0, 0x1);
            assert_eq!(decoded.1, payload);
        });
    }

    #[test]
    fn query_token_and_option_normalization_work() {
        assert_eq!(
            extract_query_param("foo=1&token=ab12cd&bar=2", "token").as_deref(),
            Some("ab12cd")
        );
        let opts = SecondaryDisplayOptions {
            width: 100,
            height: 9999,
            hi_dpi: true,
            target_fps: 120,
            quality: 0.1,
            mirror_main: false,
            preferred_port: 0,
        }
        .normalized();
        assert_eq!(opts.width, 640);
        assert_eq!(opts.height, 2400);
        assert_eq!(opts.target_fps, 60);
        assert!((opts.quality - 0.3).abs() < 1e-9);
    }
}
