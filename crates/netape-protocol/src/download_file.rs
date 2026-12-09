use std::path::Path;

pub fn stage_download(destination: &Path) -> Result<tempfile::NamedTempFile, String> {
    let folder = destination.parent().filter(|path| !path.as_os_str().is_empty()).unwrap_or(Path::new("."));
    tempfile::Builder::new().prefix(".netape-download-").tempfile_in(folder)
        .map_err(|e| format!("Failed to create temporary download: {e}"))
}
pub fn finish_download(staged: tempfile::NamedTempFile, destination: &Path, overwrite: bool) -> Result<(), String> {
    staged.as_file().sync_all().map_err(|e| format!("Failed to flush download: {e}"))?;
    let result = if overwrite { staged.persist(destination) } else { staged.persist_noclobber(destination) };
    result.map(|_| ()).map_err(|e| format!("Failed to save downloaded file: {}", e.error))
}

#[cfg(test)]
mod download_tests {
    use super::{finish_download, stage_download};
    use std::io::Write;

    #[test]
    fn incomplete_download_preserves_destination() {
        let folder = tempfile::tempdir().unwrap();
        let target = folder.path().join("report.txt");
        std::fs::write(&target, "original").unwrap();
        let path = {
            let mut staged = stage_download(&target).unwrap();
            staged.write_all(b"partial").unwrap();
            staged.path().to_path_buf()
        };
        assert!(!path.exists());
        assert_eq!(std::fs::read(&target).unwrap(), b"original");
    }

    #[test]
    fn download_requires_overwrite_permission_when_target_appears() {
        let folder = tempfile::tempdir().unwrap();
        let target = folder.path().join("report.txt");
        let mut staged = stage_download(&target).unwrap();
        staged.write_all(b"downloaded").unwrap();
        std::fs::write(&target, "new local file").unwrap();
        assert!(finish_download(staged, &target, false).is_err());
        assert_eq!(std::fs::read(&target).unwrap(), b"new local file");
        let staged = stage_download(&target).unwrap();
        finish_download(staged, &target, true).unwrap();
        assert_eq!(std::fs::metadata(&target).unwrap().len(), 0);
    }
}
