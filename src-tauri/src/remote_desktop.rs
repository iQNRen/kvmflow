use crate::{
    quic_transport,
    remote_capture::{
        list_capturable_displays, CapturableDisplay, EncodedCodec,
        RemoteCaptureOptions, RemoteInputMessage, ScreenCaptureSession,
    },
    secondary_display::{
        compute_ws_accept, extract_query_param, generate_session_token, read_ws_frame,
        write_ws_frame,
    },
};
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
    sync::{broadcast, mpsc},
};
use futures::{select, FutureExt};

const FRAME_TAG_JPEG: u8 = 0x01;
const FRAME_TAG_H264_KEY: u8 = 0x02;
const FRAME_TAG_H264_DELTA: u8 = 0x03;

const QUIC_MSG_FRAME: u8 = 0x01;
const QUIC_MSG_CONTROL: u8 = 0x02;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteViewerSessionInfo {
    pub session_id: String,
    pub engine: String,
    pub peer_name: String,
    pub ws_url: String,
    pub state: String,
    pub detail: String,
    pub codec: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteOpenRequest {
    pub cluster_id: String,
    pub pair_secret: String,
    pub access_password: String,
    pub requester_name: String,
    pub display_id: u32,
    pub max_width: u32,
    pub fps: u32,
    pub jpeg_quality: f64,
    pub prefer_h264: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteOpenResponse {
    pub ok: bool,
    pub error: Option<String>,
    pub host_name: String,
    pub platform: String,
    pub codec: String,
    pub displays: Vec<CapturableDisplay>,
}

#[derive(Debug, Clone)]
pub enum ViewerBridgeMessage {
    BinaryFrame(Vec<u8>),
    ControlJson(String),
}

pub type InputForwarder = Arc<dyn Fn(RemoteInputMessage) + Send + Sync + 'static>;
pub type CloseNotifier = Arc<dyn Fn() + Send + Sync + 'static>;

/// Encodes a video frame into the compact loopback WebSocket binary packet consumed by
/// `RemoteDesktopViewer.tsx`.
pub fn encode_viewer_binary_frame(
    codec: EncodedCodec,
    width: u32,
    height: u32,
    timestamp_ms: u64,
    keyframe: bool,
    data: &[u8],
) -> Vec<u8> {
    let tag = match (codec, keyframe) {
        (EncodedCodec::Jpeg, _) => FRAME_TAG_JPEG,
        (EncodedCodec::H264, true) => FRAME_TAG_H264_KEY,
        (EncodedCodec::H264, false) => FRAME_TAG_H264_DELTA,
    };
    let mut packet = Vec::with_capacity(17 + data.len());
    packet.push(tag);
    packet.extend_from_slice(&width.to_be_bytes());
    packet.extend_from_slice(&height.to_be_bytes());
    packet.extend_from_slice(&timestamp_ms.to_be_bytes());
    packet.extend_from_slice(data);
    packet
}

/// Localhost WebSocket bridge shared by both QUIC and WebRTC remote viewer sessions so the UI
/// renders binary video frames at full speed and dispatches input without base64/IPC bloat.
pub struct ViewerFeedHandle {
    pub session_id: String,
    pub ws_url: String,
    tx: broadcast::Sender<ViewerBridgeMessage>,
    latest_hello: Arc<Mutex<Option<String>>>,
    stop: Arc<AtomicBool>,
}

impl ViewerFeedHandle {
    pub fn start(
        on_input: InputForwarder,
        on_close: CloseNotifier,
    ) -> Result<Self, String> {
        let std_listener = std::net::TcpListener::bind("127.0.0.1:0")
            .map_err(|error| format!("启动本地远程画面桥接端口失败: {error}"))?;
        std_listener
            .set_nonblocking(true)
            .map_err(|error| format!("配置本地远程画面端口失败: {error}"))?;
        let port = std_listener
            .local_addr()
            .map_err(|error| format!("读取本地远程画面端口失败: {error}"))?
            .port();
        let token = generate_session_token();
        let session_id = format!("rd-{}", &token[..10.min(token.len())]);
        let ws_url = format!("ws://127.0.0.1:{port}/?token={token}");

        let (tx, _) = broadcast::channel::<ViewerBridgeMessage>(8);
        let latest_hello = Arc::new(Mutex::new(None));
        let stop = Arc::new(AtomicBool::new(false));

        let tx_bg = tx.clone();
        let hello_bg = Arc::clone(&latest_hello);
        let stop_bg = Arc::clone(&stop);

        std::thread::Builder::new()
            .name("kvmflow-rd-viewer-ws".into())
            .spawn(move || {
                let Ok(rt) = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                else {
                    return;
                };
                rt.block_on(async move {
                    let Ok(listener) = TcpListener::from_std(std_listener) else {
                        return;
                    };
                    loop {
                        if stop_bg.load(Ordering::Relaxed) {
                            break;
                        }
                        match tokio::time::timeout(Duration::from_millis(300), listener.accept())
                            .await
                        {
                            Ok(Ok((stream, _))) => {
                                let token = token.clone();
                                let tx = tx_bg.clone();
                                let hello = Arc::clone(&hello_bg);
                                let stop = Arc::clone(&stop_bg);
                                let on_input = Arc::clone(&on_input);
                                tokio::spawn(async move {
                                    let _ = serve_viewer_ws(
                                        stream, token, tx, hello, stop, on_input,
                                    )
                                    .await;
                                });
                            }
                            Ok(Err(_)) => break,
                            Err(_) => continue,
                        }
                    }
                    on_close();
                });
            })
            .map_err(|error| format!("启动本地远程画面线程失败: {error}"))?;

        Ok(Self {
            session_id,
            ws_url,
            tx,
            latest_hello,
            stop,
        })
    }

    pub fn push_control_json(&self, json: String, remember_hello: bool) {
        if remember_hello {
            if let Ok(mut guard) = self.latest_hello.lock() {
                *guard = Some(json.clone());
            }
        }
        let _ = self.tx.send(ViewerBridgeMessage::ControlJson(json));
    }

    #[allow(dead_code)]
    pub fn push_encoded_packet(&self, packet: Vec<u8>) {
        let _ = self.tx.send(ViewerBridgeMessage::BinaryFrame(packet));
    }

    pub fn stop(&self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

async fn serve_viewer_ws(
    stream: TcpStream,
    expected_token: String,
    tx: broadcast::Sender<ViewerBridgeMessage>,
    latest_hello: Arc<Mutex<Option<String>>>,
    stop: Arc<AtomicBool>,
    on_input: InputForwarder,
) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream);
    let mut request_line = String::new();
    if reader.read_line(&mut request_line).await? == 0 {
        return Ok(());
    }
    let path = request_line
        .split_whitespace()
        .nth(1)
        .unwrap_or("/")
        .to_string();
    let query = path.split_once('?').map(|(_, q)| q).unwrap_or("");
    let token_ok = extract_query_param(query, "token").as_deref() == Some(expected_token.as_str());

    let mut ws_key = None;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).await? == 0 {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            break;
        }
        if let Some((name, val)) = trimmed.split_once(':') {
            if name.eq_ignore_ascii_case("sec-websocket-key") {
                ws_key = Some(val.trim().to_string());
            }
        }
    }

    let mut stream = reader.into_inner();
    if !token_ok {
        let _ = stream
            .write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n")
            .await;
        return Ok(());
    }
    let Some(ws_key) = ws_key else {
        let _ = stream
            .write_all(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n")
            .await;
        return Ok(());
    };

    let accept = compute_ws_accept(&ws_key);
    let handshake = format!(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
    );
    stream.write_all(handshake.as_bytes()).await?;

    if let Some(hello) = latest_hello.lock().ok().and_then(|g| g.clone()) {
        write_ws_frame(&mut stream, 1, hello.as_bytes()).await?;
    }

    let (mut read_half, mut write_half) = stream.into_split();
    let mut rx = tx.subscribe();
    let stop_reader = Arc::clone(&stop);

    let reader_task = tokio::spawn(async move {
        loop {
            if stop_reader.load(Ordering::Relaxed) {
                break;
            }
            match read_ws_frame(&mut read_half).await {
                Ok(Some((1, payload))) => {
                    if let Ok(msg) = serde_json::from_slice::<RemoteInputMessage>(&payload) {
                        on_input(msg);
                    }
                }
                Ok(Some((8, _))) | Ok(None) | Err(_) => break,
                _ => {}
            }
        }
    });

    loop {
        if stop.load(Ordering::Relaxed) {
            break;
        }
        match tokio::time::timeout(Duration::from_millis(250), rx.recv()).await {
            Ok(Ok(ViewerBridgeMessage::BinaryFrame(bytes))) => {
                if write_ws_frame(&mut write_half, 2, &bytes).await.is_err() {
                    break;
                }
            }
            Ok(Ok(ViewerBridgeMessage::ControlJson(json))) => {
                if write_ws_frame(&mut write_half, 1, json.as_bytes())
                    .await
                    .is_err()
                {
                    break;
                }
            }
            Ok(Err(broadcast::error::RecvError::Lagged(_))) => continue,
            Ok(Err(broadcast::error::RecvError::Closed)) => break,
            Err(_) => continue,
        }
    }

    reader_task.abort();
    Ok(())
}

struct ActiveController {
    session_id: String,
    feed: Arc<ViewerFeedHandle>,
    stop: Arc<AtomicBool>,
    peer_name: String,
    engine: String,
    codec: String,
}

struct ManagerState {
    active_viewer: Option<ActiveController>,
}

static MANAGER: std::sync::OnceLock<Mutex<ManagerState>> = std::sync::OnceLock::new();

fn manager() -> &'static Mutex<ManagerState> {
    MANAGER.get_or_init(|| {
        Mutex::new(ManagerState {
            active_viewer: None,
        })
    })
}

