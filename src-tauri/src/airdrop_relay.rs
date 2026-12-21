//! Files that land in `~/Downloads` while this Mac drives another computer go
//! on to that computer, so an AirDrop to the Mac ends up on the PC too.
//!
//! Only the top level of `~/Downloads` is watched, only plain files are
//! relayed, and a file is sent once its size has stopped changing. Whatever was
//! already there when KVMFlow started is left alone: those were not AirDrops.
//!
//! Only macOS runs the relay; a test build on another system compiles it so the
//! routing rules stay covered there, where nothing calls it.
#![cfg_attr(all(not(target_os = "macos"), test), allow(dead_code))]

use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
#[cfg(target_os = "macos")]
use std::thread;

use serde::{Deserialize, Serialize};

#[cfg(target_os = "macos")]
use tauri::Manager;

#[cfg(target_os = "macos")]
use crate::AppRuntime;
use crate::Device;

/// `~/Downloads` is read this often. An AirDrop appears within this time of
/// arriving; a file is sent once two reads in a row see the same size.
#[cfg_attr(all(not(target_os = "macos"), test), allow(dead_code))]
const POLL_INTERVAL: Duration = Duration::from_secs(2);
/// A file that keeps changing this long (an unfinished download, a video still
/// being written) is not an AirDrop: forget it rather than hold it forever.
#[cfg_attr(all(not(target_os = "macos"), test), allow(dead_code))]
const SETTLE_TIMEOUT: Duration = Duration::from_secs(10 * 60);

/// What to do with files that land in `~/Downloads`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum AirdropRelay {
    /// Forward them only while the pointer is over another computer.
    #[default]
    Auto,
    /// Forward them whenever another computer is reachable.
    Always,
    /// Never.
    Never,
}

/// Where a settled file should go, if anywhere.
#[cfg_attr(all(not(target_os = "macos"), test), allow(dead_code))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Route {
    /// Send it to this device.
    Send(String),
    /// Do not send it: here is why.
    Skip(&'static str),
}

/// The first other computer worth sending to: online, able to take files, and
/// not running an older protocol than this one speaks.
#[cfg_attr(all(not(target_os = "macos"), test), allow(dead_code))]
fn eligible(devices: &[Device]) -> Option<&Device> {
    devices
        .iter()
        .find(|device| {
            device.role != "local"
                && device.online
                && !device.upgrading
                && !device.transport_public_key.trim().is_empty()
                && device.quic_port != 0
                && device.protocol_version == crate::quic_transport::PROTOCOL_VERSION
        })
}

/// Decides what happens to a file that has finished arriving.
#[cfg_attr(all(not(target_os = "macos"), test), allow(dead_code))]
pub(crate) fn route(
    mode: AirdropRelay,
    file_transfer_enabled: bool,
    remote_input_active: bool,
    devices: &[Device],
) -> Route {
    if mode == AirdropRelay::Never {
        return Route::Skip("relay is off");
    }
    if !file_transfer_enabled {
        return Route::Skip("file transfer is off");
    }
    if mode == AirdropRelay::Auto && !remote_input_active {
        return Route::Skip("the pointer is on this computer");
    }
    match eligible(devices) {
        Some(device) => Route::Send(device.id.clone()),
        None => Route::Skip("no other computer is ready to take files"),
    }
}

/// What one read of the watched folder found.
#[cfg_attr(all(not(target_os = "macos"), test), allow(dead_code))]
#[derive(Debug, Default)]
pub(crate) struct Scan {
    /// Files seen for the first time. Not sent yet: they may still be growing.
    pub started: Vec<PathBuf>,
    /// Files whose size is the same as last time, so they are whole.
    pub settled: Vec<PathBuf>,
}

/// What the previous read learned about a file.
#[cfg_attr(all(not(target_os = "macos"), test), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Tracked {
    /// In the folder before KVMFlow started: never relayed, even untouched.
    Preexisting(u64),
    /// Arrived while KVMFlow was watching.
    Seen(u64),
}

