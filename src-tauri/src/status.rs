//! `kvmflow status`: what a running or stopped KVMFlow is doing, and what to do next.
//!
//! The app refreshes `status.json` beside its settings every few seconds and the
//! command reads that file, so asking never depends on the app answering.

use std::{
    fmt::Write as _,
    fs,
    io::Write,
    path::{Path, PathBuf},
    thread,
    time::{Duration, SystemTime},
};
#[cfg(target_os = "macos")]
use std::fs::OpenOptions;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::{AppRuntime, LanPeer, LayoutState, NativeStageStatus, now_ms};

/// The command-line word that asks for the report.
pub(crate) const STATUS_ARG: &str = "status";
const CONFIG_DIR_ARG: &str = "--config-dir";
const STATUS_FILE: &str = "status.json";
/// A Windows build also leaves the report here: its release builds have no
/// console to print to.
#[cfg(target_os = "windows")]
const REPORT_FILE: &str = "status-report.json";
/// How often the running app refreshes the file. Where the report cannot probe
/// the single-instance lock, a file no older than this is what "running" means.
const REFRESH_INTERVAL: Duration = Duration::from_secs(5);
const FRESH_WITHIN_MS: u64 = 30_000;
const LOG_TAIL_BYTES: u64 = 256 * 1024;
const LOG_TAIL_LINES: usize = 10;
/// Exit code of `kvmflow status` when KVMFlow is not running.
const EXIT_NOT_RUNNING: i32 = 3;

/// What the running app leaves behind for the command to read. It never holds a
/// pairing code or the pair secret: those stay in `layout.json` and the window.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct StatusFile {
    written_at_ms: u64,
    pid: u32,
    version: String,
    platform: String,
    /// `server`, `client`, or `unset` before the role was chosen.
    machine_role: String,
    runtime_started: bool,
    /// The device the pointer is on, when it is not this one.
    active_device: Option<String>,
    /// A client knows its controllers; a server has no pairing state of its own.
    paired: Option<bool>,
    local_ip: String,
    discovery_port: Option<u16>,
    quic_port: Option<u16>,
    capture: NativeStageStatus,
    inject: NativeStageStatus,
    clipboard: NativeStageStatus,
    discovery: NativeStageStatus,
    /// Who is asking to pair right now, named in `detail`; the code stays in
    /// the app window.
    pairing: NativeStageStatus,
    devices: Vec<StatusDevice>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct StatusDevice {
    name: String,
    platform: String,
    host: String,
    /// `local`, `client` (a computer this one controls), `server` (its
    /// controller), or whatever a computer in sight announced.
    role: String,
    online: bool,
    input_ready: bool,
    /// The KVMFlow or MyKVM version the device announced, when it is in sight.
    app_version: Option<String>,
    /// Whether the device is in the layout; a computer only in sight is not.
    #[serde(default = "default_true")]
    added: bool,
}

/// Refreshes the status file for as long as the app runs.
pub(crate) fn spawn_writer(app: AppHandle, config_dir: PathBuf) {
    let _ = thread::Builder::new()
        .name("kvmflow-status".into())
        .spawn(move || {
            let path = config_dir.join(STATUS_FILE);
            let mut last_error = String::new();
            loop {
                if let Some(state) = app.try_state::<AppRuntime>() {
                    // A failure is worth one line, not one every refresh.
                    if let Err(error) = write_atomically(&path, &snapshot(state.inner())) {
                        if error != last_error {
                            log::warn!("could not write {}: {error}", path.display());
                            last_error = error;
                        }
                    } else {
                        last_error.clear();
                    }
                }
                thread::sleep(REFRESH_INTERVAL);
            }
        });
}

fn snapshot(state: &AppRuntime) -> StatusFile {
    let layout = state.layout_snapshot();
    let runtime = state.runtime_status_for_layout(&layout);
    StatusFile {
        written_at_ms: now_ms(),
        pid: std::process::id(),
        version: own_version(),
        platform: crate::current_platform().into(),
        machine_role: layout.machine_role.clone(),
        runtime_started: runtime.started,
        active_device: layout
            .devices
            .iter()
            .find(|device| device.id == layout.active_device_id && device.role != "local")
            .map(|device| device.name.clone()),
        paired: if layout.machine_role == "client" {
            Some(!crate::pairing_required(&layout))
        } else {
            None
        },
        local_ip: runtime.discovery.local_peer.ip.clone(),
        discovery_port: Some(runtime.discovery.port),
        quic_port: Some(runtime.discovery.local_peer.quic_port),
        capture: runtime.capture,
        inject: runtime.inject,
        clipboard: runtime.clipboard,
        discovery: NativeStageStatus {
            state: runtime.discovery.state,
            detail: runtime.discovery.detail,
        },
        pairing: NativeStageStatus {
            state: runtime.pairing.state,
            detail: runtime.pairing.requester_name,
        },
        devices: devices_for(&layout, &runtime.discovery.peers),
    }
}

fn own_version() -> String {
    crate::APP_VERSION
        .get()
        .cloned()
        .unwrap_or_else(|| env!("CARGO_PKG_VERSION").into())
}

fn default_true() -> bool {
    true
}

fn clean_version(version: &str) -> Option<String> {
    let version = version.trim();
    (!version.is_empty()).then(|| version.to_owned())
}

/// The devices in the layout, then the computers in sight that were never
/// added, so the report can name them.
fn devices_for(layout: &LayoutState, peers: &[LanPeer]) -> Vec<StatusDevice> {
    let mut devices: Vec<StatusDevice> = layout
        .devices
        .iter()
        .map(|device| {
            let announcement = peers
                .iter()
                .find(|peer| crate::device_matches_peer(device, peer, &layout.cluster_id));
            let is_local = device.role == "local";
            StatusDevice {
                name: device.name.clone(),
                platform: device.platform.clone(),
                host: device.host.clone(),
                role: device.role.clone(),
                // An announcement is the freshest word on a device: it is in
                // sight, and says whether it takes input.
                online: is_local || announcement.is_some() || device.online,
                input_ready: is_local
                    || announcement.map_or(device.input_ready, |peer| peer.input_ready),
                app_version: if is_local {
                    Some(own_version())
                } else {
                    announcement.and_then(|peer| clean_version(&peer.app_version))
                },
                added: true,
            }
        })
        .collect();
    for peer in peers {
        let added = layout
            .devices
            .iter()
            .any(|device| crate::device_matches_peer(device, peer, &layout.cluster_id));
        // Only a computer of the other role is worth adding.
        if added || peer.machine_role == layout.machine_role {
            continue;
        }
        devices.push(StatusDevice {
            name: if peer.name.trim().is_empty() {
                peer.ip.clone()
            } else {
                peer.name.clone()
            },
            platform: peer.platform.clone(),
            host: peer.ip.clone(),
            role: peer.machine_role.clone(),
            online: true,
            input_ready: peer.input_ready,
            app_version: clean_version(&peer.app_version),
            added: false,
        });
    }
    devices
}

