use super::*;
use formats::ImportFormat;

#[test]
fn import_preview_and_save_agree_on_scope_and_subfolders() {
    let csv = "Name,Host,Protocol,Folder\nDirect,test.example,SSH,\nGrouped,test.example,SSH,Team\nOther,test.example,Telnet,\nInvalid,,SSH,";
    let scope = BackupScope {
        protocol: "SSH".into(),
        folder_id: "destination".into(),
    };
    let files = [("test.csv".into(), csv.as_bytes().into())];
    let (hosts, preview, skipped) = prepare_import(ImportFormat::Csv, &files, &scope).unwrap();
    assert_eq!(skipped, 2);
    assert_eq!(preview.len(), 3);
    assert_eq!(
        preview
            .iter()
            .find(|row| row.name == "Grouped")
            .unwrap()
            .group,
        ["Team"]
    );
    let team = hosts.iter().find(|host| host.is_folder()).unwrap();
    assert_eq!(team.parent_id, scope.folder_id);
    assert_eq!(
        hosts
            .iter()
            .find(|host| host.name == "Grouped")
            .unwrap()
            .parent_id,
        team.id
    );
    assert_eq!(
        hosts
            .iter()
            .find(|host| host.name == "Direct")
            .unwrap()
            .parent_id,
        scope.folder_id
    );

    // Re-import into the very folder whose old ID appears in the source backup.
    let backup = formats::parse(ImportFormat::Csv, &files).unwrap().backup;
    let old_id = backup
        .hosts
        .iter()
        .find(|host| host.is_folder())
        .unwrap()
        .id
        .clone();
    let scope = BackupScope {
        protocol: "SSH".into(),
        folder_id: old_id,
    };
    let files = [("backup.json".into(), serde_json::to_vec(&backup).unwrap())];
    let (hosts, _, _) = prepare_import(ImportFormat::Json, &files, &scope).unwrap();
    let team = hosts.iter().find(|host| host.is_folder()).unwrap();
    assert_ne!(team.id, scope.folder_id);
    assert_eq!(team.parent_id, scope.folder_id);
}

#[test]
fn preview_fingerprint_changes_with_file_and_destination() {
    let mut file = tempfile::NamedTempFile::new().unwrap();
    file.write_all(b"Host\ntest.example").unwrap();
    let mut source = HostImportSource {
        paths: vec![file.path().to_str().unwrap().into()],
        format: ImportFormat::Csv,
        scope: BackupScope {
            protocol: "SSH".into(),
            folder_id: "0".into(),
        },
    };
    let (_, original) = read_import_source(&source).unwrap();
    assert_eq!(read_import_source(&source).unwrap().1, original);
    source.scope.folder_id = "another".into();
    assert_ne!(read_import_source(&source).unwrap().1, original);
    source.scope.folder_id = "0".into();
    file.write_all(b"\nother.example").unwrap();
    assert_ne!(read_import_source(&source).unwrap().1, original);
}
