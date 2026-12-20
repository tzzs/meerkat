use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use windows::core::{GUID, Interface, PCWSTR, PWSTR};
use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_MORE_DATA, ERROR_NO_MORE_ITEMS, ERROR_SUCCESS, FILETIME};
use windows::Win32::Storage::FileSystem::{MOVEFILE_WRITE_THROUGH, MoveFileExW, WIN32_FIND_DATAW};
use windows::Win32::System::Com::{CLSCTX_ALL, CoCreateInstance, IPersistFile, STGM_READ};
use windows::Win32::System::Registry::{
    HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_SET_VALUE, KEY_WOW64_32KEY, KEY_WOW64_64KEY,
    REG_BINARY, REG_EXPAND_SZ, REG_SZ, REG_VALUE_TYPE, RegCloseKey, RegDeleteValueW, RegEnumValueW, RegOpenKeyExW,
    RegQueryInfoKeyW, RegQueryValueExW, RegSetValueExW,
};
use windows::Win32::UI::Shell::{IShellLinkW, SLGP_RAWPATH};

const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const STARTUP_APPROVED_RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
const STARTUP_APPROVED_RUN32: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run32";
const STARTUP_APPROVED_FOLDER: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder";
const BACKUP_FILE: &str = "startup-backups.json";
static NEXT_BACKUP: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StartupSource {
    UserRun,
    MachineRun64,
    MachineRun32,
    UserStartupFolder,
    CommonStartupFolder,
}

impl StartupSource {
    fn machine_run(self) -> bool {
        matches!(self, Self::MachineRun64 | Self::MachineRun32)
    }

    fn registry(self) -> bool {
        matches!(self, Self::UserRun | Self::MachineRun64 | Self::MachineRun32)
    }