fn write_atomically(path: &Path, status: &StatusFile) -> Result<(), String> {
    let json = serde_json::to_vec_pretty(status).map_err(|error| error.to_string())?;
    let temporary = path.with_extension(format!("json.{}.tmp", std::process::id()));
    let mut file =
        fs::File::create(&temporary).map_err(|error| format!("{}: {error}", temporary.display()))?;
    file.write_all(&json)
        .map_err(|error| format!("{}: {error}", temporary.display()))?;
    drop(file);
    fs::rename(&temporary, path).map_err(|error| format!("{}: {error}", path.display()))
}

/// Answers `kvmflow status` and exits: the report goes to stdout, and the exit
/// code says whether KVMFlow is running.
pub(crate) fn run_command(args: &[String]) -> ! {
    let (config_dir, as_json, with_log) = match parse_args(args) {
        Ok(options) => options,
        Err(usage) => {
            say_err(&usage);
            std::process::exit(1);
        }
    };
    let Some(config_dir) = config_dir.or_else(default_config_dir) else {
        say_err("cannot tell where KVMFlow keeps its settings on this system");
        std::process::exit(1);
    };
    let report = collect_report(&config_dir, with_log);
    let code = match &report {
        Ok(report) => {
            let json = serde_json::to_string_pretty(report).unwrap_or_default();
            if as_json {
                say_out(&json);
                say_out("\n");
            } else {
                say_out(&render(report));
            }
            #[cfg(target_os = "windows")]
            let _ = fs::write(config_dir.join(REPORT_FILE), json);
            if report.running {
                0
            } else {
                EXIT_NOT_RUNNING
            }
        }
        Err(error) => {
            say_err(error);
            1
        }
    };
    std::process::exit(code)
}

fn parse_args(args: &[String]) -> Result<(Option<PathBuf>, bool, bool), String> {
    let usage = format!("usage: kvmflow {STATUS_ARG} [--json] [--log] [{CONFIG_DIR_ARG} <dir>]");
    let mut config_dir = None;
    let mut as_json = false;
    let mut with_log = false;
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        match arg.as_str() {
            "--json" => as_json = true,
            "--log" => with_log = true,
            CONFIG_DIR_ARG => {
                config_dir = Some(
                    rest.next()
                        .ok_or_else(|| format!("{CONFIG_DIR_ARG} needs a folder; {usage}"))?
                        .into(),
                )
            }
            _ => return Err(format!("unknown option {arg}; {usage}")),
        }
    }
    Ok((config_dir, as_json, with_log))
}

/// `println!` panics when stdout is closed; a report nobody reads is fine.
fn say_out(text: &str) {
    let mut out = std::io::stdout().lock();
    let _ = out.write_all(text.as_bytes());
    let _ = out.flush();
}

fn say_err(text: &str) {
    let _ = std::io::stderr().write_all(text.as_bytes());
    let _ = std::io::stderr().write_all(b"\n");
}

/// Where Tauri keeps this app's settings, worked out without starting Tauri.
fn default_config_dir() -> Option<PathBuf> {
    if cfg!(target_os = "macos") {
        std::env::var_os("HOME").map(|home| {
            PathBuf::from(home)
                .join("Library/Application Support")
                .join(crate::BUNDLE_ID)
        })
    } else if cfg!(target_os = "windows") {
        std::env::var_os("APPDATA").map(|base| PathBuf::from(base).join(crate::BUNDLE_ID))
    } else {
        let base = std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".config")))?;
        Some(base.join(crate::BUNDLE_ID))
    }
}

/// The running app holds `instance.lock`; whoever can take it is alone.
#[cfg(target_os = "macos")]
fn lock_says_running(config_dir: &Path) -> Option<bool> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .open(config_dir.join("instance.lock"))
        .ok()?;
    match file.try_lock() {
        // Ours until `file` drops a moment later: nobody else is running.
        Ok(()) => Some(false),
        Err(std::fs::TryLockError::WouldBlock) => Some(true),
        Err(std::fs::TryLockError::Error(_)) => None,
    }
}

/// The single-instance lock of these platforms is not a file anyone can probe;
/// the age of the status file stands in for it.
#[cfg(not(target_os = "macos"))]
fn lock_says_running(_config_dir: &Path) -> Option<bool> {
    None
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Report {
    /// The version of the binary that produced this report.
    version: String,
    running: bool,
    /// `lock` when the single-instance lock answered, else `status file age`.
    running_source: &'static str,
    pid: Option<u32>,
    status_age_ms: Option<u64>,
    config_dir: String,
    configured: bool,
    /// The language the advice is written in: the one chosen in the app.
    language: String,
    /// The last status the app wrote, when it ever did.
    app: Option<StatusFile>,
    /// What to do, in the order to do it.
    next_steps: Vec<String>,
    /// Only with `--log`: the recent warnings, or a line saying there are none.
    log_tail: Vec<String>,
}

fn collect_report(config_dir: &Path, with_log: bool) -> Result<Report, String> {
    let status_path = config_dir.join(STATUS_FILE);
    let status = match fs::read(&status_path) {
        Ok(bytes) => Some(serde_json::from_slice::<StatusFile>(&bytes).map_err(|error| {
            format!(
                "{} is not a status KVMFlow wrote: {error}",
                status_path.display()
            )
        })?),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(format!("cannot read {}: {error}", status_path.display())),
    };
    let status_age_ms = status
        .as_ref()
        .map(|status| now_ms().saturating_sub(status.written_at_ms));

    // Read for the language chosen in the app; nothing in it leaves this process.
    let saved_layout = crate::load_layout_from_disk(&config_dir.join("layout.json"));
    let (running, running_source) = match lock_says_running(config_dir) {
        Some(running) => (running, "lock"),
        None => (
            status_age_ms.is_some_and(|age| age <= FRESH_WITHIN_MS),
            "status file age",
        ),
    };
    let role = status
        .as_ref()
        .map(|status| status.machine_role.clone())
        .or_else(|| saved_layout.as_ref().map(|layout| layout.machine_role.clone()))
        .unwrap_or_default();
    let language = saved_layout
        .as_ref()
        .map(|layout| layout.language.clone())
        .unwrap_or_else(crate::default_language);
    let checklist = Checklist::build(
        running,
        saved_layout.is_some() || status.is_some(),
        &role,
        status.as_ref(),
    );

    Ok(Report {
        version: env!("CARGO_PKG_VERSION").into(),
        running,
        running_source,
        pid: status.as_ref().map(|status| status.pid),
        status_age_ms,
        config_dir: config_dir.display().to_string(),
        configured: checklist.configured,
        next_steps: next_steps(&checklist, &language),
        log_tail: if with_log {
            log_tail(log_dir().as_deref(), &language)
        } else {
            Vec::new()
        },
        language,
        app: status,
    })
}

/// What the report learned, reduced to the facts its advice depends on.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Checklist {
    running: bool,
    configured: bool,
    /// `server`, `client`, or empty before the role was chosen.
    role: String,
    macos: bool,
    runtime_started: bool,
    /// The stage this computer needs (capture for a server, inject for a
    /// client) is in error; on macOS that almost always means a permission.
    input_error: bool,
    paired: bool,
    peers_seen: usize,
    peers_online: usize,
    local_ip: String,
    pairing_requested_by: Option<String>,
    /// A computer in sight that does not take input yet.
    unready_peer: Option<String>,
    /// A computer in sight running an older KVMFlow or MyKVM, and its version.
    outdated_peer: Option<(String, String)>,
    /// The computer the pointer can already cross to.
    ready_peer: Option<String>,
    /// Whether the pointer is on that computer right now.
    pointer_on: bool,
}

