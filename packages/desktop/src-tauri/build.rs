use std::fmt::Write as _;
use std::path::{Path, PathBuf};

/// 把 @gandi-packager/core 自带的原生模板（WebView2 的 Player.cs、安卓 Gradle 工程模板、两个 preload）
/// 在编译时编进桌面端：运行时不依赖 Node，也不依赖 node_modules 在不在。
/// 模板原样取自已安装的 npm 包，不改打包器源码；升级打包器后重新编译即可跟上。
fn main() {
    embed_native_templates();
    tauri_build::build()
}

fn collect(dir: &Path, rel: &str, out: &mut Vec<(String, PathBuf)>) {
    let mut entries: Vec<_> = std::fs::read_dir(dir)
        .unwrap_or_else(|e| panic!("read {}: {e}", dir.display()))
        .flatten()
        .collect();
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let name = entry.file_name().to_string_lossy().to_string();
        let path = entry.path();
        let rel_name = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
        if path.is_dir() {
            collect(&path, &rel_name, out);
        } else {
            out.push((rel_name, path));
        }
    }
}

fn embed_native_templates() {
    let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let core = manifest_dir
        .join("..")
        .join("node_modules")
        .join("@gandi-packager")
        .join("core");
    let core = core.canonicalize().unwrap_or_else(|_| {
        panic!(
            "找不到 @gandi-packager/core（{}）。先在仓库根目录 pnpm install。",
            core.display()
        )
    });

    let mut files = Vec::new();
    for (sub, prefix) in [("webview2", "webview2"), ("android-template", "android")] {
        let dir = core.join(sub);
        println!("cargo:rerun-if-changed={}", dir.display());
        collect(&dir, prefix, &mut files);
    }
    let license = core.join("LICENSE");
    if license.is_file() {
        files.push(("LICENSE".to_string(), license));
    }
    let pkg = core.join("package.json");
    println!("cargo:rerun-if-changed={}", pkg.display());
    let version = std::fs::read_to_string(&pkg)
        .ok()
        .and_then(|s| {
            let i = s.find("\"version\"")?;
            let rest = &s[i + 9..];
            let start = rest.find('"')? + 1;
            let end = rest[start..].find('"')? + start;
            Some(rest[start..end].to_string())
        })
        .unwrap_or_else(|| "unknown".into());

    for required in ["webview2/Player.cs", "webview2/webview2-preload.js", "android/settings.gradle.kts", "android/android-preload.js"] {
        assert!(
            files.iter().any(|(name, _)| name == required),
            "@gandi-packager/core {version} 里缺少 {required}，桌面端的原生打包实现需要对照新版调整"
        );
    }

    let mut code = String::new();
    writeln!(code, "pub const CORE_VERSION: &str = {version:?};").unwrap();
    writeln!(code, "pub const FILES: &[(&str, &[u8])] = &[").unwrap();
    for (name, path) in &files {
        writeln!(code, "    ({name:?}, include_bytes!({:?})),", path.to_string_lossy()).unwrap();
    }
    writeln!(code, "];").unwrap();
    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("native_templates.rs");
    std::fs::write(out, code).unwrap();
}
