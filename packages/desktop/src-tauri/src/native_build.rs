//! 桌面端的原生打包目标：Windows WebView2 单文件 .exe 和安卓 APK，全部在 Rust 里完成，不需要 Node。
//!
//! @gandi-packager/core 只在网页侧准备站点（createWebView2Target / createAndroidTarget 的 build 回调拿到一份
//! zip-one-asset 站点 + 构建参数），真正的编译交给宿主。它自带的 Node 实现（dist/native-build.js、
//! webview2.js、android.js）这里一一对照着用 Rust 重写：
//!   - WebView2：把站点、preload、application.json、WebView2 SDK 的三个 DLL 打成 payload.zip，
//!     写 manifest.json（buildId / extract / site 哈希），用系统自带的 .NET Framework csc.exe 编译 Player.cs；
//!   - 安卓：复制 Gradle 模板、替换占位符、把站点放进 assets/project，改写 index.html 注入 android-preload.js，
//!     用 keytool 生成签名、跑 gradle :app:assembleRelease，再用 apksigner 校验。
//! 模板（Player.cs、Gradle 工程、两个 preload）在编译时从已安装的 npm 包原样编进来（见 build.rs），不改打包器源码。
//! 和 Node 版的格式约定（payload 条目名、manifest 字段、占位符）必须保持一致，升级打包器时要对照检查。

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

mod templates {
    include!(concat!(env!("OUT_DIR"), "/native_templates.rs"));
}

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 打包器 webview2.js 里钉死的 WebView2 SDK 版本和 nupkg 哈希。
const WEBVIEW2_SDK_VERSION: &str = "1.0.4191.47";
const WEBVIEW2_SDK_SHA256: &str = "f492bbf547d0da329553b6727435b677579b1e9f91cc9e4a1ad029366d5f23d0";
/// 安卓模板要求的工具链（android.js / native-build.js 里写死的版本）。
const ANDROID_PLATFORM: &str = "android-35";
const ANDROID_BUILD_TOOLS: &str = "35.0.1";
const GRADLE_VERSION: &str = "8.8";

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest.iter() {
        use std::fmt::Write as _;
        let _ = write!(out, "{b:02x}");
    }
    out
}

fn template(name: &str) -> Result<&'static [u8], String> {
    templates::FILES
        .iter()
        .find(|(n, _)| *n == name)
        .map(|(_, b)| *b)
        .ok_or_else(|| format!("桌面端缺少打包模板 {name}"))
}

fn hidden(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut cmd = Command::new(program);
    cmd.stdin(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

/// JSON.stringify(value, null, 2) + "\n" 的等价物（键按插入顺序；serde_json 的 pretty 也是两格缩进）。
fn pretty_json(value: &serde_json::Value) -> Vec<u8> {
    let mut out = serde_json::to_vec_pretty(value).unwrap_or_default();
    out.push(b'\n');
    out
}

fn unzip(bytes: &[u8]) -> Result<BTreeMap<String, Vec<u8>>, String> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|e| format!("无法读取压缩包: {e}"))?;
    let mut out = BTreeMap::new();
    for i in 0..archive.len() {
        let mut file = archive.by_index(i).map_err(|e| format!("无法读取压缩包条目: {e}"))?;
        if file.is_dir() {
            continue;
        }
        let name = file.name().to_string();
        let mut data = Vec::with_capacity(file.size() as usize);
        file.read_to_end(&mut data).map_err(|e| format!("解压 {name} 失败: {e}"))?;
        out.insert(name, data);
    }
    Ok(out)
}

/// 站点路径只允许普通的相对路径，防止压缩包里藏 ../ 之类。
fn safe_rel(name: &str) -> Result<(), String> {
    if name.is_empty()
        || name.starts_with('/')
        || name.contains('\\')
        || name.contains(':')
        || name.contains('\0')
        || name.split('/').any(|p| p.is_empty() || p == "." || p == "..")
    {
        return Err(format!("站点里有不安全的路径：{name}"));
    }
    Ok(())
}

fn write_tree(root: &Path, files: &BTreeMap<String, Vec<u8>>) -> Result<(), String> {
    for (name, data) in files {
        safe_rel(name)?;
        let dest = root.join(name);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
        }
        fs::write(&dest, data).map_err(|e| format!("写入 {name} 失败: {e}"))?;
    }
    Ok(())
}