impl Checklist {
    fn build(running: bool, configured: bool, role: &str, status: Option<&StatusFile>) -> Self {
        let role = if role == "server" || role == "client" {
            role.to_owned()
        } else {
            String::new()
        };
        let remotes: Vec<&StatusDevice> = status
            .map(|status| {
                status
                    .devices
                    .iter()
                    .filter(|device| device.role != "local")
                    .collect()
            })
            .unwrap_or_default();
        let runtime_started = status.is_some_and(|status| status.runtime_started);
        let paired = status.and_then(|status| status.paired).unwrap_or(false);
        // A controller has to capture this computer's input; a client, to inject it.
        let input_error = if role == "client" {
            status.is_some_and(|status| status.inject.state == "error")
        } else {
            status.is_some_and(|status| status.capture.state == "error")
        };
        let ready_peer = remotes
            .iter()
            .find(|device| {
                device.online
                    && device.input_ready
                    && runtime_started
                    && !input_error
                    && (role != "client" || paired)
            })
            .map(|device| device.name.clone());
        let pointer_on = ready_peer.as_ref().is_some_and(|ready| {
            status.is_some_and(|status| status.active_device.as_deref() == Some(ready.as_str()))
        });
        Self {
            running,
            configured,
            macos: cfg!(target_os = "macos"),
            runtime_started,
            input_error,
            paired,
            peers_seen: remotes.len(),
            peers_online: remotes.iter().filter(|device| device.online).count(),
            local_ip: status.map(|status| status.local_ip.clone()).unwrap_or_default(),
            pairing_requested_by: status
                .filter(|status| {
                    status.pairing.state == "requested" && !status.pairing.detail.is_empty()
                })
                .map(|status| status.pairing.detail.clone()),
            unready_peer: if role == "client" {
                None
            } else {
                remotes
                    .iter()
                    .find(|device| device.online && !device.input_ready)
                    .map(|device| device.name.clone())
            },
            outdated_peer: remotes
                .iter()
                .find(|device| device.online && is_older(device))
                .map(|device| (device.name.clone(), device.app_version.clone().unwrap_or_default())),
            ready_peer,
            pointer_on,
            role,
        }
    }
}

/// Whether the device announced an older build than this one. KVMFlow and
/// MyKVM share one numbering (KVMFlow started below every MyKVM release), so
/// a lower number is an older build on either.
fn is_older(device: &StatusDevice) -> bool {
    let parse = |version: &str| semver::Version::parse(version.trim()).ok();
    device
        .app_version
        .as_deref()
        .and_then(parse)
        .zip(parse(env!("CARGO_PKG_VERSION")))
        .is_some_and(|(theirs, ours)| theirs < ours)
}

