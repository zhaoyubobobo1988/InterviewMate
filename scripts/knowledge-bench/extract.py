"""Extract only explicitly supplied files. Send the result to the local parent process."""

import json
import sys
from pathlib import Path
from time import perf_counter

import docx
import pymupdf
from docx.text.paragraph import Paragraph


def sections(path):
    lines = []
    for item in docx.Document(path).iter_inner_content():
        if isinstance(item, Paragraph):
            if item.style.name.startswith("Heading") and lines:
                yield "\n".join(lines)
                lines = []
            if item.text.strip():
                lines.append(item.text.strip())
        else:
            for row in item.rows:
                lines.append(" | ".join(cell.text.strip() for cell in row.cells))
    if lines:
        yield "\n".join(lines)


def extract(path):
    if path.suffix.lower() == ".docx":
        return list(sections(path))
    if path.suffix.lower() == ".pdf":
        with pymupdf.open(path) as document:
            return [page.get_text().strip() for page in document]
    raise ValueError("只支持 PDF 或 DOCX 文件")


def main(files):
    blocks, timings = [], []
    for index, file in enumerate(files, 1):
        start = perf_counter()
        path = Path(file)
        texts = extract(path)
        count = 0
        for number, text in enumerate(texts, 1):
            if text.strip():
                blocks.append({"id": f"F{index}-{number}", "text": text})
                count += 1
        if not count:
            raise ValueError(f"文件 {index} 没有可提取的正文，请先检查文字层")
        timings.append({"id": f"F{index}", "format": path.suffix, "blocks": count,
                        "empty": len(texts) - count, "ms": round((perf_counter() - start) * 1000, 2)})
    print(json.dumps({"blocks": blocks, "files": timings}, ensure_ascii=False))


if __name__ == "__main__":
    main(sys.argv[1:])