struct TempDir(PathBuf);
impl TempDir {
    fn new(tag: &str) -> Result<Self, String> {
        let mut rnd = [0u8; 8];
        getrandom::getrandom(&mut rnd).map_err(|e| e.to_string())?;
        let dir = std::env::temp_dir().join(format!("gandi3-{tag}-{}", sha256_hex(&rnd)[..12].to_string()));
        fs::create_dir_all(&dir).map_err(|e| format!("创建临时目录失败: {e}"))?;
        Ok(Self(dir))
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        for _ in 0..5 {
            if fs::remove_dir_all(&self.0).is_ok() || !self.0.exists() {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
    }
}

// ---------------------------------------------------------------------------
// 构建请求（对应 core 的 NativeBuildRequest，字节字段由前端用 base64 传过来）
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AndroidSettings {
    package_name: String,
    orientation: String,
    fullscreen: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IconPayload {
    /// base64
    data: String,
    media_type: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeBuildRequest {
    target: String,
    /// zip-one-asset 站点（base64）
    site: String,
    title: String,
    name: String,
    width: u32,
    height: u32,
    version: String,
    version_code: u64,
    /// 已由 core 校验过的桌面设置（packageName、version、windowMode…），原样写进 application.json。
    desktop: serde_json::Map<String, serde_json::Value>,
    #[serde(default)]
    android: Option<AndroidSettings>,
    #[serde(default)]
    icon: Option<IconPayload>,
    application_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeBuildResult {
    filename: String,
    /// 构建产物所在的临时文件；前端选好保存位置后再由 packager_native_take 移过去。
    output_token: String,
    bytes: u64,
    warnings: Vec<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeLog {
    build_id: String,
    line: String,
}

fn decode_b64(s: &str) -> Result<Vec<u8>, String> {
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD
        .decode(s)
        .map_err(|e| format!("数据编码错误: {e}"))
}

// ---------------------------------------------------------------------------
// 工具链检测
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct NativeAvailability {
    target: String,
    available: bool,
    reason: Option<String>,
}

fn csc_path() -> PathBuf {
    let windir = std::env::var("WINDIR").unwrap_or_else(|_| r"C:\Windows".into());
    PathBuf::from(windir)
        .join("Microsoft.NET")
        .join("Framework64")
        .join("v4.0.30319")
        .join("csc.exe")
}

#[derive(Debug, Clone)]
struct AndroidToolchain {
    java_home: PathBuf,
    sdk: PathBuf,
    gradle: PathBuf,
    apksigner: PathBuf,
    gradle_user_home: Option<PathBuf>,
}

fn exe(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    }
}

fn script(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.bat")
    } else {
        name.to_string()
    }
}

fn env_path(key: &str) -> Option<PathBuf> {
    std::env::var_os(key).filter(|v| !v.is_empty()).map(PathBuf::from)
}

/// 在 ~/.gradle/wrapper/dists/gradle-8.8-*/<hash>/gradle-8.8/bin/gradle(.bat) 里找一份 8.8。
fn gradle_from_wrapper_cache() -> Option<PathBuf> {
    let home = env_path("GRADLE_USER_HOME").or_else(|| {
        env_path("USERPROFILE").or_else(|| env_path("HOME")).map(|h| h.join(".gradle"))
    })?;
    let dists = home.join("wrapper").join("dists");
    for flavor in ["bin", "all"] {
        let dir = dists.join(format!("gradle-{GRADLE_VERSION}-{flavor}"));
        let Ok(hashes) = fs::read_dir(&dir) else { continue };
        for hash in hashes.flatten() {
            let candidate = hash
                .path()
                .join(format!("gradle-{GRADLE_VERSION}"))
                .join("bin")
                .join(script("gradle"));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn find_on_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|dir| dir.join(name))
        .find(|p| p.is_file())
}

/// 和 native-build.js 的 androidToolchainFromEnvironment 同样的约定（GANDI_ANDROID_HOME，
/// 或 JAVA_HOME + ANDROID_HOME + GANDI_GRADLE），再补上几个常见位置，让装过 Android Studio 的人开箱即用。
fn android_toolchain() -> Result<AndroidToolchain, String> {
    let bundle = env_path("GANDI_ANDROID_HOME").map(|h| (h.join("components").join("android"), h));
    let in_bundle = |sub: &str| bundle.as_ref().map(|(c, _)| c.join(sub)).filter(|p| p.exists());

    let java_home = in_bundle("jdk")
        .or_else(|| env_path("JAVA_HOME"))
        .ok_or("jdk")?;
    let sdk = in_bundle("sdk")
        .or_else(|| env_path("ANDROID_HOME"))
        .or_else(|| env_path("ANDROID_SDK_ROOT"))
        .or_else(|| env_path("LOCALAPPDATA").map(|l| l.join("Android").join("Sdk")).filter(|p| p.is_dir()))
        .ok_or("sdk")?;
    let gradle = in_bundle("gradle")
        .map(|g| g.join("bin").join(script("gradle")))
        .or_else(|| env_path("GANDI_GRADLE"))
        .or_else(gradle_from_wrapper_cache)
        .or_else(|| find_on_path(&script("gradle")))
        .ok_or("gradle")?;
    let gradle_user_home = bundle.as_ref().map(|(_, h)| h.join("caches").join("gradle"));

    let keytool = java_home.join("bin").join(exe("keytool"));
    let apksigner = sdk.join("build-tools").join(ANDROID_BUILD_TOOLS).join(script("apksigner"));
    for (path, what) in [
        (&keytool, "jdk"),
        (&gradle, "gradle"),
        (&apksigner, "apksigner"),
    ] {
        if !path.is_file() {
            return Err(what.into());
        }
    }
    let platform = sdk.join("platforms").join(ANDROID_PLATFORM);
    if !platform.is_dir() {
        return Err("android35".into());
    }
    Ok(AndroidToolchain { java_home, sdk, gradle, apksigner, gradle_user_home })
}

#[tauri::command]
pub fn packager_native_availability() -> Vec<NativeAvailability> {
    let webview2 = if !cfg!(windows) {
        NativeAvailability {
            target: "webview2-win64".into(),
            available: false,
            reason: Some("windows".into()),
        }
    } else if !csc_path().is_file() {
        NativeAvailability {
            target: "webview2-win64".into(),
            available: false,
            reason: Some("csc".into()),
        }
    } else {
        NativeAvailability { target: "webview2-win64".into(), available: true, reason: None }
    };
    let android = match android_toolchain() {
        Ok(_) => NativeAvailability { target: "android-apk".into(), available: true, reason: None },
        Err(reason) => NativeAvailability { target: "android-apk".into(), available: false, reason: Some(reason) },
    };
    vec![webview2, android]
}

// ---------------------------------------------------------------------------
// 构建任务：可取消，日志推给前端
// ---------------------------------------------------------------------------

#[derive(Default)]
pub struct NativeBuilds {
    cancel: Mutex<BTreeMap<String, Arc<AtomicBool>>>,
    outputs: Mutex<BTreeMap<String, PathBuf>>,
}

type LogSink = Arc<dyn Fn(String) + Send + Sync>;

struct Ctx {
    log: LogSink,
    cancel: Arc<AtomicBool>,
}

impl Ctx {
    fn log(&self, line: impl Into<String>) {
        (self.log)(line.into());
    }
    fn check(&self) -> Result<(), String> {
        if self.cancel.load(Ordering::SeqCst) {
            Err("已取消".into())
        } else {
            Ok(())
        }
    }
    /// 跑一个外部程序，输出逐行转给前端，可被取消。返回最后 64 KB 输出。
    fn run(&self, mut cmd: Command, label: &str) -> Result<String, String> {
        self.check()?;
        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
        let mut child = cmd.spawn().map_err(|e| format!("无法启动 {label}: {e}"))?;
        let tail = Arc::new(Mutex::new(String::new()));
        let mut readers = Vec::new();
        for stream in [
            child.stdout.take().map(|s| Box::new(s) as Box<dyn Read + Send>),
            child.stderr.take().map(|s| Box::new(s) as Box<dyn Read + Send>),
        ]
        .into_iter()
        .flatten()
        {
            let tail = Arc::clone(&tail);
            let log = Arc::clone(&self.log);
            readers.push(std::thread::spawn(move || {
                let mut reader = std::io::BufReader::new(stream);
                let mut buf = Vec::new();
                loop {
                    buf.clear();
                    match std::io::BufRead::read_until(&mut reader, b'\n', &mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(_) => {
                            let line = String::from_utf8_lossy(&buf).trim_end().to_string();
                            if line.is_empty() {
                                continue;
                            }
                            let mut t = tail.lock().unwrap();
                            t.push_str(&line);
                            t.push('\n');
                            if t.len() > 64 * 1024 {
                                let cut = t.len() - 64 * 1024;
                                let cut = (cut..t.len()).find(|i| t.is_char_boundary(*i)).unwrap_or(cut);
                                t.drain(..cut);
                            }
                            drop(t);
                            log(line);
                        }
                    }
                }
            }));
        }
        let status = loop {
            if self.cancel.load(Ordering::SeqCst) {
                // Gradle launches Java descendants that inherit the output pipes.
                #[cfg(windows)]
                let _ = hidden("taskkill.exe")
                    .args(["/T", "/F", "/PID", &child.id().to_string()]).output();
                #[cfg(unix)]
                let _ = hidden("/bin/kill")
                    .args(["-KILL", "--", &format!("-{}", child.id())]).output();
                let _ = child.kill();
                let _ = child.wait();
                // A detached descendant must not block cancellation on a pipe read.
                return Err("已取消".into());
            }
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) => std::thread::sleep(std::time::Duration::from_millis(100)),
                Err(e) => return Err(format!("{label} 运行出错: {e}")),
            }
        };
        for r in readers {
            let _ = r.join();
        }
        let out = tail.lock().unwrap().clone();
        if status.success() {
            Ok(out)
        } else {
            let start = out.len().saturating_sub(4000);
            let start = (start..out.len()).find(|i| out.is_char_boundary(*i)).unwrap_or(start);
            Err(format!("{label} 失败（退出码 {:?}）\n{}", status.code(), &out[start..]))
        }
    }
}

#[tauri::command]
pub async fn packager_native_build(
    app: AppHandle,
    window: WebviewWindow,
    build_id: String,
    request: NativeBuildRequest,
) -> Result<NativeBuildResult, String> {
    let state = app.state::<NativeBuilds>();
    let cancel = Arc::new(AtomicBool::new(false));
    state.cancel.lock().unwrap().insert(build_id.clone(), Arc::clone(&cancel));
    let cache = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("无法定位缓存目录: {e}"))?
        .join("packager")
        .join("components");
    let id_for_task = build_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let log: LogSink = Arc::new(move |line: String| {
            let _ = window.emit(
                "gandi://packager-native-log",
                NativeLog { build_id: id_for_task.clone(), line },
            );
        });
        build(&Ctx { log, cancel }, &cache, request)
    })
    .await
    .map_err(|e| format!("打包任务异常中止: {e}"))
    .and_then(|r| r);
    state.cancel.lock().unwrap().remove(&build_id);
    let (filename, path, warnings) = result?;
    let bytes = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    let mut rnd = [0u8; 16];
    getrandom::getrandom(&mut rnd).map_err(|e| e.to_string())?;
    let token = sha256_hex(&rnd)[..32].to_string();
    state.outputs.lock().unwrap().insert(token.clone(), path);
    Ok(NativeBuildResult { filename, output_token: token, bytes, warnings })
}

