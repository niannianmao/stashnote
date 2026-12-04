# 拾匣 StashNote

本地优先的个人数据匣子，用来集中保存**备忘录**和**网站账号**。一个应用同时提供 Windows 桌面端和 Android 移动端，界面各自独立，但交互习惯保持一致。

> 当前版本：`0.1.0`  
> 定位：本地 SQLite 为唯一数据源，导出包只作为备份和迁移手段。

---

## 功能特性

### 记录管理
- **纯文本笔记**：打开即写，没有多余格式工具栏；标题、正文、标签分离。
- **网站账号**：一个网站下可以保存多组账号密码，每组包含名称、用户名、密码和 TOTP 密钥。
- **标签系统**：标签下拉多选，可选已有标签或输入自定义标签；首页可按标签筛选。
- **置顶**：常用记录固定在列表顶部。
- **全文搜索**：基于 SQLite FTS5，搜索标题和正文/账号内容。
- **回收站**：删除是软删除，可以恢复，也可以彻底删除。
- **中英双语**：设置页切换，界面语言本地保存。

### 账号卡片
账号记录不同于笔记，以卡片形式展示：
- 显示网站名称和网址，网址可点击打开；
- 每组账号密码单独成行，密码默认隐藏，可一键显示/隐藏；
- 用户名、密码、TOTP 旁都有复制按钮，点击即复制到剪贴板。

### 数据与迁移
- **归档导出**：导出 `.stashnote` 压缩包，包含 `manifest.json`、`records.json`、附件清单和附件本体。
- **归档导入**：支持「合并」和「覆盖」两种模式；合并按更新时间保留较新的记录。
- **完整性校验**：manifest 带 schema 版本和 SHA-256，校验失败会拒绝导入。
- **同步基线**：后端保留手动网盘同步与三方合并能力，但当前 UI 不暴露相关按钮，仅保留归档导入导出。

### 双端界面
- **PC 端**：左侧「首页 / 设置」导航；首页含概览卡、记录列表和编辑区；设置集中管理语言、主题、数据、存储和关于。
- **移动端**：底部「首页 / 设置」tab；记录列表、详情编辑、新建、搜索筛选、标签筛选、导出导入、回收站完整可用。
- **返回键**：Android 系统返回键按应用内导航栈逐层回退（弹窗 → 详情 → 设置 → 筛选 → 搜索 → 首页退出确认），不会直接退到桌面。
- **主题**：浅色 / 深色两套主题。
- **图标**：按应用图标的青绿 + 橙色风格生成，主体形状与内容相关（文档、账号卡片、盒子、循环箭头等）。

---

## 技术栈

| 层 | 技术 |
|---|---|
| 桌面 / 移动框架 | Tauri 2 |
| 前端 | React 19 + TypeScript + Vite |
| 后端 | Rust |
| 数据库 | SQLite（rusqlite bundled），FTS5 全文索引 |
| 图标 | lucide-react + 自绘 SVG 类型图标 |
| 打包 | MSI / NSIS（Windows）、APK（Android） |

---

## 目录结构

```text
src/
├─ App.tsx                 平台分流：桌面端 / 移动端
├─ App.css                 全局主题变量
├─ api.ts                  Tauri 命令封装
├─ i18n.ts                 中英文词条
├─ shared.ts               通用工具（标签、剪贴板、时间等）
├─ types.ts                TypeScript 类型
├─ components/
│  ├─ AccountCard.tsx      账号卡片（两端共用）
│  ├─ RecordEditor.tsx     记录编辑器（两端共用）
│  ├─ TagPicker.tsx        标签下拉选择
│  └─ TypeIcon.tsx         类型图标
├─ desktop/                桌面端专属页面
└─ mobile/                 移动端专属页面

src-tauri/
├─ src/
│  ├─ db.rs                SQLite 仓储层、迁移、CRUD、回收站
│  ├─ archive.rs           .stashnote 归档读写与校验
│  ├─ sync.rs              三方合并与冲突处理
│  ├─ commands.rs          Tauri 命令
│  └─ models.rs            数据模型
├─ capabilities/           权限配置
├─ icons/                  应用图标
└─ gen/android/            生成的 Android 工程
```

---

## 开发环境

需要准备：

- Node.js（建议 LTS）
- Rust（建议稳定版，`rustup` 安装）
- Windows：Microsoft C++ Build Tools + WebView2 Runtime
- Android（可选）：Android Studio / Android SDK、NDK、JDK，以及 Rust Android target

推荐 IDE：VS Code + Tauri + rust-analyzer 插件。

安装前端依赖：

```bash
npm install
```

启动开发模式（桌面端）：

```bash
npm run tauri dev
```

仅启动前端（浏览器调试）：

```bash
npm run dev
```

浏览器里可以通过 `?platform=mobile` 强制预览移动端布局。

---

## 构建

### Windows

```bash
npm run tauri build
```

产物位于：

```text
src-tauri/target/release/bundle/msi/
src-tauri/target/release/bundle/nsis/
```

### Android

首次需要初始化 Android 工程：

```bash
npm run tauri android init
```

然后配置环境变量（按本机实际路径调整）：

```bash
export JAVA_HOME="D:/app/jetbrains/jdk21/jdk-21.0.8"
export ANDROID_HOME="D:/app/android-sdk"
export NDK_HOME="$ANDROID_HOME/ndk/27.0.12077973"
```

添加 Rust 目标：

```bash
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
```

构建：

```bash
npm run tauri android build
```

生成的是未签名 APK，位于：

```text
src-tauri/gen/android/app/build/outputs/apk/universal/release/
```

发布前需要签名（`minSdk=24`，只需 v2/v3，不用 v1）：

```bash
BT="$ANDROID_HOME/build-tools/37.0.0"
"$BT/zipalign" -p -f 4 app-universal-release-unsigned.apk aligned.apk
"$BT/apksigner" sign --ks stashnote-release.jks \
  --ks-pass pass:<口令> --ks-key-alias stashnote --key-pass pass:<口令> \
  --v2-signing-enabled true --v3-signing-enabled true \
  --out StashNote_<版本>_universal.apk aligned.apk
"$BT/apksigner" verify StashNote_<版本>_universal.apk
```

签名密钥不要提交到仓库；升级版本必须使用同一密钥，否则无法覆盖安装。

> 注意：Windows 和 Android 构建不要并行执行，两个 cargo 任务争抢同一个 target 目录会卡在文件锁上。

---

## 验证

```bash
# 前端类型检查与构建
npm run build

# Rust 单元测试
cd src-tauri && cargo test
```

测试覆盖数据库 CRUD、FTS5 搜索、三方合并、删除同步和冲突解决。

---

## 数据存储与安全

- Windows 数据库通常位于 `%APPDATA%\com.stashnote.app\stashnote.db`。
- 所有记录、密码、附件都以**明文**保存在本地 SQLite 和 `.stashnote` 导出包中。
- 应用没有实现加密，请不要保存真实的高敏感密码；这一点在设置页也有提示。
- 数据只存本地，导出文件需自行妥善保管。

---

## 已知限制

- Android 尚未做真机验证，文件选择与导出流程建议装机后实测。
- 当前 UI 不提供网盘上传 / 同步按钮，云端同步需要手动导出归档后自行传播。
- 笔记为纯文本，不支持富文本格式；旧版本富文本笔记仍可读取，编辑后会转为纯文本。
- Android 构建时 Gradle / AGP 会有 deprecation 警告，不影响产物。
