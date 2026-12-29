<div align="center">

<img src="build/icon.png" width="92" height="92" alt="">

<h1>InterviewMate</h1>

**简体中文** · [English](README.en.md)

在 Windows、macOS 和 Linux 上练习面试，边说边看转写，结束后逐题复盘。

[![GitHub Actions 测试状态](https://github.com/zhaoyubobobo1988/InterviewMate/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/zhaoyubobobo1988/InterviewMate/actions/workflows/ci.yml) [![最新版本](https://img.shields.io/github/v/release/zhaoyubobobo1988/InterviewMate?label=release&color=316e69)](https://github.com/zhaoyubobobo1988/InterviewMate/releases/latest) [![MIT 许可证](https://img.shields.io/github/license/zhaoyubobobo1988/InterviewMate?color=a06422)](LICENSE)

[下载安装](#下载与安装) · [配置服务](#接入自建服务) · [本机演示](#本机演示) · [使用说明](docs/usage.md) · [部署服务端](https://github.com/zhaoyubobobo1988/InterviewMate-Server)

</div>

## 本机版 · Windows x64

本分支的[本机版](docs/standalone-client.md)无需 InterviewMate 账号或服务端。Qwen3-ASR-0.6B 在本机用 CPU 识别语音。需要 AI 回答时，在“设置 → 云端回答”选择已通过 ChatGPT 登录的本机 Codex，或使用百炼、DeepSeek 的 API Key。两种回答方式都需要联网。

本机版默认选择“双路面试 · 全自动”。设置好回答模型，勾选“自动回答面试官”，点“开始面试”即可。系统声音和麦克风分别转写，只有检测到面试官提问才会自动生成回答。麦克风里的发言仅用于连续对话。要自己划分问题，可暂停采音，切换到“双路面试 · G 手动”，按 G 开始录题，再按 G 提交。

个人知识库支持 PDF、DOCX、UTF-8 Markdown 和直接粘贴。Codex 可选本机先检索、发送全文或让模型自主检索，DeepSeek 保持全文模式。默认关闭随题发送。可以用 Codex 整理[个人资料](docs/个人资料模板.md)，面试结束后也可用双方实际转写生成复盘。

从源码安装依赖和 Electron 后，双击“启动InterviewMate本机版.cmd”或运行 `npm run start:local`。工作台可按需安装语音模型，或预先运行 `npm run model:install`。使用 `npm run dist:local:lite` 生成轻量目录包，`npm run dist:local` 生成含模型的完整版。下方已发布的安装包仍需连接服务端。

[独立检索试验](scripts/knowledge-bench/README.md)可对比三种策略。试验使用 Python 解析样本，桌面客户端直接在本机读取文件，无需安装 Python 或 Word。

## 下载与安装

| 系统 | 处理器 | 下载 v1.0.3 | 安装方式 |
| --- | --- | --- | --- |
| Windows | x64 | **[安装程序 · EXE](https://github.com/zhaoyubobobo1988/InterviewMate/releases/download/v1.0.3/InterviewMate-1.0.3-x64-setup.exe)** | 双击运行安装程序 |
| macOS | Apple 芯片 · M 系列 | **[Apple 芯片版 · DMG](https://github.com/zhaoyubobobo1988/InterviewMate/releases/download/v1.0.3/InterviewMate-1.0.3-mac-arm64.dmg)** | 打开后拖入「应用程序」 |
| macOS | Intel | **[Intel 版 · DMG](https://github.com/zhaoyubobobo1988/InterviewMate/releases/download/v1.0.3/InterviewMate-1.0.3-mac-x64.dmg)** | 打开后拖入「应用程序」 |
| Ubuntu / Debian | x64 | **[安装包 · DEB](https://github.com/zhaoyubobobo1988/InterviewMate/releases/download/v1.0.3/interviewmate_1.0.3_amd64.deb)** | 用系统软件安装器打开 |
| Linux | x64 | **[便携版 · AppImage](https://github.com/zhaoyubobobo1988/InterviewMate/releases/download/v1.0.3/InterviewMate-1.0.3-linux-x86_64.AppImage)** | 赋予执行权限后运行 |

> [!IMPORTANT]
> **首次启动会生成空白配置文件并退出。** 请按[连接说明](#接入自建服务)填入自己的 HTTPS 入口后重新启动。手边没有服务端，也可以从源码运行[本机演示](#本机演示)。

<details>
<summary>如何选择 Mac 版本、运行 AppImage 和核对安装包</summary>

- 在苹果菜单中打开「关于本机」。看到 Apple M 系列芯片时选择 Apple 芯片版，看到 Intel 处理器时选择 Intel 版。
- Linux 的两种格式任选其一。使用 AppImage 时，在下载目录运行以下命令。

```sh
chmod +x InterviewMate-1.0.3-linux-x86_64.AppImage
./InterviewMate-1.0.3-linux-x86_64.AppImage
```

Windows 安装程序未做发布者签名。Mac 应用使用临时签名，未经过 Apple 开发者签名和公证，系统可能阻止启动。安装前请核对 [v1.0.3 发布说明中的 SHA-256](https://github.com/zhaoyubobobo1988/InterviewMate/releases/tag/v1.0.3)。

</details>

## 面试工作台

![面试工作台左侧按时间列出识别到的问题，右侧显示选中问题的分步回答](docs/workspace.png)

*截图使用演示账号和模拟问答。点击左侧的「查看回答」，即可回到对应的问题。*

- **采音与转写**　选择麦克风或系统声音，按停顿自动分句。遇到长问题，可以切换到「长音频处理」。
- **提问与回答**　自动提交识别结果，或手动选一句提问。可以添加专业热词、设置回答风格，逐段查看生成的回答。
- **校园版个人知识库**　服务端启用后，可上传 PDF、DOCX 和 Markdown 资料。整批更新成功后再切换版本，操作规则见[个人知识库说明](docs/campus-knowledge-prd.md)。
- **练习复盘**　在本机按场次查看记录，导出问题、回答和录音。

## 接入自建服务

1. 向管理员获取服务入口，或按 [InterviewMate Server 的桌面端接入指南](https://github.com/zhaoyubobobo1988/InterviewMate-Server#桌面端接入)部署账号和面试服务。
2. 安装后启动一次，按提示打开 `campus-connection.json`。用自己的域名替换下方示例，保存为 UTF-8 编码的 JSON。
3. 重启客户端并登录。新注册的账号初始余额为零，管理员分配面试时长后即可开始练习。

```json
{
  "baseUrl": "https://interview.example.org/v1"
}
```

| 运行方式 | 配置文件位置 |
| --- | --- |
| Windows | `%APPDATA%\InterviewMate\campus-connection.json` |
| macOS | `~/Library/Application Support/InterviewMate/campus-connection.json` |
| Linux | `~/.config/InterviewMate/campus-connection.json`。设置过 `XDG_CONFIG_HOME` 时使用 `$XDG_CONFIG_HOME/InterviewMate/campus-connection.json` |
| 源码启动 | 将 [campus-connection.example.json](campus-connection.example.json) 复制到仓库根目录，改名为 `campus-connection.json` |

**连接文件无效？** 检查文件名是否多了 `.txt`，JSON 是否使用英文双引号。路径必须是 `/v1`，末尾不要再加 `/`，地址中也不要带账号、密码、查询参数或片段。

从 v1.0.2 升级也需要配置此文件。切换服务前先退出账号，修改文件后重启。客户端不内置服务地址，不从旧设置读取地址或密钥，界面也不提供地址输入框或读取地址的接口。

## 本机演示

准备 Git、Node.js 24、npm 和 OpenSSL 3。Windows 可使用 Git for Windows 自带的 OpenSSL。如果 PowerShell 限制脚本执行，可用 `npm.cmd` 代替 `npm`。

```sh
git clone https://github.com/zhaoyubobobo1988/InterviewMate.git
cd InterviewMate
npm ci
npm run runtime:install
npm run demo:https
```

使用终端显示的临时账号登录。演示服务在本机模拟转写和回答，不需要模型密钥，也不会改动外部连接文件。完整知识库功能需要自建服务。配置好真实入口后，可在仓库根目录运行 `npm start`。

## 测试与打包

完成上面的依赖安装后，运行语法检查、自动化测试和本机 HTTPS 联调。

```sh
npm run check
npm test
npm run demo:https -- --check
```

在对应系统上打包，产物写入 `dist/`。构建时无需提供个人连接文件。

| 构建目标 | 命令 | 产物 |
| --- | --- | --- |
| Windows x64 | `npm run dist:win` | NSIS 安装程序 |
| macOS arm64 / x64 | `npm run dist:mac` | 两个架构的 DMG |
| Linux x64 | `npm run dist:linux` | DEB 和 AppImage |

[GitHub Actions](.github/workflows/ci.yml) 在 Windows、Linux 和两种架构的 Mac 上运行测试并扫描敏感信息。向 `main` 推送或手动运行时，两台 Mac 还会下载最新发布的 DMG，校验文件、挂载镜像、启动应用并验证外部配置登录。

## 数据与隐私

使用前请取得录音和处理资料所需的同意。系统声音可能包含其他应用的音频。接入自建服务后，音频、提问和上传的知识库资料会发送到该服务。请妥善保管本机记录和导出的文件。

只在本机保存连接文件。数据库、MinIO、Redis 和模型服务的地址及凭据均留在服务端。

## 许可证

原创代码采用 [MIT 许可证](LICENSE)。Aubrey 字体使用 [SIL Open Font License](src/ui/fonts/Aubrey-OFL.txt)，其他第三方依赖和资源保留各自的许可。