#[tauri::command]
pub fn packager_native_cancel(app: AppHandle, build_id: String) {
    if let Some(flag) = app.state::<NativeBuilds>().cancel.lock().unwrap().get(&build_id) {
        flag.store(true, Ordering::SeqCst);
    }
}

/// 把构建产物移到用户选的位置；dest 为空表示用户取消了保存，直接删掉。
#[tauri::command]
pub async fn packager_native_take(app: AppHandle, token: String, dest: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        take_output(&app.state::<NativeBuilds>(), &token, dest.as_deref().map(Path::new))
    }).await.map_err(|e| e.to_string())?
}

fn take_output(builds: &NativeBuilds, token: &str, dest: Option<&Path>) -> Result<(), String> {
    let mut outputs = builds.outputs.lock().unwrap();
    let path = outputs.get(token).ok_or("构建产物已经不在了，请重新打包")?;
    // Stage on the destination volume so a failed cross-volume copy leaves the old file intact.
    dest.map_or(Ok(()), |dest| -> std::io::Result<()> {
        let parent = dest.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
        fs::create_dir_all(parent)?;
        let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
        std::io::copy(&mut fs::File::open(path)?, tmp.as_file_mut())?;
        tmp.as_file().sync_all()?;
        tmp.persist(dest)?;
        Ok(())
    }).map_err(|e| format!("保存失败: {e}"))?;
    // Only a committed save or explicit cancellation consumes the token.
    let path = outputs.remove(token).unwrap();
    drop(outputs);
    if let Some(dir) = path.parent() {
        let _ = fs::remove_dir_all(dir);
    }
    Ok(())
}

