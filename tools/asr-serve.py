# -*- coding: utf-8 -*-
"""
常驻 ASR 服务（faster-whisper small，CPU int8）
启动：tts\\runtime\\python.exe tools\\asr-serve.py [端口，默认 9881]
接口：
  GET  /health        -> {"ok": true, "model": "small"}
  POST /asr  {"path": "C:\\...\\a.wav", "lang": "zh"}  -> {"text": "...", "ms": 1234}
失败返回 {"error": "..."}
"""
import json
import os
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

os.environ.setdefault('HF_HUB_OFFLINE', '1')
os.environ.setdefault('HF_HUB_DISABLE_TELEMETRY', '1')

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 9881
MODEL = None
T0 = time.time()


def log(msg):
    sys.stderr.write('[asr] %s\n' % msg)
    sys.stderr.flush()


def local_model_dir():
    """优先用安装目录里自带的权重（tts/models/faster-whisper-small），
    没有才回退到 HF 缓存 / 在线下载。分发版不能依赖用户目录的缓存。"""
    here = os.path.dirname(os.path.abspath(__file__))
    cand = os.path.join(os.path.dirname(here), 'tts', 'models', 'faster-whisper-small')
    return cand if os.path.isdir(cand) else ''


def load_model():
    global MODEL
    if MODEL is not None:
        return MODEL
    from faster_whisper import WhisperModel
    t = time.time()
    src = local_model_dir() or 'small'
    log('模型来源：%s' % src)
    MODEL = WhisperModel(src, device='cpu', compute_type='int8')
    log('模型加载完成 %.1fs' % (time.time() - t))
    return MODEL


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def _send(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        pass

    def do_GET(self):
        if self.path.startswith('/health'):
            self._send(200, {'ok': MODEL is not None, 'model': 'small', 'up': round(time.time() - T0)})
        else:
            self._send(404, {'error': 'not found'})

    def do_POST(self):
        if not self.path.startswith('/asr'):
            self._send(404, {'error': 'not found'})
            return
        try:
            n = int(self.headers.get('Content-Length') or 0)
            req = json.loads(self.rfile.read(n).decode('utf-8') or '{}')
            path = req.get('path') or ''
            lang = (req.get('lang') or 'zh').strip()
            if not path or not os.path.exists(path):
                self._send(400, {'error': '文件不存在: %s' % path})
                return
            model = load_model()
            t = time.time()
            kwargs = dict(vad_filter=True, beam_size=1, condition_on_previous_text=False,
                          initial_prompt='以下是普通话的日常对话，请用简体中文记录。')
            if lang and lang != 'auto':
                kwargs['language'] = lang
            segments, info = model.transcribe(path, **kwargs)
            text = ''.join(s.text for s in segments).strip()
            ms = int((time.time() - t) * 1000)
            log('转写 %s → %d 字 / %dms / lang=%s' % (os.path.basename(path), len(text), ms, getattr(info, 'language', '?')))
            self._send(200, {'text': text, 'ms': ms, 'lang': getattr(info, 'language', '')})
        except Exception as e:
            self._send(500, {'error': str(e)})


def main():
    log('启动中，端口 %d' % PORT)
    load_model()
    srv = ThreadingHTTPServer(('127.0.0.1', PORT), Handler)
    log('就绪 http://127.0.0.1:%d' % PORT)
    srv.serve_forever()


if __name__ == '__main__':
    main()