/// The "what to do next" part of the report, in the order to do it.
fn next_steps(check: &Checklist, language: &str) -> Vec<String> {
    let en = language == "en";
    let mut steps = Vec::new();
    let say = |cn: String, english: String| if en { english } else { cn };

    if !check.running {
        let open = if cfg!(target_os = "macos") {
            say(
                "，或运行 open -b io.github.iqnren.kvmflow".into(),
                ", or run open -b io.github.iqnren.kvmflow".into(),
            )
        } else if cfg!(target_os = "windows") {
            say("，或从开始菜单打开它".into(), ", or open it from the Start menu".into())
        } else {
            say("，或运行 kvmflow".into(), ", or run kvmflow".into())
        };
        steps.push(say(
            format!("启动 KVMFlow{open}。它要一直运行，键鼠才能跨屏。"),
            format!(
                "Start KVMFlow{open}. It has to keep running for the keyboard and mouse to cross."
            ),
        ));
        if !check.configured {
            steps.push(say(
                "第一次使用：启动后先选择这台电脑是服务端（键盘鼠标接在这台上）还是客户端。".into(),
                "First run: once it starts, choose whether this computer is the server (the keyboard and mouse are plugged into it) or the client.".into(),
            ));
        }
        return steps;
    }
    if check.role.is_empty() {
        steps.push(say(
            "打开 KVMFlow，选择这台电脑的工作模式（服务端或客户端）。".into(),
            "Open KVMFlow and choose this computer's role (server or client).".into(),
        ));
    }
    if check.macos && check.input_error {
        steps.push(say(
            "macOS 还没放行：到 系统设置 › 隐私与安全性，给 KVMFlow 打开「辅助功能」和「输入监控」，然后完全退出再重新打开。开关已经打开却不生效时，先清掉旧授权再重开：tccutil reset Accessibility io.github.iqnren.kvmflow && tccutil reset ListenEvent io.github.iqnren.kvmflow".into(),
            "macOS has not let it through: under System Settings › Privacy & Security, turn on Accessibility and Input Monitoring for KVMFlow, then quit and reopen it completely. If the switches are already on and it still does not work, clear the old grants and turn them on again: tccutil reset Accessibility io.github.iqnren.kvmflow && tccutil reset ListenEvent io.github.iqnren.kvmflow".into(),
        ));
    }
    if !check.runtime_started {
        steps.push(say(
            "在 KVMFlow 窗口右上角点「启动」，或用菜单栏图标里的「快捷启停」。".into(),
            "Click Start at the top right of the KVMFlow window, or use Quick start/stop in the menu bar icon.".into(),
        ));
    }
    // A pairing code is valid for a minute, so a pending request outranks the rest.
    if let Some(requester) = &check.pairing_requested_by {
        steps.push(say(
            format!("「{requester}」正在请求配对：把 KVMFlow 窗口里显示的配对码输入到那台电脑上（一分钟内有效）。"),
            format!(
                "{requester} is asking to pair: type the code shown in this computer's KVMFlow window on that one (it is valid for a minute)."
            ),
        ));
    } else if check.peers_seen == 0 {
        steps.push(if check.role == "client" {
            let address = if check.local_ip.is_empty() {
                String::new()
            } else {
                say(
                    format!("；在主控端的「设备」页填本机 IP {} 可以直接添加本机", check.local_ip),
                    format!(
                        "; typing this computer's address ({}) on the controller's Devices tab adds it directly",
                        check.local_ip
                    ),
                )
            };
            say(
                format!(
                    "没有发现主控端：确认它开着机、在同一个局域网里，并且 KVMFlow 或 MyKVM 在运行{address}。"
                ),
                format!(
                    "No controller was found: make sure it is awake, on the same LAN, and running KVMFlow or MyKVM{address}."
                ),
            )
        } else {
            say(
                "没有发现别的电脑：在另一台上安装并打开 KVMFlow 或 MyKVM，确认两台在同一个局域网、UDP 47833 没有被防火墙拦住；也可以在「设备」页直接填对方的 IP。".into(),
                "No other computer was found: install and open KVMFlow or MyKVM on the other one, make sure both are on the same LAN and that UDP 47833 is not firewalled, or type its address on the Devices tab.".into(),
            )
        });
    } else if check.peers_online == 0 {
        steps.push(say(
            "已知的电脑都不在线：确认对方开着机、连着网，并且 KVMFlow 或 MyKVM 在运行。".into(),
            "None of the known computers is online: make sure the other one is awake, on the network, and running KVMFlow or MyKVM.".into(),
        ));
    } else if check.role == "client" && !check.paired {
        steps.push(say(
            "这台电脑还没配对：在主控端的「设备」页对本机点「配对」，这里会显示配对码，把它输入到主控端。".into(),
            "This computer is not paired yet: on the controller's Devices tab, click Pair next to it; a code appears here, to type in on the controller.".into(),
        ));
    } else if let Some(peer) = &check.unready_peer {
        steps.push(say(
            format!("「{peer}」在线，但还不接受输入：它那边还没配对，或者它那边的共享没启动。在「设备」页把它加进来（如果还没加），再点它旁边的「配对」，输入对方电脑上显示的配对码。"),
            format!(
                "{peer} is online but not taking input yet: it is not paired, or its own sharing is stopped. Add it on the Devices tab if it is not there yet, then click Pair next to it and type the code shown on that computer."
            ),
        ));
    }
    if let Some((peer, version)) = &check.outdated_peer {
        steps.push(say(
            format!("「{peer}」上的版本（{version}）比本机旧，建议升级它。"),
            format!(
                "{peer} runs an older version ({version}) than this computer; updating it is recommended."
            ),
        ));
    }
    if let Some(peer) = &check.ready_peer {
        steps.push(if check.pointer_on {
            say(
                format!("都就绪了：指针现在就在「{peer}」上。把它推过两块屏幕相邻的边缘，就能在两台之间来回切换。"),
                format!(
                    "All set: the pointer is on {peer} right now. Push it past the edge the two screens share to move between them."
                ),
            )
        } else {
            say(
                format!("都就绪了：把指针推过和「{peer}」相邻的屏幕边缘，就切到那台电脑。"),
                format!("All set: push the pointer past the screen edge that touches {peer} and it crosses over."),
            )
        });
    }
    if steps.is_empty() {
        steps.push(say(
            "还没就绪，但看不出具体原因：运行 kvmflow status --log 看最近的告警，或在「设置 › 诊断」里复制诊断信息。".into(),
            "Not ready, with no single visible cause: run kvmflow status --log for the recent warnings, or copy the diagnostics on the Settings tab.".into(),
        ));
    }
    steps
}

fn word(en: bool, cn: &str, english: &str) -> String {
    if en { english.to_owned() } else { cn.to_owned() }
}

/// A row label, padded so the values line up in both languages.
fn label(en: bool, cn: &str, english: &str) -> String {
    if en {
        format!("{english:<6} ")
    } else {
        format!("{cn}   ")
    }
}

/// One stage as a short phrase: `capture ok · <first line>`, `注入 ERROR · …`.
fn stage(status: &NativeStageStatus, name: &str, en: bool) -> String {
    let state = match status.state.as_str() {
        "ready" => word(en, "就绪", "ok"),
        "idle" => word(en, "空闲", "idle"),
        "paused" => word(en, "已暂停", "paused"),
        "stubbed" => word(en, "未启动", "stopped"),
        "paired" => word(en, "已配对", "paired"),
        "available" => word(en, "等待配对", "waiting to pair"),
        "requested" => word(en, "收到配对请求", "pairing requested"),
        // Anything else is shown as it is; `error` is the one to look for.
        other => other.to_owned(),
    };
    let detail = status.detail.lines().next().unwrap_or_default().trim();
    let state = if name.is_empty() { state } else { format!("{name} {state}") };
    if detail.is_empty() {
        state
    } else {
        format!("{state} · {detail}")
    }
}

fn describe_age(age_ms: u64, en: bool) -> String {
    let seconds = age_ms / 1000;
    if seconds < 90 {
        word(en, &format!("{seconds} 秒"), &format!("{seconds}s"))
    } else {
        word(en, &format!("{} 分钟", seconds / 60), &format!("{}min", seconds / 60))
    }
}

/// A role as a person reads it; the report says `unset` in no uncertain terms.
fn role_word(en: bool, role: &str) -> String {
    match role {
        "server" => word(en, "服务端", "server"),
        "client" => word(en, "客户端", "client"),
        _ => word(en, "未选择", "role not chosen"),
    }
}