/// Records what is in `dir` right now as pre-existing. Files already there are
/// not AirDrops: KVMFlow was not running to catch them.
#[cfg_attr(all(not(target_os = "macos"), test), allow(dead_code))]
pub(crate) fn snapshot(dir: &Path, tracked: &mut HashMap<PathBuf, Tracked>) {
    tracked.clear();
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !wanted_name(&path) {
            continue;
        }
        let Ok(metadata) = entry.metadata() else { continue };
        if metadata.is_file() {
            tracked.insert(path, Tracked::Preexisting(metadata.len()));
        }
    }
}

/// Compares one read of `dir` with the previous one. `tracked` carries what the
/// last read saw; `handled` holds files already sent or deliberately skipped.
#[cfg_attr(all(not(target_os = "macos"), test), allow(dead_code))]
pub(crate) fn scan(
    dir: &Path,
    tracked: &mut HashMap<PathBuf, Tracked>,
    handled: &HashSet<PathBuf>,
) -> Scan {
    let mut scan = Scan::default();
    let Ok(entries) = fs::read_dir(dir) else {
        tracked.clear();
        return scan;
    };
    let mut present = HashMap::with_capacity(tracked.len());
    for entry in entries.flatten() {
        let path = entry.path();
        if !wanted_name(&path) {
            continue;
        }
        let Ok(metadata) = entry.metadata() else { continue };
        if !metadata.is_file() {
            continue;
        }
        let size = metadata.len();
        if handled.contains(&path) {
            // Keep handled files in `tracked` so `watch` retains them in
            // `handled` until deleted, instead of forgetting and re-offering
            // every settled download on the next scan.
            present.insert(path, Tracked::Preexisting(size));
            continue;
        }
        match tracked.get(&path).copied() {
            Some(Tracked::Preexisting(before)) if before == size => {
                present.insert(path, Tracked::Preexisting(size));
            }
            // A pre-existing file that has changed is new content: send it once
            // it stops changing.
            Some(Tracked::Preexisting(_)) => {
                scan.started.push(path.clone());
                present.insert(path, Tracked::Seen(size));
            }
            Some(Tracked::Seen(before)) if before == size => {
                scan.settled.push(path.clone());
                present.insert(path, Tracked::Seen(size));
            }
            Some(Tracked::Seen(_)) => {
                scan.started.push(path.clone());
                present.insert(path, Tracked::Seen(size));
            }
            None => {
                scan.started.push(path.clone());
                present.insert(path, Tracked::Seen(size));
            }
        }
    }
    *tracked = present;
    scan
}

/// Watches `~/Downloads` until the app quits.
#[cfg_attr(all(not(target_os = "macos"), test), allow(dead_code))]
#[cfg(target_os = "macos")]
pub(crate) fn spawn(app: tauri::AppHandle) {
    let Some(downloads) = downloads_dir() else {
        log::warn!("no Downloads folder, so AirDrop files cannot be relayed");
        return;
    };
    let _ = thread::Builder::new()
        .name("kvmflow-airdrop".into())
        .spawn(move || watch(app, downloads));
}

