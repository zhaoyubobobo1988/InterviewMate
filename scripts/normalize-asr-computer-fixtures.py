"""Normalize local synthetic speech to 50 exact 30-second ASR input files.

This only prepares fixtures. It never contacts an ASR service or uploads audio.
"""
import argparse
from array import array
from collections import Counter
import datetime
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import wave
import zipfile


def read_pcm(path):
    with wave.open(str(path), 'rb') as stream:
        assert (stream.getnchannels(), stream.getsampwidth(), stream.getframerate()) == (1, 2, 16000), path
        frames = stream.getnframes()
        samples = array('h', stream.readframes(frames))
    active = [index for index, sample in enumerate(samples) if abs(sample) >= 80]
    if not active:
        raise ValueError(f'No speech signal in {path.name}')
    return frames, samples, active[0], active[-1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--questions', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--voice', required=True)
    args = parser.parse_args()
    source = json.loads(args.questions.read_text(encoding='utf-8'))
    questions = source['questions']
    assert len(questions) == len({item['id'] for item in questions}) == len({item['text'] for item in questions}) == 50
    assert source['target_seconds'] == 30 and source['sample_rate'] == 16000
    executable = shutil.which('ffmpeg')
    if executable is None:
        raise RuntimeError('ffmpeg is required for speech-preserving tempo adjustment')
    audio_dir = args.output / 'audio'
    audio_dir.mkdir(parents=True, exist_ok=True)
    manifest = {
        'created_at': datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8))).isoformat(),
        'purpose': 'ASR benchmark input preparation only; no server test executed',
        'synthetic_speech': True, 'voice': args.voice, 'language': source['language'],
        'sample_rate': 16000, 'channels': 1, 'sample_width_bytes': 2,
        'seconds_per_file': 30, 'frames_per_file': 480000,
        'total_audio_seconds': 1500, 'questions': [],
    }
    for question in questions:
        assert all(term in question['text'] for term in question['hotwords']), question['id']
        filename = question['id'] + '-' + question['slug'] + '.wav'
        raw = args.output / '_raw' / filename
        frames, _, first, last = read_pcm(raw)
        # Trim only outer silence; keep all spoken words and internal pauses.
        first = max(0, first - 800)
        end = min(frames, last + 801)
        trimmed_seconds = (end - first) / 16000
        tempo = trimmed_seconds / 29.6
        if not 0.5 <= tempo <= 2:
            raise ValueError(f'{filename}: source duration unsuitable for a natural 30-second fixture ({trimmed_seconds:.2f}s)')
        destination = audio_dir / filename
        filters = f'atrim=start_sample={first}:end_sample={end},asetpts=PTS-STARTPTS,atempo={tempo:.10f},apad,atrim=end_sample=480000'
        subprocess.run([executable, '-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', str(raw),
                        '-af', filters, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le',
                        '-map_metadata', '-1', str(destination)], check=True)
        final_frames, samples, signal_first, signal_last = read_pcm(destination)
        span_seconds = (signal_last - signal_first + 1) / 16000
        trailing_ms = (final_frames - signal_last - 1) / 16
        assert final_frames == 480000 and destination.stat().st_size <= 2 * 1024 * 1024, filename
        assert span_seconds >= 28.5 and trailing_ms < 1000, (filename, span_seconds, trailing_ms)
        manifest['questions'].append({
            'id': question['id'], 'category': question['category'], 'title': question['title'],
            'audio_file': 'audio/' + filename, 'reference_text': question['text'], 'hotwords': question['hotwords'],
            'duration_seconds': 30, 'frames': final_frames, 'bytes': destination.stat().st_size,
            'sha256': hashlib.sha256(destination.read_bytes()).hexdigest(),
            'source_duration_seconds': round(frames / 16000, 4), 'tempo_factor': round(tempo, 6),
            'signal_span_seconds': round(span_seconds, 4), 'trailing_silence_ms': round(trailing_ms, 2),
            'peak_amplitude': max(abs(sample) for sample in samples),
        })
        print('Validated ' + question['id'] + ': 30.000 seconds, 480000 frames', flush=True)
    (args.output / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    question_lines = ['# 50 道计算机问题与参考转写', '', '每题对应一条 30 秒合成音频；正文是参考文本，不是模型识别结果。', '']
    for item in manifest['questions']:
        question_lines.extend([f"## {item['id']} · {item['title']}", '',
                               f"分类：{item['category']}；音频：[{Path(item['audio_file']).name}]({item['audio_file']})", '',
                               item['reference_text'], '', '热词：' + '、'.join(item['hotwords']), ''])
    (args.output / 'questions.md').write_text('\n'.join(question_lines), encoding='utf-8')
    readme = '''# 50 × 30 秒计算机语音测试输入

已准备 50 个不同计算机问题，总音频时长 25 分钟。所有 WAV 均为 16 kHz、单声道、16-bit PCM，精确 480000 个采样点、30.000 秒，符合现有接口单条最多 30 秒和 2 MiB 的约束。

audio/ 内只有本次最终 50 条 WAV；questions.md 提供题目与完整参考文本；manifest.json 提供文件路径、热词、哈希、声学参数和处理记录。音频由本机 Microsoft Huihui Desktop 合成，保留完整问题，并通过保留音高的速度调整统一时长；末尾约有 0.4 秒静音，并非用大段静音凑到 30 秒。

这些是单一合成说话者的干净语音，不代表 50 个真人、口音或会议噪声。参考文本的数字、英文缩写和标点与实际口述可能有不同转写形式，计算 CER/WER 前应明确规范化规则。热词仅作为候选上下文，是否启用应在后续实验中单独记录。

这里只准备输入，尚未向服务器上传、识别或发起 50 用户压测。现有服务每批总音频上限为 30 秒，因此一条完整 30 秒音频会独占一个批次；不能直接沿用短音频每批四条的吞吐结论。

_raw/ 为本地原始合成音频，不是本次最终输入，也不放入 ZIP。ZIP 包只包含最终音频、manifest.json、questions.md 和本说明。
'''
    (args.output / 'README.md').write_text(readme, encoding='utf-8')
    bundle = args.output.with_suffix('.zip')
    with zipfile.ZipFile(bundle, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=4) as archive:
        for item in manifest['questions']:
            archive.write(args.output / item['audio_file'], item['audio_file'])
        for name in ['README.md', 'manifest.json', 'questions.md']:
            archive.write(args.output / name, name)
    print(json.dumps({'prepared_files': len(manifest['questions']), 'seconds_each': 30,
                      'total_minutes': 25, 'categories': dict(Counter(item['category'] for item in questions)),
                      'tempo_factor_range': [min(item['tempo_factor'] for item in manifest['questions']), max(item['tempo_factor'] for item in manifest['questions'])],
                      'manifest': str(args.output / 'manifest.json'), 'bundle': str(bundle),
                      'bundle_bytes': bundle.stat().st_size}, ensure_ascii=True), flush=True)


if __name__ == '__main__':
    main()
