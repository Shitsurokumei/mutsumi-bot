# -*- coding: utf-8 -*-
"""
语音转文字：faster-whisper（small 模型，已缓存在 ~/.cache/huggingface）
用法：python asr.py <音频路径> [语言: zh/ja/auto]
输出：纯文本一行（失败时输出空行并以非 0 退出）
"""
import sys
import os
import time

os.environ.setdefault('HF_HUB_OFFLINE', '1')      # 离线跑，别去联网等超时
os.environ.setdefault('HF_HUB_DISABLE_TELEMETRY', '1')


def main():
    if len(sys.argv) < 2:
        print('', flush=True)
        return 2
    path = sys.argv[1]
    lang = (sys.argv[2] if len(sys.argv) > 2 else 'zh').strip()
    if not os.path.exists(path):
        print('', flush=True)
        return 3

    t0 = time.time()
    try:
        from faster_whisper import WhisperModel
    except Exception as e:
        sys.stderr.write('faster_whisper 不可用: %s\n' % e)
        print('', flush=True)
        return 4

    try:
        model = WhisperModel('small', device='cpu', compute_type='int8')
    except Exception as e:
        sys.stderr.write('加载模型失败: %s\n' % e)
        print('', flush=True)
        return 5

    kwargs = dict(vad_filter=True, beam_size=1, condition_on_previous_text=False,
                  initial_prompt='以下是普通话的日常对话，请用简体中文记录。')
    if lang and lang != 'auto':
        kwargs['language'] = lang
    try:
        segments, info = model.transcribe(path, **kwargs)
        text = ''.join(s.text for s in segments).strip()
    except Exception as e:
        sys.stderr.write('转写失败: %s\n' % e)
        print('', flush=True)
        return 6

    sys.stderr.write('asr: %.1fs / lang=%s\n' % (time.time() - t0, getattr(info, 'language', '?')))
    print(text, flush=True)
    return 0 if text else 7


if __name__ == '__main__':
    sys.exit(main())
