//! Files that arrive in the KVMFlow Transfers folder pile up: every transfer
//! leaves one behind. With cleanup on, files that have sat there longer than
//! the chosen number of days are deleted, once shortly after start and then
//! once a day.

use std::{
    fs,
    path::Path,
    time::{Duration, SystemTime},
};

/// The choices offered in Settings. 0 means the folder is never cleaned.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct CleanupDays(pub u64);

impl CleanupDays {
    pub(crate) const CHOICES: [u64; 4] = [0, 1, 7, 30];

    /// Any saved value becomes one of the choices: a hand-edited file must not
    /// silently mean "delete everything" or "never".
    pub(crate) fn normalize(days: u64) -> Self {
        if Self::CHOICES.contains(&days) {
            Self(days)
        } else {
            Self(0)
        }
    }
}

impl<'de> serde::Deserialize<'de> for CleanupDays {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Ok(Self::normalize(u64::deserialize(deserializer)?))
    }
}

impl serde::Serialize for CleanupDays {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_u64(self.0)
    }
}

fn expired(modified: SystemTime, now: SystemTime, days: u64) -> bool {
    now.duration_since(modified)
        .map(|age| age >= Duration::from_secs(days * 24 * 60 * 60))
        .unwrap_or(false)
}

/// Deletes the plain files at the top level of `dir` whose contents were last
/// written more than `days` days ago. Folders, hidden files and the transfer
/// staging folder are left alone: only whole transfers are KVMFlow's to remove.
pub(crate) fn clean(dir: &Path, days: u64, now: SystemTime) -> usize {
    if days == 0 {
        return 0;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    let mut removed = 0;
    for entry in entries.flatten() {
        let path = entry.path();
        if !wanted_name(&path) {
            continue;
        }
        let Ok(metadata) = entry.metadata() else { continue };
        if !metadata.is_file() {
            continue;
        }
        let Ok(modified) = metadata.modified() else { continue };
        if !expired(modified, now, days) {
            continue;
        }
        match fs::remove_file(&path) {
            Ok(()) => {
                removed += 1;
                log::info!("removed old transfer {}", path.display());
            }
            Err(error) => log::warn!("could not remove {}: {error}", path.display()),
        }
    }
    removed
}

fn wanted_name(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| !name.starts_with('.'))
}

/// Cleans once a few minutes after start, then every day, until the app quits.
pub(crate) fn spawn(app: tauri::AppHandle) {
    use tauri::Manager;
    let _ = std::thread::Builder::new()
        .name("kvmflow-transfers-cleanup".into())
        .spawn(move || {
            std::thread::sleep(Duration::from_secs(60));
            loop {
                if let Some(state) = app.try_state::<crate::AppRuntime>() {
                    let days = state.layout_snapshot().transfers_cleanup_days.0;
                    if days > 0 {
                        if let Ok(dir) = crate::file_transfer_receive_root(&app) {
                            clean(&dir, days, SystemTime::now());
                        }
                    }
                } else {
                    return;
                }
                std::thread::sleep(Duration::from_secs(24 * 60 * 60));
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    fn open_for_mtime(path: &Path) -> std::io::Result<fs::File> {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_WRITE_ATTRIBUTES: u32 = 0x0100;
        const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
        fs::OpenOptions::new()
            .access_mode(FILE_WRITE_ATTRIBUTES)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(path)
    }

    #[cfg(not(windows))]
    fn open_for_mtime(path: &Path) -> std::io::Result<fs::File> {
        // On Unix a directory opened read-only can still have its times set.
        fs::File::open(path)
    }

    fn age(path: &Path, days: u64) {
        let file = open_for_mtime(path).unwrap();
        let when = SystemTime::now() - Duration::from_secs(days * 24 * 60 * 60 + 60);
        file.set_modified(when).unwrap();
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn only_old_plain_files_are_removed() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("old.pdf"), "x").unwrap();
        age(&dir.path().join("old.pdf"), 8);
        fs::write(dir.path().join("new.pdf"), "x").unwrap();
        age(&dir.path().join("new.pdf"), 1);
        fs::write(dir.path().join(".partial"), "x").unwrap();
        age(&dir.path().join(".partial"), 30);
        fs::create_dir(dir.path().join("folder")).unwrap();
        age(&dir.path().join("folder"), 30);

        assert_eq!(clean(dir.path(), 7, SystemTime::now()), 1);
        assert_eq!(names(dir.path()), vec![".partial", "folder", "new.pdf"]);
    }

    #[test]
    fn zero_days_means_never() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("ancient.zip"), "x").unwrap();
        age(&dir.path().join("ancient.zip"), 365);
        assert_eq!(clean(dir.path(), 0, SystemTime::now()), 0);
        assert_eq!(names(dir.path()), vec!["ancient.zip"]);
    }

    #[test]
    fn a_missing_folder_is_not_an_error() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(clean(&dir.path().join("gone"), 7, SystemTime::now()), 0);
    }

    #[test]
    fn saved_values_become_one_of_the_choices() {
        assert_eq!(CleanupDays::normalize(0), CleanupDays(0));
        for days in [1, 7, 30] {
            assert_eq!(CleanupDays::normalize(days), CleanupDays(days));
        }
        for days in [2, 365, u64::MAX] {
            assert_eq!(CleanupDays::normalize(days), CleanupDays(0));
        }
    }

    #[test]
    fn settings_round_trip_as_a_number() {
        let json = serde_json::to_string(&CleanupDays(7)).unwrap();
        assert_eq!(json, "7");
        assert_eq!(serde_json::from_str::<CleanupDays>("7").unwrap(), CleanupDays(7));
        assert_eq!(serde_json::from_str::<CleanupDays>("999").unwrap(), CleanupDays(0));
    }

    #[test]
    fn a_file_with_a_future_time_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("clock-skew.txt");
        fs::write(&path, "x").unwrap();
        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(SystemTime::now() + Duration::from_secs(3600))
            .unwrap();
        assert_eq!(clean(dir.path(), 1, SystemTime::now()), 0);
    }
}