pub fn active_viewer_status() -> Option<RemoteViewerSessionInfo> {
    let guard = manager().lock().ok()?;
    guard.active_viewer.as_ref().map(|v| RemoteViewerSessionInfo {
        session_id: v.session_id.clone(),
        engine: v.engine.clone(),
        peer_name: v.peer_name.clone(),
        ws_url: v.feed.ws_url.clone(),
        state: "connected".into(),
        detail: String::new(),
        codec: v.codec.clone(),
    })
}

pub fn stop_active_viewer() {
    if let Ok(mut guard) = manager().lock() {
        if let Some(prev) = guard.active_viewer.take() {
            prev.stop.store(true, Ordering::Relaxed);
            prev.feed.stop();
        }
    }
}

pub fn register_viewer_session(
    feed: Arc<ViewerFeedHandle>,
    stop: Arc<AtomicBool>,
    peer_name: String,
    engine: String,
    codec: String,
) -> RemoteViewerSessionInfo {
    stop_active_viewer();
    let info = RemoteViewerSessionInfo {
        session_id: feed.session_id.clone(),
        engine: engine.clone(),
        peer_name: peer_name.clone(),
        ws_url: feed.ws_url.clone(),
        state: "connected".into(),
        detail: String::new(),
        codec: codec.clone(),
    };
    if let Ok(mut guard) = manager().lock() {
        guard.active_viewer = Some(ActiveController {
            session_id: feed.session_id.clone(),
            feed,
            stop,
            peer_name,
            engine,
            codec,
        });
    }
    info
}

