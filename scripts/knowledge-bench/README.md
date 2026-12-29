# PDF 与 DOCX 知识库检索试验

这个命令行试验只处理显式指定的文件，用 Python 提取文本，适合对比三种回答策略。桌面版另用内置的 PDF、DOCX、Markdown 解析器和更细的片段筛选，耗时及召回结果可能不同。请参考[本机版使用说明](../../docs/standalone-client.md)。

在仓库根目录执行，使用 Node.js 24 和 Python 3.11。下列命令安装试验用的 Python 依赖。文件路径和问题请换成自己的样本。

```powershell
python -m pip install PyMuPDF==1.28.2 python-docx==1.2.0
node scripts/knowledge-bench/run.cjs --question "项目的离线评测用了多少道题？" .\sample.pdf .\notes.docx
```

默认只做本地解析、建索引和查询，不启动 Codex。PDF 按文字层分页，DOCX 按标题分段，保留正文和表格。文件按参数顺序编号，F2-3 表示第二个文件的第 3 页或第 3 段。扫描件需先做 OCR，旧版 DOC 可先转成 DOCX。脚本不读取 PPT 或自动遍历文件夹。

## 比较回答方式

**只有加上 `--codex` 才会通过本机登录的 ChatGPT 账号提交问题和资料，消耗账号额度。** 全文组会发送所选文件的全部可提取文字。请事先在本地制作脱敏副本，脚本不自动脱敏。终端也会输出问题与回答。

```powershell
node scripts/knowledge-bench/run.cjs --codex --question "项目的离线评测用了多少道题？" --question "报告提供了哪些延迟指标？" .\sample.pdf .\notes.docx
```

每题执行三次独立请求，轮换三种方式的先后顺序。可用 `--model` 指定本机 Codex 列表中的模型，否则使用默认模型。自主检索依赖 Codex app-server 的实验性动态工具接口。

| 模式 | 模型获得的资料 |
|---|---|
| full | 所选文件全部正文 |
| local | 用问题在本机检索，最多 4 段 |
| tool | Codex 自行生成关键词，调用一次只读搜索，最多 4 段 |

两个检索组都按中文相邻两字及英文数字词做 BM25 排序。工具只查询这个进程预先装入内存的资料，无法从模型传入文件路径。

输出每行一个 JSON 对象，时间单位均为毫秒。prepareMs 包括启动 Python 与提取正文，indexMs 为建索引时间，connectMs 为登录检查和模型列表读取时间。searchMs 只计本地搜索。firstMs 和 totalMs 从收到文字问题开始，分别计到首段可见回答和回答结束，包含检索或模型工具调用的耗时，不含语音识别。inputTokens 取自 Codex 返回的本轮用量（如有）。14 秒未见首字或 24 秒未答完时请求中断。出现错误会停止试验并输出错误信息。