fn output_dir() -> Result<PathBuf, String> {
    let mut rnd = [0u8; 8];
    getrandom::getrandom(&mut rnd).map_err(|e| e.to_string())?;
    let dir = std::env::temp_dir().join(format!("gandi3-native-out-{}", &sha256_hex(&rnd)[..12]));
    fs::create_dir_all(&dir).map_err(|e| format!("创建输出目录失败: {e}"))?;
    Ok(dir)
}

fn build(ctx: &Ctx, cache: &Path, req: NativeBuildRequest) -> Result<(String, PathBuf, Vec<String>), String> {
    if req.application_id.len() != 32 || !req.application_id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        return Err("应用标识无效".into());
    }
    if req.name.is_empty() || req.name.contains(['/', '\\', ':', '\0']) || req.name.starts_with('.') {
        return Err("输出文件名无效".into());
    }
    let site = unzip(&decode_b64(&req.site)?)?;
    if !site.contains_key("index.html") {
        return Err("打包站点缺少 index.html".into());
    }
    for name in site.keys() {
        safe_rel(name)?;
    }
    let icon = match &req.icon {
        Some(icon) => Some((decode_b64(&icon.data)?, icon.media_type.clone())),
        None => None,
    };
    match req.target.as_str() {
        "webview2-win64" => build_webview2(ctx, cache, &req, site, icon),
        "android-apk" => build_android(ctx, &req, site, icon),
        other => Err(format!("不支持的原生打包目标：{other}")),
    }
}

// ---------------------------------------------------------------------------
// WebView2（对应 webview2.js 的 buildWebView2 + native-build.js 的 webview2 分支）
// ---------------------------------------------------------------------------

fn webview2_sdk(ctx: &Ctx, cache: &Path) -> Result<Vec<u8>, String> {
    let file = cache.join(format!("microsoft.web.webview2.{WEBVIEW2_SDK_VERSION}.nupkg"));
    if let Ok(bytes) = fs::read(&file) {
        if sha256_hex(&bytes) == WEBVIEW2_SDK_SHA256 {
            return Ok(bytes);
        }
        let _ = fs::remove_file(&file);
    }
    if let Some(local) = env_path("WEBVIEW2_SDK_PACKAGE") {
        let bytes = fs::read(&local).map_err(|e| format!("读取 WEBVIEW2_SDK_PACKAGE 失败: {e}"))?;
        if sha256_hex(&bytes) != WEBVIEW2_SDK_SHA256 {
            return Err("WEBVIEW2_SDK_PACKAGE 的校验值和钉死的版本不一致".into());
        }
        return Ok(bytes);
    }
    let url = format!(
        "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/{WEBVIEW2_SDK_VERSION}/microsoft.web.webview2.{WEBVIEW2_SDK_VERSION}.nupkg"
    );
    ctx.log(format!("下载 WebView2 SDK {WEBVIEW2_SDK_VERSION}（只需一次）…"));
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(std::time::Duration::from_secs(30))
        .timeout(std::time::Duration::from_secs(120))
        .build();
    let response = agent
        .get(&url)
        .set("User-Agent", "Gandi3-Desktop-Packager/1.0")
        .call()
        .map_err(|e| format!("下载 WebView2 SDK 失败: {e}"))?;
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take(64 * 1024 * 1024)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("下载 WebView2 SDK 失败: {e}"))?;
    if sha256_hex(&bytes) != WEBVIEW2_SDK_SHA256 {
        return Err("WebView2 SDK 校验失败，和钉死的版本不一致".into());
    }
    let _ = fs::create_dir_all(cache);
    let _ = fs::write(&file, &bytes);
    Ok(bytes)
}