/// The readable form of the report.
fn render(report: &Report) -> String {
    let en = report.language == "en";
    let mut out = String::new();
    let _ = writeln!(out, "KVMFlow {} ({})", report.version, std::env::consts::OS);

    let running = if !report.running {
        word(en, "未运行", "not running")
    } else if report.running_source == "lock" {
        word(en, "运行中", "running")
    } else {
        word(
            en,
            "运行中（按状态文件的新鲜度判断）",
            "running (judged by the age of its status file)",
        )
    };
    let _ = write!(out, "{}  {running}", label(en, "状态", "State"));
    if let Some(pid) = report.pid {
        let _ = write!(out, "  ·  pid {pid}");
    }
    if let Some(age) = report.status_age_ms {
        let _ = write!(
            out,
            "  ·  {}",
            word(
                en,
                &format!("{}前更新", describe_age(age, false)),
                &format!("updated {} ago", describe_age(age, true)),
            )
        );
    }
    out.push('\n');
    let _ = writeln!(
        out,
        "{}  {}",
        label(en, "配置", "Config"),
        if report.configured {
            report.config_dir.clone()
        } else {
            word(
                en,
                "还没有（KVMFlow 没有在运行过）",
                "none yet (KVMFlow has not run on this computer)",
            )
        }
    );

    if let Some(status) = &report.app {
        let mut facts = vec![
            format!("v{}", status.version),
            status.platform.clone(),
            role_word(en, &status.machine_role),
            if status.runtime_started {
                word(en, "共享已启动", "sharing started")
            } else {
                word(en, "共享已停止", "sharing stopped")
            },
        ];
        // A server has no pairing state of its own, so nothing is claimed for it.
        facts.extend(match status.paired {
            Some(true) => Some(word(en, "已配对", "paired")),
            Some(false) => Some(word(en, "未配对", "not paired")),
            None => None,
        });
        if !report.running {
            facts.push(word(en, "它退出前写下的状态", "as written before it quit"));
        }
        let _ = writeln!(out, "{}  {}", label(en, "应用", "App"), facts.join(" · "));
        if let (Some(port), Some(quic_port)) = (status.discovery_port, status.quic_port) {
            let _ = writeln!(
                out,
                "{}  {}",
                label(en, "端口", "Ports"),
                word(
                    en,
                    &format!("UDP {port} 发现 · QUIC {quic_port} 传输"),
                    &format!("UDP {port} discovery · QUIC {quic_port} transport"),
                )
            );
        }
        if let Some(device) = &status.active_device {
            let _ = writeln!(out, "{}  {device}", label(en, "指针", "Pointer"));
        }
        let _ = writeln!(
            out,
            "{}  {} · {}",
            label(en, "输入", "Input"),
            stage(&status.capture, &word(en, "捕获", "capture"), en),
            stage(&status.inject, &word(en, "注入", "inject"), en),
        );
        let _ = writeln!(out, "{}  {}", label(en, "发现", "Peers"), stage(&status.discovery, "", en));
        if !status.devices.is_empty() {
            let _ = writeln!(out, "{}", label(en, "设备", "Devices").trim_end());
            for device in &status.devices {
                let mut notes = Vec::new();
                notes.push(match device.role.as_str() {
                    "local" => word(en, "本机", "this computer"),
                    "server" if device.added => word(en, "主控端", "controller"),
                    "client" if device.added => word(en, "受控端", "controlled"),
                    _ => word(en, "未添加", "not added"),
                });
                if device.role != "local" {
                    notes.push(if !device.online {
                        word(en, "离线", "offline")
                    } else if device.input_ready {
                        word(en, "在线·就绪", "online·ready")
                    } else {
                        word(en, "在线·未就绪", "online·not ready")
                    });
                    notes.push(device.host.clone());
                }
                if let Some(version) = &device.app_version {
                    notes.push(format!("v{version}"));
                }
                let _ = writeln!(
                    out,
                    "  {} {}  {}  {}",
                    if device.online { "●" } else { "○" },
                    device.name,
                    device.platform,
                    notes.join("  ")
                );
            }
        }
    }

    let _ = writeln!(out, "{}", label(en, "下一步", "Next").trim_end());
    for (index, step) in report.next_steps.iter().enumerate() {
        let _ = writeln!(out, "  {}. {step}", index + 1);
    }
    if !report.log_tail.is_empty() {
        let _ = writeln!(out, "{}", label(en, "日志", "Log").trim_end());
        for line in &report.log_tail {
            let _ = writeln!(out, "  {line}");
        }
    }
    out
}

/// The last few warnings and errors from the newest log file, with `--log`.
/// There is always a line: silence about a missing log reads as "no problems".
fn log_tail(log_dir: Option<&Path>, language: &str) -> Vec<String> {
    let en = language == "en";
    let newest = log_dir.and_then(|dir| {
        fs::read_dir(dir)
            .ok()?
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.extension().is_some_and(|extension| extension == "log"))
            .max_by_key(|path| {
                path.metadata()
                    .and_then(|info| info.modified())
                    .unwrap_or(SystemTime::UNIX_EPOCH)
            })
    });
    let Some(path) = newest else {
        return vec![word(
            en,
            "没有找到日志文件：KVMFlow 还没有在这台电脑上运行过。",
            "No log file was found: KVMFlow has not run on this computer yet.",
        )];
    };
    let Ok(bytes) = crate::tail_of_file(&path, LOG_TAIL_BYTES) else {
        return vec![format!("{}: unreadable", path.display())];
    };
    let text = String::from_utf8_lossy(&bytes);
    let mut lines: Vec<&str> = text
        .lines()
        .filter(|line| line.contains("[WARN]") || line.contains("[ERROR]"))
        .collect();
    if lines.is_empty() {
        return vec![word(
            en,
            "最近的日志里没有告警。",
            "No warnings or errors in the recent log.",
        )];
    }
    lines
        .split_off(lines.len().saturating_sub(LOG_TAIL_LINES))
        .iter()
        .map(|line| line.trim_end().to_owned())
        .collect()
}