async fn write_quic_packet(
    send: &mut quinn::SendStream,
    msg_type: u8,
    payload: &[u8],
) -> Result<(), String> {
    let total_len = 1_usize.saturating_add(payload.len());
    let len_u32 = u32::try_from(total_len).map_err(|_| "packet too large".to_string())?;
    send.write_all(&len_u32.to_be_bytes())
        .await
        .map_err(|error| error.to_string())?;
    send.write_all(&[msg_type])
        .await
        .map_err(|error| error.to_string())?;
    send.write_all(payload)
        .await
        .map_err(|error| error.to_string())
}

async fn read_quic_packet(
    recv: &mut quinn::RecvStream,
    max_len: usize,
) -> Result<Option<(u8, Vec<u8>)>, String> {
    let mut len_buf = [0_u8; 4];
    match recv.read_exact(&mut len_buf).await {
        Ok(()) => {}
        Err(quinn::ReadExactError::FinishedEarly(_)) => return Ok(None),
        Err(error) => return Err(error.to_string()),
    }
    let len = u32::from_be_bytes(len_buf) as usize;
    if len == 0 || len > max_len {
        return Err(format!("invalid remote desktop packet length {len}"));
    }
    let mut buf = vec![0_u8; len];
    recv.read_exact(&mut buf)
        .await
        .map_err(|error| error.to_string())?;
    let msg_type = buf[0];
    let body = buf[1..].to_vec();
    Ok(Some((msg_type, body)))
}

fn push_latest_bounded(queue: &Arc<Mutex<VecDeque<Vec<u8>>>>, packet: Vec<u8>) {
    if let Ok(mut q) = queue.lock() {
        while q.len() >= 2 {
            q.pop_front();
        }
        q.push_back(packet);
    }
}