fn build_webview2(
    ctx: &Ctx,
    cache: &Path,
    req: &NativeBuildRequest,
    site: BTreeMap<String, Vec<u8>>,
    icon: Option<(Vec<u8>, String)>,
) -> Result<(String, PathBuf, Vec<String>), String> {
    if !cfg!(windows) {
        return Err("WebView2 程序只能在 Windows 上打包".into());
    }
    ctx.log(format!("原生模板来自 @gandi-packager/core {}", templates::CORE_VERSION));
    let csc = csc_path();
    if !csc.is_file() {
        return Err("没有找到 .NET Framework 4 自带的 C# 编译器（csc.exe）".into());
    }
    let nupkg = unzip(&webview2_sdk(ctx, cache)?)?;
    ctx.check()?;
    let mut host: BTreeMap<&str, Vec<u8>> = BTreeMap::new();
    for (name, sources) in [
        ("Microsoft.Web.WebView2.Core.dll", &["lib/net462/Microsoft.Web.WebView2.Core.dll"][..]),
        ("Microsoft.Web.WebView2.WinForms.dll", &["lib/net462/Microsoft.Web.WebView2.WinForms.dll"][..]),
        (
            "WebView2Loader.dll",
            &["runtimes/win-x64/native/WebView2Loader.dll", "build/native/x64/WebView2Loader.dll"][..],
        ),
    ] {
        let bytes = sources
            .iter()
            .find_map(|s| nupkg.get(*s))
            .ok_or_else(|| format!("WebView2 SDK {WEBVIEW2_SDK_VERSION} 里缺少 {name}"))?;
        host.insert(name, bytes.clone());
    }

    // payload 条目（名字和 webview2.js 完全一致，Player.cs 按这些名字读）
    let mut entries: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    for (name, data) in &site {
        entries.insert(format!("site/{name}"), data.clone());
    }
    entries.insert("preload.js".into(), template("webview2/webview2-preload.js")?.to_vec());
    // application.json = {title, width, height, ...desktop}；desktop 里的键原样保留（顺序同 JS 展开）
    let mut app_json = serde_json::Map::new();
    app_json.insert("title".into(), req.title.clone().into());
    app_json.insert("width".into(), req.width.into());
    app_json.insert("height".into(), req.height.into());
    for (k, v) in &req.desktop {
        app_json.insert(k.clone(), v.clone());
    }
    for key in ["windowMode", "windowControls", "escapeBehavior"] {
        if !app_json.get(key).map_or(false, |v| v.is_string()) {
            return Err(format!("桌面设置缺少 {key}"));
        }
    }
    entries.insert("application.json".into(), pretty_json(&serde_json::Value::Object(app_json)));
    if let Some((data, _)) = &icon {
        entries.insert("application.ico".into(), data.clone());
    }
    for (name, data) in &host {
        entries.insert(format!("host/{name}"), data.clone());
    }
    if let Some(license) = nupkg.get("LICENSE.txt") {
        entries.insert("notices/WebView2-LICENSE.txt".into(), license.clone());
    }
    if let Some(notices) = site.get("THIRD_PARTY_NOTICES.txt") {
        entries.insert("notices/SITE-THIRD-PARTY-NOTICES.txt".into(), notices.clone());
    }

    // manifest.json：每个条目的哈希 + buildId（= 哈希表本身的哈希）
    let mut hashes = serde_json::Map::new();
    let mut extract = serde_json::Map::new();
    let mut site_hashes = serde_json::Map::new();
    for (name, data) in &entries {
        let h = sha256_hex(data);
        hashes.insert(name.clone(), h.clone().into());
        if let Some(rest) = name.strip_prefix("site/") {
            site_hashes.insert(rest.to_string(), h.clone().into());
        }
        if let Some(rest) = name.strip_prefix("host/") {
            extract.insert(rest.to_string(), h.into());
        }
    }
    let build_id = sha256_hex(&pretty_json(&serde_json::Value::Object(hashes)));
    let manifest = serde_json::json!({
        "format": "block-webview2-1",
        "applicationId": req.application_id,
        "buildId": build_id,
        "extract": extract,
        "site": site_hashes,
        "dependencies": {
            "webview2SDK": {"version": WEBVIEW2_SDK_VERSION, "sha256": WEBVIEW2_SDK_SHA256},
            "systemRuntime": "Microsoft Edge WebView2 Evergreen",
            "framework": ".NET Framework 4.6.2 or later"
        },
        "singleDistributionFile": true,
        "extractsTrustedHelpersAtRuntime": true
    });
    entries.insert("manifest.json".into(), pretty_json(&manifest));

    // payload.zip：图片/音视频/字体不压，sb3 轻压，其余 level 6（同 webview2.js）
    ctx.log("组装应用资源…");
    let mut payload = Vec::new();
    {
        let mut zip = zip::ZipWriter::new(Cursor::new(&mut payload));
        let stored = |name: &str| {
            let lower = name.to_ascii_lowercase();
            [".png", ".jpg", ".jpeg", ".webp", ".gif", ".mp3", ".ogg", ".mp4", ".webm", ".woff2"]
                .iter()
                .any(|ext| lower.ends_with(ext))
        };
        for (name, data) in &entries {
            let options = if stored(name) {
                zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored)
            } else {
                let level = if name.to_ascii_lowercase().ends_with(".sb3") { 1 } else { 6 };
                zip::write::SimpleFileOptions::default()
                    .compression_method(zip::CompressionMethod::Deflated)
                    .compression_level(Some(level))
            }
            .large_file(data.len() as u64 >= u32::MAX as u64);
            zip.start_file(name.as_str(), options).map_err(|e| format!("写入资源包失败: {e}"))?;
            zip.write_all(data).map_err(|e| format!("写入资源包失败: {e}"))?;
        }
        zip.finish().map_err(|e| format!("写入资源包失败: {e}"))?;
    }
    if payload.len() > 1024 * 1024 * 1024 {
        return Err("内嵌资源超过 1 GiB，WebView2 单文件放不下".into());
    }
    ctx.check()?;

    let tmp = TempDir::new("webview2")?;
    let payload_path = tmp.0.join("payload.zip");
    fs::write(&payload_path, &payload).map_err(|e| format!("写入资源包失败: {e}"))?;
    for name in ["Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll"] {
        fs::write(tmp.0.join(name), &host[name]).map_err(|e| format!("写入 {name} 失败: {e}"))?;
    }
    let player = tmp.0.join("Player.cs");
    fs::write(&player, template("webview2/Player.cs")?).map_err(|e| format!("写入 Player.cs 失败: {e}"))?;

    let out_dir = output_dir()?;
    let filename = format!("{}.exe", req.name);
    let output = out_dir.join(&filename);
    let mut cmd = hidden(&csc);
    cmd.current_dir(&tmp.0).args([
        "/nologo",
        "/codepage:65001",
        "/target:winexe",
        "/platform:x64",
        "/optimize+",
        "/r:System.Windows.Forms.dll",
        "/r:System.Drawing.dll",
        "/r:System.Web.Extensions.dll",
        "/r:System.IO.Compression.dll",
        "/r:System.IO.Compression.FileSystem.dll",
    ]);
    cmd.arg(format!("/r:{}", tmp.0.join("Microsoft.Web.WebView2.Core.dll").display()));
    cmd.arg(format!("/r:{}", tmp.0.join("Microsoft.Web.WebView2.WinForms.dll").display()));
    cmd.arg(format!("/resource:{},payload", payload_path.display()));
    cmd.arg(format!("/out:{}", output.display()));
    if let Some((data, _)) = &icon {
        let ico = tmp.0.join("application.ico");
        fs::write(&ico, data).map_err(|e| format!("写入图标失败: {e}"))?;
        cmd.arg(format!("/win32icon:{}", ico.display()));
    }
    cmd.arg(&player);
    ctx.log("用 csc.exe 编译 WebView2 程序…");
    ctx.run(cmd, "csc.exe")?;

    // 校验：exe 里恰好有一份完整的 payload，逐条哈希对得上
    let exe_bytes = fs::read(&output).map_err(|e| format!("读取编译结果失败: {e}"))?;
    let finder = memchr::memmem::Finder::new(&payload);
    let mut hits = finder.find_iter(&exe_bytes);
    let at = hits.next().ok_or("编译结果里找不到内嵌资源")?;
    if hits.next().is_some() {
        return Err("编译结果里的内嵌资源不唯一".into());
    }
    let embedded = unzip(&exe_bytes[at..at + payload.len()])?;
    if embedded.len() != entries.len()
        || entries.iter().any(|(k, v)| embedded.get(k).map(|e| sha256_hex(e)) != Some(sha256_hex(v)))
    {
        return Err("内嵌资源校验失败".into());
    }
    ctx.log(format!("WebView2 程序已生成，校验通过（{} 个内嵌文件）", entries.len()));
    Ok((
        filename,
        output,
        vec!["这个 .exe 需要系统里有 Microsoft Edge WebView2 运行时（Windows 11 自带）和 .NET Framework 4.6.2 或更高版本；没有代码签名。".into()],
    ))
}

