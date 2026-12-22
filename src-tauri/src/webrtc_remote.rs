use crate::{
    remote_capture::{
        list_capturable_displays, CapturableDisplay, EncodedCodec, RemoteCaptureOptions,
        RemoteInputMessage, ScreenCaptureSession,
    },
    remote_desktop::{
        encode_viewer_binary_frame, register_viewer_session, RemoteViewerSessionInfo,
        ViewerFeedHandle,
    },
    secondary_display::{extract_query_param, generate_session_token},
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use bytes::{Bytes, BytesMut};
use futures::{select, FutureExt};
use futures_util::{SinkExt, StreamExt};
use rtc::{
    data_channel::RTCDataChannelInit,
    interceptor::Registry,
    media::Sample,
    peer_connection::{
        configuration::{
            interceptor_registry::register_default_interceptors,
            media_engine::{MediaEngine, MIME_TYPE_H264},
            RTCConfigurationBuilder,
        },
        sdp::RTCSessionDescription,
        transport::RTCIceServer,
    },
    rtp::{codec::h264::H264Packet, packetizer::Depacketizer},
    rtp_transceiver::rtp_sender::{
        RTCRtpCodec, RTCRtpCodecParameters, RTCRtpCodingParameters, RTCRtpEncodingParameters,
        RtpCodecKind,
    },
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
    sync::{mpsc, oneshot},
};
use tokio_tungstenite::{connect_async, tungstenite::Message as WsMessage};
use webrtc::{
    data_channel::{DataChannel, DataChannelEvent},
    media_stream::{
        track_local::{static_sample::TrackLocalStaticSample, TrackLocal},
        track_remote::{TrackRemote, TrackRemoteEvent},
        MediaStreamTrack, Track,
    },
    peer_connection::{
        PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler, RTCIceGatheringState,
        RTCPeerConnectionState,
    },
    rtp_transceiver::RtpSender,
    runtime::{channel, default_runtime, Sender},
};

const OFFER_TOKEN_PREFIX: &str = "kvmflow-rtc1:";
const ANSWER_TOKEN_PREFIX: &str = "kvmflow-ans1:";
const H264_PAYLOAD_TYPE: u8 = 102;
const JPEG_CHUNK_MAX_BYTES: usize = 48 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebRtcIceSettings {
    pub stun_servers: Vec<String>,
    pub turn_url: String,
    pub turn_username: String,
    pub turn_password: String,
    pub signaling_url: String,
    pub device_id: String,
    pub access_password: String,
}

impl Default for WebRtcIceSettings {
    fn default() -> Self {
        Self {
            stun_servers: vec![
                "stun:stun.l.google.com:19302".into(),
                "stun:stun.cloudflare.com:3478".into(),
                "stun:stun.miwifi.com:3478".into(),
            ],
            turn_url: String::new(),
            turn_username: String::new(),
            turn_password: String::new(),
            signaling_url: String::new(),
            device_id: String::new(),
            access_password: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebRtcHostStatus {
    pub hosting: bool,
    pub device_id: String,
    pub port: u16,
    pub browser_urls: Vec<String>,
    pub active_viewers: usize,
    pub codec: String,
    pub pending_offer_ready: bool,
    pub signaling_state: String,
    pub signaling_detail: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct P2pExchangePayload {
    version: u8,
    device_id: String,
    host_name: String,
    platform: String,
    codec: String,
    sdp: RTCSessionDescription,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum ControlChannelMessage {
    Auth {
        password: String,
        requester_name: String,
    },
    AuthResult {
        ok: bool,
        error: Option<String>,
        host_name: String,
        platform: String,
        codec: String,
        displays: Vec<CapturableDisplay>,
    },
    Pong {
        sent_ms: u64,
    },
    FrameHeader {
        frame_id: u32,
        width: u32,
        height: u32,
        timestamp_ms: u64,
        total_chunks: u16,
        total_bytes: u32,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum SignalingEnvelope {
    Register {
        device_id: String,
        name: String,
        platform: String,
    },
    Offer {
        from_id: String,
        target_id: String,
        request_id: String,
        password: String,
        payload: P2pExchangePayload,
    },
    Answer {
        from_id: String,
        target_id: String,
        request_id: String,
        ok: bool,
        error: Option<String>,
        payload: Option<P2pExchangePayload>,
    },
    Error {
        message: String,
    },
}

#[derive(Debug, Clone)]
pub struct PendingControllerAnswer {
    pub answer_code: String,
    pub viewer: RemoteViewerSessionInfo,
}

struct HandlerChannels {
    gather_complete_tx: Sender<()>,
    connected_tx: Sender<()>,
    closed_tx: Sender<()>,
    on_data_channel: Arc<dyn Fn(Arc<dyn DataChannel>) + Send + Sync + 'static>,
    on_track: Arc<dyn Fn(Arc<dyn TrackRemote>) + Send + Sync + 'static>,
}

#[async_trait::async_trait]
impl PeerConnectionEventHandler for HandlerChannels {
    async fn on_ice_gathering_state_change(&self, state: RTCIceGatheringState) {
        if state == RTCIceGatheringState::Complete {
            let _ = self.gather_complete_tx.try_send(());
        }
    }

    async fn on_connection_state_change(&self, state: RTCPeerConnectionState) {
        match state {
            RTCPeerConnectionState::Connected => {
                let _ = self.connected_tx.try_send(());
            }
            RTCPeerConnectionState::Failed
            | RTCPeerConnectionState::Disconnected
            | RTCPeerConnectionState::Closed => {
                let _ = self.closed_tx.try_send(());
            }
            _ => {}
        }
    }

    async fn on_data_channel(&self, dc: Arc<dyn DataChannel>) {
        (self.on_data_channel)(dc);
    }

    async fn on_track(&self, track: Arc<dyn TrackRemote>) {
        (self.on_track)(track);
    }
}

struct HostPeerRuntime {
    peer_connection: Arc<dyn PeerConnection>,
    video_track: Option<(Arc<TrackLocalStaticSample>, Arc<dyn RtpSender>)>,
    connected_rx: webrtc::runtime::Receiver<()>,
    closed_rx: webrtc::runtime::Receiver<()>,
}

struct WebBrowserHostSession {
    stop: Arc<AtomicBool>,
    port: u16,
    token: String,
    viewer_count: Arc<AtomicUsize>,
    codec: String,
}

struct PendingOfferHostSession {
    runtime: Arc<tokio::runtime::Runtime>,
    peer_connection: Arc<dyn PeerConnection>,
    stop: Arc<AtomicBool>,
}

struct SignalingClientSession {
    stop: Arc<AtomicBool>,
    state: String,
    detail: String,
    outbound_tx: mpsc::UnboundedSender<String>,
    pending_calls: Arc<Mutex<HashMap<String, oneshot::Sender<Result<P2pExchangePayload, String>>>>>,
}

struct ManagerState {
    browser_host: Option<WebBrowserHostSession>,
    pending_offer: Option<PendingOfferHostSession>,
    p2p_sessions: Vec<Arc<AtomicBool>>,
    signaling: Option<SignalingClientSession>,
    last_error: Option<String>,
}

static MANAGER: OnceLock<Mutex<ManagerState>> = OnceLock::new();

fn manager() -> &'static Mutex<ManagerState> {
    MANAGER.get_or_init(|| {
        Mutex::new(ManagerState {
            browser_host: None,
            pending_offer: None,
            p2p_sessions: Vec::new(),
            signaling: None,
            last_error: None,
        })
    })
}

fn shared_tokio_runtime() -> Result<Arc<tokio::runtime::Runtime>, String> {
    static RT: OnceLock<Result<Arc<tokio::runtime::Runtime>, String>> = OnceLock::new();
    RT.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(3)
            .enable_all()
            .thread_name("kvmflow-webrtc")
            .build()
            .map(Arc::new)
            .map_err(|error| format!("启动 WebRTC 异步运行时失败: {error}"))
    })
    .clone()
}

fn build_ice_servers(settings: &WebRtcIceSettings) -> Vec<RTCIceServer> {
    let mut servers = Vec::new();
    let stun_urls: Vec<String> = settings
        .stun_servers
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if !stun_urls.is_empty() {
        servers.push(RTCIceServer {
            urls: stun_urls,
            ..Default::default()
        });
    }
    let turn = settings.turn_url.trim();
    if !turn.is_empty() {
        servers.push(RTCIceServer {
            urls: vec![turn.to_string()],
            username: settings.turn_username.trim().to_string(),
            credential: settings.turn_password.clone(),
        });
    }
    servers
}

fn h264_codec_params() -> RTCRtpCodecParameters {
    RTCRtpCodecParameters {
        rtp_codec: RTCRtpCodec {
            mime_type: MIME_TYPE_H264.to_owned(),
            clock_rate: 90_000,
            channels: 0,
            sdp_fmtp_line:
                "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f".to_owned(),
            rtcp_feedback: vec![],
        },
        payload_type: H264_PAYLOAD_TYPE,
        ..Default::default()
    }
}

async fn build_peer_connection(
    settings: &WebRtcIceSettings,
    add_h264_sender_track: bool,
    on_data_channel: Arc<dyn Fn(Arc<dyn DataChannel>) + Send + Sync + 'static>,
    on_track: Arc<dyn Fn(Arc<dyn TrackRemote>) + Send + Sync + 'static>,
) -> Result<(HostPeerRuntime, webrtc::runtime::Receiver<()>), String> {
    let mut media_engine = MediaEngine::default();
    let h264 = h264_codec_params();
    media_engine
        .register_codec(h264.clone(), RtpCodecKind::Video)
        .map_err(|e| format!("注册 WebRTC H.264 编解码器失败: {e}"))?;
    let registry = register_default_interceptors(Registry::new(), &mut media_engine)
        .map_err(|e| format!("注册 WebRTC RTP 拦截器失败: {e}"))?;

    let config = RTCConfigurationBuilder::new()
        .with_ice_servers(build_ice_servers(settings))
        .build();

    let (gather_complete_tx, gather_complete_rx) = channel::<()>(1);
    let (connected_tx, connected_rx) = channel::<()>(1);
    let (closed_tx, closed_rx) = channel::<()>(1);
    let runtime = default_runtime()
        .ok_or_else(|| "WebRTC Tokio runtime unavailable".to_string())?;

    let handler = Arc::new(HandlerChannels {
        gather_complete_tx,
        connected_tx,
        closed_tx,
        on_data_channel,
        on_track,
    });

    let pc = Arc::new(
        PeerConnectionBuilder::new()
            .with_configuration(config)
            .with_media_engine(media_engine)
            .with_interceptor_registry(registry)
            .with_handler(handler)
            .with_runtime(runtime)
            .with_udp_addrs(vec!["0.0.0.0:0".to_string()])
            .build()
            .await
            .map_err(|e| format!("创建 WebRTC PeerConnection 失败: {e}"))?,
    ) as Arc<dyn PeerConnection>;

    let video_track = if add_h264_sender_track {
        let ssrc = generate_u32_id();
        let track = Arc::new(
            TrackLocalStaticSample::new(
                Instant::now(),
                MediaStreamTrack::new(
                    "kvmflow-screen-stream".into(),
                    "kvmflow-screen-video".into(),
                    "kvmflow-screen".into(),
                    RtpCodecKind::Video,
                    vec![RTCRtpEncodingParameters {
                        rtp_coding_parameters: RTCRtpCodingParameters {
                            ssrc: Some(ssrc),
                            ..Default::default()
                        },
                        codec: h264.rtp_codec.clone(),
                        ..Default::default()
                    }],
                ),
            )
            .map_err(|e| format!("创建本地视频轨道失败: {e}"))?,
        );
        let sender = pc
            .add_track(Arc::clone(&track) as Arc<dyn TrackLocal>)
            .await
            .map_err(|e| format!("挂载视频轨道失败: {e}"))?;
        Some((track, sender))
    } else {
        None
    };

    Ok((
        HostPeerRuntime {
            peer_connection: pc,
            video_track,
            connected_rx,
            closed_rx,
        },
        gather_complete_rx,
    ))
}

fn generate_u32_id() -> u32 {
    let mut bytes = [0_u8; 4];
    let _ = ring::rand::SystemRandom::new().fill(&mut bytes);
    u32::from_be_bytes(bytes).max(1)
}

use ring::rand::SecureRandom;

pub fn status(primary_lan_ip: &str, settings: &WebRtcIceSettings) -> WebRtcHostStatus {
    let guard = manager().lock();
    if let Ok(guard) = guard {
        let (hosting, port, token, active_viewers, codec) =
            if let Some(host) = guard.browser_host.as_ref() {
                (
                    true,
                    host.port,
                    host.token.clone(),
                    host.viewer_count.load(Ordering::Relaxed),
                    host.codec.clone(),
                )
            } else {
                (
                    false,
                    0,
                    String::new(),
                    0,
                    if cfg!(target_os = "macos") {
                        "h264".into()
                    } else {
                        "jpeg".into()
                    },
                )
            };
        let mut browser_urls = Vec::new();
        if hosting && port > 0 && !primary_lan_ip.trim().is_empty() {
            browser_urls.push(format!("http://{primary_lan_ip}:{port}/?token={token}"));
        }
        let (signaling_state, signaling_detail) = if let Some(sig) = guard.signaling.as_ref() {
            (sig.state.clone(), sig.detail.clone())
        } else if settings.signaling_url.trim().is_empty() {
            ("idle".into(), "未配置 WSS 信令服务（可直接使用局域网直连或 P2P 连接码）".into())
        } else {
            ("disconnected".into(), "信令未连接".into())
        };
        return WebRtcHostStatus {
            hosting,
            device_id: settings.device_id.clone(),
            port,
            browser_urls,
            active_viewers,
            codec,
            pending_offer_ready: guard.pending_offer.is_some(),
            signaling_state,
            signaling_detail,
            error: guard.last_error.clone(),
        };
    }
    WebRtcHostStatus {
        hosting: false,
        device_id: settings.device_id.clone(),
        port: 0,
        browser_urls: Vec::new(),
        active_viewers: 0,
        codec: "jpeg".into(),
        pending_offer_ready: false,
        signaling_state: "idle".into(),
        signaling_detail: String::new(),
        error: None,
    }
}

/// Starts (or refreshes) the built-in LAN/Browser WebRTC host server (CrossDesk Web Client model)
/// using VideoToolbox H.264 RTP + unordered DataChannel on macOS, and DataChannel JPEG on Windows.
pub fn start_browser_host(
    primary_lan_ip: &str,
    settings: WebRtcIceSettings,
) -> Result<WebRtcHostStatus, String> {
    stop_browser_host();

    let std_listener = std::net::TcpListener::bind("0.0.0.0:0")
        .map_err(|e| format!("绑定 WebRTC 网页端端口失败: {e}"))?;
    std_listener
        .set_nonblocking(true)
        .map_err(|e| format!("设置 WebRTC 端口非阻塞失败: {e}"))?;
    let port = std_listener
        .local_addr()
        .map_err(|e| format!("获取 WebRTC 端口失败: {e}"))?
        .port();

    let token = generate_session_token();
    let stop = Arc::new(AtomicBool::new(false));
    let viewer_count = Arc::new(AtomicUsize::new(0));
    let codec = if cfg!(target_os = "macos") {
        "h264".to_string()
    } else {
        "jpeg".to_string()
    };

    let rt = shared_tokio_runtime()?;
    let stop_srv = Arc::clone(&stop);
    let token_srv = token.clone();
    let viewers_srv = Arc::clone(&viewer_count);
    let settings_srv = settings.clone();

    rt.spawn(async move {
        let Ok(listener) = TcpListener::from_std(std_listener) else {
            return;
        };
        loop {
            if stop_srv.load(Ordering::Relaxed) {
                break;
            }
            match tokio::time::timeout(Duration::from_millis(300), listener.accept()).await {
                Ok(Ok((stream, _))) => {
                    let token = token_srv.clone();
                    let stop = Arc::clone(&stop_srv);
                    let viewers = Arc::clone(&viewers_srv);
                    let settings = settings_srv.clone();
                    tokio::spawn(async move {
                        let _ =
                            serve_browser_webrtc_http(stream, token, settings, stop, viewers).await;
                    });
                }
                Ok(Err(_)) => break,
                Err(_) => continue,
            }
        }
    });

    if let Ok(mut guard) = manager().lock() {
        guard.browser_host = Some(WebBrowserHostSession {
            stop,
            port,
            token,
            viewer_count,
            codec,
        });
        guard.last_error = None;
    }

    Ok(status(primary_lan_ip, &settings))
}

pub fn stop_browser_host() {
    if let Ok(mut guard) = manager().lock() {
        if let Some(prev) = guard.browser_host.take() {
            prev.stop.store(true, Ordering::Relaxed);
        }
    }
}

async fn send_jpeg_over_dc(
    dc: &Arc<dyn DataChannel>,
    frame_id: u32,
    width: u32,
    height: u32,
    timestamp_ms: u64,
    data: &[u8],
) -> Result<(), String> {
    let total_chunks = data.len().div_ceil(JPEG_CHUNK_MAX_BYTES).max(1) as u16;
    let hdr = serde_json::to_string(&ControlChannelMessage::FrameHeader {
        frame_id,
        width,
        height,
        timestamp_ms,
        total_chunks,
        total_bytes: data.len() as u32,
    })
    .map_err(|e| e.to_string())?;
    dc.send_text(&hdr).await.map_err(|e| e.to_string())?;
    for (idx, chunk) in data.chunks(JPEG_CHUNK_MAX_BYTES).enumerate() {
        let mut pkt = BytesMut::with_capacity(6 + chunk.len());
        pkt.extend_from_slice(&frame_id.to_be_bytes());
        pkt.extend_from_slice(&(idx as u16).to_be_bytes());
        pkt.extend_from_slice(chunk);
        dc.send(pkt).await.map_err(|e| e.to_string())?;
    }
    Ok(())
}

async fn drive_webrtc_host_session(
    mut runtime: HostPeerRuntime,
    stop: Arc<AtomicBool>,
    expected_password: String,
    require_auth: bool,
    host_name: String,
    platform: String,
    incoming_dc_rx: mpsc::UnboundedReceiver<Arc<dyn DataChannel>>,
    control_dc: Option<Arc<dyn DataChannel>>,
    video_dc: Option<Arc<dyn DataChannel>>,
    viewer_counter: Option<Arc<AtomicUsize>>,
) {
    struct Guard(Option<Arc<AtomicUsize>>);
    impl Drop for Guard {
        fn drop(&mut self) {
            if let Some(c) = self.0.as_ref() {
                c.fetch_sub(1, Ordering::Relaxed);
            }
        }
    }
    let _counter_guard = viewer_counter.map(|c| {
        c.fetch_add(1, Ordering::Relaxed);
        Guard(Some(c))
    });

    let _ = tokio::time::timeout(Duration::from_secs(20), runtime.connected_rx.recv()).await;
    if stop.load(Ordering::Relaxed) {
        let _ = runtime.peer_connection.close().await;
        return;
    }

    let authed = Arc::new(AtomicBool::new(!require_auth || expected_password.trim().is_empty()));
    let capture_slot: Arc<Mutex<Option<ScreenCaptureSession>>> = Arc::new(Mutex::new(None));
    let use_h264 = cfg!(target_os = "macos") && runtime.video_track.is_some();
    let codec_name = if use_h264 { "h264" } else { "jpeg" };

    let control_slot: Arc<Mutex<Option<Arc<dyn DataChannel>>>> = Arc::new(Mutex::new(control_dc));
    let video_slot: Arc<Mutex<Option<Arc<dyn DataChannel>>>> = Arc::new(Mutex::new(video_dc));

    let (frame_tx, mut frame_rx) = mpsc::channel::<crate::remote_capture::CapturedFrame>(2);
    let (auth_ready_tx, mut auth_ready_rx) = mpsc::channel::<()>(2);
    if authed.load(Ordering::Relaxed) {
        let _ = auth_ready_tx.try_send(());
    }

    let capture_for_dc = Arc::clone(&capture_slot);
    let control_for_dc = Arc::clone(&control_slot);
    let video_for_dc = Arc::clone(&video_slot);
    let frame_tx_dc = frame_tx.clone();
    let spawn_dc_reader = move |dc: Arc<dyn DataChannel>,
                                authed: Arc<AtomicBool>,
                                expected_password: String,
                                host_name: String,
                                platform: String,
                                codec_name: &'static str,
                                auth_ready_tx: mpsc::Sender<()>| {
        let capture_slot = Arc::clone(&capture_for_dc);
        let control_slot = Arc::clone(&control_for_dc);
        let video_slot = Arc::clone(&video_for_dc);
        let frame_tx = frame_tx_dc.clone();
        tokio::spawn(async move {
            let label = dc.label().await.unwrap_or_default();
            if label == "kvmflow-control" {
                if let Ok(mut g) = control_slot.lock() {
                    *g = Some(Arc::clone(&dc));
                }
            } else if label == "kvmflow-video" {
                if let Ok(mut g) = video_slot.lock() {
                    *g = Some(Arc::clone(&dc));
                }
            }
            while let Some(event) = dc.poll().await {
                match event {
                    DataChannelEvent::OnOpen => {
                        if label == "kvmflow-control" && authed.load(Ordering::Relaxed) {
                            let ok_msg = serde_json::to_string(&ControlChannelMessage::AuthResult {
                                ok: true,
                                error: None,
                                host_name: host_name.clone(),
                                platform: platform.clone(),
                                codec: codec_name.into(),
                                displays: list_capturable_displays(),
                            })
                            .unwrap_or_default();
                            let _ = dc.send_text(&ok_msg).await;
                        }
                    }
                    DataChannelEvent::OnMessage(msg) => {
                        let text = String::from_utf8_lossy(&msg.data);
                        if let Ok(ctrl) = serde_json::from_str::<ControlChannelMessage>(&text) {
                            if let ControlChannelMessage::Auth { password, .. } = ctrl {
                                let ok = expected_password.trim().is_empty()
                                    || password.trim() == expected_password.trim();
                                authed.store(ok, Ordering::Relaxed);
                                let resp =
                                    serde_json::to_string(&ControlChannelMessage::AuthResult {
                                        ok,
                                        error: if ok {
                                            None
                                        } else {
                                            Some("WebRTC 访问密码不正确".into())
                                        },
                                        host_name: host_name.clone(),
                                        platform: platform.clone(),
                                        codec: codec_name.into(),
                                        displays: if ok {
                                            list_capturable_displays()
                                        } else {
                                            Vec::new()
                                        },
                                    })
                                    .unwrap_or_default();
                                let _ = dc.send_text(&resp).await;
                                if ok {
                                    let _ = auth_ready_tx.try_send(());
                                }
                            }
                            continue;
                        }

                        if !authed.load(Ordering::Relaxed) {
                            continue;
                        }
                        if let Ok(input) = serde_json::from_str::<RemoteInputMessage>(&text) {
                            match &input {
                                RemoteInputMessage::Ping { sent_ms } => {
                                    let pong = serde_json::to_string(&ControlChannelMessage::Pong {
                                        sent_ms: *sent_ms,
                                    })
                                    .unwrap_or_default();
                                    if let Some(ctrl_dc) =
                                        control_slot.lock().ok().and_then(|g| g.clone())
                                    {
                                        let _ = ctrl_dc.send_text(&pong).await;
                                    } else {
                                        let _ = dc.send_text(&pong).await;
                                    }
                                }
                                RemoteInputMessage::SwitchDisplay { display_id } => {
                                    let tx = frame_tx.clone();
                                    let opts = RemoteCaptureOptions {
                                        display_id: *display_id,
                                        max_width: 1920,
                                        fps: 30,
                                        jpeg_quality: 0.72,
                                        h264_bitrate_kbps: 4500,
                                        emit_jpeg: !use_h264,
                                        emit_h264: use_h264,
                                    };
                                    if let Ok(mut guard) = capture_slot.lock() {
                                        guard.take();
                                        if let Ok(next) =
                                            ScreenCaptureSession::start(opts, Arc::new(move |f| {
                                                let _ = tx.try_send(f);
                                            }))
                                        {
                                            *guard = Some(next);
                                        }
                                    }
                                }
                                _ => {
                                    if let Ok(guard) = capture_slot.lock() {
                                        if let Some(cap) = guard.as_ref() {
                                            cap.inject_input(&input);
                                        }
                                    }
                                }
                            }
                        }
                    }
                    DataChannelEvent::OnClose => break,
                    _ => {}
                }
            }
        });
    };

    if let Some(dc) = control_slot.lock().ok().and_then(|g| g.clone()) {
        spawn_dc_reader(
            dc,
            Arc::clone(&authed),
            expected_password.clone(),
            host_name.clone(),
            platform.clone(),
            codec_name,
            auth_ready_tx.clone(),
        );
    }

    let mut incoming_dc_rx = incoming_dc_rx;
    let payload_type = if let Some((_, ref sender)) = runtime.video_track {
        sender
            .get_parameters()
            .await
            .ok()
            .and_then(|p| p.rtp_parameters.codecs.first().map(|c| c.payload_type))
            .unwrap_or(H264_PAYLOAD_TYPE)
    } else {
        H264_PAYLOAD_TYPE
    };
    let track_ssrc = if let Some((ref track, _)) = runtime.video_track {
        track.ssrcs().await.first().copied().unwrap_or(0)
    } else {
        0
    };

    let mut jpeg_frame_id = 0_u32;
    let mut rtp_ts = 0_u32;

    loop {
        if stop.load(Ordering::Relaxed) {
            break;
        }
        select! {
            _ = runtime.closed_rx.recv().fuse() => break,
            dc = incoming_dc_rx.recv().fuse() => {
                let Some(dc) = dc else { break; };
                spawn_dc_reader(
                    dc,
                    Arc::clone(&authed),
                    expected_password.clone(),
                    host_name.clone(),
                    platform.clone(),
                    codec_name,
                    auth_ready_tx.clone(),
                );
            }
            ready = auth_ready_rx.recv().fuse() => {
                if ready.is_none() { continue; }
                let need_start = capture_slot.lock().map(|g| g.is_none()).unwrap_or(false);
                if need_start {
                    let tx = frame_tx.clone();
                    let opts = RemoteCaptureOptions {
                        display_id: 0,
                        max_width: 1920,
                        fps: 30,
                        jpeg_quality: 0.72,
                        h264_bitrate_kbps: 4500,
                        emit_jpeg: !use_h264,
                        emit_h264: use_h264,
                    };
                    if let Ok(session) = ScreenCaptureSession::start(opts, Arc::new(move |f| {
                        let _ = tx.try_send(f);
                    })) {
                        if let Ok(mut guard) = capture_slot.lock() {
                            *guard = Some(session);
                        }
                    }
                }
            }
            frame = frame_rx.recv().fuse() => {
                let Some(frame) = frame else { break; };
                match frame.codec {
                    EncodedCodec::H264 => {
                        if let Some((ref track, _)) = runtime.video_track {
                            if track_ssrc != 0 {
                                rtp_ts = rtp_ts.wrapping_add(3000);
                                let sample = Sample {
                                    data: Bytes::from(frame.data),
                                    timestamp: Instant::now(),
                                    duration: Duration::from_millis(33),
                                    packet_timestamp: rtp_ts,
                                    prev_dropped_packets: 0,
                                    prev_padding_packets: 0,
                                };
                                let _ = track
                                    .write_sample(track_ssrc, payload_type, &sample, &[])
                                    .await;
                            }
                        }
                    }
                    EncodedCodec::Jpeg => {
                        if let Some(vdc) = video_slot.lock().ok().and_then(|g| g.clone()) {
                            jpeg_frame_id = jpeg_frame_id.wrapping_add(1);
                            let _ = send_jpeg_over_dc(
                                &vdc,
                                jpeg_frame_id,
                                frame.width,
                                frame.height,
                                frame.timestamp_ms,
                                &frame.data,
                            )
                            .await;
                        }
                    }
                }
            }
        }
    }

    if let Ok(mut guard) = capture_slot.lock() {
        guard.take();
    }
    let _ = runtime.peer_connection.close().await;
}

/// Host step 1 (Serverless Cross-NAT P2P): creates an SDP offer + ICE candidates packaged into a
/// compact `kvmflow-rtc1:<base64>` token for sharing across any chat / clipboard.
pub fn create_p2p_offer_code(
    settings: WebRtcIceSettings,
    host_name: String,
    platform: String,
) -> Result<String, String> {
    let rt = shared_tokio_runtime()?;
    let stop = Arc::new(AtomicBool::new(false));
    let (dc_tx, dc_rx) = mpsc::unbounded_channel();

    let (offer_payload, runtime, pc) = rt.block_on(async {
        let use_h264 = cfg!(target_os = "macos");
        let (runtime, mut gather_rx) = build_peer_connection(
            &settings,
            use_h264,
            Arc::new(move |dc| {
                let _ = dc_tx.send(dc);
            }),
            Arc::new(|_| {}),
        )
        .await?;

        let input_init = RTCDataChannelInit {
            ordered: false,
            max_retransmits: Some(0),
            ..Default::default()
        };
        let _input_dc = runtime
            .peer_connection
            .create_data_channel("kvmflow-input", Some(input_init))
            .await
            .map_err(|e| format!("创建输入通道失败: {e}"))?;
        let control_dc = runtime
            .peer_connection
            .create_data_channel("kvmflow-control", None)
            .await
            .map_err(|e| format!("创建控制通道失败: {e}"))?;
        let video_dc = runtime
            .peer_connection
            .create_data_channel("kvmflow-video", None)
            .await
            .map_err(|e| format!("创建视频数据通道失败: {e}"))?;

        let offer = runtime
            .peer_connection
            .create_offer(None)
            .await
            .map_err(|e| format!("生成 WebRTC Offer 失败: {e}"))?;
        runtime
            .peer_connection
            .set_local_description(offer)
            .await
            .map_err(|e| format!("应用本地 SDP 失败: {e}"))?;
        let _ = tokio::time::timeout(Duration::from_secs(5), gather_rx.recv()).await;

        let local_desc = runtime
            .peer_connection
            .local_description()
            .await
            .ok_or_else(|| "获取本地 ICE/SDP 描述失败".to_string())?;

        let payload = P2pExchangePayload {
            version: 1,
            device_id: settings.device_id.clone(),
            host_name: host_name.clone(),
            platform: platform.clone(),
            codec: if use_h264 { "h264" } else { "jpeg" }.into(),
            sdp: local_desc,
        };

        let pc = Arc::clone(&runtime.peer_connection);
        let stop_bg = Arc::clone(&stop);
        let pw = settings.access_password.clone();
        let hn = host_name.clone();
        let pl = platform.clone();
        tokio::spawn(async move {
            drive_webrtc_host_session(
                runtime,
                stop_bg,
                pw,
                true,
                hn,
                pl,
                dc_rx,
                Some(control_dc),
                Some(video_dc),
                None,
            )
            .await;
        });

        Ok::<_, String>((payload, (), pc))
    })?;
    let _ = runtime;

    if let Ok(mut guard) = manager().lock() {
        if let Some(prev) = guard.pending_offer.take() {
            prev.stop.store(true, Ordering::Relaxed);
        }
        guard.pending_offer = Some(PendingOfferHostSession {
            runtime: rt,
            peer_connection: pc,
            stop,
        });
    }

    let json = serde_json::to_vec(&offer_payload).map_err(|e| e.to_string())?;
    Ok(format!(
        "{OFFER_TOKEN_PREFIX}{}",
        URL_SAFE_NO_PAD.encode(json)
    ))
}

/// Host step 3 (Serverless Cross-NAT P2P): applies the controller's `kvmflow-ans1:...` code to
/// trigger NAT hole punching and start streaming.
pub fn complete_p2p_answer_code(answer_code: &str) -> Result<(), String> {
    let raw = answer_code
        .trim()
        .strip_prefix(ANSWER_TOKEN_PREFIX)
        .ok_or_else(|| "应答码格式不正确（应以 kvmflow-ans1: 开头）".to_string())?;
    let decoded = URL_SAFE_NO_PAD
        .decode(raw)
        .map_err(|e| format!("应答码 Base64 解码失败: {e}"))?;
    let payload: P2pExchangePayload =
        serde_json::from_slice(&decoded).map_err(|e| format!("应答码内容无效: {e}"))?;

    let pending = manager()
        .lock()
        .ok()
        .and_then(|mut g| g.pending_offer.take())
        .ok_or_else(|| "当前没有等待应答的 P2P 会话，请先生成连接码。".to_string())?;

    let pc = pending.peer_connection;
    let stop = pending.stop;
    pending
        .runtime
        .block_on(async move {
            pc.set_remote_description(payload.sdp)
                .await
                .map_err(|e| format!("设置远端 WebRTC Answer 失败: {e}"))
        })?;

    if let Ok(mut g) = manager().lock() {
        g.p2p_sessions.push(stop);
    }
    Ok(())
}

/// Controller step 2 (Serverless Cross-NAT P2P): accepts `kvmflow-rtc1:...`, opens the local
/// Remote Desktop viewer bridge, and returns `kvmflow-ans1:...` to paste back to the host.
pub fn accept_p2p_offer_code(
    offer_code: &str,
    access_password: String,
    settings: WebRtcIceSettings,
    requester_name: String,
) -> Result<PendingControllerAnswer, String> {
    let raw = offer_code
        .trim()
        .strip_prefix(OFFER_TOKEN_PREFIX)
        .ok_or_else(|| "连接码格式不正确（应以 kvmflow-rtc1: 开头）".to_string())?;
    let decoded = URL_SAFE_NO_PAD
        .decode(raw)
        .map_err(|e| format!("连接码 Base64 解码失败: {e}"))?;
    let offer_payload: P2pExchangePayload =
        serde_json::from_slice(&decoded).map_err(|e| format!("连接码内容无效: {e}"))?;

    let (viewer_info, answer_payload) = run_webrtc_controller_handshake(
        offer_payload,
        access_password,
        settings,
        requester_name,
        false,
    )?;

    let json = serde_json::to_vec(&answer_payload).map_err(|e| e.to_string())?;
    Ok(PendingControllerAnswer {
        answer_code: format!("{ANSWER_TOKEN_PREFIX}{}", URL_SAFE_NO_PAD.encode(json)),
        viewer: viewer_info,
    })
}

fn run_webrtc_controller_handshake(
    offer_payload: P2pExchangePayload,
    access_password: String,
    settings: WebRtcIceSettings,
    requester_name: String,
    wait_for_auth: bool,
) -> Result<(RemoteViewerSessionInfo, P2pExchangePayload), String> {
    let rt = shared_tokio_runtime()?;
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

    let feed_for_track = Arc::clone(&feed);
    let feed_for_dc = Arc::clone(&feed);
    let (input_dc_tx, mut input_dc_rx) = mpsc::unbounded_channel::<Arc<dyn DataChannel>>();
    let (ctrl_dc_tx, mut ctrl_dc_rx) = mpsc::unbounded_channel::<Arc<dyn DataChannel>>();
    let (auth_done_tx, auth_done_rx) = std::sync::mpsc::channel::<Result<(), String>>();
    let auth_done_tx = Arc::new(Mutex::new(Some(auth_done_tx)));
    let peer_name = offer_payload.host_name.clone();
    let offer_codec = offer_payload.codec.clone();

    let answer_payload = rt.block_on(async {
        let on_dc: Arc<dyn Fn(Arc<dyn DataChannel>) + Send + Sync> = Arc::new(move |dc| {
            let feed = Arc::clone(&feed_for_dc);
            let input_dc_tx = input_dc_tx.clone();
            let ctrl_dc_tx = ctrl_dc_tx.clone();
            let auth_tx = Arc::clone(&auth_done_tx);
            let pw = access_password.clone();
            let req_name = requester_name.clone();
            tokio::spawn(async move {
                let label = dc.label().await.unwrap_or_default();
                let mut jpeg_frames: HashMap<u32, (u32, u32, u64, u16, Vec<Option<Vec<u8>>>)> =
                    HashMap::new();
                while let Some(evt) = dc.poll().await {
                    match evt {
                        DataChannelEvent::OnOpen => {
                            if label == "kvmflow-input" {
                                let _ = input_dc_tx.send(Arc::clone(&dc));
                            } else if label == "kvmflow-control" {
                                let _ = ctrl_dc_tx.send(Arc::clone(&dc));
                                let auth = serde_json::to_string(&ControlChannelMessage::Auth {
                                    password: pw.clone(),
                                    requester_name: req_name.clone(),
                                })
                                .unwrap_or_default();
                                let _ = dc.send_text(&auth).await;
                            }
                        }
                        DataChannelEvent::OnMessage(msg) => {
                            if label == "kvmflow-control" {
                                let text = String::from_utf8_lossy(&msg.data);
                                if let Ok(ctrl) = serde_json::from_str::<ControlChannelMessage>(&text) {
                                    match ctrl {
                                        ControlChannelMessage::AuthResult {
                                            ok,
                                            error,
                                            host_name,
                                            platform,
                                            codec,
                                            displays,
                                        } => {
                                            if ok {
                                                let hello = serde_json::json!({
                                                    "type": "hello",
                                                    "engine": "webrtc",
                                                    "peerName": host_name,
                                                    "platform": platform,
                                                    "codec": codec,
                                                    "displays": displays,
                                                })
                                                .to_string();
                                                feed.push_control_json(hello, true);
                                                if let Some(tx) = auth_tx.lock().ok().and_then(|mut g| g.take()) {
                                                    let _ = tx.send(Ok(()));
                                                }
                                            } else {
                                                let err = error.unwrap_or_else(|| "访问验证失败".into());
                                                feed.push_control_json(
                                                    serde_json::json!({
                                                        "type": "status",
                                                        "state": "closed",
                                                        "detail": err,
                                                    })
                                                    .to_string(),
                                                    false,
                                                );
                                                if let Some(tx) = auth_tx.lock().ok().and_then(|mut g| g.take()) {
                                                    let _ = tx.send(Err(err));
                                                }
                                            }
                                        }
                                        ControlChannelMessage::Pong { sent_ms } => {
                                            let pong = serde_json::json!({
                                                "type": "pong",
                                                "sentMs": sent_ms,
                                            })
                                            .to_string();
                                            feed.push_control_json(pong, false);
                                        }
                                        ControlChannelMessage::FrameHeader {
                                            frame_id,
                                            width,
                                            height,
                                            timestamp_ms,
                                            total_chunks,
                                            ..
                                        } => {
                                            jpeg_frames.clear();
                                            jpeg_frames.insert(
                                                frame_id,
                                                (
                                                    width,
                                                    height,
                                                    timestamp_ms,
                                                    total_chunks,
                                                    vec![None; total_chunks as usize],
                                                ),
                                            );
                                        }
                                        _ => {}
                                    }
                                }
                            } else if label == "kvmflow-video" && msg.data.len() > 6 {
                                let frame_id = u32::from_be_bytes([
                                    msg.data[0],
                                    msg.data[1],
                                    msg.data[2],
                                    msg.data[3],
                                ]);
                                let chunk_idx =
                                    u16::from_be_bytes([msg.data[4], msg.data[5]]) as usize;
                                if let Some((w, h, ts, total, chunks)) =
                                    jpeg_frames.get_mut(&frame_id)
                                {
                                    if chunk_idx < chunks.len() {
                                        chunks[chunk_idx] = Some(msg.data[6..].to_vec());
                                    }
                                    if chunks.iter().filter(|c| c.is_some()).count()
                                        == *total as usize
                                    {
                                        let mut full = Vec::new();
                                        for c in chunks.iter().flatten() {
                                            full.extend_from_slice(c);
                                        }
                                        let pkt = encode_viewer_binary_frame(
                                            EncodedCodec::Jpeg,
                                            *w,
                                            *h,
                                            *ts,
                                            true,
                                            &full,
                                        );
                                        feed.push_encoded_packet(pkt);
                                        jpeg_frames.remove(&frame_id);
                                    }
                                }
                            }
                        }
                        DataChannelEvent::OnClose => break,
                        _ => {}
                    }
                }
            });
        });

        let on_track: Arc<dyn Fn(Arc<dyn TrackRemote>) + Send + Sync> = Arc::new(move |track| {
            let feed = Arc::clone(&feed_for_track);
            tokio::spawn(async move {
                let mut depacketizer = H264Packet::default();
                let mut au = Vec::<u8>::with_capacity(64 * 1024);
                let mut current_ts: Option<u32> = None;
                while let Some(evt) = track.poll().await {
                    if let TrackRemoteEvent::OnRtpPacket(pkt) = evt {
                        let ts = pkt.header.timestamp;
                        if current_ts.is_some() && current_ts != Some(ts) {
                            au.clear();
                        }
                        current_ts = Some(ts);
                        if let Ok(bytes) = depacketizer.depacketize(&pkt.payload) {
                            au.extend_from_slice(&bytes);
                        }
                        if pkt.header.marker && !au.is_empty() {
                            let is_key = h264_annexb_contains_idr(&au);
                            let encoded = encode_viewer_binary_frame(
                                EncodedCodec::H264,
                                1920,
                                1080,
                                (ts as u64) / 90,
                                is_key,
                                &au,
                            );
                            feed.push_encoded_packet(encoded);
                            au.clear();
                        }
                    }
                }
            });
        });

        let (mut runtime, mut gather_rx) =
            build_peer_connection(&settings, false, on_dc, on_track).await?;
        runtime
            .peer_connection
            .set_remote_description(offer_payload.sdp)
            .await
            .map_err(|e| format!("设置远端 WebRTC Offer 失败: {e}"))?;
        let answer = runtime
            .peer_connection
            .create_answer(None)
            .await
            .map_err(|e| format!("生成 WebRTC Answer 失败: {e}"))?;
        runtime
            .peer_connection
            .set_local_description(answer)
            .await
            .map_err(|e| format!("应用本地 Answer 失败: {e}"))?;
        let _ = tokio::time::timeout(Duration::from_secs(5), gather_rx.recv()).await;

        let local_desc = runtime
            .peer_connection
            .local_description()
            .await
            .ok_or_else(|| "生成本地 Answer ICE/SDP 失败".to_string())?;

        let answer_payload = P2pExchangePayload {
            version: 1,
            device_id: settings.device_id.clone(),
            host_name: requester_name_fallback(),
            platform: current_platform_name().into(),
            codec: offer_codec.clone(),
            sdp: local_desc,
        };

        let stop_bg = Arc::clone(&stop);
        let feed_bg = Arc::clone(&feed);
        tokio::spawn(async move {
            let mut input_dc: Option<Arc<dyn DataChannel>> = None;
            let mut ctrl_dc: Option<Arc<dyn DataChannel>> = None;
            loop {
                if stop_bg.load(Ordering::Relaxed) {
                    break;
                }
                select! {
                    _ = runtime.closed_rx.recv().fuse() => break,
                    dc = input_dc_rx.recv().fuse() => {
                        if let Some(dc) = dc { input_dc = Some(dc); }
                    }
                    dc = ctrl_dc_rx.recv().fuse() => {
                        if let Some(dc) = dc { ctrl_dc = Some(dc); }
                    }
                    input = input_rx.recv().fuse() => {
                        let Some(input) = input else { break; };
                        if let Ok(json) = serde_json::to_string(&input) {
                            let use_ctrl = matches!(
                                input,
                                RemoteInputMessage::SwitchDisplay { .. }
                                    | RemoteInputMessage::RequestKeyframe
                                    | RemoteInputMessage::Ping { .. }
                            );
                            let target = if use_ctrl { ctrl_dc.as_ref().or(input_dc.as_ref()) } else { input_dc.as_ref().or(ctrl_dc.as_ref()) };
                            if let Some(dc) = target {
                                let _ = dc.send_text(&json).await;
                            }
                        }
                    }
                }
            }
            feed_bg.push_control_json(
                serde_json::json!({
                    "type": "status",
                    "state": "closed",
                    "detail": "WebRTC P2P 会话已关闭",
                })
                .to_string(),
                false,
            );
            feed_bg.stop();
            let _ = runtime.peer_connection.close().await;
        });

        Ok::<_, String>(answer_payload)
    })?;

    if wait_for_auth {
        match auth_done_rx.recv_timeout(Duration::from_secs(12)) {
            Ok(Ok(())) => {}
            Ok(Err(err)) => {
                stop.store(true, Ordering::Relaxed);
                feed.stop();
                return Err(err);
            }
            Err(_) => {
                stop.store(true, Ordering::Relaxed);
                feed.stop();
                return Err("WebRTC P2P 握手或密码验证超时".into());
            }
        }
    }

    let viewer = register_viewer_session(feed, stop, peer_name, "webrtc".into(), offer_codec);
    Ok((viewer, answer_payload))
}

fn requester_name_fallback() -> String {
    std::env::var("HOSTNAME")
        .or_else(|_| std::env::var("COMPUTERNAME"))
        .unwrap_or_else(|_| "KVMFlow Peer".into())
}

fn current_platform_name() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "linux"
    }
}

fn h264_annexb_contains_idr(data: &[u8]) -> bool {
    let mut i = 0;
    while i + 4 < data.len() {
        if data[i] == 0 && data[i + 1] == 0 {
            let hdr_idx = if data[i + 2] == 1 {
                i + 3
            } else if data[i + 2] == 0 && data[i + 3] == 1 {
                i + 4
            } else {
                i += 1;
                continue;
            };
            if hdr_idx < data.len() {
                let nalu_type = data[hdr_idx] & 0x1F;
                if matches!(nalu_type, 5 | 7) {
                    return true;
                }
            }
            i = hdr_idx + 1;
        } else {
            i += 1;
        }
    }
    false
}

/// Connects to an optional CrossDesk-style WSS signaling server so two peers behind NATs can
/// establish WebRTC P2P connections directly by `9-digit ID + password`.
pub fn connect_signaling(
    primary_lan_ip: &str,
    settings: WebRtcIceSettings,
    host_name: String,
    platform: String,
) -> Result<WebRtcHostStatus, String> {
    let url = settings.signaling_url.trim().to_string();
    if url.is_empty() {
        return Err("请先在「设置 → 远程连接」填写 WSS 信令服务器地址。".into());
    }
    disconnect_signaling();

    let rt = shared_tokio_runtime()?;
    let stop = Arc::new(AtomicBool::new(false));
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<String>();
    let pending_calls: Arc<
        Mutex<HashMap<String, oneshot::Sender<Result<P2pExchangePayload, String>>>>,
    > = Arc::new(Mutex::new(HashMap::new()));

    let stop_bg = Arc::clone(&stop);
    let out_tx_bg = out_tx.clone();
    let pending_bg = Arc::clone(&pending_calls);
    let settings_bg = settings.clone();
    let url_bg = url.clone();

    rt.spawn(async move {
        let Ok((ws_stream, _)) = connect_async(&url_bg).await else {
            if let Ok(mut g) = manager().lock() {
                if let Some(sig) = g.signaling.as_mut() {
                    sig.state = "error".into();
                    sig.detail = format!("连接信令服务失败: {url_bg}");
                }
            }
            return;
        };

        if let Ok(mut g) = manager().lock() {
            if let Some(sig) = g.signaling.as_mut() {
                sig.state = "ready".into();
                sig.detail = format!("已在线注册至信令服务（设备码 {}）", settings_bg.device_id);
            }
        }

        let (mut ws_write, mut ws_read) = ws_stream.split();
        let reg = serde_json::to_string(&SignalingEnvelope::Register {
            device_id: settings_bg.device_id.clone(),
            name: host_name.clone(),
            platform: platform.clone(),
        })
        .unwrap_or_default();
        let _ = ws_write.send(WsMessage::Text(reg.into())).await;

        loop {
            if stop_bg.load(Ordering::Relaxed) {
                break;
            }
            select! {
                text = out_rx.recv().fuse() => {
                    let Some(text) = text else { break; };
                    if ws_write.send(WsMessage::Text(text.into())).await.is_err() {
                        break;
                    }
                }
                msg = ws_read.next().fuse() => {
                    let Some(Ok(WsMessage::Text(text))) = msg else { break; };
                    let Ok(env) = serde_json::from_str::<SignalingEnvelope>(text.as_ref()) else {
                        continue;
                    };
                    match env {
                        SignalingEnvelope::Offer {
                            from_id,
                            request_id,
                            password,
                            payload,
                            ..
                        } => {
                            let pw_ok = settings_bg.access_password.trim().is_empty()
                                || password.trim() == settings_bg.access_password.trim();
                            if !pw_ok {
                                let reply = serde_json::to_string(&SignalingEnvelope::Answer {
                                    from_id: settings_bg.device_id.clone(),
                                    target_id: from_id,
                                    request_id,
                                    ok: false,
                                    error: Some("访问密码不正确".into()),
                                    payload: None,
                                }).unwrap_or_default();
                                let _ = out_tx_bg.send(reply);
                                continue;
                            }
                            let settings_call = settings_bg.clone();
                            let out_tx_call = out_tx_bg.clone();
                            let hn = host_name.clone();
                            let pl = platform.clone();
                            tokio::spawn(async move {
                                let (dc_tx, dc_rx) = mpsc::unbounded_channel();
                                let use_h264 = cfg!(target_os = "macos");
                                let res = build_peer_connection(
                                    &settings_call,
                                    use_h264,
                                    Arc::new(move |dc| {
                                        let _ = dc_tx.send(dc);
                                    }),
                                    Arc::new(|_| {}),
                                )
                                .await;
                                let Ok((runtime, mut gather_rx)) = res else {
                                    return;
                                };
                                if runtime.peer_connection.set_remote_description(payload.sdp).await.is_err() {
                                    return;
                                }
                                let Ok(answer) = runtime.peer_connection.create_answer(None).await else {
                                    return;
                                };
                                if runtime.peer_connection.set_local_description(answer).await.is_err() {
                                    return;
                                }
                                let _ = tokio::time::timeout(Duration::from_secs(5), gather_rx.recv()).await;
                                let Some(local_desc) = runtime.peer_connection.local_description().await else {
                                    return;
                                };
                                let reply = serde_json::to_string(&SignalingEnvelope::Answer {
                                    from_id: settings_call.device_id.clone(),
                                    target_id: from_id,
                                    request_id,
                                    ok: true,
                                    error: None,
                                    payload: Some(P2pExchangePayload {
                                        version: 1,
                                        device_id: settings_call.device_id.clone(),
                                        host_name: hn.clone(),
                                        platform: pl.clone(),
                                        codec: if use_h264 { "h264" } else { "jpeg" }.into(),
                                        sdp: local_desc,
                                    }),
                                }).unwrap_or_default();
                                let _ = out_tx_call.send(reply);

                                let stop_sess = Arc::new(AtomicBool::new(false));
                                drive_webrtc_host_session(
                                    runtime,
                                    stop_sess,
                                    settings_call.access_password.clone(),
                                    false,
                                    hn,
                                    pl,
                                    dc_rx,
                                    None,
                                    None,
                                    None,
                                ).await;
                            });
                        }
                        SignalingEnvelope::Answer {
                            request_id,
                            ok,
                            error,
                            payload,
                            ..
                        } => {
                            if let Some(tx) = pending_bg.lock().ok().and_then(|mut g| g.remove(&request_id)) {
                                if ok {
                                    if let Some(p) = payload {
                                        let _ = tx.send(Ok(p));
                                    } else {
                                        let _ = tx.send(Err("信令未返回有效应答".into()));
                                    }
                                } else {
                                    let _ = tx.send(Err(error.unwrap_or_else(|| "对方拒绝连接".into())));
                                }
                            }
                        }
                        SignalingEnvelope::Error { message } => {
                            if let Ok(mut g) = manager().lock() {
                                if let Some(sig) = g.signaling.as_mut() {
                                    sig.detail = message;
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
    });

    if let Ok(mut g) = manager().lock() {
        g.signaling = Some(SignalingClientSession {
            stop,
            state: "connecting".into(),
            detail: format!("正在连接信令 {url}..."),
            outbound_tx: out_tx,
            pending_calls,
        });
    }

    Ok(status(primary_lan_ip, &settings))
}

pub fn disconnect_signaling() {
    if let Ok(mut g) = manager().lock() {
        if let Some(prev) = g.signaling.take() {
            prev.stop.store(true, Ordering::Relaxed);
        }
    }
}

/// Controller connection via WSS Signaling using a CrossDesk/UU-style `9-digit ID + password`.
pub fn connect_via_signaling_id(
    target_device_id: String,
    password: String,
    settings: WebRtcIceSettings,
    requester_name: String,
) -> Result<RemoteViewerSessionInfo, String> {
    let target_clean: String = target_device_id
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();
    if target_clean.is_empty() {
        return Err("请输入对方的 9 位设备识别码。".into());
    }

    let (out_tx, pending_calls) = {
        let g = manager().lock().map_err(|_| "signaling lock poisoned".to_string())?;
        let sig = g
            .signaling
            .as_ref()
            .ok_or_else(|| "请先连接 WSS 信令服务器，或使用「免信令 P2P 连接码」进行穿透连接。".to_string())?;
        (sig.outbound_tx.clone(), Arc::clone(&sig.pending_calls))
    };

    let rt = shared_tokio_runtime()?;
    let request_id = generate_session_token();
    let (resp_tx, resp_rx) = oneshot::channel();
    if let Ok(mut guard) = pending_calls.lock() {
        guard.insert(request_id.clone(), resp_tx);
    }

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

    let feed_for_dc = Arc::clone(&feed);
    let feed_for_track = Arc::clone(&feed);
    let (input_dc_tx, mut input_dc_rx) = mpsc::unbounded_channel::<Arc<dyn DataChannel>>();
    let (ctrl_dc_tx, mut ctrl_dc_rx) = mpsc::unbounded_channel::<Arc<dyn DataChannel>>();

    let answer_payload = rt.block_on(async {
        let on_dc: Arc<dyn Fn(Arc<dyn DataChannel>) + Send + Sync> = Arc::new(|_| {});
        let on_track: Arc<dyn Fn(Arc<dyn TrackRemote>) + Send + Sync> = Arc::new(move |track| {
            let feed = Arc::clone(&feed_for_track);
            tokio::spawn(async move {
                let mut depacketizer = H264Packet::default();
                let mut au = Vec::<u8>::with_capacity(64 * 1024);
                let mut current_ts: Option<u32> = None;
                while let Some(evt) = track.poll().await {
                    if let TrackRemoteEvent::OnRtpPacket(pkt) = evt {
                        let ts = pkt.header.timestamp;
                        if current_ts.is_some() && current_ts != Some(ts) {
                            au.clear();
                        }
                        current_ts = Some(ts);
                        if let Ok(bytes) = depacketizer.depacketize(&pkt.payload) {
                            au.extend_from_slice(&bytes);
                        }
                        if pkt.header.marker && !au.is_empty() {
                            let is_key = h264_annexb_contains_idr(&au);
                            let pkt_bytes = encode_viewer_binary_frame(
                                EncodedCodec::H264,
                                1920,
                                1080,
                                (ts as u64) / 90,
                                is_key,
                                &au,
                            );
                            feed.push_encoded_packet(pkt_bytes);
                            au.clear();
                        }
                    }
                }
            });
        });

        let (mut runtime, mut gather_rx) =
            build_peer_connection(&settings, false, on_dc, on_track).await?;
        let input_dc = runtime
            .peer_connection
            .create_data_channel(
                "kvmflow-input",
                Some(RTCDataChannelInit {
                    ordered: false,
                    max_retransmits: Some(0),
                    ..Default::default()
                }),
            )
            .await
            .map_err(|e| format!("创建输入通道失败: {e}"))?;
        let ctrl_dc = runtime
            .peer_connection
            .create_data_channel("kvmflow-control", None)
            .await
            .map_err(|e| format!("创建控制通道失败: {e}"))?;
        let _video_dc = runtime
            .peer_connection
            .create_data_channel("kvmflow-video", None)
            .await
            .map_err(|e| format!("创建视频通道失败: {e}"))?;

        let _ = input_dc_tx.send(input_dc.clone());
        let _ = ctrl_dc_tx.send(ctrl_dc.clone());

        let offer = runtime
            .peer_connection
            .create_offer(None)
            .await
            .map_err(|e| format!("生成 Offer 失败: {e}"))?;
        runtime
            .peer_connection
            .set_local_description(offer)
            .await
            .map_err(|e| e.to_string())?;
        let _ = tokio::time::timeout(Duration::from_secs(5), gather_rx.recv()).await;
        let local_desc = runtime
            .peer_connection
            .local_description()
            .await
            .ok_or_else(|| "获取本地 ICE/SDP 失败".to_string())?;

        let envelope = serde_json::to_string(&SignalingEnvelope::Offer {
            from_id: settings.device_id.clone(),
            target_id: target_clean.clone(),
            request_id: request_id.clone(),
            password,
            payload: P2pExchangePayload {
                version: 1,
                device_id: settings.device_id.clone(),
                host_name: requester_name,
                platform: current_platform_name().into(),
                codec: "h264".into(),
                sdp: local_desc,
            },
        })
        .map_err(|e| e.to_string())?;
        out_tx
            .send(envelope)
            .map_err(|_| "信令连接已关闭".to_string())?;

        let ans = tokio::time::timeout(Duration::from_secs(12), resp_rx)
            .await
            .map_err(|_| "等待信令应答超时（对方可能未在线）".to_string())?
            .map_err(|_| "信令请求已取消".to_string())??;

        runtime
            .peer_connection
            .set_remote_description(ans.sdp.clone())
            .await
            .map_err(|e| format!("应用远端应答失败: {e}"))?;

        feed_for_dc.push_control_json(
            serde_json::json!({
                "type": "hello",
                "engine": "webrtc",
                "peerName": ans.host_name,
                "platform": ans.platform,
                "codec": ans.codec,
                "displays": [],
            })
            .to_string(),
            true,
        );

        let stop_bg = Arc::clone(&stop);
        let feed_bg = Arc::clone(&feed_for_dc);
        tokio::spawn(async move {
            let mut active_input = None;
            let mut active_ctrl = None;
            loop {
                if stop_bg.load(Ordering::Relaxed) {
                    break;
                }
                select! {
                    _ = runtime.closed_rx.recv().fuse() => break,
                    dc = input_dc_rx.recv().fuse() => {
                        if let Some(dc) = dc { active_input = Some(dc); }
                    }
                    dc = ctrl_dc_rx.recv().fuse() => {
                        if let Some(dc) = dc { active_ctrl = Some(dc); }
                    }
                    input = input_rx.recv().fuse() => {
                        let Some(input) = input else { break; };
                        if let Ok(json) = serde_json::to_string(&input) {
                            let target = active_input.as_ref().or(active_ctrl.as_ref());
                            if let Some(dc) = target {
                                let _ = dc.send_text(&json).await;
                            }
                        }
                    }
                }
            }
            feed_bg.stop();
            let _ = runtime.peer_connection.close().await;
        });

        Ok::<_, String>(ans)
    })?;

    Ok(register_viewer_session(
        feed,
        stop,
        answer_payload.host_name,
        "webrtc".into(),
        answer_payload.codec,
    ))
}

async fn serve_browser_webrtc_http(
    stream: TcpStream,
    expected_token: String,
    settings: WebRtcIceSettings,
    stop: Arc<AtomicBool>,
    viewer_count: Arc<AtomicUsize>,
) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream);
    let mut req_line = String::new();
    if reader.read_line(&mut req_line).await? == 0 {
        return Ok(());
    }
    let parts: Vec<&str> = req_line.split_whitespace().collect();
    if parts.len() < 2 {
        return Ok(());
    }
    let method = parts[0];
    let target = parts[1];
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    if extract_query_param(query, "token").as_deref() != Some(expected_token.as_str()) {
        let mut s = reader.into_inner();
        let _ = s
            .write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n")
            .await;
        return Ok(());
    }

    let mut content_length = 0_usize;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).await? == 0 {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            break;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            if k.eq_ignore_ascii_case("content-length") {
                content_length = v.trim().parse().unwrap_or(0);
            }
        }
    }

    if method == "POST" && path == "/webrtc/offer" {
        let mut body = vec![0_u8; content_length.min(512 * 1024)];
        reader.read_exact(&mut body).await?;
        let mut s = reader.into_inner();

        let Ok(offer) = serde_json::from_slice::<RTCSessionDescription>(&body) else {
            let _ = s
                .write_all(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n")
                .await;
            return Ok(());
        };

        let (dc_tx, dc_rx) = mpsc::unbounded_channel();
        let use_h264 = cfg!(target_os = "macos");
        match build_peer_connection(
            &settings,
            use_h264,
            Arc::new(move |dc| {
                let _ = dc_tx.send(dc);
            }),
            Arc::new(|_| {}),
        )
        .await
        {
            Ok((runtime, mut gather_rx)) => {
                if runtime
                    .peer_connection
                    .set_remote_description(offer)
                    .await
                    .is_err()
                {
                    let _ = s
                        .write_all(b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\n\r\n")
                        .await;
                    return Ok(());
                }
                let Ok(answer) = runtime.peer_connection.create_answer(None).await else {
                    let _ = s
                        .write_all(b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\n\r\n")
                        .await;
                    return Ok(());
                };
                let _ = runtime.peer_connection.set_local_description(answer).await;
                let _ = tokio::time::timeout(Duration::from_secs(3), gather_rx.recv()).await;
                let answer_json = runtime
                    .peer_connection
                    .local_description()
                    .await
                    .and_then(|d| serde_json::to_vec(&d).ok())
                    .unwrap_or_default();

                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nCache-Control: no-store\r\n\r\n",
                    answer_json.len()
                );
                s.write_all(resp.as_bytes()).await?;
                s.write_all(&answer_json).await?;

                let pw = settings.access_password.clone();
                let vc = Arc::clone(&viewer_count);
                tokio::spawn(async move {
                    drive_webrtc_host_session(
                        runtime,
                        stop,
                        pw,
                        false,
                        requester_name_fallback(),
                        current_platform_name().into(),
                        dc_rx,
                        None,
                        None,
                        Some(vc),
                    )
                    .await;
                });
            }
            Err(_) => {
                let _ = s
                    .write_all(b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\n\r\n")
                    .await;
            }
        }
        return Ok(());
    }

    let html = webrtc_browser_viewer_html(&expected_token, !settings.access_password.trim().is_empty());
    let mut s = reader.into_inner();
    let header = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\n\r\n",
        html.len()
    );
    s.write_all(header.as_bytes()).await?;
    s.write_all(html.as_bytes()).await?;
    Ok(())
}

fn webrtc_browser_viewer_html(token: &str, _has_pw: bool) -> String {
    format!(
        r##"<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no" />
<title>KVMFlow WebRTC 远程桌面</title>
<style>
  html,body{{margin:0;height:100%;background:#070a10;color:#eef2ff;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;overflow:hidden;}}
  .bar{{position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:20;display:flex;gap:8px;align-items:center;padding:6px 12px;border-radius:999px;background:rgba(16,22,36,.82);backdrop-filter:blur(12px);border:1px solid rgba(255,255,255,.14);font-size:12px;}}
  .dot{{width:8px;height:8px;border-radius:50%;background:#f59e0b;}}
  .dot.ok{{background:#22c55e;}}
  button{{border:0;border-radius:999px;padding:4px 10px;background:rgba(255,255,255,.12);color:#fff;cursor:pointer;font-size:12px;}}
  #stage{{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;}}
  video,canvas{{max-width:100vw;max-height:100vh;width:auto;height:auto;object-fit:contain;touch-action:none;user-select:none;}}
  canvas{{display:none;}}
</style>
</head>
<body>
<div class="bar"><span class="dot" id="dot"></span><span id="status">WebRTC P2P 握手中...</span><button id="fs">全屏</button></div>
<div id="stage"><video id="video" autoplay playsinline muted></video><canvas id="canvas"></canvas></div>
<script>
const token={token_json};
const video=document.getElementById('video');
const canvas=document.getElementById('canvas');
const ctx=canvas.getContext('2d');
const dot=document.getElementById('dot');
const statusEl=document.getElementById('status');
document.getElementById('fs').onclick=()=>document.documentElement.requestFullscreen?.();
(async()=>{{
  const pc=new RTCPeerConnection({{iceServers:[{{urls:'stun:stun.l.google.com:19302'}}]}});
  pc.addTransceiver('video',{{direction:'recvonly'}});
  const inputDc=pc.createDataChannel('kvmflow-input',{{ordered:false,maxRetransmits:0}});
  const ctrlDc=pc.createDataChannel('kvmflow-control');
  const videoDc=pc.createDataChannel('kvmflow-video');
  pc.ontrack=(e)=>{{video.srcObject=e.streams[0]||new MediaStream([e.track]);video.style.display='block';canvas.style.display='none';}};
  const frames=new Map();
  videoDc.binaryType='arraybuffer';
  ctrlDc.onmessage=(e)=>{{
    try{{const m=JSON.parse(e.data);if(m.type==='frameHeader'){{frames.clear();frames.set(m.frameId,{{total:m.totalChunks,chunks:new Array(m.totalChunks)}});}}}}catch{{}}
  }};
  videoDc.onmessage=async(e)=>{{
    const buf=new Uint8Array(e.data);if(buf.length<=6)return;
    const fid=(buf[0]<<24)|(buf[1]<<16)|(buf[2]<<8)|buf[3];
    const idx=(buf[4]<<8)|buf[5];
    const entry=frames.get(fid);if(!entry)return;
    entry.chunks[idx]=buf.slice(6);
    if(entry.chunks.filter(Boolean).length===entry.total){{
      const blob=new Blob(entry.chunks,{{type:'image/jpeg'}});frames.delete(fid);
      const bmp=await createImageBitmap(blob);
      canvas.width=bmp.width;canvas.height=bmp.height;ctx.drawImage(bmp,0,0);bmp.close();
      video.style.display='none';canvas.style.display='block';
    }}
  }};
  pc.onconnectionstatechange=()=>{{
    const ok=pc.connectionState==='connected';
    dot.classList.toggle('ok',ok);
    statusEl.textContent=ok?'WebRTC 已连接 (H.264 / 低延迟)':'状态: '+pc.connectionState;
  }};
  const send=(o)=>{{if(inputDc.readyState==='open')inputDc.send(JSON.stringify(o));}};
  const surface=document.getElementById('stage');
  const norm=(ev)=>{{
    const el=video.style.display!=='none'?video:canvas;
    const r=el.getBoundingClientRect();if(!r.width||!r.height)return null;
    return{{x:Math.max(0,Math.min(1,(ev.clientX-r.left)/r.width)),y:Math.max(0,Math.min(1,(ev.clientY-r.top)/r.height))}};
  }};
  let btn=-1;
  surface.onpointermove=(e)=>{{const p=norm(e);if(p)send({{type:'pointer',kind:btn>=0?3:0,x:p.x,y:p.y,button:Math.max(0,btn)}});}};
  surface.onpointerdown=(e)=>{{btn=e.button;const p=norm(e);if(p)send({{type:'pointer',kind:1,x:p.x,y:p.y,button:e.button}});}};
  surface.onpointerup=(e)=>{{const p=norm(e);if(p)send({{type:'pointer',kind:2,x:p.x,y:p.y,button:e.button}});btn=-1;}};
  surface.onwheel=(e)=>{{e.preventDefault();const p=norm(e);if(p)send({{type:'pointer',kind:4,x:p.x,y:p.y,deltaX:Math.round(-e.deltaX),deltaY:Math.round(-e.deltaY)}});}};
  surface.oncontextmenu=(e)=>e.preventDefault();
  window.onkeydown=(e)=>{{e.preventDefault();send({{type:'key',code:e.code,key:e.key,down:true}});}};
  window.onkeyup=(e)=>{{e.preventDefault();send({{type:'key',code:e.code,key:e.key,down:false}});}};

  const offer=await pc.createOffer();
  await pc.setLocalDescription(offer);
  await new Promise((res)=>{{
    if(pc.iceGatheringState==='complete')return res();
    const timer=setTimeout(res,2500);
    pc.onicegatheringstatechange=()=>{{if(pc.iceGatheringState==='complete'){{clearTimeout(timer);res();}}}};
  }});
  const resp=await fetch('/webrtc/offer?token='+encodeURIComponent(token),{{method:'POST',headers:{{'Content-Type':'application/json'}},body:JSON.stringify(pc.localDescription)}});
  const answer=await resp.json();
  await pc.setRemoteDescription(answer);
}})();
</script>
</body>
</html>"##,
        token_json = serde_json::to_string(token).unwrap_or_else(|_| "\"\"".into())
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn h264_annexb_idr_detection_handles_3_and_4_byte_start_codes() {
        assert!(h264_annexb_contains_idr(&[0, 0, 0, 1, 0x67, 0x42, 0, 0, 0, 1, 0x65]));
        assert!(h264_annexb_contains_idr(&[0, 0, 1, 0x65, 0x88]));
        assert!(!h264_annexb_contains_idr(&[0, 0, 0, 1, 0x41, 0x9A]));
    }

    #[test]
    fn ice_server_builder_includes_default_stun_and_optional_turn() {
        let mut settings = WebRtcIceSettings::default();
        assert_eq!(build_ice_servers(&settings).len(), 1);
        settings.turn_url = "turn:turn.example.com:3478".into();
        settings.turn_username = "u".into();
        settings.turn_password = "p".into();
        let servers = build_ice_servers(&settings);
        assert_eq!(servers.len(), 2);
        assert_eq!(servers[1].username, "u");
    }
}
