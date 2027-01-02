//! The program's own folder: the only place reading stages may write to.
#![allow(clippy::disallowed_methods)] // the only file allowed to write; every path stays inside the folder

use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};

#[derive(Clone, Debug)]
pub struct OwnFolder {
    root: PathBuf,
}

/// Names are chosen by the program, never taken from a drive or a video.
fn is_plain_name(name: &str) -> bool {
    let allowed = |byte: u8| byte.is_ascii_alphanumeric() || b"-_. ".contains(&byte);
    !name.is_empty() && !name.starts_with('.') && !name.ends_with(['.', ' ']) && name.bytes().all(allowed)
}

impl OwnFolder {
    pub fn open(root: &Path) -> io::Result<Self> {
        fs::create_dir_all(root)?;
        Ok(Self {
            root: std::path::absolute(root)?,
        })
    }

    pub fn path(&self) -> &Path {
        &self.root
    }

    /// Where a file of that name goes, for FFmpeg to write it.
    pub fn file(&self, name: &str) -> PathBuf {
        assert!(is_plain_name(name), "not a plain name: {name}");
        self.root.join(name)
    }

    pub fn folder(&self, name: &str) -> io::Result<Self> {
        Self::open(&self.file(name))
    }

    pub fn write(&self, name: &str, contents: &str) -> io::Result<PathBuf> {
        let file = self.file(name);
        fs::write(&file, contents)?;
        Ok(file)
    }

    /// `None`: there is no such file.
    pub fn read(&self, name: &str) -> io::Result<Option<String>> {
        match fs::read_to_string(self.file(name)) {
            Ok(text) => Ok(Some(text)),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// Removes one file; one that is not there is fine.
    pub fn remove(&self, name: &str) -> io::Result<()> {
        match fs::remove_file(self.file(name)) {
            Err(error) if error.kind() != ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }

    /// Removes the files directly inside it, not folders.
    pub fn clear(&self) -> io::Result<()> {
        for entry in fs::read_dir(&self.root)? {
            let entry = entry?;
            if entry.file_type()?.is_file() {
                fs::remove_file(entry.path())?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_plain_names_inside_the_folder() {
        for name in ["frame_01.jpg", "informe 2026-12-31 14-05.txt"] {
            assert!(is_plain_name(name), "{name}");
        }
        for name in ["", ".", "..", "../x", "a/b", "a\\b", "C:x", "x.", "ñ", "a\0"] {
            assert!(!is_plain_name(name), "{name}");
        }
    }

    #[test]
    fn writes_and_clears_only_its_files() {
        let root = std::env::temp_dir().join(format!("videocat-own-{}", std::process::id()));
        let own = OwnFolder::open(&root).unwrap();
        let inner = own.folder("dentro").unwrap();
        own.write("a.txt", "a").unwrap();
        inner.write("b.txt", "b").unwrap();
        assert_eq!(own.read("a.txt").unwrap().as_deref(), Some("a"));
        own.clear().unwrap();
        assert_eq!(own.read("a.txt").unwrap(), None);
        own.remove("a.txt").unwrap();
        assert!(!root.join("a.txt").exists() && root.join("dentro/b.txt").exists());
        inner.clear().unwrap();
        fs::remove_dir(inner.path()).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