// ---------------------------------------------------------------------------
// 安卓（对应 android.js 的 buildAndroidApk + prepareAndroidSite）
// ---------------------------------------------------------------------------

const JAVA_KEYWORDS: &[&str] = &[
    "abstract", "assert", "boolean", "break", "byte", "case", "catch", "char", "class", "const", "continue",
    "default", "do", "double", "else", "enum", "extends", "final", "finally", "float", "for", "goto", "if",
    "implements", "import", "instanceof", "int", "interface", "long", "native", "new", "package", "private",
    "protected", "public", "return", "short", "static", "strictfp", "super", "switch", "synchronized", "this",
    "throw", "throws", "transient", "try", "void", "volatile", "while",
];

fn validate_package_name(name: &str) -> Result<(), String> {
    let parts: Vec<&str> = name.split('.').collect();
    let ok = name.len() <= 150
        && parts.len() >= 2
        && parts.iter().all(|p| {
            let mut chars = p.chars();
            matches!(chars.next(), Some(c) if c.is_ascii_alphabetic())
                && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
                && !JAVA_KEYWORDS.contains(p)
        });
    if ok {
        Ok(())
    } else {
        Err("安卓包名无效（例如 com.example.game）".into())
    }
}

fn xml_escape(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            '<' => "&lt;".into(),
            '>' => "&gt;".into(),
            '&' => "&amp;".into(),
            '"' => "&quot;".into(),
            '\'' => "&apos;".into(),
            c => c.to_string(),
        })
        .collect()
}

/// prepareAndroidSite：把 block-host-config 里的 JSON 加上 desktop: true，在 <head> 最前面插入
/// <script src="android-preload.js">，去掉 CSP meta。只做这三处定点修改，其余字节不动。
fn prepare_android_index(html: &str) -> Result<String, String> {
    let marker = "id=\"block-host-config\"";
    let tag_start = html[..html.find(marker).ok_or("打包页面结构不受支持（找不到 block-host-config）")?]
        .rfind('<')
        .ok_or("打包页面结构不受支持")?;
    let open_end = tag_start + html[tag_start..].find('>').ok_or("打包页面结构不受支持")? + 1;
    let close = open_end + html[open_end..].find("</script>").ok_or("打包页面结构不受支持")?;
    let config_text = &html[open_end..close];
    let mut config: serde_json::Value =
        serde_json::from_str(config_text).map_err(|e| format!("打包页面配置无法解析: {e}"))?;
    config
        .as_object_mut()
        .ok_or("打包页面配置不是对象")?
        .insert("desktop".into(), true.into());
    let config_json = serde_json::to_string(&config)
        .unwrap()
        .replace('<', "\\u003c")
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029");
    let mut out = format!("{}{}{}", &html[..open_end], config_json, &html[close..]);

    // 去掉 Content-Security-Policy meta（可能不止一个）
    loop {
        let lower = out.to_ascii_lowercase();
        let Some(pos) = lower.find("http-equiv=\"content-security-policy\"") else { break };
        let start = lower[..pos].rfind("<meta").ok_or("打包页面结构不受支持（CSP）")?;
        let end = pos + lower[pos..].find('>').ok_or("打包页面结构不受支持（CSP）")? + 1;
        out.replace_range(start..end, "");
    }

    let lower = out.to_ascii_lowercase();
    let head = lower.find("<head").ok_or("打包页面缺少 <head>")?;
    let head_end = head + lower[head..].find('>').ok_or("打包页面缺少 <head>")? + 1;
    out.insert_str(head_end, "<script src=\"android-preload.js\"></script>");
    Ok(out)
}

fn copy_template_tree(prefix: &str, dest: &Path) -> Result<(), String> {
    let mut any = false;
    for (name, data) in templates::FILES {
        let Some(rel) = name.strip_prefix(prefix).and_then(|r| r.strip_prefix('/')) else { continue };
        any = true;
        let path = dest.join(rel);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
        }
        fs::write(&path, data).map_err(|e| format!("写入模板 {rel} 失败: {e}"))?;
    }
    if any {
        Ok(())
    } else {
        Err("桌面端缺少安卓工程模板".into())
    }
}

