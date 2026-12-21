# Gandi 3 桌面端作品导出

在编辑器的导出窗口选择格式。HTML、网页 ZIP、单资源 ZIP 和 iOS IPA 随客户端提供所需资源。开发环境先运行 `pnpm --filter @gandi3/desktop build:packager-runtime`。

| 格式 | 构建条件和产物 |
| --- | --- |
| iOS | iOS 15+、arm64 的未签名 `.ipa`。安装前自行签名。可设置 Bundle ID、方向、是否隐藏状态栏。 |
| Android | JDK 17+、Android SDK 35、Build Tools 35.0.1、Gradle 8.8。每次生成临时签名的 APK，不能作为同一签名的覆盖升级包。 |
| Windows WebView2 | 在 Windows 上用 .NET Framework `csc.exe` 编译 x64 EXE。首次下载并校验 WebView2 SDK。运行端需要 WebView2 Runtime。 |
| macOS WKWebView | 选择可信的通用壳 ZIP，输出适用于 macOS 13+ 的 Universal `.app` 压缩包。 |
| Electron | Windows x86/x64/ARM64，macOS Intel/Apple Silicon/Universal，Linux x64/ARM32/ARM64。首次下载对应的官方运行时并缓存。 |

Android 可用 `JAVA_HOME`、`ANDROID_HOME`、`GANDI_GRADLE`（可执行文件路径）指定工具链，或把 `GANDI_ANDROID_HOME` 指向含 `components/android/{jdk,sdk,gradle}` 的工具包根目录。修改环境变量后重启客户端。

## Apple 模板

- WKWebView：在安装了 Xcode 的 Mac 上，进入 [Gandi Packager 源码](https://github.com/little-starts/gandi-packager/tree/40ccc23917142fe4d15f8f4e1c549b951b05b395)，依次运行 `pnpm install`、`pnpm packages:build`、`pnpm native:wkwebview`。进入 `public/native/macos-wkwebview`，执行 `zip ../wkwebview.zip manifest.json player-shell LICENSE.txt`。在导出时选择这个 ZIP，可以跨机器复用。校验文件结构和哈希不能证明来源可信。
- iOS：`src/ios/` 包含上游 [CI 构建 49082683933](https://github.com/little-starts/gandi-packager/actions/runs/49082683933) 的模板和配套桥接脚本（MIT）。升级时同步更换模板、两个 JS 和 `target.ts` 中的 SHA-256。`@gandi-packager/core` 1.0.1 尚未发布 `createIOSTarget`；当前适配器复用其单文档原生站点生成接口。

## 验证

`pnpm --filter @gandi3/desktop test` 检查 IPA 内容及两种原生站点。若要实编译，先构建运行时，将 `GANDI3_NATIVE_OUT` 设为已有的临时目录再运行测试。将 `GANDI3_NATIVE_REQUEST` 设为该目录下的 `android-apk.json` 或 `webview2-win64.json` 的绝对路径，在 `src-tauri` 中运行 `cargo test --lib native_e2e -- --ignored --nocapture`。