/// Host handler for an incoming `REMOTE_STREAM_MAGIC` (`KVMFRDESK01`) QUIC bidirectional stream.
pub async fn handle_incoming_quic_remote_stream(
    mut send: quinn::SendStream,
    mut recv: quinn::RecvStream,
    expected_cluster_id: String,
    expected_pair_secret: String,
    expected_password: String,
    remote_control_enabled: bool,
    local_host_name: String,
    local_platform: String,
) {
    let Ok(Some((QUIC_MSG_CONTROL, req_bytes))) = read_quic_packet(&mut recv, 64 * 1024).await else {
        return;
    };
    let Ok(req) = serde_json::from_slice::<RemoteOpenRequest>(&req_bytes) else {
        return;
    };

    let cluster_ok = !expected_cluster_id.trim().is_empty()
        && req.cluster_id == expected_cluster_id
        && !expected_pair_secret.trim().is_empty()
        && req.pair_secret == expected_pair_secret;
    let password_ok = !expected_password.trim().is_empty()
        && req.access_password.trim() == expected_password.trim();

    if !remote_control_enabled {
        let resp = RemoteOpenResponse {
            ok: false,
            error: Some("对方已在「远程桌面」关闭了被控端接收开关。".into()),
            host_name: local_host_name,
            platform: local_platform,
            codec: "jpeg".into(),
            displays: Vec::new(),
        };
        if let Ok(bytes) = serde_json::to_vec(&resp) {
            let _ = write_quic_packet(&mut send, QUIC_MSG_CONTROL, &bytes).await;
        }
        return;
    }

    if !cluster_ok && !password_ok {
        let resp = RemoteOpenResponse {
            ok: false,
            error: Some("远程访问校验失败：设备未配对或访问密码不正确。".into()),
            host_name: local_host_name,
            platform: local_platform,
            codec: "jpeg".into(),
            displays: Vec::new(),
        };
        if let Ok(bytes) = serde_json::to_vec(&resp) {
            let _ = write_quic_packet(&mut send, QUIC_MSG_CONTROL, &bytes).await;
        }
        return;
    }

    let displays = list_capturable_displays();
    let frame_queue = Arc::new(Mutex::new(VecDeque::<Vec<u8>>::new()));
    let notify = Arc::new(tokio::sync::Notify::new());

    let use_h264 = cfg!(target_os = "macos") && req.prefer_h264;
    let codec_name = if use_h264 { "h264" } else { "jpeg" };

    let queue_cb = Arc::clone(&frame_queue);
    let notify_cb = Arc::clone(&notify);
    let start_options = RemoteCaptureOptions {
        display_id: req.display_id,
        max_width: req.max_width,
        fps: req.fps,
        jpeg_quality: req.jpeg_quality,
        h264_bitrate_kbps: 5000,
        emit_jpeg: !use_h264,
        emit_h264: use_h264,
    };

    let capture = match ScreenCaptureSession::start(
        start_options.clone(),
        Arc::new(move |frame| {
            let encoded = encode_viewer_binary_frame(
                frame.codec,
                frame.width,
                frame.height,
                frame.timestamp_ms,
                frame.keyframe,
                &frame.data,
            );
            push_latest_bounded(&queue_cb, encoded);
            notify_cb.notify_one();
        }),
    ) {
        Ok(session) => session,
        Err(error) => {
            let resp = RemoteOpenResponse {
                ok: false,
                error: Some(error),
                host_name: local_host_name,
                platform: local_platform,
                codec: codec_name.into(),
                displays,
            };
            if let Ok(bytes) = serde_json::to_vec(&resp) {
                let _ = write_quic_packet(&mut send, QUIC_MSG_CONTROL, &bytes).await;
            }
            return;
        }
    };

    let resp = RemoteOpenResponse {
        ok: true,
        error: None,
        host_name: local_host_name,
        platform: local_platform,
        codec: codec_name.into(),
        displays: displays.clone(),
    };
    let Ok(resp_bytes) = serde_json::to_vec(&resp) else {
        return;
    };
    if write_quic_packet(&mut send, QUIC_MSG_CONTROL, &resp_bytes)
        .await
        .is_err()
    {
        return;
    }

    let mut active_capture = Some(capture);
    let stop = Arc::new(AtomicBool::new(false));
    let (ctrl_tx, mut ctrl_rx) = mpsc::channel::<Vec<u8>>(16);

    loop {
        if stop.load(Ordering::Relaxed) {
            break;
        }
        select! {
            _ = notify.notified().fuse() => {
                loop {
                    let next = frame_queue.lock().ok().and_then(|mut q| q.pop_front());
                    let Some(packet) = next else { break; };
                    if write_quic_packet(&mut send, QUIC_MSG_FRAME, &packet).await.is_err() {
                        stop.store(true, Ordering::Relaxed);
                        break;
                    }
                }
            }
            ctrl = ctrl_rx.recv().fuse() => {
                let Some(ctrl_bytes) = ctrl else { break; };
                if write_quic_packet(&mut send, QUIC_MSG_CONTROL, &ctrl_bytes).await.is_err() {
                    break;
                }
            }
            incoming = read_quic_packet(&mut recv, 64 * 1024).fuse() => {
                match incoming {
                    Ok(Some((QUIC_MSG_CONTROL, bytes))) => {
                        if let Ok(msg) = serde_json::from_slice::<RemoteInputMessage>(&bytes) {
                            match &msg {
                                RemoteInputMessage::Ping { sent_ms } => {
                                    let pong = serde_json::json!({
                                        "type": "pong",
                                        "sentMs": sent_ms,
                                    }).to_string();
                                    let _ = ctrl_tx.try_send(pong.into_bytes());
                                }
                                RemoteInputMessage::SwitchDisplay { display_id } => {
                                    active_capture.take();
                                    let queue_cb = Arc::clone(&frame_queue);
                                    let notify_cb = Arc::clone(&notify);
                                    let mut opts = start_options.clone();
                                    opts.display_id = *display_id;
                                    if let Ok(next_cap) = ScreenCaptureSession::start(opts, Arc::new(move |frame| {
                                        let encoded = encode_viewer_binary_frame(
                                            frame.codec,
                                            frame.width,
                                            frame.height,
                                            frame.timestamp_ms,
                                            frame.keyframe,
                                            &frame.data,
                                        );
                                        push_latest_bounded(&queue_cb, encoded);
                                        notify_cb.notify_one();
                                    })) {
                                        active_capture = Some(next_cap);
                                    }
                                }
                                _ => {
                                    if let Some(cap) = active_capture.as_ref() {
                                        cap.inject_input(&msg);
                                    }
                                }
                            }
                        }
                    }
                    Ok(None) | Err(_) => break,
                    _ => {}
                }
            }
        }
    }
    drop(active_capture);
}