/// Where the app logs, in Tauri's layout.
fn log_dir() -> Option<PathBuf> {
    if cfg!(target_os = "macos") {
        std::env::var_os("HOME")
            .map(|home| PathBuf::from(home).join("Library/Logs").join(crate::BUNDLE_ID))
    } else if cfg!(target_os = "windows") {
        std::env::var_os("LOCALAPPDATA")
            .map(|base| PathBuf::from(base).join(crate::BUNDLE_ID).join("logs"))
    } else {
        let base = std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share")))?;
        Some(base.join(crate::BUNDLE_ID).join("logs"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Device;

    fn ready() -> NativeStageStatus {
        NativeStageStatus {
            state: "ready".into(),
            detail: String::new(),
        }
    }

    fn written(role: &str, devices: Vec<StatusDevice>) -> StatusFile {
        StatusFile {
            written_at_ms: now_ms(),
            pid: 4242,
            version: env!("CARGO_PKG_VERSION").into(),
            platform: "macos".into(),
            machine_role: role.into(),
            runtime_started: true,
            active_device: None,
            paired: Some(true),
            local_ip: "192.168.8.138".into(),
            discovery_port: Some(47833),
            quic_port: Some(47834),
            capture: ready(),
            inject: ready(),
            clipboard: ready(),
            discovery: ready(),
            pairing: NativeStageStatus {
                state: "idle".into(),
                detail: String::new(),
            },
            devices,
        }
    }

    fn local() -> StatusDevice {
        StatusDevice {
            name: "This Mac".into(),
            platform: "macos".into(),
            host: "192.168.8.138".into(),
            role: "local".into(),
            online: true,
            input_ready: true,
            app_version: Some(env!("CARGO_PKG_VERSION").into()),
            added: true,
        }
    }

    fn pc(online: bool, input_ready: bool, version: &str) -> StatusDevice {
        StatusDevice {
            name: "PC".into(),
            platform: "windows".into(),
            host: "192.168.8.19".into(),
            role: "client".into(),
            online,
            input_ready,
            app_version: (!version.is_empty()).then(|| version.to_owned()),
            added: true,
        }
    }

    /// The English advice, after checking Chinese and English say the same
    /// number of things.
    fn steps(check: &Checklist) -> Vec<String> {
        let en = next_steps(check, "en");
        let cn = next_steps(check, "cn");
        assert_eq!(en.len(), cn.len(), "{en:?} vs {cn:?}");
        assert!(
            en.iter().zip(&cn).all(|(en, cn)| en != cn),
            "a step is not translated: {en:?} vs {cn:?}"
        );
        en
    }

    #[test]
    fn a_stopped_app_is_the_first_thing_to_fix() {
        let check = Checklist::build(false, false, "", None);
        let steps = steps(&check);
        assert_eq!(steps.len(), 2, "{steps:?}");
        assert!(steps[0].starts_with("Start KVMFlow"));
        assert!(steps[1].contains("server (the keyboard and mouse are plugged into it) or the client"));
        assert!(next_steps(&check, "cn")[0].starts_with("启动 KVMFlow"));
    }

    #[test]
    fn a_stopped_app_with_settings_is_only_asked_to_start() {
        let check = Checklist::build(false, true, "server", None);
        let steps = steps(&check);
        assert_eq!(steps.len(), 1, "{steps:?}");
        assert!(steps[0].starts_with("Start KVMFlow"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn missing_macos_permissions_come_before_anything_else() {
        let mut status = written("server", vec![local(), pc(true, true, "0.9.16")]);
        status.capture = NativeStageStatus {
            state: "error".into(),
            detail: "输入捕获未就绪，请检查系统权限或重新启动共享。".into(),
        };
        let check = Checklist::build(true, true, "server", Some(&status));
        assert!(check.input_error);
        assert!(check.ready_peer.is_none());
        let steps = steps(&check);
        // One thing to do at a time: the permission is what blocks everything else.
        assert_eq!(steps.len(), 1, "{steps:?}");
        assert!(steps[0].contains("tccutil reset Accessibility io.github.iqnren.kvmflow"));
        assert!(steps[0].contains("tccutil reset ListenEvent io.github.iqnren.kvmflow"));
        assert!(next_steps(&check, "cn")[0].contains("辅助功能"));
    }

    #[test]
    fn a_client_is_blocked_by_its_inject_stage_not_its_capture_stage() {
        let mut status = written("client", vec![local()]);
        status.capture = NativeStageStatus {
            state: "error".into(),
            detail: "unused on a client".into(),
        };
        assert!(!Checklist::build(true, true, "client", Some(&status)).input_error);
        status.inject = status.capture.clone();
        assert!(Checklist::build(true, true, "client", Some(&status)).input_error);
    }

    #[test]
    fn sharing_that_is_stopped_is_a_step_even_when_everything_is_paired() {
        let mut status = written("server", vec![local(), pc(true, true, "0.9.16")]);
        status.runtime_started = false;
        let check = Checklist::build(true, true, "server", Some(&status));
        assert!(check.ready_peer.is_none());
        let steps = steps(&check);
        assert_eq!(steps.len(), 1, "{steps:?}");
        assert!(steps[0].contains("Click Start"));
    }

    #[test]
    fn no_other_computer_in_sight() {
        let status = written("server", vec![local()]);
        let check = Checklist::build(true, true, "server", Some(&status));
        let steps = steps(&check);
        assert_eq!(steps.len(), 1, "{steps:?}");
        assert!(steps[0].contains("UDP 47833"));
    }

    #[test]
    fn a_client_that_sees_no_controller_is_told_its_own_address_to_type_in() {
        let status = written("client", vec![local()]);
        let check = Checklist::build(true, true, "client", Some(&status));
        let steps = steps(&check);
        assert_eq!(steps.len(), 1, "{steps:?}");
        assert!(steps[0].contains("No controller was found"));
        assert!(steps[0].contains("(192.168.8.138)"));
    }

    #[test]
    fn known_computers_that_are_offline() {
        let status = written("server", vec![local(), pc(false, false, "0.9.16")]);
        let check = Checklist::build(true, true, "server", Some(&status));
        let steps = steps(&check);
        assert_eq!(steps.len(), 1, "{steps:?}");
        assert!(steps[0].contains("None of the known computers is online"));
    }

    #[test]
    fn an_unpaired_client_is_told_to_pair_from_the_controller() {
        let controller = StatusDevice {
            name: "Mac".into(),
            platform: "macos".into(),
            host: "192.168.8.138".into(),
            role: "server".into(),
            online: true,
            input_ready: true,
            app_version: Some(env!("CARGO_PKG_VERSION").into()),
            added: true,
        };
        let mut status = written("client", vec![local(), controller]);
        status.paired = Some(false);
        let check = Checklist::build(true, true, "client", Some(&status));
        assert!(!check.paired);
        assert!(check.ready_peer.is_none());
        let steps = steps(&check);
        assert_eq!(steps.len(), 1, "{steps:?}");
        assert!(steps[0].contains("not paired yet"));
    }

    #[test]
    fn a_pending_pairing_request_comes_before_everything_but_the_permissions() {
        let mut status = written("client", vec![local()]);
        status.paired = Some(false);
        status.pairing = NativeStageStatus {
            state: "requested".into(),
            detail: "MacBookPro".into(),
        };
        let check = Checklist::build(true, true, "client", Some(&status));
        assert_eq!(check.pairing_requested_by.as_deref(), Some("MacBookPro"));
        let steps = steps(&check);
        assert_eq!(steps.len(), 1, "{steps:?}");
        assert!(steps[0].starts_with("MacBookPro is asking to pair"));
        // Only the requester's name reached the report; the code did not.
        let json = serde_json::to_string(&status).unwrap();
        assert!(json.contains("MacBookPro"));
    }

    #[test]
    fn an_online_peer_that_takes_no_input_needs_pairing() {
        let status = written("server", vec![local(), pc(true, false, "0.9.16")]);
        let check = Checklist::build(true, true, "server", Some(&status));
        assert!(check.ready_peer.is_none());
        let steps = steps(&check);
        assert_eq!(steps.len(), 1, "{steps:?}");
        assert!(steps[0].starts_with("PC is online but not taking input"));
    }

    #[test]
    fn an_older_peer_is_flagged_but_a_newer_one_is_not() {
        let mut older = pc(true, true, "0.0.0");
        older.name = "Old".into();
        let mut newer = pc(true, true, "9.9.9");
        newer.name = "New".into();
        let status = written("server", vec![local(), older, newer]);
        let check = Checklist::build(true, true, "server", Some(&status));
        assert_eq!(check.outdated_peer, Some(("Old".into(), "0.0.0".into())));
        assert_eq!(check.ready_peer.as_deref(), Some("Old"));

        // A peer whose version never arrived is not called outdated.
        let status = written("server", vec![local(), pc(true, true, "")]);
        let check = Checklist::build(true, true, "server", Some(&status));
        assert!(check.outdated_peer.is_none());
        assert_eq!(check.ready_peer.as_deref(), Some("PC"));
    }

    #[test]
    fn a_mykvm_peer_is_never_called_older_than_kvmflow_0_0_x() {
        let status = written("server", vec![local(), pc(true, true, "0.9.16")]);
        let check = Checklist::build(true, true, "server", Some(&status));
        assert!(check.outdated_peer.is_none());
        assert!(!check.pointer_on);
        let steps = steps(&check);
        assert_eq!(steps.len(), 1, "{steps:?}");
        assert!(steps[0].contains("the screen edge that touches PC"));
        assert!(next_steps(&check, "cn")[0].contains("「PC」相邻的屏幕边缘"));
    }

    #[test]
    fn when_the_pointer_is_already_over_there_the_step_says_so() {
        let mut status = written("server", vec![local(), pc(true, true, "0.9.16")]);
        status.active_device = Some("PC".into());
        let check = Checklist::build(true, true, "server", Some(&status));
        assert!(check.pointer_on);
        let steps = steps(&check);
        assert_eq!(steps.len(), 1, "{steps:?}");
        assert!(steps[0].contains("the pointer is on PC right now"));
    }

    #[test]
    fn an_unchosen_role_is_asked_for() {
        let check = Checklist::build(true, true, "unset", None);
        let steps = steps(&check);
        assert_eq!(steps.len(), 3, "{steps:?}");
        assert!(steps[0].contains("choose this computer's role"));
        assert!(steps[2].contains("No other computer was found"));
    }

    #[test]
    fn the_status_file_round_trips_without_secrets() {
        let mut status = written("server", vec![local(), pc(true, true, "0.9.16")]);
        status.pairing.detail = "MacBookPro".into();
        let json = serde_json::to_string(&status).unwrap();
        assert!(!json.contains("pairSecret"));
        let back: StatusFile = serde_json::from_str(&json).unwrap();
        assert_eq!(back, status);
        assert_eq!(back.pairing.detail, "MacBookPro");
        // A field this binary does not know yet, or one missing, is not an error.
        let back: StatusFile =
            serde_json::from_str(r#"{"writtenAtMs": 5, "pid": 7, "devices": [], "futureField": true}"#)
                .unwrap();
        assert_eq!(back.pid, 7);
        assert_eq!(back.machine_role, "");
        assert!(back.devices.is_empty());
        let back: StatusFile = serde_json::from_str(r#"{"devices": [{"name": "PC"}]}"#).unwrap();
        // A device in a file written before `added` existed was in the layout.
        assert!(back.devices[0].added);
    }

    #[test]
    fn a_report_reads_what_the_app_wrote() {
        let dir = tempfile::tempdir().unwrap();
        let report = collect_report(dir.path(), false).unwrap();
        assert!(!report.running);
        assert!(!report.configured);
        assert!(report.app.is_none());
        assert_eq!(report.next_steps.len(), 2, "{:?}", report.next_steps);
        assert_eq!(report.language, crate::default_language());
        assert!(report.log_tail.is_empty());

        let status = written("server", vec![local(), pc(true, true, "0.9.16")]);
        write_atomically(&dir.path().join(STATUS_FILE), &status).unwrap();
        let report = collect_report(dir.path(), true).unwrap();
        assert_eq!(report.pid, Some(4242));
        assert!(report.configured);
        assert_eq!(report.next_steps.len(), 1, "{:?}", report.next_steps);
        assert!(!report.log_tail.is_empty(), "{:?}", report.log_tail);
        assert!(
            fs::read_dir(dir.path())
                .unwrap()
                .all(|entry| !entry.unwrap().file_name().to_string_lossy().contains(".tmp")),
            "the temporary file must not be left behind"
        );
        let text = render(&report);
        assert!(text.contains("PC"), "{text}");
        assert!(text.contains("v0.9.16"), "{text}");
        assert!(text.contains("4242"), "{text}");
        assert!(text.contains("47833"), "{text}");
        let json = serde_json::to_string(&report).unwrap();
        assert!(json.contains("\"nextSteps\""), "{json}");
        assert!(!json.contains("pairSecret"));
    }

    #[test]
    fn the_log_tail_keeps_the_last_warnings_only() {
        let dir = tempfile::tempdir().unwrap();
        let mut log = String::from("[2026-12-12][10:00:00][kvmflow_lib][INFO] started\n");
        for index in 0..14 {
            log.push_str(&format!(
                "[2026-12-12][10:00:{index:02}][kvmflow_lib][WARN] warning {index}\n"
            ));
        }
        log.push_str("[2026-12-12][10:01:00][kvmflow_lib][ERROR] disk full\n");
        // A rotated copy is older and must lose to the live log.
        fs::write(dir.path().join("KVMFlow_2026-12-11.log"), "[WARN] old\n").unwrap();
        fs::OpenOptions::new()
            .write(true)
            .open(dir.path().join("KVMFlow_2026-12-11.log"))
            .unwrap()
            .set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(60))
            .unwrap();
        fs::write(dir.path().join("KVMFlow.log"), log).unwrap();
        let tail = log_tail(Some(dir.path()), "en");
        assert_eq!(tail.len(), LOG_TAIL_LINES, "{tail:?}");
        assert!(tail[0].ends_with("warning 5"), "{tail:?}");
        assert_eq!(tail[9], "[2026-12-12][10:01:00][kvmflow_lib][ERROR] disk full");

        fs::write(dir.path().join("KVMFlow.log"), "[INFO] nothing to see\n").unwrap();
        assert_eq!(
            log_tail(Some(dir.path()), "en"),
            vec!["No warnings or errors in the recent log."]
        );
        assert_eq!(
            log_tail(Some(dir.path()), "cn"),
            vec!["最近的日志里没有告警。"]
        );
    }

    #[test]
    fn without_a_log_the_report_says_so() {
        let dir = tempfile::tempdir().unwrap();
        let tail = log_tail(Some(dir.path()), "en");
        assert_eq!(tail, vec!["No log file was found: KVMFlow has not run on this computer yet."]);
        assert_eq!(log_tail(None, "en").len(), 1);
    }

    #[test]
    fn a_corrupt_status_file_is_reported_rather_than_guessed_from() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(STATUS_FILE), "{\"writtenAtMs\": \"yesterday\"}").unwrap();
        assert!(collect_report(dir.path(), false)
            .unwrap_err()
            .contains("is not a status KVMFlow wrote"));
    }

    #[test]
    fn without_a_lock_answer_the_status_file_age_decides() {
        let dir = tempfile::tempdir().unwrap();
        let mut status = written("server", vec![local()]);
        status.written_at_ms = now_ms();
        write_atomically(&dir.path().join(STATUS_FILE), &status).unwrap();
        let fresh = collect_report(dir.path(), false).unwrap();
        if fresh.running_source == "status file age" {
            assert!(fresh.running);
        }

        status.written_at_ms = now_ms() - FRESH_WITHIN_MS - 1_000;
        write_atomically(&dir.path().join(STATUS_FILE), &status).unwrap();
        let stale = collect_report(dir.path(), false).unwrap();
        if stale.running_source == "status file age" {
            assert!(!stale.running);
        }
        // Stale or not, what the app last wrote is still shown.
        assert_eq!(stale.pid, Some(4242));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_held_instance_lock_means_running_whatever_the_file_says() {
        let dir = tempfile::tempdir().unwrap();
        let mut status = written("server", vec![local()]);
        status.written_at_ms = now_ms() - 3 * FRESH_WITHIN_MS;
        write_atomically(&dir.path().join(STATUS_FILE), &status).unwrap();
        assert!(!collect_report(dir.path(), false).unwrap().running);

        let lock = fs::File::create(dir.path().join("instance.lock")).unwrap();
        lock.try_lock().unwrap();
        let report = collect_report(dir.path(), false).unwrap();
        assert!(report.running);
        assert_eq!(report.running_source, "lock");
        drop(lock);

        // Nobody holds it: asking must be able to take it, and leave it free.
        let lock = fs::File::create(dir.path().join("instance.lock")).unwrap();
        assert_eq!(lock_says_running(dir.path()), Some(false));
        assert!(lock.try_lock().is_ok());
    }

    #[test]
    fn a_device_in_the_layout_is_not_listed_twice_and_an_unseen_one_is_added() {
        let mut layout = crate::detect_fallback_layout();
        layout.machine_role = "server".into();
        // The required fields of a device, filled in the way a saved layout has them.
        let device = |json: serde_json::Value| serde_json::from_value::<Device>(json).unwrap();
        layout.devices = vec![
            device(serde_json::json!({
                "id": "local", "name": "This Mac", "platform": "macos", "host": "192.168.8.138",
                "color": "#4f6df5", "online": true, "role": "local", "screens": []
            })),
            device(serde_json::json!({
                "id": "pc", "name": "PC", "platform": "windows", "host": "192.168.8.19",
                "color": "#20c997", "online": false, "role": "client", "screens": []
            })),
        ];
        let announce = |id: &str, name: &str, role: &str, version: &str| {
            serde_json::from_value::<LanPeer>(serde_json::json!({
                "id": id, "name": name, "platform": "windows", "machineRole": role,
                "host": "LAPTOP", "ip": "192.168.8.19", "inputReady": true,
                "screenCount": 1, "appVersion": version, "lastSeenMs": now_ms()
            }))
            .unwrap()
        };
        let peers = vec![
            announce("pc", "PC", "client", "0.9.16"),
            announce("other", "Laptop", "client", "0.9.16"),
            // A computer of this one's own role is not something to add.
            announce("third", "iMac", "server", "0.9.16"),
        ];
        let devices = devices_for(&layout, &peers);
        let names: Vec<&str> = devices.iter().map(|device| device.name.as_str()).collect();
        assert_eq!(names, vec!["This Mac", "PC", "Laptop"], "{names:?}");
        // The added PC was saved offline; its announcement brings it online.
        let pc = &devices[1];
        assert!(pc.online && pc.input_ready);
        assert_eq!(pc.app_version.as_deref(), Some("0.9.16"));
        let laptop = &devices[2];
        assert_eq!(laptop.role, "client");
        assert!(laptop.online);
        assert!(!laptop.added);
    }

    #[test]
    fn options_are_read_in_any_order() {
        let args = |list: &[&str]| list.iter().map(|arg| arg.to_string()).collect::<Vec<_>>();
        let (dir, json, log) =
            parse_args(&args(&["--log", "--config-dir", "/tmp/x", "--json"])).unwrap();
        assert_eq!(dir.as_deref(), Some(Path::new("/tmp/x")));
        assert!(json && log);
        assert!(parse_args(&args(&["--config-dir"])).unwrap_err().contains("needs a folder"));
        assert!(parse_args(&args(&["--verbose"]))
            .unwrap_err()
            .starts_with("unknown option --verbose"));
    }
}
