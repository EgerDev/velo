"""Offline integration test. Exercise the real isolation, extraction and muxing paths."""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import public_media as worker

FF = os.environ.get("VELO_MEDIA_FFMPEG", "/usr/bin/ffmpeg")
FIXTURE = """
import email.message, io, mimetypes
from pathlib import Path

class Fixture:
    def request(self, method, path, body, headers):
        self.path = Path(path[1:])
        self.method = method
    def getresponse(self):
        data = self.path.read_bytes()
        fp = io.BytesIO(data if self.method != 'HEAD' else b'')
        fp.status = 200
        fp.headers = email.message.Message()
        fp.headers['Content-Type'] = mimetypes.guess_type(str(self.path))[0] or 'video/mp4'
        fp.headers['Content-Length'] = str(len(data))
        return fp
    def close(self):
        pass

connect = lambda host: Fixture()
main(json.load(sys.stdin))
"""


def ff(*args):
    return subprocess.check_output([FF, '-v', 'error', '-xerror', '-threads', '2', *args])


class PublicMediaTest(unittest.TestCase):
    def test_policy(self):
        for url in ('http://vimeo.com/123', 'https://vimeo.com.example.com',
                    'https://user@vimeo.com', 'https://localhost/', 'https://vimeo.com:8080'):
            with self.assertRaises(ValueError):
                worker.policy(dict(url=url, hosts=[], disabled=[]))
        _, allowed = worker.policy(dict(url='https://vimeo.com/123', hosts=[], disabled=[]))
        self.assertTrue(allowed('test.vimeocdn.com'))
        self.assertFalse(allowed('youtube.com'))
        with patch('socket.getaddrinfo', return_value=[(0, 0, 0, '', ('127.0.0.1', 443))]):
            with self.assertRaises(ValueError):
                worker.connect('vimeo.com')
        for text in (b'#EXTM3U\n#EXTINF:1', b'#EXTM3U\n#EXT-X-KEY:METHOD=AES-128',
                     b'<MPD type="dynamic">', b'<MPD><ContentProtection/>'):
            with self.assertRaises(ValueError):
                worker.check_manifest(text)

    def test_files(self):
        code = Path(worker.__file__).read_text().split("if __name__ ==")[0] + FIXTURE

        def run(job):
            return json.loads(subprocess.check_output([sys.executable, '-I', '-c', code],
                input=json.dumps(job).encode(), timeout=30))

        previous = os.getcwd()
        with tempfile.TemporaryDirectory() as tmp:
            self.addCleanup(os.chdir, previous)
            os.chdir(tmp)
            ff('-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24:duration=3', '-f', 'lavfi',
               '-i', 'anullsrc=r=48000:cl=stereo', '-t', '3', '-c:v', 'libx264', '-g', '24',
               '-c:a', 'aac', '-movflags', '+faststart', 'sample.mp4')
            for name in ['sample.mov', 'sample.mkv', 'sample.m3u8', 'sample.mpd']:
                ff('-i', 'sample.mp4', '-c', 'copy', name)
            ff('-i', 'sample.mp4', '-c:v', 'libvpx-vp9', '-threads', '2', '-c:a', 'libopus', 'sample.webm')
            Path('file').write_bytes(Path('sample.mp4').read_bytes())
            Path('sample.html').write_text('<title>Sample</title><video src="/sample.mp4"><track kind="subtitles" src="/sub.vtt" srclang="en"></video>')
            Path('sub.vtt').write_text('WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHello\n')
            for name in ['sample.mp4', 'file', 'sample.webm', 'sample.mov', 'sample.mkv',
                         'sample.html', 'sample.m3u8', 'sample.mpd']:
                with self.subTest(name=name):
                    job = dict(url='https://fixture.test/' + name, hosts=['fixture.test'], disabled=[])
                    result = run(job)
                    choice = result['choices'][0]
                    print(name, choice, flush=True)
                    for clip in [None, dict(start=1, end=2)] if name in ('sample.mp4', 'sample.mpd') else [None]:
                        ext = run(dict(job, choice=choice, clip=clip))['ext']
                        output = Path('output.' + ext)
                        frames = ff('-i', str(output), '-map', '0:v', '-map', '0:a', '-progress', 'pipe:1', '-f', 'null', '-')
                        self.assertIn(b'frame=24\n' if clip else b'frame=72\n', frames)
                        if not clip and name in ('sample.mp4', 'sample.mov', 'sample.webm', 'sample.mkv'):
                            self.assertEqual(output.read_bytes(), Path(name).read_bytes())
                        output.unlink()
                    if name == 'sample.html':
                        run(dict(job, choice=result['choices'][1]))
                        self.assertEqual(Path('output.vtt').read_bytes(), Path('sub.vtt').read_bytes())


if __name__ == '__main__':
    unittest.main()
