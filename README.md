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

1. 在服务端启用账号与面试接口，配置支持 HTTPS 的入口。普通语音识别 API 密钥无法用于桌面账号登录。
2. 将 [campus-connection.example.json](campus-connection.example.json) 复制为同目录的 `campus-connection.json`，将 `baseUrl` 换成自己的地址，例如 `https://interview.example.org/v1`。路径须为 `/v1`，不要在地址中填写凭据。
3. 运行 `npm start`，登录后在设置里检查音源。新账号需要管理员分配可用时长。

本地连接文件仅供开发使用，已加入 Git 忽略列表。三个平台的发布包都从示例文件生成资源目录下的 `campus-connection.json`，默认连接 `https://localhost/v1`。如需连接自建服务，请按上面的步骤从源码运行。请勿写入客户端私钥、后台密码或模型密钥。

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

详见[使用说明](docs/usage.md)和[个人知识库规则](docs/campus-knowledge-prd.md)。Aubrey 字体的许可见 [SIL Open Font License](src/ui/fonts/Aubrey-OFL.txt)。
