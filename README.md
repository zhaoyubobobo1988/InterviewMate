# InterviewMate · 面试助理

Windows 面试练习工作台。采集麦克风或系统声音，通过 InterviewMate 服务生成转写和流式回答。

## 功能

- 麦克风和系统声音采集，16 kHz 单声道 PCM，按静音断句。
- “长音频处理”手动控制整段提交，保留思考停顿，单段最长 5 分钟。
- 可在语音识别后自动生成回答，也可在识别记录中点击“用这句提问”。回答由服务端生成并逐步显示。
- 个人识别热词：用户自行填写专业术语、英文缩写和姓名。
- 独立“回答风格 Skill”页面：面试作答示范、简短直答、深入讲解、先答后补充及自定义。
- 本地知识库：PDF、DOCX、Markdown、TXT 导入和手动录入，支持编辑、删除和启用范围。
- 本地关键词检索、参考片段展示，以及仅依据资料回答的提示词模式。
- 可接入独立部署的 Qwen3-ASR-1.7B GPU 语音识别服务。 [InterviewMate-Server](https://github.com/zhaoyubobobo1988/InterviewMate-Server)

## 本地启动

使用 Windows、Node.js 24 和 npm。在项目根目录执行以下命令。

```powershell
npm.cmd ci
npm.cmd run runtime:install
npm.cmd start
```

前两条命令完成依赖和 Electron 运行环境安装后，也可以双击 `启动InterviewMate.cmd` 启动。

## Windows 安装包

运行 `npm.cmd run dist:win` 可在 `dist/` 生成 Windows x64 安装包。安装版将账号偏好和面试记录写入用户数据目录，供后续版本继续使用。校内接入和签名更新配置见 [客户端与服务端通信说明](docs/client-server-communication.md#windows-发布配置)。

## 校内接入

校内版从随包的 `campus-connection.json` 获取 HTTPS 地址和 CA 公共证书。学生接通校内网络或 VPN 后即可用校内账号登录，在工作台点「开始面试」。正式接入和本机演示方式见 [客户端与服务端通信说明](docs/client-server-communication.md)。

在「回答风格与热词」中可一起保存回答规则和个人识别热词。「设置」提供音源检查、使用说明和诊断。

## 知识库和回答风格

在“知识库”直接点击“导入第一份资料”，成功后自动建立“我的资料”；也可以先手动创建多个知识库。支持单文件不超过 20 MB，提取后的正文不超过 500000 字符。扫描 PDF 需要先做 OCR，旧版 DOC 需要另存为 DOCX；Markdown、TXT 使用 UTF-8 编码。

导入后，提取的文字保存在本机。勾选要使用的库和文档，开启“回答时参考知识库”并保存偏好。客户端把已启用的片段和回答风格同步给 InterviewMate 服务，由服务端检索匹配片段并发送给回答模型。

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

知识库采用本地 JSON 存储和 BM25 关键词评分，尚未接入向量模型、语义检索或重排。回答请求不携带历史对话。严格模式、篇幅和来源编号属于提示词要求，尚未提供程序级的逐句事实校验。当前为开发运行版，未制作安装包。

本项目为独立实现的练习软件。逆向参考记录在 [docs/research](docs/research/README.md)；仓库中不分发原版客户端安装包、解包代码或 Ghidra 工具，也不依赖原版账号与私有接口。