#[cfg_attr(all(not(target_os = "macos"), test), allow(dead_code))]
#[cfg(target_os = "macos")]
fn watch(app: tauri::AppHandle, downloads: PathBuf) {
    let mut tracked: HashMap<PathBuf, Tracked> = HashMap::new();
    snapshot(&downloads, &mut tracked);
    // When each file was first seen, so one that never stops changing is
    // eventually forgotten instead of held forever.
    let mut first_seen: HashMap<PathBuf, std::time::Instant> = HashMap::new();
    let mut handled: HashSet<PathBuf> = HashSet::new();
    let mut last_mode = AirdropRelay::Auto;
    loop {
        thread::sleep(POLL_INTERVAL);
        let Some(state) = app.try_state::<AppRuntime>() else {
            return;
        };
        let layout = state.layout_snapshot();
        let mode = layout.airdrop_relay;
        if mode != last_mode {
            last_mode = mode;
            log::info!("AirDrop relay: {mode:?}");
        }

        let scan = scan(&downloads, &mut tracked, &handled);
        let now = std::time::Instant::now();
        for path in &scan.started {
            first_seen.entry(path.clone()).or_insert(now);
        }
        let stuck: Vec<PathBuf> = first_seen
            .iter()
            .filter(|(_, at)| now.duration_since(**at) >= SETTLE_TIMEOUT)
            .map(|(path, _)| path.clone())
            .collect();
        for path in stuck {
            first_seen.remove(&path);
            tracked.remove(&path);
        }
        // Only a file the watcher saw arrive can be an AirDrop.
        let mut settled: Vec<PathBuf> = scan
            .settled
            .into_iter()
            .filter(|path| first_seen.contains_key(path))
            .collect();
        if settled.is_empty() {
            continue;
        }
        settled.sort();

        let route = if mode == AirdropRelay::Never {
            Route::Skip("relay is off")
        } else {
            route(
                mode,
                layout.file_transfer_enabled,
                state.remote_input_active.load(std::sync::atomic::Ordering::Relaxed),
                &layout.devices,
            )
        };
        for path in settled {
            first_seen.remove(&path);
            // Sent once, or skipped for good: either way it is not offered again.
            handled.insert(path.clone());
            match &route {
                Route::Send(device) => match crate::send_files_to_device_inner(
                    state.inner(),
                    device,
                    &[path.to_string_lossy().into_owned()],
                    crate::DropMode::TransfersFolder,
                ) {
                    Ok(summary) => log::info!(
                        "relayed {} to {} ({} bytes)",
                        path.display(),
                        summary.target_name,
                        summary.byte_count
                    ),
                    Err(error) => log::warn!("could not relay {}: {error}", path.display()),
                },
                Route::Skip(reason) => log::info!("not relaying {}: {reason}", path.display()),
            }
        }
        // A file deleted from the folder is gone for good: forgetting it lets a
        // later download with the same name be relayed.
        handled.retain(|path| tracked.contains_key(path));
    }
}

fn downloads_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(|home| Path::new(&home).join("Downloads"))
}

