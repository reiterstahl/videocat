//! What can be scanned on this PC: drives with a marker and folders added by hand.

use std::path::{Path, PathBuf};

use crate::config::Companion;
use crate::marker;

#[derive(Debug, Clone, PartialEq)]
pub struct Target {
    pub disk_id: String,
    pub name: String,
    pub root: PathBuf,
    pub scan_roots: Vec<String>,
    /// The Companion was told not to scan it.
    pub ignored: bool,
}

/// Places where a drive may be: every letter but A on Windows, mounted folders elsewhere.
pub fn possible_roots() -> Vec<PathBuf> {
    if cfg!(windows) {
        return ('B'..='Z').map(|letter| format!("{letter}:\\").into()).collect();
    }
    ["/mnt", "/media", "/Volumes"]
        .iter()
        .filter_map(|base| std::fs::read_dir(base).ok())
        .flat_map(|entries| entries.flatten().map(|entry| entry.path()))
        .collect()
}

pub fn target_at(root: &Path, companion: &Companion) -> Option<Target> {
    let marker = marker::read(root)?;
    Some(Target {
        ignored: companion.ignores(&marker.disk_id),
        disk_id: marker.disk_id,
        name: marker.disk_name,
        root: root.to_path_buf(),
        scan_roots: marker.scan_roots,
    })
}

/// Everything the Companion would find connected now.
pub fn discover(companion: &Companion) -> Vec<Target> {
    let mut targets: Vec<Target> = possible_roots()
        .iter()
        .filter_map(|root| target_at(root, companion))
        .collect();
    for folder in companion.folders() {
        let known = targets
            .iter()
            .any(|target| target.disk_id == folder.disk_id && target.root == folder.root);
        if !known && folder.root.is_dir() {
            targets.push(folder);
        }
    }
    targets
}