    fn location(self) -> &'static str {
        match self {
            Self::UserRun => r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
            Self::MachineRun64 => r"HKLM\Software\Microsoft\Windows\CurrentVersion\Run (64-bit)",
            Self::MachineRun32 => r"HKLM\Software\Microsoft\Windows\CurrentVersion\Run (32-bit)",
            Self::UserStartupFolder => "shell:startup",
            Self::CommonStartupFolder => "shell:common startup",
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StartupRisk {
    AffectsAllUsers,
    TargetMissing,
    TargetUnknown,
    NetworkTarget,
    TemporaryLocation,
    ScriptTarget,
    AmbiguousCommand,
    ShortcutUnreadable,
    UnsupportedEntry,
    DestinationExists,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StartupErrorCode {
    AccessDenied,
    Cancelled,
    NotFound,
    Changed,
    DestinationExists,
    BackupFailed,
    BackupUnavailable,
    Protected,
    Unsupported,
    Io,
    Unavailable,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ModifiedTimeKind {
    File,
    RegistryKey,
    Unknown,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupItem {
    pub id: String,
    pub revision: String,
    pub name: String,
    pub command: Option<String>,
    pub arguments: String,
    pub source: StartupSource,
    pub location: String,
    pub enabled: bool,
    pub modified_at_ms: Option<u64>,
    pub modified_time_kind: ModifiedTimeKind,
    pub file_path: Option<String>,
    pub reveal_path: Option<String>,
    pub risks: Vec<StartupRisk>,
    pub can_toggle: bool,
    #[serde(default)]
    pub requires_elevation: bool,
    pub access_denied: bool,
    pub can_delete: bool,
    pub protected: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BackupOperation {
    Disable,
    Delete,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupBackup {
    pub id: String,
    pub item_id: String,
    pub name: String,
    pub source: StartupSource,
    pub command: Option<String>,
    pub location: String,
    pub created_at_ms: u64,
    pub operation: BackupOperation,
    pub restored: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegistryPayload {
    name: String,
    value_kind: RegistryValueKind,
    value: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum RegistryValueKind {
    Sz,
    ExpandSz,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShortcutPayload {
    original_path: PathBuf,
    active_path: PathBuf,
    stored_path: PathBuf,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum BackupPayload {
    Registry(RegistryPayload),
    Shortcut(ShortcutPayload),
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BackupRecord {
    #[serde(flatten)]
    backup: StartupBackup,
    payload: BackupPayload,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupWarning {
    pub source: Option<StartupSource>,
    pub code: StartupErrorCode,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupSnapshot {
    pub items: Vec<StartupItem>,
    pub backups: Vec<StartupBackup>,
    pub warnings: Vec<StartupWarning>,
}

#[derive(Clone, Debug)]
enum NativeEntry {
    Registry { payload: RegistryPayload, exists: bool, approved_disabled: bool },
    Shortcut { original_path: PathBuf, active_path: PathBuf, logical_name: String, approved_disabled: bool, conflict: bool },
    UnsupportedFile,
}

#[derive(Clone, Debug)]
struct Observation {
    item: StartupItem,
    native: NativeEntry,
}

use meerkat_startup_consent as consent;

#[cfg(feature = "machine-consent")]
const PINNED_WORKER: &[u8] = include_bytes!("../target/consent/release/meerkat-startup-consent.exe");
#[cfg(not(feature = "machine-consent"))]
const PINNED_WORKER: &[u8] = &[];

fn machine_request(entry: &Observation) -> Option<consent::Request> {
    let item = &entry.item;
    if PINNED_WORKER.is_empty() || item.protected || !item.source.machine_run() || !item.can_toggle
        || item.risks.iter().any(|risk| *risk != StartupRisk::AffectsAllUsers)
        || !matches!(entry.native, NativeEntry::Registry { exists: true, .. }) {
        return None;
    }
    consent::launcher::prepare(&item.name, item.source == StartupSource::MachineRun32,
        item.command.as_deref()?, item.enabled, PINNED_WORKER)
}

pub struct Store {
    dir: PathBuf,
    records: Vec<BackupRecord>,
    backup_error: bool,
    own_exe: PathBuf,
}

impl Store {
    pub fn open(data_dir: &Path) -> Self {
        let path = data_dir.join(BACKUP_FILE);
        let (records, backup_error) = match fs::read_to_string(&path) {
            Ok(raw) => match serde_json::from_str(&raw) {
                Ok(records) => (records, false),
                Err(_) => (Vec::new(), true),
            },
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (Vec::new(), false),
            Err(_) => (Vec::new(), true),
        };
        Self {
            dir: data_dir.to_path_buf(),
            records,
            backup_error,
            own_exe: std::env::current_exe().unwrap_or_default(),
        }
    }

    fn build_observations(&self) -> (Vec<Observation>, Vec<StartupWarning>) {
        let (mut observations, mut warnings) = self.scan();
        if self.backup_error {
            warnings.push(StartupWarning { source: None, code: StartupErrorCode::BackupUnavailable });
        }
        let unavailable: HashSet<_> = warnings.iter().filter_map(|warning| warning.source).collect();
        let known: HashSet<_> = observations.iter().map(|entry| entry.item.id.clone()).collect();
        for record in self.records.iter().filter(|record| !record.backup.restored) {
            if record.backup.operation != BackupOperation::Disable || known.contains(&record.backup.item_id) {
                continue;
            }
            let BackupPayload::Registry(payload) = &record.payload else { continue };
            if unavailable.contains(&record.backup.source) {
                continue;
            }
            let item = disabled_registry_item(&record.backup, payload, &self.own_exe);
            observations.push(Observation {
                item,
                native: NativeEntry::Registry { payload: payload.clone(), exists: false, approved_disabled: false },
            });
        }
        // Probe existing keys with RegOpenKeyExW only. No key is created or changed.
        // Approval and Run can have different ACLs. Recheck on every mutation.
        for entry in &mut observations {
            let item = &mut entry.item;
            if self.backup_error || item.source == StartupSource::CommonStartupFolder {
                item.can_toggle = false;
                item.can_delete = false;
                continue;
            }
            if item.protected { continue; }
            if item.source.machine_run() {
                let request = machine_request(entry);
                let item = &mut entry.item;
                item.can_delete = false;
                item.can_toggle = request.is_some();
                item.requires_elevation = request.is_some();
                if let Some(request) = request { item.revision = request.revision(); }
                continue;
            }
            let run_denied = item.source.registry() && open_registry(item.source, true).is_err();
            let approved = matches!(entry.native,
                NativeEntry::Registry { approved_disabled: true, .. } |
                NativeEntry::Shortcut { approved_disabled: true, .. });
            let approval_denied = approved && open_startup_approved(item.source, true).is_err();
            // Deleting a disabled HKCU backup only reclassifies a local record.
            // Restoring it still requires write access to the Run key.
            let local_backup = item.source == StartupSource::UserRun
                && matches!(entry.native, NativeEntry::Registry { exists: false, .. });
            restrict_actions(item, run_denied, approval_denied, local_backup);
        }
        (observations, warnings)
    }

    pub fn list(&self) -> Result<StartupSnapshot, StartupErrorCode> {
        let (mut observations, warnings) = self.build_observations();
        observations.sort_by(|a, b| {
            a.item.name.to_lowercase().cmp(&b.item.name.to_lowercase()).then_with(|| a.item.id.cmp(&b.item.id))
        });
        let backups = self.records.iter().filter(|record| !record.backup.restored).map(|record| record.backup.clone()).collect();
        Ok(StartupSnapshot { items: observations.into_iter().map(|entry| entry.item).collect(), backups, warnings })
    }

    fn set_enabled(&mut self, id: &str, enabled: bool, expected_revision: &str) -> Result<Option<consent::Request>, StartupErrorCode> {
        let observation = self.observation(id, expected_revision)?;
        if observation.item.source.machine_run() {
            let item = &observation.item;
            if !item.can_toggle || !item.requires_elevation || enabled == item.enabled {
                return Err(StartupErrorCode::Protected);
            }
            return machine_request(&observation).filter(|request| request.revision() == expected_revision)
                .map(Some).ok_or(StartupErrorCode::Changed);
        }
        self.set_user_enabled(observation, id, enabled)?;
        Ok(None)
    }

    fn set_user_enabled(&mut self, observation: Observation, id: &str, enabled: bool) -> Result<(), StartupErrorCode> {
        if observation.item.enabled == enabled {
            return Ok(());
        }
        self.ensure_writable(&observation.item)?;
        if observation.item.access_denied { return Err(StartupErrorCode::AccessDenied); }
        if !observation.item.can_toggle {
            return Err(StartupErrorCode::Unsupported);
        }
        match &observation.native {
            NativeEntry::Registry { payload, exists, approved_disabled } => {
                if enabled {
                    if *exists && *approved_disabled {
                        set_startup_approved_enabled(observation.item.source, &payload.name)?;
                        self.mark_restored(id)?;
                    } else {
                        let record = self.disable_backup(id)?.ok_or(StartupErrorCode::BackupUnavailable)?;
                        restore_registry(record.backup.source, &record.payload)?;
                        clear_startup_approved_if_disabled(record.backup.source, &payload.name);
                        self.mark_restored(&record.backup.id)?;
                    }
                } else {
                    let record = self.registry_backup(&observation.item, payload.clone(), BackupOperation::Disable)?;
                    self.records.push(record.clone());
                    self.save_records()?;
                    if let Err(error) = delete_registry_value(record.backup.source, &payload.name) {
                        self.rollback_backup(&record.backup.id);
                        return Err(error);
                    }
                }
            }
            NativeEntry::Shortcut { original_path, active_path, logical_name, approved_disabled, .. } => {
                if enabled {
                    if *approved_disabled {
                        set_startup_approved_enabled(observation.item.source, logical_name)?;
                        self.mark_restored(id)?;
                    } else {
                        enable_shortcut_file(original_path, active_path)?;
                        clear_startup_approved_if_disabled(observation.item.source, logical_name);
                        self.mark_restored(id)?;
                    }
                } else {
                    let record = self.shortcut_backup(&observation.item, original_path, active_path, BackupOperation::Disable)?;
                    self.records.push(record.clone());
                    self.save_records()?;
                    let disabled = disabled_path(original_path);
                    if let Err(error) = rename_no_replace(active_path, &disabled) {
                        self.rollback_backup(&record.backup.id);
                        return Err(error);
                    }
                }
            }
            NativeEntry::UnsupportedFile => return Err(StartupErrorCode::Unsupported),
        }
        Ok(())
    }

    pub fn delete(&mut self, id: &str, expected_revision: &str) -> Result<(), StartupErrorCode> {
        let observation = self.observation(id, expected_revision)?;
        self.ensure_writable(&observation.item)?;
        if !observation.item.can_delete {
            return Err(StartupErrorCode::Unsupported);
        }
        match &observation.native {
            NativeEntry::Registry { payload, exists: true, .. } => {
                let record = self.registry_backup(&observation.item, payload.clone(), BackupOperation::Delete)?;
                self.records.push(record.clone());
                self.save_records()?;
                if let Err(error) = delete_registry_value(record.backup.source, &payload.name) {
                    self.rollback_backup(&record.backup.id);
                    return Err(error);
                }
            }
            NativeEntry::Registry { payload, exists: false, .. } => {
                let previous = self.records.clone();
                for record in &mut self.records {
                    if record.backup.item_id == id
                        && !record.backup.restored
                        && record.backup.operation == BackupOperation::Disable
                    {
                        record.backup.restored = true;
                    }
                }
                let record = self.registry_backup(&observation.item, payload.clone(), BackupOperation::Delete)?;
                self.records.push(record);
                if let Err(error) = self.save_records() {
                    self.records = previous;
                    return Err(error);
                }
            }
            NativeEntry::Shortcut { original_path, active_path, .. } => {
                let record = self.shortcut_backup(&observation.item, original_path, active_path, BackupOperation::Delete)?;
                self.records.push(record.clone());
                self.save_records()?;
                if let Err(error) = fs::remove_file(active_path).map_err(map_io) {
                    self.rollback_backup(&record.backup.id);
                    return Err(error);
                }
            }
            NativeEntry::UnsupportedFile => return Err(StartupErrorCode::Unsupported),
        }
        Ok(())
    }

    pub fn restore(&mut self, backup_id: &str) -> Result<(), StartupErrorCode> {
        let index = self.records.iter().position(|record| record.backup.id == backup_id).ok_or(StartupErrorCode::NotFound)?;
        if self.records[index].backup.restored {
            return Ok(());
        }
        if self.records[index].backup.source.machine_run() || self.records[index].backup.source == StartupSource::CommonStartupFolder {
            return Err(StartupErrorCode::Protected);
        }
        match self.records[index].payload.clone() {
            BackupPayload::Registry(payload) => {
                let source = self.records[index].backup.source;
                match read_registry_value(source, &payload.name) {
                    Ok((kind, value)) if kind == payload.value_kind && value == payload.value => {}
                    Ok(_) => return Err(StartupErrorCode::DestinationExists),
                    Err(StartupErrorCode::NotFound) => write_registry_value(source, &payload)?,
                    Err(error) => return Err(error),
                }
            }
            BackupPayload::Shortcut(payload) => restore_shortcut(&payload)?,
        }
        self.mark_restored(backup_id)
    }

    pub fn reveal(&self, id: &str, expected_revision: &str) -> Result<(), StartupErrorCode> {
        let observation = self.observation(id, expected_revision)?;
        let path = observation.item.reveal_path.ok_or(StartupErrorCode::NotFound)?;
        if !Path::new(&path).is_file() {
            return Err(StartupErrorCode::NotFound);
        }
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer.exe")
            .raw_arg(format!("/select,\"{path}\""))
            .spawn()
            .map(|_| ())
            .map_err(map_io)
    }

    fn scan(&self) -> (Vec<Observation>, Vec<StartupWarning>) {
        let mut entries = Vec::new();
        let mut warnings = Vec::new();
        for source in [StartupSource::UserRun, StartupSource::MachineRun64, StartupSource::MachineRun32] {
            match scan_registry(source) {
                Ok(found) => entries.extend(found),
                Err(error) => warnings.push(StartupWarning { source: Some(source), code: error }),
            }
        }
        let _ = crate::audio::init_com();
        for source in [StartupSource::UserStartupFolder, StartupSource::CommonStartupFolder] {
            match startup_folder(source).and_then(|folder| scan_folder(source, &folder)) {
                Ok(found) => entries.extend(found),
                Err(error) => warnings.push(StartupWarning { source: Some(source), code: error }),
            }
        }
        (entries, warnings)
    }

    fn observation(&self, id: &str, expected_revision: &str) -> Result<Observation, StartupErrorCode> {
        let (observations, _) = self.build_observations();
        let observation = observations.into_iter().find(|entry| entry.item.id == id).ok_or(StartupErrorCode::NotFound)?;
        if observation.item.revision != expected_revision {
            return Err(StartupErrorCode::Changed);
        }
        Ok(observation)
    }

    fn ensure_writable(&self, item: &StartupItem) -> Result<(), StartupErrorCode> {
        if self.backup_error {
            return Err(StartupErrorCode::BackupUnavailable);
        }
        if item.protected || item.source.machine_run() || item.source == StartupSource::CommonStartupFolder {
            return Err(StartupErrorCode::Protected);
        }
        if item.access_denied && !item.can_delete { return Err(StartupErrorCode::AccessDenied); }
        if !item.can_toggle && !item.can_delete {
            return Err(StartupErrorCode::Unsupported);
        }
        Ok(())
    }

    fn registry_backup(&self, item: &StartupItem, payload: RegistryPayload, operation: BackupOperation) -> Result<BackupRecord, StartupErrorCode> {
        let backup = self.new_backup(item, operation);
        Ok(BackupRecord { backup, payload: BackupPayload::Registry(payload) })
    }

    fn shortcut_backup(
        &self,
        item: &StartupItem,
        original_path: &Path,
        active_path: &Path,
        operation: BackupOperation,
    ) -> Result<BackupRecord, StartupErrorCode> {
        let backup = self.new_backup(item, operation);
        let folder = self.dir.join("startup").join("backups").join(&backup.id);
        fs::create_dir_all(&folder).map_err(map_io)?;
        let stored_path = folder.join("payload.bin");
        fs::copy(active_path, &stored_path).map_err(|_| StartupErrorCode::BackupFailed)?;
        if fs::metadata(&stored_path).ok().map(|meta| meta.len()) != fs::metadata(active_path).ok().map(|meta| meta.len()) {
            return Err(StartupErrorCode::BackupFailed);
        }
        Ok(BackupRecord {
            backup,
            payload: BackupPayload::Shortcut(ShortcutPayload {
                original_path: original_path.to_path_buf(),
                active_path: active_path.to_path_buf(),
                stored_path,
            }),
        })
    }

    fn new_backup(&self, item: &StartupItem, operation: BackupOperation) -> StartupBackup {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
        let sequence = NEXT_BACKUP.fetch_add(1, Ordering::Relaxed);
        let id = stable_id(&format!("{}:{}:{stamp}:{sequence}", item.id, serde_json::to_string(&operation).unwrap_or_default()));
        StartupBackup {
            id,
            item_id: item.id.clone(),
            name: item.name.clone(),
            source: item.source,
            command: item.command.clone(),
            location: item.location.clone(),
            created_at_ms: now_ms(),
            operation,
            restored: false,
        }
    }

    fn save_records(&mut self) -> Result<(), StartupErrorCode> {
        if self.backup_error {
            return Err(StartupErrorCode::BackupUnavailable);
        }
        let raw = serde_json::to_string_pretty(&self.records).map_err(|_| StartupErrorCode::BackupFailed)?;
        let path = self.dir.join(BACKUP_FILE);
        fs::create_dir_all(&self.dir).map_err(|_| StartupErrorCode::BackupFailed)?;
        let tmp = self.dir.join(format!("{BACKUP_FILE}.{}.tmp", std::process::id()));
        fs::write(&tmp, raw).map_err(|_| StartupErrorCode::BackupFailed)?;
        fs::rename(&tmp, &path).map_err(|_| StartupErrorCode::BackupFailed)?;
        Ok(())
    }

    fn mark_restored(&mut self, id: &str) -> Result<(), StartupErrorCode> {
        let mut changed = false;
        for record in &mut self.records {
            if record.backup.id == id || (record.backup.item_id == id && record.backup.operation == BackupOperation::Disable) {
                record.backup.restored = true;
                changed = true;
            }
        }
        if changed { self.save_records()?; }
        Ok(())
    }

    fn disable_backup(&self, item_id: &str) -> Result<Option<BackupRecord>, StartupErrorCode> {
        Ok(self.records.iter().rev().find(|record| record.backup.item_id == item_id && !record.backup.restored && record.backup.operation == BackupOperation::Disable).cloned())
    }

    fn rollback_backup(&mut self, id: &str) {
        if let Some(index) = self.records.iter().position(|record| record.backup.id == id) {
            let removed = self.records.remove(index);
            if let BackupPayload::Shortcut(payload) = removed.payload {
                let _ = fs::remove_file(payload.stored_path);
            }
            let _ = self.save_records();
        }
    }
}

fn restrict_actions(item: &mut StartupItem, run_denied: bool, approval_denied: bool, local_backup: bool) {
    if run_denied || approval_denied {
        item.access_denied = true;
        item.can_toggle = false;
        item.can_delete &= local_backup;
    }
}

fn ensure_writable_actions(item: &mut StartupItem) {
    if item.protected {
        item.can_toggle = false;
        item.can_delete = false;
    }
}

fn enable_shortcut_file(original_path: &Path, active_path: &Path) -> Result<(), StartupErrorCode> {
    if original_path.exists() {
        return Err(StartupErrorCode::DestinationExists);
    }
    rename_no_replace(active_path, original_path)
}

/// In Windows' `StartupApproved` keys, each `REG_BINARY` value begins with a status byte:
/// even (`0x00`, `0x02`, `0x06`, …) means enabled; odd (`0x03`, `0x07`, …) means disabled
/// by Task Manager or Windows Settings.
fn startup_approved_enabled(bytes: &[u8]) -> Option<bool> {
    bytes.first().map(|status| status & 1 == 0)
}

fn registry_item(
    source: StartupSource,
    name: String,
    kind: RegistryValueKind,
    raw: String,
    modified_at_ms: Option<u64>,
    own_exe: &Path,
) -> Observation {
    registry_item_with_state(source, name, kind, raw, modified_at_ms, own_exe, true, false)
}

fn registry_item_with_state(
    source: StartupSource,
    name: String,
    kind: RegistryValueKind,
    raw: String,
    modified_at_ms: Option<u64>,
    own_exe: &Path,
    enabled: bool,
    approved_disabled: bool,
) -> Observation {
    let (_, arguments, file_path) = parse_command(&raw);
    let mut risks = Vec::new();
    if matches!(source, StartupSource::MachineRun64 | StartupSource::MachineRun32 | StartupSource::CommonStartupFolder) {
        risks.push(StartupRisk::AffectsAllUsers);
    }
    add_target_risks(&mut risks, file_path.as_deref(), &arguments);
    if raw.trim_start().starts_with('"') && !raw.trim_start()[1..].contains('"') {
        risks.push(StartupRisk::AmbiguousCommand);
    }
    let protected = file_path.as_deref().is_some_and(|path| is_meerkat_target(path, own_exe));
    if protected {
        risks.push(StartupRisk::UnsupportedEntry);
    }
    let revision = stable_id(&format!("{source:?}:{name}:{kind:?}:{raw}:{enabled}"));
    let mut item = StartupItem {
        id: stable_id(&format!("{source:?}:{}", name.to_lowercase())),
        revision,
        name,
        command: Some(raw),
        arguments,
        source,
        location: source.location().to_string(),
        enabled,
        modified_at_ms,
        modified_time_kind: if modified_at_ms.is_some() { ModifiedTimeKind::RegistryKey } else { ModifiedTimeKind::Unknown },
        file_path,
        reveal_path: None,
        risks,
        can_toggle: true,
        requires_elevation: false,
        access_denied: false,
        can_delete: true,
        protected,
    };
    if let Some(path) = item.file_path.clone().filter(|path| Path::new(path).is_file()) {
        item.reveal_path = Some(path);
    }
    ensure_writable_actions(&mut item);
    let native = NativeEntry::Registry {
        payload: RegistryPayload { name: item.name.clone(), value_kind: kind, value: item.command.clone().unwrap_or_default() },
        exists: true,
        approved_disabled,
    };
    Observation { item, native }
}

fn disabled_registry_item(backup: &StartupBackup, payload: &RegistryPayload, own_exe: &Path) -> StartupItem {
    let mut observation = registry_item(backup.source, payload.name.clone(), payload.value_kind, payload.value.clone(), None, own_exe);
    observation.item.enabled = false;
    observation.item.revision = stable_id(&format!("{}:{}", observation.item.revision, backup.id));
    observation.item.modified_time_kind = ModifiedTimeKind::Unknown;
    observation.item.modified_at_ms = None;
    observation.item
}

fn folder_item(source: StartupSource, path: &Path, enabled: bool, own_exe: &Path) -> Observation {
    folder_item_with_state(source, path, enabled, false, own_exe)
}

fn folder_item_with_state(
    source: StartupSource,
    path: &Path,
    enabled: bool,
    approved_disabled: bool,
    own_exe: &Path,
) -> Observation {
    let name = path.file_name().and_then(|name| name.to_str()).unwrap_or_default().to_string();
    let logical = if enabled || approved_disabled { name.clone() } else { name.strip_suffix(".disabled").unwrap_or(&name).to_string() };
    let display_name = Path::new(&logical).file_stem().and_then(|name| name.to_str()).unwrap_or(&logical).to_string();
    let original_path = path.with_file_name(&logical);
    let active_path = path.to_path_buf();
    let mut risks = Vec::new();
    if source == StartupSource::CommonStartupFolder {
        risks.push(StartupRisk::AffectsAllUsers);
    }
    let (command, arguments, mut file_path) = read_link(path);
    if command.is_none() {
        risks.push(StartupRisk::ShortcutUnreadable);
    }
    add_target_risks(&mut risks, file_path.as_deref(), &arguments);
    let protected = file_path.as_deref().is_some_and(|path| is_meerkat_target(path, own_exe));
    let modified_at_ms = fs::metadata(path).ok().and_then(|meta| modified_ms(&meta));
    let revision = stable_id(&format!("{source:?}:{}:{}:{}:{}:{}", logical.to_lowercase(), enabled, approved_disabled, fs::metadata(path).ok().map(|meta| meta.len()).unwrap_or_default(), modified_at_ms.unwrap_or_default()));
    let mut item = StartupItem {
        id: stable_id(&format!("{source:?}:{}", logical.to_lowercase())),
        revision,
        name: display_name,
        command,
        arguments,
        source,
        location: path.parent().and_then(|path| path.to_str()).unwrap_or_default().to_string(),
        enabled,
        modified_at_ms,
        modified_time_kind: if modified_at_ms.is_some() { ModifiedTimeKind::File } else { ModifiedTimeKind::Unknown },
        file_path: file_path.take(),
        reveal_path: Some(path.to_string_lossy().into_owned()),
        risks,
        can_toggle: true,
        requires_elevation: false,
        access_denied: false,
        can_delete: true,
        protected,
    };
    ensure_writable_actions(&mut item);
    Observation {
        item,
        native: NativeEntry::Shortcut {
            original_path,
            active_path,
            logical_name: logical,
            approved_disabled,
            conflict: false,
        },
    }
}

fn unsupported_file_item(source: StartupSource, path: &Path) -> Observation {
    let name = path.file_name().and_then(|name| name.to_str()).unwrap_or_default().to_string();
    let mut risks = vec![StartupRisk::UnsupportedEntry];
    if source == StartupSource::CommonStartupFolder {
        risks.push(StartupRisk::AffectsAllUsers);
    }
    let modified_at_ms = fs::metadata(path).ok().and_then(|meta| modified_ms(&meta));
    let item = StartupItem {
        id: stable_id(&format!("{source:?}:{}", name.to_lowercase())),
        revision: stable_id(&format!("{source:?}:{name}:{}", modified_at_ms.unwrap_or_default())),
        name,
        command: None,
        arguments: String::new(),
        source,
        location: path.parent().and_then(|path| path.to_str()).unwrap_or_default().to_string(),
        enabled: true,
        modified_at_ms,
        modified_time_kind: if modified_at_ms.is_some() { ModifiedTimeKind::File } else { ModifiedTimeKind::Unknown },
        file_path: None,
        reveal_path: Some(path.to_string_lossy().into_owned()),
        risks,
        can_toggle: false,
        requires_elevation: false,
        access_denied: false,
        can_delete: false,
        protected: false,
    };
    Observation { item, native: NativeEntry::UnsupportedFile }
}

enum RegistryRead {
    End,
    Skip,
    Value(String, RegistryValueKind, String),
}

fn scan_registry(source: StartupSource) -> Result<Vec<Observation>, StartupErrorCode> {
    if !source.registry() {
        return Err(StartupErrorCode::Unsupported);
    }
    let key = match open_registry(source, false) {
        Ok(key) => key,
        // A clean Windows profile may not have a Run key yet; absent means empty, not unavailable.
        Err(StartupErrorCode::NotFound) => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let approved = read_startup_approved(source);
    let modified_at_ms = registry_modified_ms(&key);
    let own_exe = std::env::current_exe().unwrap_or_default();
    let mut entries = Vec::new();
    let mut index = 0u32;
    loop {
        let (name, kind, raw) = match registry_value(&key, index) {
            Ok(RegistryRead::Value(name, kind, raw)) => (name, kind, raw),
            Ok(RegistryRead::Skip) => {
                index += 1;
                continue;
            }
            Ok(RegistryRead::End) => break,
            Err(error) => return Err(error),
        };
        let approved_disabled = approved.get(&name.to_lowercase()).copied() == Some(false);
        entries.push(registry_item_with_state(source, name, kind, raw, modified_at_ms, &own_exe, !approved_disabled, approved_disabled));
        index += 1;
    }
    Ok(entries)
}
fn scan_folder(source: StartupSource, folder: &Path) -> Result<Vec<Observation>, StartupErrorCode> {
    let own_exe = std::env::current_exe().unwrap_or_default();
    let approved = read_startup_approved(source);
    let mut entries = Vec::new();
    let read = fs::read_dir(folder).map_err(map_io)?;
    for entry in read {
        let Ok(entry) = entry else { continue };
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if name.eq_ignore_ascii_case("desktop.ini") {
            continue;
        }
        let lower = name.to_lowercase();
        if lower.ends_with(".lnk") {
            let approved_disabled = approved.get(&lower).copied() == Some(false);
            entries.push(folder_item_with_state(source, &path, !approved_disabled, approved_disabled, &own_exe));
        } else if lower.ends_with(".lnk.disabled") {
            entries.push(folder_item(source, &path, false, &own_exe));
        } else {
            entries.push(unsupported_file_item(source, &path));
        }
    }
    let mut by_id: HashMap<String, Observation> = HashMap::new();
    for entry in entries {
        if let Some(existing) = by_id.get_mut(&entry.item.id) {
            existing.item.risks.push(StartupRisk::DestinationExists);
            existing.item.can_toggle = false;
            existing.item.can_delete = false;
            if let NativeEntry::Shortcut { conflict, .. } = &mut existing.native {
                *conflict = true;
            }
        } else {
            by_id.insert(entry.item.id.clone(), entry);
        }
    }
    Ok(by_id.into_values().collect())
}

fn startup_folder(source: StartupSource) -> Result<PathBuf, StartupErrorCode> {
    let base = match source {
        StartupSource::UserStartupFolder => std::env::var_os("APPDATA"),
        StartupSource::CommonStartupFolder => std::env::var_os("ProgramData"),
        _ => return Err(StartupErrorCode::Unsupported),
    }.ok_or(StartupErrorCode::Unavailable)?;
    Ok(PathBuf::from(base).join(r"Microsoft\Windows\Start Menu\Programs\Startup"))
}

struct RegKey(HKEY);

impl Drop for RegKey {
    fn drop(&mut self) {
        unsafe {
            let _ = RegCloseKey(self.0);
        }
    }
}

fn open_registry(source: StartupSource, write: bool) -> Result<RegKey, StartupErrorCode> {
    if write && (source.machine_run() || source == StartupSource::CommonStartupFolder) { return Err(StartupErrorCode::Protected); }
    let (root, view): (HKEY, Option<windows::Win32::System::Registry::REG_SAM_FLAGS>) = match source {
        StartupSource::UserRun => (HKEY_CURRENT_USER, None),
        StartupSource::MachineRun64 => (HKEY_LOCAL_MACHINE, Some(KEY_WOW64_64KEY)),
        StartupSource::MachineRun32 => (HKEY_LOCAL_MACHINE, Some(KEY_WOW64_32KEY)),
        _ => return Err(StartupErrorCode::Unsupported),
    };
    let mut access = if write { KEY_SET_VALUE } else { KEY_READ };
    if let Some(view) = view {
        access = access | view;
    }
    let subkey = wide(RUN_KEY);
    let mut key = HKEY::default();
    let status = unsafe { RegOpenKeyExW(root, PCWSTR(subkey.as_ptr()), None, access, &mut key) };
    if status == ERROR_SUCCESS {
        Ok(RegKey(key))
    } else {
        Err(map_win32(status.0))
    }
}

fn open_startup_approved(source: StartupSource, write: bool) -> Result<RegKey, StartupErrorCode> {
    if write && (source.machine_run() || source == StartupSource::CommonStartupFolder) { return Err(StartupErrorCode::Protected); }
    let (root, view, subkey_str): (HKEY, Option<windows::Win32::System::Registry::REG_SAM_FLAGS>, &str) = match source {
        StartupSource::UserRun => (HKEY_CURRENT_USER, None, STARTUP_APPROVED_RUN),
        StartupSource::MachineRun64 => (HKEY_LOCAL_MACHINE, Some(KEY_WOW64_64KEY), STARTUP_APPROVED_RUN),
        StartupSource::MachineRun32 => (HKEY_LOCAL_MACHINE, Some(KEY_WOW64_64KEY), STARTUP_APPROVED_RUN32),
        StartupSource::UserStartupFolder => (HKEY_CURRENT_USER, None, STARTUP_APPROVED_FOLDER),
        StartupSource::CommonStartupFolder => (HKEY_LOCAL_MACHINE, Some(KEY_WOW64_64KEY), STARTUP_APPROVED_FOLDER),
    };
    let mut access = if write { KEY_SET_VALUE } else { KEY_READ };
    if let Some(view) = view {
        access = access | view;
    }
    let subkey = wide(subkey_str);
    let mut key = HKEY::default();
    let status = unsafe { RegOpenKeyExW(root, PCWSTR(subkey.as_ptr()), None, access, &mut key) };
    if status == ERROR_SUCCESS {
        Ok(RegKey(key))
    } else {
        Err(map_win32(status.0))
    }
}

fn read_startup_approved(source: StartupSource) -> HashMap<String, bool> {
    let mut map = HashMap::new();
    let Ok(key) = open_startup_approved(source, false) else {
        return map;
    };
    let mut index = 0u32;
    let mut name = vec![0u16; 512];
    loop {
        let mut name_len = name.len() as u32;
        let mut kind = 0u32;
        let status = unsafe {
            RegEnumValueW(key.0, index, Some(PWSTR(name.as_mut_ptr())), &mut name_len, None, Some(&mut kind), None, None)
        };
        if status == ERROR_NO_MORE_ITEMS {
            break;
        }
        if status == ERROR_MORE_DATA {
            name.resize((name_len as usize + 1).max(name.len() * 2), 0);
            continue;
        }
        if status != ERROR_SUCCESS {
            break;
        }
        index += 1;
        if REG_VALUE_TYPE(kind) != REG_BINARY {
            continue;
        }
        let end = name.iter().position(|value| *value == 0).unwrap_or(name_len as usize);
        let value_name = String::from_utf16_lossy(&name[..end]);
        if let Some(bytes) = query_binary_value(&key, &value_name) {
            if let Some(enabled) = startup_approved_enabled(&bytes) {
                map.insert(value_name.to_lowercase(), enabled);
            }
        }
    }
    map
}

fn query_binary_value(key: &RegKey, name: &str) -> Option<Vec<u8>> {
    let value_name = wide(name);
    for _ in 0..3 {
        let mut kind = REG_VALUE_TYPE::default();
        let mut size = 0u32;
        let status = unsafe { RegQueryValueExW(key.0, PCWSTR(value_name.as_ptr()), None, Some(&mut kind), None, Some(&mut size)) };
        if status != ERROR_SUCCESS || kind != REG_BINARY || size == 0 {
            return None;
        }
        let mut bytes = vec![0u8; size as usize];
        let mut written = size;
        let status = unsafe { RegQueryValueExW(key.0, PCWSTR(value_name.as_ptr()), None, Some(&mut kind), Some(bytes.as_mut_ptr()), Some(&mut written)) };
        if status == ERROR_MORE_DATA {
            continue;
        }
        if status != ERROR_SUCCESS {
            return None;
        }
        bytes.truncate(written as usize);
        return Some(bytes);
    }
    None
}

fn set_startup_approved_enabled(source: StartupSource, name: &str) -> Result<(), StartupErrorCode> {
    let key = open_startup_approved(source, true)?;
    let value_name = wide(name);
    // Windows Task Manager writes a 12-byte structure starting with 0x02 followed by a zeroed FILETIME when enabling.
    let bytes: [u8; 12] = [0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    let status = unsafe { RegSetValueExW(key.0, PCWSTR(value_name.as_ptr()), None, REG_BINARY, Some(&bytes)) };
    if status == ERROR_SUCCESS { Ok(()) } else { Err(map_win32(status.0)) }
}

fn clear_startup_approved_if_disabled(source: StartupSource, name: &str) {
    if read_startup_approved(source).get(&name.to_lowercase()).copied() == Some(false) {
        let _ = set_startup_approved_enabled(source, name);
    }
}

fn registry_value(key: &RegKey, index: u32) -> Result<RegistryRead, StartupErrorCode> {
    let mut name = vec![0u16; 512];
    loop {
        let mut name_len = name.len() as u32;
        let mut kind = 0u32;
        let status = unsafe {
            RegEnumValueW(key.0, index, Some(PWSTR(name.as_mut_ptr())), &mut name_len, None, Some(&mut kind), None, None)
        };
        if status == ERROR_NO_MORE_ITEMS {
            return Ok(RegistryRead::End);
        }
        if status == ERROR_MORE_DATA {
            name.resize((name_len as usize + 1).max(name.len() * 2), 0);
            continue;
        }
        if status != ERROR_SUCCESS {
            return Err(map_win32(status.0));
        }
        let end = name.iter().position(|value| *value == 0).unwrap_or(name_len as usize);
        let name = String::from_utf16_lossy(&name[..end]);
        return match query_value(key, &name)? {
            Some((value_kind, raw)) => Ok(RegistryRead::Value(name, value_kind, raw)),
            None => Ok(RegistryRead::Skip),
        };
    }
}

fn query_value(key: &RegKey, name: &str) -> Result<Option<(RegistryValueKind, String)>, StartupErrorCode> {
    let value_name = wide(name);
    for _ in 0..3 {
        let mut kind = REG_VALUE_TYPE::default();
        let mut size = 0u32;
        let status = unsafe { RegQueryValueExW(key.0, PCWSTR(value_name.as_ptr()), None, Some(&mut kind), None, Some(&mut size)) };
        if status == ERROR_FILE_NOT_FOUND {
            return Ok(None);
        }
        if status != ERROR_SUCCESS {
            return Err(map_win32(status.0));
        }
        let value_kind = match kind {
            REG_SZ => RegistryValueKind::Sz,
            REG_EXPAND_SZ => RegistryValueKind::ExpandSz,
            _ => return Ok(None),
        };
        let mut bytes = vec![0u8; size as usize];
        let mut written = size;
        let status = unsafe { RegQueryValueExW(key.0, PCWSTR(value_name.as_ptr()), None, Some(&mut kind), Some(bytes.as_mut_ptr()), Some(&mut written)) };
        if status == ERROR_MORE_DATA {
            continue;
        }
        if status != ERROR_SUCCESS {
            return Err(map_win32(status.0));
        }
        bytes.truncate(written as usize);
        let units: Vec<u16> = bytes.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect();
        let end = units.iter().position(|value| *value == 0).unwrap_or(units.len());
        return Ok(Some((value_kind, String::from_utf16_lossy(&units[..end]))));
    }
    Err(StartupErrorCode::Io)
}

fn read_registry_value(source: StartupSource, name: &str) -> Result<(RegistryValueKind, String), StartupErrorCode> {
    let key = open_registry(source, false)?;
    query_value(&key, name)?.ok_or(StartupErrorCode::NotFound)
}

fn write_registry_value(source: StartupSource, payload: &RegistryPayload) -> Result<(), StartupErrorCode> {
    let key = open_registry(source, true)?;
    let name = wide(&payload.name);
    let mut units: Vec<u16> = payload.value.encode_utf16().chain(std::iter::once(0)).collect();
    let bytes: Vec<u8> = units.iter_mut().flat_map(|unit| unit.to_le_bytes()).collect();
    let kind = match payload.value_kind {
        RegistryValueKind::Sz => REG_SZ,
        RegistryValueKind::ExpandSz => REG_EXPAND_SZ,
    };
    let status = unsafe { RegSetValueExW(key.0, PCWSTR(name.as_ptr()), None, kind, Some(&bytes)) };
    if status == ERROR_SUCCESS { Ok(()) } else { Err(map_win32(status.0)) }
}

fn delete_registry_value(source: StartupSource, name: &str) -> Result<(), StartupErrorCode> {
    let key = open_registry(source, true)?;
    let name = wide(name);
    let status = unsafe { RegDeleteValueW(key.0, PCWSTR(name.as_ptr())) };
    if status == ERROR_SUCCESS { Ok(()) } else { Err(map_win32(status.0)) }
}

fn restore_registry(source: StartupSource, payload: &BackupPayload) -> Result<(), StartupErrorCode> {
    let BackupPayload::Registry(payload) = payload else { return Err(StartupErrorCode::BackupUnavailable) };
    match read_registry_value(source, &payload.name) {
        Ok((kind, value)) if kind == payload.value_kind && value == payload.value => Ok(()),
        Ok(_) => Err(StartupErrorCode::DestinationExists),
        Err(StartupErrorCode::NotFound) => write_registry_value(source, payload),
        Err(error) => Err(error),
    }
}

fn restore_shortcut(payload: &ShortcutPayload) -> Result<(), StartupErrorCode> {
    if !payload.stored_path.is_file() {
        return Err(StartupErrorCode::BackupUnavailable);
    }
    if payload.original_path.exists() {
        let same = fs::read(&payload.original_path).ok().zip(fs::read(&payload.stored_path).ok()).is_some_and(|(a, b)| a == b);
        if same {
            return Ok(());
        }
        return Err(StartupErrorCode::DestinationExists);
    }
    if payload.active_path.exists() {
        let same = fs::read(&payload.active_path).ok().zip(fs::read(&payload.stored_path).ok()).is_some_and(|(a, b)| a == b);
        if !same {
            return Err(StartupErrorCode::DestinationExists);
        }
        return rename_no_replace(&payload.active_path, &payload.original_path);
    }
    let parent = payload.original_path.parent().ok_or(StartupErrorCode::BackupUnavailable)?;
    fs::create_dir_all(parent).map_err(map_io)?;
    let tmp = parent.join(format!(".meerkat-restore-{}.tmp", std::process::id()));
    fs::copy(&payload.stored_path, &tmp).map_err(|_| StartupErrorCode::BackupFailed)?;
    rename_no_replace(&tmp, &payload.original_path)
}

fn read_link(path: &Path) -> (Option<String>, String, Option<String>) {
    let Some(path) = path.to_str() else { return (None, String::new(), None) };
    let path = wide(path);
    unsafe {
        let link = match CoCreateInstance::<_, IShellLinkW>(&GUID::from_u128(0x00021401_0000_0000_c000_000000000046), None, CLSCTX_ALL) {
            Ok(link) => link,
            Err(error) => {
                crate::diag::warn(format!("startup: shell link could not be created: {error}"));
                return (None, String::new(), None);
            }
        };
        let file = match link.cast::<IPersistFile>() {
            Ok(file) => file,
            Err(error) => {
                crate::diag::warn(format!("startup: shell link has no file interface: {error}"));
                return (None, String::new(), None);
            }
        };
        if let Err(error) = file.Load(PCWSTR(path.as_ptr()), STGM_READ) {
            crate::diag::warn(format!("startup: shell link could not be loaded: {error}"));
            return (None, String::new(), None);
        }
        let mut target_buffer = vec![0u16; 32768];
        let mut find_data: WIN32_FIND_DATAW = std::mem::zeroed();
        if let Err(error) = link.GetPath(&mut target_buffer, &mut find_data, SLGP_RAWPATH.0 as u32) {
            crate::diag::warn(format!("startup: shell link target could not be read: {error}"));
            return (None, String::new(), None);
        }
        let end = target_buffer.iter().position(|value| *value == 0).unwrap_or(target_buffer.len());
        let target = String::from_utf16_lossy(&target_buffer[..end]);
        let mut arguments_buffer = vec![0u16; 32768];
        let arguments = if link.GetArguments(&mut arguments_buffer).is_ok() {
            let end = arguments_buffer.iter().position(|value| *value == 0).unwrap_or(arguments_buffer.len());
            String::from_utf16_lossy(&arguments_buffer[..end])
        } else {
            String::new()
        };
        if target.is_empty() {
            (None, arguments, None)
        } else {
            (Some(target.clone()), arguments, Some(target))
        }
    }
}

fn parse_command(raw: &str) -> (Option<String>, String, Option<String>) {
    let expanded = expand_environment(raw);
    let trimmed = expanded.trim();
    if let Some(rest) = trimmed.strip_prefix('"') {
        if let Some(end) = rest.find('"') {
            let target = &rest[..end];
            let arguments = rest[end + 1..].trim().to_string();
            return (Some(target.to_string()), arguments.clone(), Some(target.to_string()));
        }
        return (Some(raw.to_string()), String::new(), None);
    }
    let lower = trimmed.to_lowercase();
    for extension in [".exe", ".com", ".bat", ".cmd", ".msi", ".ps1", ".vbs", ".js"] {
        let mut start = 0;
        while let Some(relative) = lower[start..].find(extension) {
            let end = start + relative + extension.len();
            if end == trimmed.len() || trimmed.as_bytes().get(end).is_some_and(u8::is_ascii_whitespace) {
                let target = trimmed[..end].to_string();
                let arguments = trimmed[end..].trim().to_string();
                return (Some(target.clone()), arguments.clone(), Some(target));
            }
            start = end;
        }
    }
    match trimmed.split_once(char::is_whitespace) {
        Some((target, arguments)) => (Some(target.to_string()), arguments.trim().to_string(), Some(target.to_string())),
        None if !trimmed.is_empty() => (Some(trimmed.to_string()), String::new(), Some(trimmed.to_string())),
        None => (Some(raw.to_string()), String::new(), None),
    }
}

fn expand_environment(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        let Some(end) = after.find('%') else {
            out.push_str(&rest[start..]);
            return out;
        };
        let name = &after[..end];
        match std::env::var(name) {
            Ok(value) => out.push_str(&value),
            Err(_) => {
                out.push('%');
                out.push_str(name);
                out.push('%');
            }
        }
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    out
}

fn add_target_risks(risks: &mut Vec<StartupRisk>, target: Option<&str>, arguments: &str) {
    let Some(target) = target.filter(|target| !target.is_empty()) else {
        risks.push(StartupRisk::TargetUnknown);
        return;
    };
    let lower = target.to_lowercase();
    if lower.starts_with(r"\\") || lower.starts_with("//") {
        risks.push(StartupRisk::NetworkTarget);
    }
    if [".bat", ".cmd", ".ps1", ".vbs", ".js", ".msi", ".reg"].iter().any(|extension| lower.ends_with(extension)) {
        risks.push(StartupRisk::ScriptTarget);
    }
    let temporary = std::env::temp_dir().to_string_lossy().to_lowercase();
    let appdata = std::env::var("LOCALAPPDATA").unwrap_or_default().to_lowercase();
    if (!temporary.is_empty() && lower.starts_with(&temporary))
        || (!appdata.is_empty() && lower.starts_with(&(appdata + r"\temp")))
    {
        risks.push(StartupRisk::TemporaryLocation);
    }
    if (target.contains('\\') || target.contains('/') || Path::new(target).is_absolute()) && !Path::new(target).is_file() {
        risks.push(StartupRisk::TargetMissing);
    }
    if arguments.to_lowercase().contains("powershell") || arguments.to_lowercase().contains("cmd.exe") {
        risks.push(StartupRisk::ScriptTarget);
    }
}

fn is_meerkat_target(target: &str, own_exe: &Path) -> bool {
    if !own_exe.as_os_str().is_empty() && target.eq_ignore_ascii_case(&own_exe.to_string_lossy()) {
        return true;
    }
    Path::new(target)
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.eq_ignore_ascii_case("meerkat.exe") || name.eq_ignore_ascii_case("pulse.exe"))
}

fn rename_no_replace(from: &Path, to: &Path) -> Result<(), StartupErrorCode> {
    let from = wide(&from.to_string_lossy());
    let to = wide(&to.to_string_lossy());
    unsafe { MoveFileExW(PCWSTR(from.as_ptr()), PCWSTR(to.as_ptr()), MOVEFILE_WRITE_THROUGH) }
        .map_err(|error| {
            let code = error.code().0 as u32;
            map_win32(if code & 0xFFFF_0000 == 0x8007_0000 { code & 0xFFFF } else { code })
        })
}

fn disabled_path(path: &Path) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(".disabled");
    path.with_file_name(name)
}

fn registry_modified_ms(key: &RegKey) -> Option<u64> {
    let mut time: FILETIME = unsafe { std::mem::zeroed() };
    let status = unsafe { RegQueryInfoKeyW(key.0, None, None, None, None, None, None, None, None, None, None, Some(&mut time)) };
    if status != ERROR_SUCCESS {
        return None;
    }
    let ticks = ((time.dwHighDateTime as u64) << 32) | time.dwLowDateTime as u64;
    const EPOCH_1601: u64 = 11_644_473_600;
    Some((ticks / 10_000_000).saturating_sub(EPOCH_1601) * 1000 + (ticks % 10_000_000) / 10_000)
}

fn modified_ms(meta: &fs::Metadata) -> Option<u64> {
    meta.modified().ok()?.duration_since(UNIX_EPOCH).ok().map(|duration| duration.as_millis() as u64)
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

fn stable_id(value: &str) -> String {
    let mut hash = 0xcbf29ce484222325u64;
    for byte in value.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn map_win32(code: u32) -> StartupErrorCode {
    match code {
        5 => StartupErrorCode::AccessDenied,
        1223 => StartupErrorCode::Cancelled,
        2 | 3 => StartupErrorCode::NotFound,
        80 | 183 => StartupErrorCode::DestinationExists,
        _ => StartupErrorCode::Io,
    }
}

fn map_io(error: std::io::Error) -> StartupErrorCode {
    if error.raw_os_error() == Some(1223) { return StartupErrorCode::Cancelled; }
    match error.kind() {
        std::io::ErrorKind::PermissionDenied => StartupErrorCode::AccessDenied,
        std::io::ErrorKind::NotFound => StartupErrorCode::NotFound,
        std::io::ErrorKind::AlreadyExists => StartupErrorCode::DestinationExists,
        _ => StartupErrorCode::Io,
    }
}

#[tauri::command(async)]
pub fn startup_list(state: tauri::State<'_, crate::ipc::AppState>) -> Result<StartupSnapshot, StartupErrorCode> {
    state.startup.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).list()
}

#[tauri::command]
pub async fn startup_set_enabled(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, crate::ipc::AppState>,
    id: String,
    enabled: bool,
    revision: String,
) -> Result<(), StartupErrorCode> {
    if window.label() != "main" || !window.is_focused().unwrap_or(false) {
        return Err(StartupErrorCode::Protected);
    }
    let request = state.startup.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
        .set_enabled(&id, enabled, &revision)?;
    let Some(request) = request else { return Ok(()) };
    if !window.is_focused().unwrap_or(false) { return Err(StartupErrorCode::Protected); }
    // Never hold the store lock or an async runtime worker during native consent.
    tauri::async_runtime::spawn_blocking(move || {
        request.launch(enabled, PINNED_WORKER)
    }).await.map_err(|_| StartupErrorCode::Unavailable)?.map_err(|error| match error {
        consent::Error::Cancelled => StartupErrorCode::Cancelled,
        consent::Error::Changed => StartupErrorCode::Changed,
        consent::Error::Denied => StartupErrorCode::AccessDenied,
        consent::Error::Unknown => StartupErrorCode::Unavailable,
    })
}

#[tauri::command(async)]
pub fn startup_delete(state: tauri::State<'_, crate::ipc::AppState>, id: String, revision: String) -> Result<(), StartupErrorCode> {
    state.startup.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).delete(&id, &revision)
}

#[tauri::command(async)]
pub fn startup_restore(state: tauri::State<'_, crate::ipc::AppState>, backup_id: String) -> Result<(), StartupErrorCode> {
    state.startup.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).restore(&backup_id)
}

#[tauri::command(async)]
pub fn startup_reveal(state: tauri::State<'_, crate::ipc::AppState>, id: String, revision: String) -> Result<(), StartupErrorCode> {
    state.startup.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).reveal(&id, &revision)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("meerkat-startup-{label}-{}-{}", std::process::id(), NEXT_BACKUP.fetch_add(1, Ordering::Relaxed)));
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn no_direct_machine_write_or_approval_fallback() {
        for source in [StartupSource::MachineRun32, StartupSource::MachineRun64, StartupSource::CommonStartupFolder] {
            // The write guard precedes any native key open.
            assert!(matches!(open_registry(source,true), Err(StartupErrorCode::Protected)));
            assert!(matches!(open_startup_approved(source,true), Err(StartupErrorCode::Protected)));
        }
        let mut fake = registry_item_with_state(StartupSource::MachineRun64, "Fixture".into(), RegistryValueKind::Sz,
            "fixture.exe".into(), None, Path::new("meerkat.exe"), true, false);
        fake.item.protected = true;
        assert!(machine_request(&fake).is_none());
        fake.item.protected = false;
        if let NativeEntry::Registry {exists, ..} = &mut fake.native { *exists=false; }
        assert!(machine_request(&fake).is_none());
    }

    #[test]
    fn the_products_own_startup_program_is_recognised_from_any_install_path() {
        let running = Path::new(r"E:\workspaces\Pulse\src-tauri\target\debug\meerkat.exe");
        assert!(is_meerkat_target(r"C:\Users\me\AppData\Local\Meerkat\meerkat.exe", running));
        assert!(is_meerkat_target(r"C:\Program Files\Pulse\pulse.exe", running));
        assert!(!is_meerkat_target(r"C:\Tools\meerkat.exe.old", running));
        assert!(!is_meerkat_target(r"C:\Tools\pulsesync.exe", running));
    }

    #[test]
    fn command_paths_with_spaces_keep_their_arguments() {
        let (command, arguments, target) = parse_command(r#""C:\Program Files\App\app.exe" --hidden"#);
        assert_eq!(command.as_deref(), Some(r"C:\Program Files\App\app.exe"));
        assert_eq!(arguments, "--hidden");
        assert_eq!(target.as_deref(), Some(r"C:\Program Files\App\app.exe"));
        assert_eq!(parse_command(r"C:\Program Files\App\app.exe --flag").2.as_deref(), Some(r"C:\Program Files\App\app.exe"));
    }

    #[test]
    fn ids_are_stable_across_case_but_distinguish_sources() {
        let a = registry_item(StartupSource::UserRun, "Editor".into(), RegistryValueKind::Sz, "editor.exe".into(), None, Path::new(""));
        let b = registry_item(StartupSource::UserRun, "EDITOR".into(), RegistryValueKind::Sz, "editor.exe".into(), None, Path::new(""));
        let c = registry_item(StartupSource::MachineRun64, "Editor".into(), RegistryValueKind::Sz, "editor.exe".into(), None, Path::new(""));
        assert_eq!(a.item.id, b.item.id);
        assert_ne!(a.item.id, c.item.id);
    }

    #[test]
    fn shortcut_disable_and_restore_preserve_the_file() {
        let dir = temp_dir("shortcut");
        let original = dir.join("Notes.lnk");
        fs::write(&original, b"shortcut payload").unwrap();
        let store = Store::open(&dir);
        let item = folder_item(StartupSource::UserStartupFolder, &original, true, Path::new("meerkat.exe")).item;
        let mut record = store.shortcut_backup(&item, &original, &original, BackupOperation::Disable).unwrap();
        let disabled = disabled_path(&original);
        fs::rename(&original, &disabled).unwrap();
        fs::rename(&disabled, &original).unwrap();
        let BackupPayload::Shortcut(payload) = &record.payload else { panic!("test created a shortcut backup") };
        restore_shortcut(payload).unwrap();
        assert_eq!(fs::read(&original).unwrap(), b"shortcut payload");
        record.backup.restored = true;
    }

    #[test]
    fn a_disabled_rename_never_replaces_an_existing_file() {
        let dir = temp_dir("no-replace");
        let from = dir.join("App.lnk");
        let to = dir.join("App.lnk.disabled");
        fs::write(&from, b"active").unwrap();
        fs::write(&to, b"somebody else").unwrap();
        assert_eq!(rename_no_replace(&from, &to), Err(StartupErrorCode::DestinationExists));
        assert_eq!(fs::read(&from).unwrap(), b"active");
        assert_eq!(fs::read(&to).unwrap(), b"somebody else");
    }

    #[test]
    fn restore_never_overwrites_a_different_shortcut() {
        let dir = temp_dir("conflict");
        let original = dir.join("Notes.lnk");
        let stored = dir.join("payload.bin");
        fs::write(&stored, b"old").unwrap();
        fs::write(&original, b"new").unwrap();
        let payload = ShortcutPayload { original_path: original.clone(), active_path: original.clone(), stored_path: stored };
        assert_eq!(restore_shortcut(&payload), Err(StartupErrorCode::DestinationExists));
        assert_eq!(fs::read(&original).unwrap(), b"new");
    }

    #[test]
    fn a_corrupt_backup_ledger_blocks_writes_and_survives() {
        let dir = temp_dir("ledger");
        fs::write(dir.join(BACKUP_FILE), b"not json").unwrap();
        let mut store = Store::open(&dir);
        assert!(store.list().unwrap().warnings.iter().any(|warning| warning.code == StartupErrorCode::BackupUnavailable));
        assert_eq!(store.save_records(), Err(StartupErrorCode::BackupUnavailable));
        assert_eq!(fs::read(dir.join(BACKUP_FILE)).unwrap(), b"not json");
    }

    #[test]
    fn registry_backups_roundtrip_the_original_type_and_text() {
        let record = BackupRecord {
            backup: StartupBackup {
                id: "backup".into(), item_id: "item".into(), name: "Test".into(), source: StartupSource::UserRun,
                command: Some("%TEMP%\\app.exe".into()), location: StartupSource::UserRun.location().into(),
                created_at_ms: 1, operation: BackupOperation::Disable, restored: false,
            },
            payload: BackupPayload::Registry(RegistryPayload { name: "Test".into(), value_kind: RegistryValueKind::ExpandSz, value: "%TEMP%\\app.exe".into() }),
        };
        let decoded: BackupRecord = serde_json::from_str(&serde_json::to_string(&record).unwrap()).unwrap();
        assert_eq!(decoded.payload, record.payload);
    }

    #[test]
    fn effective_permissions_only_restrict_existing_actions() {
        let mut item = registry_item(StartupSource::UserRun, "Demo".into(), RegistryValueKind::Sz,
            "demo.exe".into(), None, Path::new("")).item;
        restrict_actions(&mut item, false, false, false);
        assert!(item.can_toggle && item.can_delete);
        restrict_actions(&mut item, true, false, true);
        assert!(!item.can_toggle && item.can_delete && item.access_denied);
        restrict_actions(&mut item, false, true, false);
        assert!(!item.can_toggle && !item.can_delete && item.access_denied);
        restrict_actions(&mut item, false, false, false);
        assert!(!item.can_toggle);
        assert_eq!(map_win32(1223), StartupErrorCode::Cancelled);
        assert_eq!(map_win32(5), StartupErrorCode::AccessDenied);
    }

    #[test]
    fn startup_approved_status_byte_distinguishes_enabled_and_disabled() {
        assert_eq!(startup_approved_enabled(&[0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), Some(true));
        assert_eq!(startup_approved_enabled(&[0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), Some(true));
        assert_eq!(startup_approved_enabled(&[0x00, 0, 0, 0]), Some(true));
        assert_eq!(startup_approved_enabled(&[0x03, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8]), Some(false));
        assert_eq!(startup_approved_enabled(&[0x07, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), Some(false));
        assert_eq!(startup_approved_enabled(&[]), None);
    }

    #[test]
    fn deleting_a_disabled_registry_entry_records_a_delete_backup() {
        let dir = temp_dir("delete-disabled-reg");
        let fake_name = format!("MeerkatNonExistentStartup_{}", std::process::id());
        let item_id = stable_id(&format!("{:?}:{}", StartupSource::UserRun, fake_name.to_lowercase()));
        let record = BackupRecord {
            backup: StartupBackup {
                id: "disable-backup-1".into(),
                item_id: item_id.clone(),
                name: fake_name.clone(),
                source: StartupSource::UserRun,
                command: Some(r"C:\Tools\fake.exe".into()),
                location: StartupSource::UserRun.location().into(),
                created_at_ms: 100,
                operation: BackupOperation::Disable,
                restored: false,
            },
            payload: BackupPayload::Registry(RegistryPayload {
                name: fake_name,
                value_kind: RegistryValueKind::Sz,
                value: r"C:\Tools\fake.exe".into(),
            }),
        };
        fs::write(dir.join(BACKUP_FILE), serde_json::to_string(&[record]).unwrap()).unwrap();

        let mut store = Store::open(&dir);
        let item = store.list().unwrap().items.into_iter().find(|item| item.id == item_id).expect("disabled item is listed");
        assert!(!item.enabled);

        store.delete(&item.id, &item.revision).expect("deleting a disabled registry entry succeeds");

        let after = store.list().unwrap();
        assert!(after.items.iter().all(|entry| entry.id != item_id), "deleted item is no longer listed");
        let delete_backups: Vec<_> = after.backups.iter().filter(|b| b.item_id == item_id).collect();
        assert_eq!(delete_backups.len(), 1);
        assert_eq!(delete_backups[0].operation, BackupOperation::Delete);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn re_enabling_a_disabled_shortcut_fails_when_destination_exists() {
        let dir = temp_dir("enable-shortcut-conflict");
        let original = dir.join("Notes.lnk");
        let disabled = disabled_path(&original);
        fs::write(&original, b"active replacement").unwrap();
        fs::write(&disabled, b"disabled original").unwrap();

        assert_eq!(enable_shortcut_file(&original, &disabled), Err(StartupErrorCode::DestinationExists));
        assert_eq!(fs::read(&original).unwrap(), b"active replacement");
        assert_eq!(fs::read(&disabled).unwrap(), b"disabled original");

        fs::remove_file(&original).unwrap();
        assert_eq!(enable_shortcut_file(&original, &disabled), Ok(()));
        assert_eq!(fs::read(&original).unwrap(), b"disabled original");
        assert!(!disabled.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    #[ignore = "writes one disposable HKCU Run value and removes it"]
    fn live_registry_roundtrip() {
        let name = format!("Meerkat Startup Test {}", std::process::id());
        let payload = RegistryPayload { name: name.clone(), value_kind: RegistryValueKind::Sz, value: "cmd.exe /c exit 0".into() };
        let dir = temp_dir("live-registry");
        write_registry_value(StartupSource::UserRun, &payload).unwrap();
        let result = (|| {
            let mut store = Store::open(&dir);
            let item = store.list().unwrap().items.into_iter().find(|item| item.source == StartupSource::UserRun && item.name == name).unwrap();
            let item_id = item.id.clone();
            store.set_enabled(&item.id, false, &item.revision).unwrap();
            assert_eq!(read_registry_value(StartupSource::UserRun, &name), Err(StartupErrorCode::NotFound));
            let disabled = store.list().unwrap().items.into_iter().find(|item| item.id == item_id).unwrap();
            store.set_enabled(&disabled.id, true, &disabled.revision).unwrap();
            assert_eq!(read_registry_value(StartupSource::UserRun, &name).unwrap().1, payload.value);
            let enabled = store.list().unwrap().items.into_iter().find(|item| item.id == disabled.id).unwrap();
            store.delete(&enabled.id, &enabled.revision).unwrap();
            let backup = store.list().unwrap().backups.into_iter().find(|backup| backup.item_id == enabled.id).unwrap();
            store.restore(&backup.id).unwrap();
            assert_eq!(read_registry_value(StartupSource::UserRun, &name).unwrap().1, payload.value);
            Ok::<(), StartupErrorCode>(())
        })();
        let _ = delete_registry_value(StartupSource::UserRun, &name);
        let _ = fs::remove_dir_all(&dir);
        result.unwrap();
    }
}