/// macOS writes `.DS_Store`, `.localized` and a `.download` partial beside a
/// file on its way in; none of them is something to send.
#[cfg_attr(all(not(target_os = "macos"), test), allow(dead_code))]
fn wanted_name(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| !name.starts_with('.'))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The devices of the crate's test layout, renamed and given a role.
    fn devices() -> Vec<Device> {
        let layout = crate::tests::test_layout();
        layout
            .devices
            .into_iter()
            .map(|mut device| {
                if device.role == "client" {
                    device.id = "pc".into();
                }
                device
            })
            .collect()
    }

    fn device(role: &str) -> Device {
        devices()
            .into_iter()
            .find(|device| (role == "local") == (device.role == "local"))
            .unwrap_or_else(|| panic!("the test layout has no {role} device"))
    }

    fn watching(dir: &Path) -> (HashMap<PathBuf, Tracked>, HashSet<PathBuf>) {
        let mut tracked = HashMap::new();
        snapshot(dir, &mut tracked);
        (tracked, HashSet::new())
    }

    #[test]
    fn auto_sends_only_while_the_pointer_is_remote() {
        let devices = devices();
        assert_eq!(
            route(AirdropRelay::Auto, true, false, &devices),
            Route::Skip("the pointer is on this computer")
        );
        assert_eq!(route(AirdropRelay::Auto, true, true, &devices), Route::Send("pc".into()));
        assert_eq!(route(AirdropRelay::Always, true, false, &devices), Route::Send("pc".into()));
        assert_eq!(route(AirdropRelay::Never, true, true, &devices), Route::Skip("relay is off"));
    }

    #[test]
    fn nothing_is_sent_when_the_target_is_not_ready() {
        let offline = [device("client")].map(|mut device| {
            device.online = false;
            device
        });
        assert!(matches!(route(AirdropRelay::Always, true, true, &offline), Route::Skip(_)));
        let old = [device("client")].map(|mut device| {
            device.protocol_version = 0;
            device
        });
        assert!(matches!(route(AirdropRelay::Always, true, true, &old), Route::Skip(_)));
        let no_key = [device("client")].map(|mut device| {
            device.transport_public_key.clear();
            device
        });
        assert!(matches!(route(AirdropRelay::Always, true, true, &no_key), Route::Skip(_)));
        assert!(matches!(
            route(AirdropRelay::Always, false, true, &[device("client")]),
            Route::Skip("file transfer is off")
        ));
        assert!(matches!(route(AirdropRelay::Always, true, true, &[device("local")]), Route::Skip(_)));
    }

    #[test]
    fn a_file_is_sent_once_its_size_stops_changing() {
        let dir = tempfile::tempdir().unwrap();
        let (mut tracked, handled) = watching(dir.path());
        let file = dir.path().join("photo.jpg");
        fs::write(&file, "half").unwrap();
        let first = scan(dir.path(), &mut tracked, &handled);
        assert_eq!(first.started, vec![file.clone()]);
        assert!(first.settled.is_empty());
        let second = scan(dir.path(), &mut tracked, &handled);
        assert!(second.started.is_empty());
        assert_eq!(second.settled, vec![file.clone()]);
    }

    #[test]
    fn a_file_already_there_when_watching_started_is_never_sent() {
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("old.zip");
        fs::write(&old, "finished long ago").unwrap();
        let (mut tracked, handled) = watching(dir.path());
        // Two reads see the same size: nothing about this file is news.
        let first = scan(dir.path(), &mut tracked, &handled);
        let second = scan(dir.path(), &mut tracked, &handled);
        assert!(first.started.is_empty() && first.settled.is_empty());
        assert!(second.started.is_empty() && second.settled.is_empty());

        // Rewritten while KVMFlow watches, though, is new content.
        fs::write(&old, "new content").unwrap();
        assert_eq!(scan(dir.path(), &mut tracked, &handled).started, vec![old.clone()]);
        assert_eq!(scan(dir.path(), &mut tracked, &handled).settled, vec![old]);
    }

    #[test]
    fn a_file_still_growing_is_not_sent() {
        let dir = tempfile::tempdir().unwrap();
        let (mut tracked, handled) = watching(dir.path());
        let file = dir.path().join("movie.mov");
        fs::write(&file, "part").unwrap();
        scan(dir.path(), &mut tracked, &handled);
        fs::write(&file, "a longer part").unwrap();
        let grown = scan(dir.path(), &mut tracked, &handled);
        assert_eq!(grown.started, vec![file.clone()]);
        assert!(grown.settled.is_empty());
        assert_eq!(scan(dir.path(), &mut tracked, &handled).settled, vec![file]);
    }

    #[test]
    fn handled_files_are_never_offered_again() {
        let dir = tempfile::tempdir().unwrap();
        let (mut tracked, _) = watching(dir.path());
        let file = dir.path().join("done.txt");
        fs::write(&file, "x").unwrap();
        scan(dir.path(), &mut tracked, &HashSet::new());
        let mut handled = HashSet::from([file.clone()]);
        let again = scan(dir.path(), &mut tracked, &handled);
        assert!(again.started.is_empty() && again.settled.is_empty());
        // Handled files stay tracked while present on disk so retain keeps them.
        handled.retain(|path| tracked.contains_key(path));
        assert!(handled.contains(&file));
        let third = scan(dir.path(), &mut tracked, &handled);
        assert!(third.started.is_empty() && third.settled.is_empty());

        fs::remove_file(&file).unwrap();
        let after_delete = scan(dir.path(), &mut tracked, &handled);
        assert!(after_delete.started.is_empty() && after_delete.settled.is_empty());
        handled.retain(|path| tracked.contains_key(path));
        assert!(!handled.contains(&file));
    }

    #[test]
    fn hidden_files_and_folders_are_ignored() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(".DS_Store"), "x").unwrap();
        fs::write(dir.path().join(".photo.jpg.download"), "x").unwrap();
        fs::create_dir(dir.path().join("folder")).unwrap();
        let (mut tracked, handled) = watching(dir.path());
        assert!(tracked.is_empty());
        let result = scan(dir.path(), &mut tracked, &handled);
        assert!(result.started.is_empty() && result.settled.is_empty());
        assert!(tracked.is_empty());
    }

    #[test]
    fn a_missing_folder_is_not_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let gone = dir.path().join("Downloads");
        let mut tracked = HashMap::from([(gone.join("old.txt"), Tracked::Seen(3))]);
        let result = scan(&gone, &mut tracked, &HashSet::new());
        assert!(result.started.is_empty() && result.settled.is_empty());
        assert!(tracked.is_empty());
    }
}