fn replace_in_file(path: &Path, pairs: &[(&str, String)]) -> Result<(), String> {
    let mut text = fs::read_to_string(path).map_err(|e| format!("读取 {} 失败: {e}", path.display()))?;
    for (from, to) in pairs {
        text = text.replace(from, to);
    }
    fs::write(path, text).map_err(|e| format!("写入 {} 失败: {e}", path.display()))
}

fn build_android(
    ctx: &Ctx,
    req: &NativeBuildRequest,
    site: BTreeMap<String, Vec<u8>>,
    icon: Option<(Vec<u8>, String)>,
) -> Result<(String, PathBuf, Vec<String>), String> {
    let android = req.android.as_ref().ok_or("缺少安卓设置")?;
    validate_package_name(&android.package_name)?;
    let version = &req.version;
    let semver_ok = {
        let parts: Vec<&str> = version.split('.').collect();
        parts.len() == 3 && parts.iter().all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
    };
    if !semver_ok {
        return Err("安卓版本号要写成 1.2.3 这样".into());
    }
    if req.version_code < 1 || req.version_code > 2_100_000_000 {
        return Err("安卓版本代码无效".into());
    }
    if !["landscape", "portrait", "unspecified"].contains(&android.orientation.as_str()) {
        return Err("安卓屏幕方向无效".into());
    }
    let toolchain = android_toolchain()?;
    let keytool = toolchain.java_home.join("bin").join(exe("keytool"));

    let tmp = TempDir::new("android")?;
    let project = tmp.0.join("project");
    copy_template_tree("android", &project)?;

    let app_name: String = {
        let t = if req.title.is_empty() { "Packaged Project" } else { req.title.as_str() };
        t.chars().take(80).collect()
    };
    let pairs = [
        ("__APP_NAME__", xml_escape(&app_name)),
        ("__FULLSCREEN__", if android.fullscreen { "true".into() } else { "false".into() }),
        ("__ORIENTATION__", android.orientation.clone()),
        ("__PACKAGE_NAME__", android.package_name.clone()),
        ("__VERSION_CODE__", req.version_code.to_string()),
        ("__VERSION_NAME__", version.clone()),
    ];
    replace_in_file(&project.join("app").join("build.gradle.kts"), &pairs)?;
    replace_in_file(&project.join("app").join("src").join("main").join("AndroidManifest.xml"), &pairs)?;
    let java_root = project.join("app").join("src").join("main").join("java");
    let template_pkg = java_root.join("template");
    let mut target_pkg = java_root.clone();
    for part in android.package_name.split('.') {
        target_pkg.push(part);
    }
    fs::create_dir_all(&target_pkg).map_err(|e| format!("创建目录失败: {e}"))?;
    for entry in fs::read_dir(&template_pkg).map_err(|e| format!("读取模板失败: {e}"))?.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) == Some("java") {
            replace_in_file(&path, &pairs)?;
            fs::rename(&path, target_pkg.join(entry.file_name())).map_err(|e| format!("移动模板失败: {e}"))?;
        }
    }
    // A valid application ID may itself start with `template.`.
    let _ = fs::remove_dir(&template_pkg);

    if let Some((data, media_type)) = &icon {
        if media_type == "image/png" && data.starts_with(&[0x89, b'P']) {
            for density in ["mdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi"] {
                let path = project
                    .join("app")
                    .join("src")
                    .join("main")
                    .join("res")
                    .join(format!("mipmap-{density}"))
                    .join("ic_launcher.png");
                fs::write(&path, data).map_err(|e| format!("写入图标失败: {e}"))?;
            }
        }
    }

    let assets = project.join("app").join("src").join("main").join("assets").join("project");
    write_tree(&assets, &site)?;
    let index_path = assets.join("index.html");
    let index = String::from_utf8(site["index.html"].clone()).map_err(|_| "打包页面不是 UTF-8")?;
    fs::write(&index_path, prepare_android_index(&index)?).map_err(|e| format!("写入 index.html 失败: {e}"))?;
    fs::write(assets.join("android-preload.js"), template("android/android-preload.js")?)
        .map_err(|e| format!("写入 android-preload.js 失败: {e}"))?;
    let _ = fs::remove_file(project.join("android-preload.js"));
    let _ = fs::remove_file(project.join("default-icon.png"));
    ctx.check()?;

    // 每次生成一把新的签名密钥（同 android.js 没给 signing 时的行为）
    let mut rnd = [0u8; 18];
    getrandom::getrandom(&mut rnd).map_err(|e| e.to_string())?;
    let password = {
        use base64::Engine as _;
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(rnd)
    };
    let keystore = tmp.0.join("release.p12");
    ctx.log("生成签名密钥…");
    let mut cmd = hidden(&keytool);
    cmd.args(["-genkeypair", "-noprompt", "-storetype", "PKCS12", "-keystore"])
        .arg(&keystore)
        .args(["-alias", "gandi-packager", "-keyalg", "RSA", "-keysize", "3072", "-validity", "36500"])
        .args(["-storepass", &password, "-keypass", &password])
        .arg("-dname")
        .arg(format!("CN={}, O=Gandi Packager", android.package_name));
    ctx.run(cmd, "keytool")?;

    let apply_env = |cmd: &mut Command| {
        cmd.env("JAVA_HOME", &toolchain.java_home)
            .env("ANDROID_HOME", &toolchain.sdk)
            .env("ANDROID_SDK_ROOT", &toolchain.sdk)
            .env("GANDI_STORE_FILE", &keystore)
            .env("GANDI_STORE_PASSWORD", &password)
            .env("GANDI_KEY_ALIAS", "gandi-packager")
            .env("GANDI_KEY_PASSWORD", &password);
        if let Some(home) = &toolchain.gradle_user_home {
            cmd.env("GRADLE_USER_HOME", home);
        }
    };

    ctx.log("用 Gradle 构建 APK（第一次会下载依赖，可能要几分钟）…");
    // Command handles .bat quoting, including the outer quotes around cmd /c.
    let mut cmd = hidden(&toolchain.gradle);
    cmd.args(["--no-daemon", "--console=plain", ":app:assembleRelease"]).current_dir(&project);
    apply_env(&mut cmd);
    ctx.run(cmd, "Gradle")?;

    let apk = project
        .join("app")
        .join("build")
        .join("outputs")
        .join("apk")
        .join("release")
        .join("app-release.apk");
    if !apk.is_file() {
        return Err("Gradle 没有生成 release APK".into());
    }
    ctx.log("校验 APK 签名…");
    let mut cmd = hidden(&toolchain.apksigner);
    cmd.arg("verify").arg(&apk);
    apply_env(&mut cmd);
    ctx.run(cmd, "apksigner")?;

    let out_dir = output_dir()?;
    let filename = format!("{}.apk", req.name);
    let output = out_dir.join(&filename);
    fs::copy(&apk, &output).map_err(|e| format!("复制 APK 失败: {e}"))?;
    ctx.log("APK 已生成");
    Ok((
        filename,
        output,
        vec!["APK 用一把临时生成的密钥签名：每次重新打包都是新密钥，安卓会把它当成另一个应用，玩家更新前需要先卸载旧版。".into()],
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failed_save_can_retry_or_cancel() {
        let builds = NativeBuilds::default();
        let root = tempfile::tempdir().unwrap();
        let blocked = root.path().join("existing-directory");
        fs::create_dir(&blocked).unwrap();
        for (token, name) in [("retry", "demo.apk"), ("cancel", "demo.exe")] {
            let dir = root.path().join(token);
            fs::create_dir(&dir).unwrap();
            let source = dir.join(name);
            fs::write(&source, b"original build").unwrap();
            builds.outputs.lock().unwrap().insert(token.into(), source.clone());

            // Persist cannot replace a directory, even with administrator privileges.
            assert!(take_output(&builds, token, Some(&blocked)).is_err());
            assert!(blocked.is_dir());
            assert_eq!(fs::read(&source).unwrap(), b"original build");
            let target = root.path().join(name);
            let retry = token == "retry";
            take_output(&builds, token, retry.then_some(target.as_path())).unwrap();
            if retry {
                assert_eq!(fs::read(target).unwrap(), b"original build");
            } else {
                assert!(!target.exists());
            }
            assert!(!dir.exists());
            assert!(!builds.outputs.lock().unwrap().contains_key(token));
        }
    }

    #[cfg(windows)]
    #[test]
    fn batch_paths_with_spaces() {
        let dir = tempfile::Builder::new().prefix("Android SDK ").tempdir().unwrap();
        let script = dir.path().join("test tool.bat");
        fs::write(&script, "@echo %~2\r\n").unwrap();
        let result = hidden(script).args(["verify", "my app.apk"]).output().unwrap();
        assert!(result.status.success());
        assert_eq!(String::from_utf8_lossy(&result.stdout).trim(), "my app.apk");
    }

    #[test]
    fn android_index_rewrite() {
        let html = r#"<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'"><title>x</title></head><body><script id="block-host-config" type="application/json">{"title":"a<b","n":1}</script></body></html>"#;
        let out = prepare_android_index(html).unwrap();
        assert!(out.contains(r#"<head><script src="android-preload.js"></script><meta charset="utf-8">"#));
        assert!(!out.to_ascii_lowercase().contains("content-security-policy"));
        assert!(out.contains(r#""desktop":true"#));
        assert!(out.contains(r#"a\u003cb"#));
    }

    #[test]
    fn package_names() {
        assert!(validate_package_name("com.example.game").is_ok());
        assert!(validate_package_name("org.gandipackager.app0123abcd").is_ok());
        assert!(validate_package_name("game").is_err());
        assert!(validate_package_name("com.class.game").is_err());
        assert!(validate_package_name("com.1x.game").is_err());
    }

    /// 端到端：用 core 1.0.1 在浏览器里真实准备好的构建请求（JSON）走一遍 Rust 构建。
    /// GANDI3_NATIVE_REQUEST=<请求 JSON 路径> GANDI3_NATIVE_OUT=<输出目录> cargo test --lib native_e2e -- --ignored --nocapture
    #[test]
    #[ignore]
    fn native_e2e() {
        let req_path = std::env::var("GANDI3_NATIVE_REQUEST").expect("GANDI3_NATIVE_REQUEST");
        let out_dir = PathBuf::from(std::env::var("GANDI3_NATIVE_OUT").expect("GANDI3_NATIVE_OUT"));
        let req: NativeBuildRequest = serde_json::from_slice(&fs::read(req_path).unwrap()).unwrap();
        let ctx = Ctx {
            log: Arc::new(|line| println!("  | {line}")),
            cancel: Arc::new(AtomicBool::new(false)),
        };
        let cache = std::env::temp_dir().join("gandi3-native-test-cache");
        let (filename, path, warnings) = build(&ctx, &cache, req).unwrap_or_else(|e| panic!("{e}"));
        fs::create_dir_all(&out_dir).unwrap();
        fs::copy(&path, out_dir.join(&filename)).unwrap();
        let _ = fs::remove_dir_all(path.parent().unwrap());
        println!("built {filename}: {} bytes; warnings: {warnings:?}", fs::metadata(out_dir.join(&filename)).unwrap().len());
    }

    #[test]
    fn templates_embedded() {
        assert!(template("webview2/Player.cs").is_ok());
        assert!(template("android/app/build.gradle.kts").is_ok());
        assert!(templates::FILES.iter().any(|(n, _)| n.starts_with("android/app/src/main/java/template/")));
    }
}
