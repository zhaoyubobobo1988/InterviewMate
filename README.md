# InterviewMate · 面试练习桌面端

InterviewMate 把一次面试练习的录音、转写和回答整理在一起，方便逐题复盘。桌面端基于 Electron，配套使用 [InterviewMate Server](https://github.com/zhaoyubobobo1988/InterviewMate-Server)。

- 从麦克风或系统声音采音，按停顿分句，也可以手动提交长音频。
- 自动或手动提问，逐段显示回答，支持个人热词和自定义回答风格。
- 上传 PDF、DOCX 和 Markdown 资料，整批更新成功后再切换个人知识库。
- 在本机按场次查看面试记录，导出问题、回答和录音。

## 本机演示

准备 Node.js 24、npm 和 OpenSSL。Windows 可使用 Git for Windows 附带的 OpenSSL。在仓库根目录运行以下命令。Windows PowerShell 如限制运行脚本，可用 `npm.cmd`。

```sh
npm ci
npm run runtime:install
npm run demo:https
```

终端会显示临时演示账号和密码。演示使用本机 HTTPS 服务和模拟转写、回答，无需模型密钥。演示只覆盖部分接口，完整知识库功能需要自建服务。

## 接入自建服务

从 **v1.0.3** 起，三个系统的安装包都从用户目录读取外部连接文件。安装包不内置服务地址。升级自 v1.0.2 时，请按以下步骤配置，旧版的本机示例和旧设置不会自动生效。

1. 在服务端配置账号、面试接口和受信任的 HTTPS 入口。新账号需要管理员分配可用时长。
2. 安装后启动一次。缺少配置时，客户端会创建空白的 `campus-connection.json`，显示文件位置并退出。已有文件不会被覆盖。从源码运行时也可以复制 [campus-connection.example.json](campus-connection.example.json) 到仓库根目录并改名。
3. 用文本编辑器设置 `baseUrl`，保存为 UTF-8 JSON，然后重新启动。下面的域名仅作示例，请替换为自己部署的入口。路径必须为 `/v1`，不要附带用户名、密码、查询参数或片段。

```json
{
  "baseUrl": "https://interview.example.org/v1"
}
```

| 运行方式 | 外部文件位置 |
| --- | --- |
| 源码启动 | 仓库根目录下的 `campus-connection.json` |
| Windows 构建版 | `%APPDATA%\InterviewMate\campus-connection.json` |
| macOS 构建版 | `~/Library/Application Support/InterviewMate/campus-connection.json` |
| Linux 构建版 | `$XDG_CONFIG_HOME/InterviewMate/campus-connection.json`，默认路径为 `~/.config/InterviewMate/campus-connection.json` |

Windows 可在文件资源管理器地址栏粘贴上表路径，macOS 可在 Finder 中按 `⌘⇧G` 前往文件夹。文件名必须以 `.json` 结尾。若提示连接文件无效，请检查 JSON 双引号、HTTPS 和路径，`/v1` 后不能再加斜杠。

只把客户端可访问的 HTTPS 入口写入此文件。数据库、MinIO、Redis、模型提供方的地址和凭据全部留在服务端。请勿分发本地文件或向其中写入私钥。

默认打包不包含连接文件。正常启动时，主进程只读取外部文件，不使用旧配置里的地址或个人密钥。配置缺失或无效时不会登录。更换服务前请先退出账号，修改文件后重启。页面没有服务器地址输入框，也不能通过配置接口读取已保存的地址。本机演示使用临时服务，不改动此文件。

## 测试和打包

```sh
npm run check
npm test
```

在对应系统上构建，无需准备本地连接文件。产物输出到 `dist/`。

| 目标 | 命令 | 产物 |
| --- | --- | --- |
| Windows x64 | `npm run dist:win` | NSIS 安装程序 |
| macOS arm64 / x64 | `npm run dist:mac` | DMG |
| Linux x64 | `npm run dist:linux` | DEB、AppImage |

## 数据与使用

使用前请取得录音和资料处理所需的同意。系统音源可能包含其他应用的声音。接入真实服务后，音频和提问会发送到所配置的服务，知识库资料也会上传。面试记录和导出的文件可能包含个人信息，请妥善保管。

详见[使用说明](docs/usage.md)和[个人知识库规则](docs/campus-knowledge-prd.md)。

## 许可证

本项目的原创代码采用 [MIT 许可证](LICENSE)。第三方依赖和资源保留各自的许可。Aubrey 字体的许可见 [SIL Open Font License](src/ui/fonts/Aubrey-OFL.txt)。
