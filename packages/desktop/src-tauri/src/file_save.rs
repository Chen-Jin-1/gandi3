use std::{fs, io::Write, path::PathBuf, sync::Mutex};
use tauri::{
    ipc::{InvokeBody, Request},
    Manager, Resource, ResourceId, Webview,
};
use tempfile::NamedTempFile;

// Webview teardown also drops unfinished saves and removes their temporary files.
struct Save {
    target: PathBuf,
    size: u64,
    file: Mutex<NamedTempFile>,
}

impl Resource for Save {}

impl Save {
    fn new(target: PathBuf, size: u64) -> Result<Self, String> {
        let parent = target.parent().ok_or("保存路径无效")?;
        fs::create_dir_all(parent).map_err(|e| format!("无法创建目标目录: {e}"))?;
        let file = NamedTempFile::new_in(parent).map_err(|e| format!("无法创建临时文件: {e}"))?;
        Ok(Self {
            target,
            size,
            file: Mutex::new(file),
        })
    }

    fn append(&self, bytes: &[u8]) -> Result<(), String> {
        self.file
            .lock()
            .map_err(|_| "无法锁定临时文件")?
            .write_all(bytes)
            .map_err(|e| format!("写入临时文件失败: {e}"))
    }

    fn commit(self) -> Result<(), String> {
        let file = self.file.into_inner().map_err(|_| "无法锁定临时文件")?;
        if file.as_file().metadata().map_err(|e| e.to_string())?.len() != self.size {
            return Err("保存文件大小不匹配".into());
        }
        file.persist(self.target)
            .map_err(|e| format!("替换目标文件失败: {e}"))?;
        Ok(())
    }
}

#[tauri::command]
pub fn begin_save(webview: Webview, path: String, size: u64) -> Result<ResourceId, String> {
    let save = Save::new(path.into(), size)?;
    Ok(webview.resources_table().add(save))
}

#[tauri::command]
pub fn append_save(webview: Webview, request: Request<'_>) -> Result<(), String> {
    let id = request
        .headers()
        .get("x-save-id")
        .and_then(|h| h.to_str().ok()?.parse().ok())
        .ok_or("保存编号无效")?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("文件数据格式无效".into());
    };
    let save = webview
        .resources_table()
        .get::<Save>(id)
        .map_err(|e| e.to_string())?;
    save.append(bytes)
}

#[tauri::command]
pub fn finish_save(webview: Webview, id: ResourceId, commit: bool) -> Result<(), String> {
    let save = webview
        .resources_table()
        .take::<Save>(id)
        .map_err(|e| e.to_string())?;
    if commit {
        std::sync::Arc::try_unwrap(save)
            .map_err(|_| "文件仍在写入")?
            .commit()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_complete_saves_replace_target() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("作品.zip");
        fs::write(&path, b"old").unwrap();
        let partial = Save::new(path.clone(), 4).unwrap();
        partial.append(b"ab").unwrap();
        assert!(partial.commit().is_err());
        let save = Save::new(path.clone(), 4).unwrap();
        save.append(b"ab").unwrap();
        save.append(b"cd").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"old");
        save.commit().unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"abcd");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
