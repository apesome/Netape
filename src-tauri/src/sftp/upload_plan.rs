use std::path::{Path, PathBuf};

/// Walk a local directory tree.  Returns (files, dirs) where:
///   files = Vec<(local_abs_path, remote_abs_path)>
///   dirs  = Vec<remote_abs_path>, sorted so parents precede children
pub(crate) fn collect_local_dir(
    local_root: &Path,
    remote_base: &str,
) -> Result<(Vec<(PathBuf, String)>, Vec<String>), String> {
    let dir_name = local_root
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "dir".into());
    let remote_root = format!("{}/{}", remote_base.trim_end_matches('/'), dir_name);

    let mut files: Vec<(PathBuf, String)> = Vec::new();
    let mut dirs: Vec<String> = vec![remote_root.clone()];
    // (local_cur, remote_cur)
    let mut queue: Vec<(PathBuf, String)> = vec![(local_root.to_path_buf(), remote_root)];

    while let Some((lcur, rcur)) = queue.pop() {
        for item in std::fs::read_dir(&lcur).map_err(|e| e.to_string())? {
            let item = item.map_err(|e| e.to_string())?;
            let lpath = item.path();
            let name = item.file_name().to_string_lossy().into_owned();
            let rpath = format!("{}/{}", rcur, name);
            if lpath.is_dir() {
                dirs.push(rpath.clone());
                queue.push((lpath, rpath));
            } else {
                files.push((lpath, rpath));
            }
        }
    }
    files.sort_by(|a, b| a.1.cmp(&b.1));
    dirs.sort();
    Ok((files, dirs))
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn directory_plan_is_stable_and_keeps_empty_nested_directories() {
        let temp = std::env::temp_dir().join(format!("netape-upload-plan-{}", std::process::id()));
        let root = temp.join("folder");
        std::fs::create_dir_all(root.join("z/empty")).unwrap();
        std::fs::create_dir_all(root.join("a")).unwrap();
        for name in ["z/last.txt", "root.txt", "a/second.txt", "a/first.txt"] {
            std::fs::write(root.join(name), name).unwrap();
        }
        let (files, dirs) = collect_local_dir(&root, "/target/").unwrap();
        assert_eq!(files.iter().map(|(_, r)| r.as_str()).collect::<Vec<_>>(), vec![
            "/target/folder/a/first.txt", "/target/folder/a/second.txt",
            "/target/folder/root.txt", "/target/folder/z/last.txt",
        ]);
        assert_eq!(dirs, vec!["/target/folder", "/target/folder/a", "/target/folder/z", "/target/folder/z/empty"]);
        for (local, remote) in &files {
            assert!(local.is_file());
            assert!(!remote.ends_with('/'));
            assert!(dirs.contains(&remote.rsplit_once('/').unwrap().0.to_string()));
        }
        assert_eq!(collect_local_dir(&root, "/target").unwrap(), (files, dirs));
        std::fs::remove_dir_all(&temp).unwrap();
    }

    #[test]
    fn missing_source_directory_is_an_error_not_an_empty_success() {
        assert!(collect_local_dir(Path::new("this-directory-does-not-exist-netape"), "/target").is_err());
    }
}
