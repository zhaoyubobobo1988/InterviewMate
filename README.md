# InterviewMate · 面试助理

面试练习工作台。采集麦克风或系统声音，通过 InterviewMate 服务生成转写和流式回答。

## 功能

- 麦克风和系统声音采集，16 kHz 单声道 PCM，按静音断句。
- “长音频处理”手动控制整段提交，保留思考停顿，单段最长 5 分钟。
- 可在语音识别后自动生成回答，也可在识别记录中点击“用这句提问”。回答由服务端生成并逐步显示。
- 个人识别热词：用户自行填写专业术语、英文缩写和姓名。
- 独立“回答风格 Skill”页面：面试作答示范、简短直答、深入讲解、先答后补充及自定义。
- [校园版个人知识库](docs/campus-knowledge-prd.md)由服务端管理，支持整批新增、替换和删除。全部成功才发布，失败可整批重试或放弃。
- 可接入独立部署的 Qwen3-ASR-1.7B GPU 语音识别服务。 [InterviewMate-Server](https://github.com/zhaoyubobobo1988/InterviewMate-Server)

## 本地启动

使用 Windows、Node.js 24 和 npm。在项目根目录执行以下命令。

```powershell
npm.cmd ci
npm.cmd run runtime:install
npm.cmd start
```

前两条命令完成依赖和 Electron 运行环境安装后，也可以双击 `启动InterviewMate.cmd` 启动。

## 安装包

先在项目根目录运行 `npm ci`。构建产物都写到 `dist/`。

| 平台 | 构建命令 | 安装方式 |
| --- | --- | --- |
| Windows x64 | `npm.cmd run runtime:install` 后运行 `npm.cmd run dist:win` | 双击运行 `.exe` |
| macOS（Apple 芯片和 Intel） | 在 Mac 上运行 `npm run dist:mac` | 打开对应架构的 `.dmg`，把 InterviewMate 拖到「应用程序」 |
| Linux x64 | `npm run dist:linux` | Debian 和 Ubuntu 可用 `sudo apt install ./interviewmate_1.0.0_amd64.deb`，也可直接运行 `.AppImage` |

没有 Apple 开发者签名证书时，可用 `npm run dist:mac -- --config.mac.identity=- --config.mac.hardenedRuntime=false` 生成临时签名的本地测试包。面向其他 Mac 分发时，应使用 Developer ID 签名并完成公证。

Linux 下可用 `chmod +x InterviewMate-1.0.0-linux-x86_64.AppImage` 添加执行权限。若系统声音采集未通过「音源检查」，可把采集音源切换到「麦克风」。

安装版将账号偏好和面试记录写入用户数据目录，供后续版本继续使用。Windows 的签名更新配置见 [客户端与服务端通信说明](docs/client-server-communication.md#windows-发布配置)。

## 校内接入

安装后用 InterviewMate 账号登录，在工作台点「开始面试」。客户端默认通过 `https://localhost/v1` 访问正式服务，并校验域名证书。正式接入和本机演示方式见 [客户端与服务端通信说明](docs/client-server-communication.md)。

在「回答风格与热词」中可一起保存回答规则和个人识别热词。「设置」提供音源检查、使用说明和诊断。

## 知识库和回答风格

在“知识库”选择文件，核对新增、替换和删除后统一提交。服务端保管原件并建库，客户端只能管理文档和查看状态，请自行保管原文件。提交或重试后自动关闭。处理结束后，有有效资料就能手动开启，即使更新失败也可继续用旧资料。

在“回答风格 Skill”选择并应用风格，后续回答会使用对应系统提示词。内置规则可以复制为自定义后修改，原自定义文本单独保存。

详细说明见 [使用说明](docs/usage.md) 与 [当前后端设计](docs/architecture.md)。

多台电脑共用一份语音服务，参见 [内网共享接入与并发检查](docs/intranet-sharing.md)。

语音服务支持按用户限流和排队。可选的 vLLM 后端支持逐条返回，空出的推理位置立即补入下一条音频。 [启动配置与实测复跑](https://github.com/zhaoyubobobo1988/InterviewMate-Server/blob/main/README.md#vllm-连续批处理) · [多用户 ASR 调研](docs/multiuser-asr-research.md)

实时语音的本地积压、短队列、准入与延迟验收，见 [实时等待管理方案](docs/realtime-scheduling-plan.md)。

现有 Qwen 服务支持个人 Key、有界公平队列与音频合批。 [服务配置](https://github.com/zhaoyubobobo1988/InterviewMate-Server/blob/main/README.md#多用户调度与个人-key) · [多人调度部署记录](https://github.com/zhaoyubobobo1988/InterviewMate-Server/blob/main/docs/multiuser-asr-deployment.md)

模型计算、排队与客户端传输的实测拆解，以及后续优化方向，见 [语音延迟诊断](docs/asr-latency-investigation.md)。

50 个独立用户的同步突发、持续错峰及 Windows 链路实测，见 [50 用户并发测试](docs/asr-50-user-load-test-20261118.md)。

下一轮已准备 50 道不同计算机问题、每条 30 秒的合成音频；生成和使用方式见 [长音频测试输入](docs/asr-computer-50x30s-inputs.md)。

这组长音频已完成一次 50 用户同步提交，成功、拒绝、排队和 GPU 指标见 [50 × 30 秒并发实测](docs/asr-50x30s-load-test-20261118.md)。

随后将在途预算放宽到 1500 秒、每批预算 120 秒、排队截止 3 秒，部署与同输入对比见 [放宽限制后的复测](docs/asr-50x30s-relaxed-test-20261118.md)。

## 开发与验证

```powershell
npm run check
npm test
```

常规测试使用临时本机 HTTP 服务、自拟文档和合成音频，覆盖配置迁移、WAV、断句、热词、知识库、回答风格和服务端流式回答。

以下脚本用于验证实际服务或 Electron 文件解析。

```powershell
node scripts/test-ai.cjs
node scripts/test-asr.cjs
node scripts/verify-asr-client.cjs
node scripts/test-server-answers.cjs
.\node_modules\electron\dist\electron.exe scripts/verify-knowledge-runtime.cjs
```

Node 脚本使用本机配置的真实服务，费用由所调用的服务决定。Electron 脚本在本机验证 PDF 和 DOCX 解析。

## 目录

```text
src/                    桌面主进程、接口适配、知识库和界面
scripts/                检查与功能验证脚本
tests/                  自动测试与自拟测试样本
docs/                   使用、架构和逆向分析记录
config.example.json     不含密钥的配置示例
```

## 当前实现边界

校园版按题提交回答风格和知识库启用版本。检索只使用当前登录用户的有效文档，具体规则见[个人知识库 PRD](docs/campus-knowledge-prd.md)。