/// Starts a controller-side QUIC remote desktop viewing session to `peer` (either paired LAN peer
/// or cross-network Direct IP peer).
pub fn start_quic_remote_session(
    quic_transport: quic_transport::TransportHandle,
    peer: quic_transport::PeerEndpoint,
    peer_name: String,
    request: RemoteOpenRequest,
) -> Result<RemoteViewerSessionInfo, String> {
    let stop = Arc::new(AtomicBool::new(false));
    let (input_tx, mut input_rx) = mpsc::channel::<RemoteInputMessage>(64);

    let stop_for_close = Arc::clone(&stop);
    let feed = Arc::new(ViewerFeedHandle::start(
        Arc::new(move |msg| {
            let _ = input_tx.try_send(msg);
        }),
        Arc::new(move || {
            stop_for_close.store(true, Ordering::Relaxed);
        }),
    )?);

    let (ready_tx, ready_rx) = std::sync::mpsc::channel::<Result<RemoteOpenResponse, String>>();
    let feed_bg = Arc::clone(&feed);
    let feed_err = Arc::clone(&feed);
    let stop_bg = Arc::clone(&stop);
    let req_bg = request.clone();
    let peer_name_bg = peer_name.clone();

    std::thread::Builder::new()
        .name("kvmflow-quic-rdesk-client".into())
        .spawn(move || {
            let result = quic_transport.run_remote_stream(
                peer,
                Box::new(move |mut send, mut recv| {
                    Box::pin(async move {
                        let req_bytes =
                            serde_json::to_vec(&req_bg).map_err(|e| e.to_string())?;
                        if let Err(err) = write_quic_packet(&mut send, QUIC_MSG_CONTROL, &req_bytes).await {
                            let _ = ready_tx.send(Err(err.clone()));
                            return Err(err);
                        }
                        let resp_packet = tokio::time::timeout(
                            Duration::from_secs(6),
                            read_quic_packet(&mut recv, 128 * 1024),
                        )
                        .await
                        .map_err(|_| "等待对方桌面响应超时".to_string())?
                        .map_err(|e| format!("读取远端响应失败: {e}"))?;
                        let Some((QUIC_MSG_CONTROL, resp_bytes)) = resp_packet else {
                            let err = "对端关闭了远程桌面连接".to_string();
                            let _ = ready_tx.send(Err(err.clone()));
                            return Err(err);
                        };
                        let resp: RemoteOpenResponse = serde_json::from_slice(&resp_bytes)
                            .map_err(|e| format!("解析远端桌面元数据失败: {e}"))?;
                        if !resp.ok {
                            let err = resp
                                .error
                                .clone()
                                .unwrap_or_else(|| "对端拒绝了远程桌面连接".into());
                            let _ = ready_tx.send(Err(err.clone()));
                            return Err(err);
                        }

                        let hello = serde_json::json!({
                            "type": "hello",
                            "engine": "quic",
                            "peerName": if resp.host_name.is_empty() { peer_name_bg } else { resp.host_name.clone() },
                            "platform": resp.platform,
                            "codec": resp.codec,
                            "displays": resp.displays,
                        })
                        .to_string();
                        feed_bg.push_control_json(hello, true);
                        let _ = ready_tx.send(Ok(resp));

                        loop {
                            if stop_bg.load(Ordering::Relaxed) {
                                break;
                            }
                            select! {
                                input = input_rx.recv().fuse() => {
                                    let Some(input) = input else { break; };
                                    if let Ok(bytes) = serde_json::to_vec(&input) {
                                        if write_quic_packet(&mut send, QUIC_MSG_CONTROL, &bytes).await.is_err() {
                                            break;
                                        }
                                    }
                                }
                                packet = read_quic_packet(&mut recv, 16 * 1024 * 1024).fuse() => {
                                    match packet {
                                        Ok(Some((QUIC_MSG_FRAME, frame_bytes))) => {
                                            feed_bg.push_encoded_packet(frame_bytes);
                                        }
                                        Ok(Some((QUIC_MSG_CONTROL, ctrl_bytes))) => {
                                            if let Ok(text) = String::from_utf8(ctrl_bytes) {
                                                feed_bg.push_control_json(text, false);
                                            }
                                        }
                                        Ok(None) | Err(_) => break,
                                        _ => {}
                                    }
                                }
                            }
                        }

                        feed_bg.push_control_json(
                            serde_json::json!({
                                "type": "status",
                                "state": "closed",
                                "detail": "远程桌面会话已断开",
                            })
                            .to_string(),
                            false,
                        );
                        feed_bg.stop();
                        Ok(())
                    })
                }),
            );
            if let Err(err) = result {
                feed_err.push_control_json(
                    serde_json::json!({
                        "type": "status",
                        "state": "closed",
                        "detail": err,
                    })
                    .to_string(),
                    false,
                );
                feed_err.stop();
            }
        })
        .map_err(|error| format!("启动 QUIC 远程桌面会话线程失败: {error}"))?;

    match ready_rx.recv_timeout(Duration::from_secs(7)) {
        Ok(Ok(resp)) => Ok(register_viewer_session(
            feed,
            stop,
            peer_name,
            "quic".into(),
            resp.codec,
        )),
        Ok(Err(err)) => {
            stop.store(true, Ordering::Relaxed);
            feed.stop();
            Err(err)
        }
        Err(_) => {
            stop.store(true, Ordering::Relaxed);
            feed.stop();
            Err("建立 QUIC 远程桌面会话超时".into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binary_frame_header_encodes_codec_dimensions_and_timestamp() {
        let h264 = encode_viewer_binary_frame(EncodedCodec::H264, 1920, 1080, 123456, true, &[1, 2, 3]);
        assert_eq!(h264[0], FRAME_TAG_H264_KEY);
        assert_eq!(u32::from_be_bytes([h264[1], h264[2], h264[3], h264[4]]), 1920);
        assert_eq!(u32::from_be_bytes([h264[5], h264[6], h264[7], h264[8]]), 1080);
        assert_eq!(
            u64::from_be_bytes([
                h264[9], h264[10], h264[11], h264[12], h264[13], h264[14], h264[15], h264[16]
            ]),
            123456
        );
        assert_eq!(&h264[17..], &[1, 2, 3]);

        let jpeg = encode_viewer_binary_frame(EncodedCodec::Jpeg, 1280, 720, 42, true, &[9, 8]);
        assert_eq!(jpeg[0], FRAME_TAG_JPEG);
        assert_eq!(&jpeg[17..], &[9, 8]);
    }
}
