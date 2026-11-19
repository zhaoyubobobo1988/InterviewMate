# InterviewMate · 演练台

Windows 本地语音识别、知识库与 AI 面试练习工作台。接入自己的语音识别服务和回答模型，从麦克风或电脑播放的声音获取问题，再生成可练习的回答。

## 功能

- 麦克风和系统声音采集，16 kHz 单声道 PCM，按静音断句。
- OpenAI 兼容的 WAV 转写接口，以及 Chat Completions 流式回答。
- 服务端回答模式：服务端 识别后直接调用 DeepSeek，文字先返回，答案随后流式显示；支持手动选句提问。
- 个人识别热词：用户自行填写专业术语、英文缩写和姓名。
- 独立“回答风格 Skill”页面：面试作答示范、简短直答、深入讲解、先答后补充及自定义。
- 本地知识库：PDF、DOCX、Markdown、TXT 导入和手动录入，支持编辑、删除和启用范围。
- 本地关键词检索、参考片段展示，以及仅依据资料回答的提示词模式。
- 可接入独立部署的 Qwen3-ASR-1.7B GPU 语音识别服务。 [InterviewMate-Server](https://github.com/zhaoyubobobo1988/InterviewMate-Server)

## 本地启动

使用 Windows、Node.js 24 LTS 和 npm。在项目根目录运行：

```powershell
npm ci
npm run runtime:install
npm start
```

前两条命令完成依赖和 Electron 运行环境安装后，也可以双击 `启动InterviewMate.cmd` 启动。

项目首次启动时没有模型密钥。进入“接口与设置”填写自己的服务地址、模型和 API Key，保存后生效。也可以将 `config.example.json` 复制到 `local-data/config.local.json` 后填写，再启动软件。

设置、密钥和知识库正文保存在本机 `local-data/`，运行记录位于 `logs/`；这些目录都不会提交到 Git。不要把原开发目录中的私人配置复制到版本库跟踪范围内。

## 配置接口

语音识别根地址需要能访问 `/audio/transcriptions`，回答模型根地址需要能访问 `/chat/completions`。根据服务商要求填写根地址，例如以 `/v1` 结尾；不要重复填写完整接口路径。

使用本项目服务端回答时，在“AI 回答 → 回答方式”选择“由 InterviewMate 服务端回答”，识别与回答填写相同服务地址和个人访问密钥。DeepSeek 密钥仅放在服务器 `.env`。 [服务端回答协议与验收](https://github.com/zhaoyubobobo1988/InterviewMate-Server/blob/main/docs/server-answers.md)

可以使用本项目的 Qwen3-ASR 服务，也可以接入兼容接口。个人热词使用 multipart `prompt` 发送，第三方服务是否支持该字段需要单独确认。没有填写热词时不发送该字段。

识别后自动提问可在工作台开启。选择“系统声音（电脑播放）”可以采集电脑播放的声音；麦克风为另一种音源。停止采音会释放音频轨道。

## 知识库和回答风格

在“知识库”直接点击“导入第一份资料”，成功后自动建立“我的资料”；也可以先手动创建多个知识库。支持单文件不超过 20 MB，提取后的正文不超过 500000 字符。扫描 PDF 需要先做 OCR，旧版 DOC 需要另存为 DOCX；Markdown、TXT 使用 UTF-8 编码。

导入后保存的是提取的文字，不是原始文件副本。勾选要使用的库和文档，开启“回答时参考知识库”并保存偏好。直连模式在本机检索；服务端模式将已启用的片段和 Skill 同步到自己的服务，在服务器检索。两种模式都只把匹配片段发送给回答模型。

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

常规测试使用临时本机 HTTP 服务和自拟文档、合成音频，不消耗供应商额度。当前包含 24 项测试，覆盖配置、WAV、流式响应、中断、音频分帧、断句、知识库、个人热词、Skill 和服务端回答路径。

以下命令需要配置模型接口，或使用已安装的 Electron：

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
