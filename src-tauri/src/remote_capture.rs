use serde::{Deserialize, Serialize};
#[cfg(target_os = "windows")]
use std::sync::atomic::{AtomicBool, Ordering};
use std::{
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum EncodedCodec {
    Jpeg,
    H264,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CapturableDisplay {
    pub id: u32,
    pub name: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub is_primary: bool,
}

#[derive(Debug, Clone)]
pub struct CapturedFrame {
    pub codec: EncodedCodec,
    pub width: u32,
    pub height: u32,
    pub timestamp_ms: u64,
    pub keyframe: bool,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct RemoteCaptureOptions {
    pub display_id: u32,
    pub max_width: u32,
    pub fps: u32,
    pub jpeg_quality: f64,
    pub h264_bitrate_kbps: u32,
    pub emit_jpeg: bool,
    pub emit_h264: bool,
}

impl Default for RemoteCaptureOptions {
    fn default() -> Self {
        Self {
            display_id: 0,
            max_width: 1920,
            fps: 30,
            jpeg_quality: 0.72,
            h264_bitrate_kbps: 4500,
            emit_jpeg: true,
            emit_h264: false,
        }
    }
}

impl RemoteCaptureOptions {
    pub fn normalized(mut self) -> Self {
        self.max_width = self.max_width.clamp(640, 3840);
        self.fps = self.fps.clamp(10, 60);
        self.jpeg_quality = self.jpeg_quality.clamp(0.25, 0.95);
        self.h264_bitrate_kbps = self.h264_bitrate_kbps.clamp(500, 25_000);
        self
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum RemoteInputMessage {
    Pointer {
        kind: u32,
        #[serde(alias = "x")]
        norm_x: f64,
        #[serde(alias = "y")]
        norm_y: f64,
        #[serde(default)]
        button: i32,
        #[serde(default, alias = "deltaX")]
        delta_x: i32,
        #[serde(default, alias = "deltaY")]
        delta_y: i32,
    },
    Key {
        code: String,
        #[serde(default)]
        key: String,
        down: bool,
    },
    Text {
        text: String,
    },
    SecureAttention,
    SwitchDisplay {
        display_id: u32,
    },
    RequestKeyframe,
    Ping {
        sent_ms: u64,
    },
}

pub type FrameConsumer = Arc<dyn Fn(CapturedFrame) + Send + Sync + 'static>;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[cfg(any(target_os = "windows", test))]
pub fn normalize_point_in_bounds(
    bounds: (i32, i32, i32, i32),
    norm_x: f64,
    norm_y: f64,
) -> (i32, i32) {
    let (ox, oy, w, h) = bounds;
    let nx = norm_x.clamp(0.0, 1.0);
    let ny = norm_y.clamp(0.0, 1.0);
    let x = ox + (nx * (w.max(1) as f64)).round() as i32;
    let y = oy + (ny * (h.max(1) as f64)).round() as i32;
    (x, y)
}

pub fn dom_code_to_mac_keycode(code: &str) -> Option<u16> {
    Some(match code {
        "KeyA" => 0,
        "KeyS" => 1,
        "KeyD" => 2,
        "KeyF" => 3,
        "KeyH" => 4,
        "KeyG" => 5,
        "KeyZ" => 6,
        "KeyX" => 7,
        "KeyC" => 8,
        "KeyV" => 9,
        "KeyB" => 11,
        "KeyQ" => 12,
        "KeyW" => 13,
        "KeyE" => 14,
        "KeyR" => 15,
        "KeyY" => 16,
        "KeyT" => 17,
        "Digit1" => 18,
        "Digit2" => 19,
        "Digit3" => 20,
        "Digit4" => 21,
        "Digit6" => 22,
        "Digit5" => 23,
        "Equal" => 24,
        "Digit9" => 25,
        "Digit7" => 26,
        "Minus" => 27,
        "Digit8" => 28,
        "Digit0" => 29,
        "BracketRight" => 30,
        "KeyO" => 31,
        "KeyU" => 32,
        "BracketLeft" => 33,
        "KeyI" => 34,
        "KeyP" => 35,
        "Enter" | "NumpadEnter" => 36,
        "KeyL" => 37,
        "KeyJ" => 38,
        "Quote" => 39,
        "KeyK" => 40,
        "Semicolon" => 41,
        "Backslash" => 42,
        "Comma" => 43,
        "Slash" => 44,
        "KeyN" => 45,
        "KeyM" => 46,
        "Period" => 47,
        "Tab" => 48,
        "Space" => 49,
        "Backquote" => 50,
        "Backspace" => 51,
        "Escape" => 53,
        "MetaRight" => 54,
        "MetaLeft" => 55,
        "ShiftLeft" => 56,
        "CapsLock" => 57,
        "AltLeft" => 58,
        "ControlLeft" => 59,
        "ShiftRight" => 60,
        "AltRight" => 61,
        "ControlRight" => 62,
        "F1" => 122,
        "F2" => 120,
        "F3" => 99,
        "F4" => 118,
        "F5" => 96,
        "F6" => 97,
        "F7" => 98,
        "F8" => 100,
        "F9" => 101,
        "F10" => 109,
        "F11" => 103,
        "F12" => 111,
        "Home" => 115,
        "PageUp" => 116,
        "Delete" => 117,
        "End" => 119,
        "PageDown" => 121,
        "ArrowLeft" => 123,
        "ArrowRight" => 124,
        "ArrowDown" => 125,
        "ArrowUp" => 126,
        _ => return None,
    })
}

#[cfg(any(target_os = "windows", test))]
pub fn dom_code_to_windows_vk(code: &str) -> Option<u16> {
    Some(match code {
        "Backspace" => 0x08,
        "Tab" => 0x09,
        "Enter" | "NumpadEnter" => 0x0D,
        "ShiftLeft" | "ShiftRight" => 0x10,
        "ControlLeft" | "ControlRight" => 0x11,
        "AltLeft" | "AltRight" => 0x12,
        "CapsLock" => 0x14,
        "Escape" => 0x1B,
        "Space" => 0x20,
        "PageUp" => 0x21,
        "PageDown" => 0x22,
        "End" => 0x23,
        "Home" => 0x24,
        "ArrowLeft" => 0x25,
        "ArrowUp" => 0x26,
        "ArrowRight" => 0x27,
        "ArrowDown" => 0x28,
        "Insert" => 0x2D,
        "Delete" => 0x2E,
        "Digit0" => 0x30,
        "Digit1" => 0x31,
        "Digit2" => 0x32,
        "Digit3" => 0x33,
        "Digit4" => 0x34,
        "Digit5" => 0x35,
        "Digit6" => 0x36,
        "Digit7" => 0x37,
        "Digit8" => 0x38,
        "Digit9" => 0x39,
        "KeyA" => 0x41,
        "KeyB" => 0x42,
        "KeyC" => 0x43,
        "KeyD" => 0x44,
        "KeyE" => 0x45,
        "KeyF" => 0x46,
        "KeyG" => 0x47,
        "KeyH" => 0x48,
        "KeyI" => 0x49,
        "KeyJ" => 0x4A,
        "KeyK" => 0x4B,
        "KeyL" => 0x4C,
        "KeyM" => 0x4D,
        "KeyN" => 0x4E,
        "KeyO" => 0x4F,
        "KeyP" => 0x50,
        "KeyQ" => 0x51,
        "KeyR" => 0x52,
        "KeyS" => 0x53,
        "KeyT" => 0x54,
        "KeyU" => 0x55,
        "KeyV" => 0x56,
        "KeyW" => 0x57,
        "KeyX" => 0x58,
        "KeyY" => 0x59,
        "KeyZ" => 0x5A,
        "MetaLeft" => 0x5B,
        "MetaRight" => 0x5C,
        "F1" => 0x70,
        "F2" => 0x71,
        "F3" => 0x72,
        "F4" => 0x73,
        "F5" => 0x74,
        "F6" => 0x75,
        "F7" => 0x76,
        "F8" => 0x77,
        "F9" => 0x78,
        "F10" => 0x79,
        "F11" => 0x7A,
        "F12" => 0x7B,
        "Semicolon" => 0xBA,
        "Equal" => 0xBB,
        "Comma" => 0xBC,
        "Minus" => 0xBD,
        "Period" => 0xBE,
        "Slash" => 0xBF,
        "Backquote" => 0xC0,
        "BracketLeft" => 0xDB,
        "Backslash" => 0xDC,
        "BracketRight" => 0xDD,
        "Quote" => 0xDE,
        _ => return None,
    })
}

#[cfg(target_os = "macos")]
mod platform {
    use super::*;
    use core_graphics::display::CGDisplay;
    use std::ffi::{c_char, c_void, CStr, CString};

    type JpegCallback = extern "C" fn(*const u8, usize, u32, u32, *mut c_void);
    type H264Callback = extern "C" fn(*const u8, usize, u32, u32, bool, u64, *mut c_void);

    extern "C" {
        fn kvmflow_display_capture_start(
            display_id: u32,
            max_width: u32,
            target_fps: u32,
            jpeg_quality: f64,
            h264_bitrate_kbps: u32,
            on_jpeg: Option<JpegCallback>,
            on_h264: Option<H264Callback>,
            ctx: *mut c_void,
            err_buf: *mut c_char,
            err_len: usize,
        ) -> *mut c_void;
        fn kvmflow_vdisplay_stop(handle: *mut c_void);
        fn kvmflow_display_capture_request_keyframe(handle: *mut c_void);
        fn kvmflow_vdisplay_inject_pointer(
            handle: *mut c_void,
            kind: u32,
            norm_x: f64,
            norm_y: f64,
            button: i32,
            delta_x: i32,
            delta_y: i32,
        );
        fn kvmflow_vdisplay_inject_text(handle: *mut c_void, utf8_text: *const c_char);
        fn kvmflow_display_inject_key(handle: *mut c_void, mac_keycode: u16, down: bool);
    }

    struct CallbackBox {
        consumer: FrameConsumer,
    }

    extern "C" fn on_jpeg(
        bytes: *const u8,
        len: usize,
        width: u32,
        height: u32,
        ctx: *mut c_void,
    ) {
        if bytes.is_null() || len == 0 || ctx.is_null() {
            return;
        }
        let state = unsafe { &*(ctx as *const CallbackBox) };
        let data = unsafe { std::slice::from_raw_parts(bytes, len) }.to_vec();
        (state.consumer)(CapturedFrame {
            codec: EncodedCodec::Jpeg,
            width,
            height,
            timestamp_ms: now_ms(),
            keyframe: true,
            data,
        });
    }

    extern "C" fn on_h264(
        bytes: *const u8,
        len: usize,
        width: u32,
        height: u32,
        is_keyframe: bool,
        pts_ms: u64,
        ctx: *mut c_void,
    ) {
        if bytes.is_null() || len == 0 || ctx.is_null() {
            return;
        }
        let state = unsafe { &*(ctx as *const CallbackBox) };
        let data = unsafe { std::slice::from_raw_parts(bytes, len) }.to_vec();
        (state.consumer)(CapturedFrame {
            codec: EncodedCodec::H264,
            width,
            height,
            timestamp_ms: if pts_ms > 0 { pts_ms } else { now_ms() },
            keyframe: is_keyframe,
            data,
        });
    }

    pub struct Session {
        native_handle: usize,
        callback_ptr: usize,
    }

    impl Session {
        pub fn start(
            options: RemoteCaptureOptions,
            consumer: FrameConsumer,
        ) -> Result<Self, String> {
            let options = options.normalized();
            let cb_box = Box::new(CallbackBox { consumer });
            let cb_ptr = Box::into_raw(cb_box);
            let mut err_buf = vec![0_u8; 512];
            let jpeg_cb: Option<JpegCallback> = if options.emit_jpeg {
                Some(on_jpeg)
            } else {
                None
            };
            let h264_cb: Option<H264Callback> = if options.emit_h264 {
                Some(on_h264)
            } else {
                None
            };

            let handle = unsafe {
                kvmflow_display_capture_start(
                    options.display_id,
                    options.max_width,
                    options.fps,
                    options.jpeg_quality,
                    options.h264_bitrate_kbps,
                    jpeg_cb,
                    h264_cb,
                    cb_ptr as *mut c_void,
                    err_buf.as_mut_ptr() as *mut c_char,
                    err_buf.len(),
                )
            };

            if handle.is_null() {
                unsafe {
                    drop(Box::from_raw(cb_ptr));
                }
                let err = unsafe { CStr::from_ptr(err_buf.as_ptr() as *const c_char) }
                    .to_string_lossy()
                    .trim()
                    .to_string();
                return Err(if err.is_empty() {
                    "启动 macOS 屏幕采集失败。".into()
                } else {
                    err
                });
            }

            Ok(Self {
                native_handle: handle as usize,
                callback_ptr: cb_ptr as usize,
            })
        }

        #[allow(dead_code)]
    pub fn request_keyframe(&self) {
            if self.native_handle != 0 {
                unsafe { kvmflow_display_capture_request_keyframe(self.native_handle as *mut c_void) };
            }
        }

        pub fn inject_input(&self, msg: &RemoteInputMessage) {
            if self.native_handle == 0 {
                return;
            }
            let handle = self.native_handle as *mut c_void;
            match msg {
                RemoteInputMessage::Pointer {
                    kind,
                    norm_x,
                    norm_y,
                    button,
                    delta_x,
                    delta_y,
                } => unsafe {
                    kvmflow_vdisplay_inject_pointer(
                        handle, *kind, *norm_x, *norm_y, *button, *delta_x, *delta_y,
                    );
                },
                RemoteInputMessage::Key { code, key, down } => {
                    if let Some(keycode) = dom_code_to_mac_keycode(code) {
                        unsafe { kvmflow_display_inject_key(handle, keycode, *down) };
                    } else if *down && !key.is_empty() && key.chars().count() == 1 {
                        if let Ok(c_text) = CString::new(key.as_str()) {
                            unsafe { kvmflow_vdisplay_inject_text(handle, c_text.as_ptr()) };
                        }
                    }
                }
                RemoteInputMessage::Text { text } => {
                    if let Ok(c_text) = CString::new(text.as_str()) {
                        unsafe { kvmflow_vdisplay_inject_text(handle, c_text.as_ptr()) };
                    }
                }
                RemoteInputMessage::RequestKeyframe => self.request_keyframe(),
                RemoteInputMessage::SecureAttention
                | RemoteInputMessage::SwitchDisplay { .. }
                | RemoteInputMessage::Ping { .. } => {}
            }
        }
    }

    impl Drop for Session {
        fn drop(&mut self) {
            if self.native_handle != 0 {
                unsafe { kvmflow_vdisplay_stop(self.native_handle as *mut c_void) };
                self.native_handle = 0;
            }
            if self.callback_ptr != 0 {
                unsafe {
                    drop(Box::from_raw(self.callback_ptr as *mut CallbackBox));
                }
                self.callback_ptr = 0;
            }
        }
    }

    pub fn list_displays() -> Vec<CapturableDisplay> {
        let Ok(ids) = CGDisplay::active_displays() else {
            return Vec::new();
        };
        ids.into_iter()
            .enumerate()
            .map(|(index, id)| {
                let d = CGDisplay::new(id);
                let bounds = d.bounds();
                CapturableDisplay {
                    id,
                    name: if d.is_main() {
                        format!("主显示器 #{}", index + 1)
                    } else {
                        format!("显示器 #{}", index + 1)
                    },
                    x: bounds.origin.x.round() as i32,
                    y: bounds.origin.y.round() as i32,
                    width: bounds.size.width.max(1.0).round() as u32,
                    height: bounds.size.height.max(1.0).round() as u32,
                    is_primary: d.is_main(),
                }
            })
            .collect()
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use super::*;
    use crate::shared_input::MouseButton;
    use crate::windows_input;
    use image::codecs::jpeg::JpegEncoder;
    use image::ColorType;
    use std::hash::{Hash, Hasher};
    use std::thread::{self, JoinHandle};
    use std::time::{Duration, Instant};
    use windows_sys::core::BOOL;
    use windows_sys::Win32::Foundation::{LPARAM, RECT};
    use windows_sys::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject,
        EnumDisplayMonitors, GetDC, GetDIBits, GetMonitorInfoW, ReleaseDC, SelectObject,
        BITMAPINFO, BITMAPINFOHEADER, BI_RGB, CAPTUREBLT, DIB_RGB_COLORS, HDC, HMONITOR,
        MONITORINFOEXW, SRCCOPY,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::MONITORINFOF_PRIMARY;

    unsafe extern "system" fn enum_monitor_cb(
        monitor: HMONITOR,
        _hdc: HDC,
        _rect: *mut RECT,
        data: LPARAM,
    ) -> BOOL {
        let displays = &mut *(data as *mut Vec<CapturableDisplay>);
        let mut info: MONITORINFOEXW = std::mem::zeroed();
        info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        if GetMonitorInfoW(monitor, &mut info as *mut MONITORINFOEXW as *mut _) != 0 {
            let r = info.monitorInfo.rcMonitor;
            let len = info
                .szDevice
                .iter()
                .position(|c| *c == 0)
                .unwrap_or(info.szDevice.len());
            let name = String::from_utf16_lossy(&info.szDevice[..len]);
            let index = displays.len() as u32 + 1;
            displays.push(CapturableDisplay {
                id: index,
                name: if name.trim().is_empty() {
                    format!("显示器 #{index}")
                } else {
                    name
                },
                x: r.left,
                y: r.top,
                width: (r.right - r.left).max(1) as u32,
                height: (r.bottom - r.top).max(1) as u32,
                is_primary: (info.monitorInfo.dwFlags & MONITORINFOF_PRIMARY) != 0,
            });
        }
        1
    }

    pub fn list_displays() -> Vec<CapturableDisplay> {
        let mut displays = Vec::new();
        unsafe {
            EnumDisplayMonitors(
                std::ptr::null_mut(),
                std::ptr::null(),
                Some(enum_monitor_cb),
                &mut displays as *mut Vec<CapturableDisplay> as LPARAM,
            );
        }
        displays
    }

    fn resolve_bounds(display_id: u32) -> (i32, i32, i32, i32) {
        let displays = list_displays();
        let target = displays
            .iter()
            .find(|d| d.id == display_id)
            .or_else(|| displays.iter().find(|d| d.is_primary))
            .or_else(|| displays.first());
        if let Some(d) = target {
            (d.x, d.y, d.width as i32, d.height as i32)
        } else {
            (0, 0, 1920, 1080)
        }
    }

    pub struct Session {
        stop: Arc<AtomicBool>,
        worker: Option<JoinHandle<()>>,
        bounds: (i32, i32, i32, i32),
    }

    impl Session {
        pub fn start(
            options: RemoteCaptureOptions,
            consumer: FrameConsumer,
        ) -> Result<Self, String> {
            let options = options.normalized();
            let bounds = resolve_bounds(options.display_id);
            let stop = Arc::new(AtomicBool::new(false));
            let stop_worker = Arc::clone(&stop);

            let worker = thread::spawn(move || {
                capture_loop(bounds, options, stop_worker, consumer);
            });

            Ok(Self {
                stop,
                worker: Some(worker),
                bounds,
            })
        }

        #[allow(dead_code)]
    pub fn request_keyframe(&self) {}

        pub fn inject_input(&self, msg: &RemoteInputMessage) {
            match msg {
                RemoteInputMessage::Pointer {
                    kind,
                    norm_x,
                    norm_y,
                    button,
                    delta_x,
                    delta_y,
                } => {
                    let (x, y) = normalize_point_in_bounds(self.bounds, *norm_x, *norm_y);
                    let mouse_button = match button {
                        1 => MouseButton::Middle,
                        2 => MouseButton::Right,
                        _ => MouseButton::Left,
                    };
                    match *kind {
                        0 => windows_input::inject_mouse_move(x, y, None),
                        1 => {
                            let _ = windows_input::inject_mouse_button(mouse_button, true, x, y);
                        }
                        2 => {
                            let _ = windows_input::inject_mouse_button(mouse_button, false, x, y);
                        }
                        3 => windows_input::inject_mouse_move(x, y, Some(mouse_button)),
                        4 => {
                            let _ = windows_input::inject_scroll(*delta_x, *delta_y);
                        }
                        _ => {}
                    }
                }
                RemoteInputMessage::Key { code, .. } => {
                    if let RemoteInputMessage::Key { down, .. } = msg {
                        if let Some(vk) = dom_code_to_windows_vk(code) {
                            let _ = windows_input::inject_key(vk, *down);
                        }
                    }
                }
                RemoteInputMessage::SecureAttention => {
                    let _ = windows_input::send_secure_attention();
                }
                RemoteInputMessage::Text { .. }
                | RemoteInputMessage::SwitchDisplay { .. }
                | RemoteInputMessage::RequestKeyframe
                | RemoteInputMessage::Ping { .. } => {}
            }
        }
    }

    impl Drop for Session {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::Relaxed);
            if let Some(worker) = self.worker.take() {
                let _ = worker.join();
            }
        }
    }

    fn capture_loop(
        bounds: (i32, i32, i32, i32),
        options: RemoteCaptureOptions,
        stop: Arc<AtomicBool>,
        consumer: FrameConsumer,
    ) {
        let (ox, oy, w, h) = bounds;
        let interval = Duration::from_millis((1000 / options.fps.max(1)) as u64);
        let quality = (options.jpeg_quality * 100.0).round().clamp(25.0, 95.0) as u8;
        let mut last_hash: Option<u64> = None;
        let mut last_emit = Instant::now() - Duration::from_secs(10);

        while !stop.load(Ordering::Relaxed) {
            let tick_started = Instant::now();
            if let Some((out_w, out_h, rgb)) = capture_gdi_rgb(ox, oy, w, h, options.max_width) {
                let mut hasher = std::collections::hash_map::DefaultHasher::new();
                rgb.hash(&mut hasher);
                let hash = hasher.finish();
                if last_hash != Some(hash) || last_emit.elapsed() >= Duration::from_millis(1500) {
                    let mut jpeg = Vec::with_capacity((out_w * out_h / 6) as usize);
                    let mut encoder = JpegEncoder::new_with_quality(&mut jpeg, quality);
                    if encoder
                        .encode(&rgb, out_w, out_h, ColorType::Rgb8.into())
                        .is_ok()
                        && !jpeg.is_empty()
                    {
                        last_hash = Some(hash);
                        last_emit = Instant::now();
                        consumer(CapturedFrame {
                            codec: EncodedCodec::Jpeg,
                            width: out_w,
                            height: out_h,
                            timestamp_ms: now_ms(),
                            keyframe: true,
                            data: jpeg,
                        });
                    }
                }
            }
            let elapsed = tick_started.elapsed();
            if elapsed < interval {
                thread::sleep(interval - elapsed);
            }
        }
    }

    fn capture_gdi_rgb(
        ox: i32,
        oy: i32,
        src_w: i32,
        src_h: i32,
        max_width: u32,
    ) -> Option<(u32, u32, Vec<u8>)> {
        if src_w <= 0 || src_h <= 0 {
            return None;
        }
        unsafe {
            let screen_dc = GetDC(std::ptr::null_mut());
            if screen_dc.is_null() {
                return None;
            }
            let mem_dc = CreateCompatibleDC(screen_dc);
            if mem_dc.is_null() {
                ReleaseDC(std::ptr::null_mut(), screen_dc);
                return None;
            }
            let bitmap = CreateCompatibleBitmap(screen_dc, src_w, src_h);
            if bitmap.is_null() {
                DeleteDC(mem_dc);
                ReleaseDC(std::ptr::null_mut(), screen_dc);
                return None;
            }
            let prev = SelectObject(mem_dc, bitmap);
            let copied = BitBlt(mem_dc, 0, 0, src_w, src_h, screen_dc, ox, oy, SRCCOPY | CAPTUREBLT);
            if copied == 0 {
                SelectObject(mem_dc, prev);
                DeleteObject(bitmap);
                DeleteDC(mem_dc);
                ReleaseDC(std::ptr::null_mut(), screen_dc);
                return None;
            }

            let mut bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: src_w,
                    biHeight: -src_h,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB,
                    biSizeImage: 0,
                    biXPelsPerMeter: 0,
                    biYPelsPerMeter: 0,
                    biClrUsed: 0,
                    biClrImportant: 0,
                },
                bmiColors: [std::mem::zeroed(); 1],
            };
            let mut bgra = vec![0_u8; (src_w as usize) * (src_h as usize) * 4];
            let lines = GetDIBits(
                mem_dc,
                bitmap,
                0,
                src_h as u32,
                bgra.as_mut_ptr() as *mut _,
                &mut bmi,
                DIB_RGB_COLORS,
            );
            SelectObject(mem_dc, prev);
            DeleteObject(bitmap);
            DeleteDC(mem_dc);
            ReleaseDC(std::ptr::null_mut(), screen_dc);

            if lines == 0 {
                return None;
            }

            let sw = src_w as u32;
            let sh = src_h as u32;
            let (out_w, out_h) = if sw > max_width {
                let oh = ((sh as u64 * max_width as u64) / sw as u64).max(2) as u32;
                (max_width & !1, oh & !1)
            } else {
                (sw, sh)
            };

            let mut rgb = Vec::with_capacity((out_w as usize) * (out_h as usize) * 3);
            for y in 0..out_h {
                let sy = ((y as u64 * sh as u64) / out_h as u64) as usize;
                for x in 0..out_w {
                    let sx = ((x as u64 * sw as u64) / out_w as u64) as usize;
                    let idx = (sy * sw as usize + sx) * 4;
                    rgb.push(bgra[idx + 2]);
                    rgb.push(bgra[idx + 1]);
                    rgb.push(bgra[idx]);
                }
            }
            Some((out_w, out_h, rgb))
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod platform {
    use super::*;

    pub struct Session;

    impl Session {
        pub fn start(
            _options: RemoteCaptureOptions,
            _consumer: FrameConsumer,
        ) -> Result<Self, String> {
            Err("当前桌面平台暂未实现屏幕画面捕获，目前支持 macOS 与 Windows 作为被控端。".into())
        }

        #[allow(dead_code)]
    pub fn request_keyframe(&self) {}

        pub fn inject_input(&self, _msg: &RemoteInputMessage) {}
    }

    pub fn list_displays() -> Vec<CapturableDisplay> {
        Vec::new()
    }
}

pub struct ScreenCaptureSession(platform::Session);

impl ScreenCaptureSession {
    pub fn start(options: RemoteCaptureOptions, consumer: FrameConsumer) -> Result<Self, String> {
        platform::Session::start(options, consumer).map(Self)
    }

    #[allow(dead_code)]
    pub fn request_keyframe(&self) {
        self.0.request_keyframe();
    }

    pub fn inject_input(&self, msg: &RemoteInputMessage) {
        self.0.inject_input(msg);
    }
}

pub fn list_capturable_displays() -> Vec<CapturableDisplay> {
    platform::list_displays()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_point_clamps_within_display_bounds() {
        assert_eq!(normalize_point_in_bounds((100, 200, 1920, 1080), 0.5, 0.5), (1060, 740));
        assert_eq!(normalize_point_in_bounds((100, 200, 1920, 1080), -0.2, 1.5), (100, 1280));
    }

    #[test]
    fn dom_key_maps_cover_core_navigation_and_letters() {
        assert_eq!(dom_code_to_mac_keycode("KeyA"), Some(0));
        assert_eq!(dom_code_to_mac_keycode("Enter"), Some(36));
        assert_eq!(dom_code_to_windows_vk("KeyA"), Some(0x41));
        assert_eq!(dom_code_to_windows_vk("ArrowUp"), Some(0x26));
    }

    #[test]
    fn remote_input_message_parses_pointer_and_key_json() {
        let pointer: RemoteInputMessage =
            serde_json::from_str(r#"{"type":"pointer","kind":1,"x":0.25,"y":0.75,"button":0}"#)
                .unwrap();
        assert_eq!(
            pointer,
            RemoteInputMessage::Pointer {
                kind: 1,
                norm_x: 0.25,
                norm_y: 0.75,
                button: 0,
                delta_x: 0,
                delta_y: 0,
            }
        );

        let key: RemoteInputMessage =
            serde_json::from_str(r#"{"type":"key","code":"KeyC","key":"c","down":true}"#).unwrap();
        assert_eq!(
            key,
            RemoteInputMessage::Key {
                code: "KeyC".into(),
                key: "c".into(),
                down: true,
            }
        );
    }
}
