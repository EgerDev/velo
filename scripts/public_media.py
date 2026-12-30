"""One public-media job. Only the parent may open network connections."""
import ctypes
import http.client
import ipaddress
import json
import multiprocessing
import os
import re
import resource
import socket
import subprocess
import sys
import tempfile
from urllib.parse import urljoin, urlsplit

LIMIT = 256 * 1024 * 1024
DIRECT = {
    'interactive-examples.mdn.mozilla.net', 'developer.mozilla.org', 'www.w3schools.com',
    'www.w3.org', 'media.w3.org', 'upload.wikimedia.org', 'test-streams.mux.dev',
    'dash.akamaized.net', 'storage.googleapis.com',
}
# Entry hosts and the additional infrastructure each extractor can reach.
SITES = {
    'Vimeo': (['vimeo.com'], ['vimeocdn.com', 'vod-progressive.akamaized.net', 'vod-adaptive.akamaized.net']),
    'Dailymotion': (['dailymotion.com', 'dai.ly'], ['dmcdn.net']),
    'Twitch': (['clips.twitch.tv', 'www.twitch.tv'], ['gql.twitch.tv', 'ttvnw.net', 'twitchcdn.net', 'd1ndex63qxojbr.cloudfront.net']),
    'Reddit': (['reddit.com', 'redd.it'], ['redditmedia.com']),
    'TikTok': (['tiktok.com'], ['tiktokcdn.com', 'tiktokv.com', 'tiktokcdn-us.com']),
    'Instagram': (['instagram.com'], ['cdninstagram.com', 'fbcdn.net']),
}


def host_of(url):
    u = urlsplit(url)
    if (u.scheme != 'https' or u.port not in (None, 443) or u.username is not None
            or not re.fullmatch(r'[a-z0-9.-]+', u.hostname or '') or '\\' in url):
        raise ValueError('invalid URL')
    return u.hostname


def matches(host, domains):
    return any(host == domain or host.endswith('.' + domain) for domain in domains)


def policy(job):
    host = host_of(job['url'])
    path = urlsplit(job['url']).path
    for name, (entry, extra) in SITES.items():
        if matches(host, entry):
            if name.lower() in job['disabled']:
                break
            if name == 'Twitch' and host != 'clips.twitch.tv' and '/clip/' not in path:
                break
            if name == 'Instagram' and not path.startswith(('/reel/', '/reels/', '/p/')):
                break
            return name, lambda h: matches(h, entry + extra)
    else:
        approved = DIRECT.union(job['hosts'])
        if host in approved and 'direct' not in job['disabled']:
            return host, lambda h: h == host or h in job['hosts']
    raise ValueError('unsupported host')


def connect(host):
    # Pin the validated address while retaining the hostname for TLS and SNI.
    ips = {r[4][0] for r in socket.getaddrinfo(host, 443, socket.AF_INET, socket.SOCK_STREAM)}
    if not ips or any(not ipaddress.ip_address(ip).is_global or ipaddress.ip_address(ip).is_multicast for ip in ips):
        raise ValueError('not public')
    conn = http.client.HTTPSConnection(host, timeout=15)
    conn._create_connection = lambda *_: socket.create_connection((min(ips), 443), timeout=15)
    return conn


def fetch(msg, allowed):
    url, method, headers, data = msg[:4]
    if method not in ('HEAD', 'GET', 'POST'):
        raise ValueError('method')
    for _ in range(6):
        host = host_of(url)
        if not allowed(host):
            raise ValueError('host')
        u = urlsplit(url)
        conn = connect(host)
        try:
            safe = {k: v for k, v in headers.items() if k.lower() in (
                'accept', 'user-agent', 'range', 'content-type', 'client-id', 'accept-language')}
            conn.request(method, (u.path or '/') + ('?' + u.query if u.query else ''),
                         bytes.fromhex(data) if data else None, safe)
            res = conn.getresponse()
            if res.status not in (301, 302, 303, 307, 308):
                return conn, res, url
            url = urljoin(url, res.headers['Location'])
            if method == 'POST':
                method, data = 'GET', None
        except Exception:
            conn.close()
            raise
        conn.close()
    raise ValueError('redirect limit')


def check_manifest(prefix):
    if b'#EXTM3U' in prefix:
        if re.search(br'#EXT-X-(?:SESSION-)?KEY:(?!METHOD=NONE(?:,|\s|$))', prefix):
            raise ValueError('encrypted')
        if b'#EXTINF' in prefix and b'#EXT-X-ENDLIST' not in prefix:
            raise ValueError('live')
    if re.search(br'<(?:\w+:)?MPD\b', prefix) and re.search(
            br'ContentProtection|type\s*=\s*["\x27]dynamic', prefix, re.I):
        raise ValueError('protected or live')


def broker(pipe, allowed, saving):
    budget = LIMIT if saving else 16 * 1024 * 1024
    for _ in range(800):
        if budget <= 0:
            raise ValueError("byte budget")
        msg = json.loads(pipe.recv_bytes(1024 * 1024))
        try:
            conn, res, url = fetch(msg, allowed)
        except (ValueError, OSError, http.client.HTTPException):
            pipe.send_bytes(b'null')
            continue
        try:
            length = int(res.headers.get('Content-Length', '0'))
            if length > LIMIT:
                raise ValueError('too large')
            headers = {k: v for k, v in res.headers.items() if k.lower() != 'set-cookie'}
            # Generic extraction reads only the beginning of a direct video.
            media = res.headers.get_content_maintype() in ('video', 'audio')
            cap = min(budget, 65536) if media and msg[4] else budget
            if not msg[4] and length > budget:
                raise ValueError('byte budget')
            first = True
            while cap or first:
                chunk = res.read(min(cap, 65536))
                if first and (b'#EXTM3U' in chunk or re.search(br'<(?:\w+:)?MPD\b', chunk)):
                    chunk += res.read(min(cap - len(chunk), 4 * 1024 * 1024))
                    try:
                        if len(chunk) > 4 * 1024 * 1024:
                            raise ValueError('manifest too large')
                        check_manifest(chunk)
                    except ValueError:
                        budget -= len(chunk)
                        pipe.send_bytes(b'null')
                        break
                if first:
                    pipe.send_bytes(json.dumps([url, res.status, headers]).encode())
                    first = False
                if not chunk:
                    break
                pipe.send_bytes(chunk)
                budget -= len(chunk)
                cap -= len(chunk)
            if first:
                continue
            if not budget and res.read(1):
                raise ValueError('byte budget')
            pipe.send_bytes(b'')
        finally:
            conn.close()


def restrict():
    # Inherited by FFmpeg and every thread. IPC uses the already-open socketpair.
    lib = ctypes.CDLL('libseccomp.so.2')
    lib.seccomp_init.restype = ctypes.c_void_p
    ctx = ctypes.c_void_p(lib.seccomp_init(0x7fff0000))
    if not ctx:
        raise RuntimeError('seccomp unavailable')
    for name in (b'socket', b'socketpair', b'connect', b'io_uring_setup'):
        if lib.seccomp_rule_add(ctx, 0x00050001, lib.seccomp_syscall_resolve_name(name), 0):
            raise RuntimeError('seccomp rule failed')
    if lib.seccomp_load(ctx):
        raise RuntimeError('seccomp failed')
    lib.seccomp_release(ctx)
    resource.setrlimit(resource.RLIMIT_FSIZE, (LIMIT, LIMIT))
    resource.setrlimit(resource.RLIMIT_AS, (1536 * 1024**2, 1536 * 1024**2))
    resource.setrlimit(resource.RLIMIT_CPU, (120, 120))


def extract(job, pipe, source):
    import yt_dlp
    from yt_dlp.networking import Response
    from yt_dlp.networking.exceptions import HTTPError
    from yt_dlp.downloader import HttpFD, HlsFD, DashSegmentsFD

    class PublicDL(yt_dlp.YoutubeDL):
        resolving = True

        def urlopen(self, request):
            if isinstance(request, str):
                request = yt_dlp.networking.Request(request)
            msg = [request.url, request.method, dict(request.headers), (request.data or b'').hex(), self.resolving]
            pipe.send_bytes(json.dumps(msg).encode())
            meta = json.loads(pipe.recv_bytes())
            if not meta:
                raise HTTPError(Response(tempfile.TemporaryFile(), request.url, {}, 403))
            url, status, headers = meta
            fp = tempfile.TemporaryFile()
            while chunk := pipe.recv_bytes():
                fp.write(chunk)
            fp.seek(0)
            response = Response(fp, url, headers, status)
            if status >= 400:
                raise HTTPError(response)
            return response

    ffmpeg = os.environ.get("VELO_MEDIA_FFMPEG", "/usr/bin/ffmpeg")
    opts = dict(quiet=True, no_warnings=True, cachedir=False, noplaylist=True, playlistend=1,
                fixup='never', retries=0, fragment_retries=0, skip_unavailable_fragments=False,
                ffmpeg_location=ffmpeg, noprogress=True, ignore_no_formats_error=True,
                hls_prefer_native=True, continuedl=False, nopart=True)
    dl = PublicDL(opts)
    url = job['url']
    path = urlsplit(url).path
    # Use anonymous public player endpoints for ordinary share links.
    if source == 'Vimeo' and re.fullmatch(r'/[0-9]+/?', path):
        url = 'https://player.vimeo.com/video/' + path.strip('/')
    dm = re.fullmatch(r'/(?:video/|embed/video/)?([a-zA-Z0-9]+)(?:_[^/]*)?/?', path)
    if source == 'Dailymotion' and dm:
        video_id = dm[1]
        with dl.urlopen('https://www.dailymotion.com/player/metadata/video/' + video_id) as fp:
            data = json.load(fp)
        if data.get('error') or data.get('mode') != 'vod':
            raise ValueError('unavailable')
        player = dl.get_info_extractor('Dailymotion')
        tracks, subtitles = [], {}
        for options in data['qualities'].values():
            for option in options:
                if option.get('type') == 'application/x-mpegURL':
                    streams, subs = player._extract_m3u8_formats_and_subtitles(
                        option['url'], video_id, 'mp4', entry_protocol='m3u8_native')
                    tracks.extend(streams)
                    subtitles.update(subs)
        info = dl.process_ie_result(dict(id=video_id, title=data['title'], formats=tracks,
                                         duration=data.get('duration'), subtitles=subtitles), download=False)
    else:
        info = dl.extract_info(url, download=False)
    dl.resolving = False
    if (not info or info.get('entries') is not None or info.get('is_live') or info.get('has_drm')
            or info.get('live_status') in ('is_live', 'is_upcoming', 'post_live')
            or info.get('availability') not in (None, 'public', 'unlisted')):
        raise ValueError('unavailable')
    drivers = {'https': HttpFD, 'm3u8_native': HlsFD, 'm3u8': HlsFD, 'http_dash_segments': DashSegmentsFD}
    _, allowed = policy(job)
    formats = [f for f in info.get('formats', []) if f.get('protocol') in drivers
               and not f.get('has_drm') and (f.get('filesize') or 0) <= LIMIT
               and f.get('url', '').startswith('https://') and allowed(host_of(f['url']))]
    audio = next((f for f in reversed(formats) if f.get('vcodec') == 'none'
                  and f.get('acodec') != 'none'), None)
    choices = []
    seen = set()
    for f in reversed(formats):
        if f.get('vcodec') == 'none' or len(choices) >= 32:
            continue
        companion = audio if f.get('acodec') == 'none' else None
        ext = f.get('ext', '')
        if companion or f['protocol'] != 'https' or ext not in ('mp4', 'mkv', 'webm', 'mov'):
            ext = 'mp4' if ext == 'mp4' and (not companion or companion.get('ext') in ('m4a', 'mp4')) else 'mkv'
        label = f"{f['height']}p" if f.get('height') else 'Original'
        if f.get('acodec') == 'none' and not companion:
            label += ' · silent'
        if f.get('fps') and f['fps'] > 30:
            label += f" · {round(f['fps'])} fps"
        if (label, ext) in seen:
            continue
        seen.add((label, ext))
        choices.append(dict(video=str(f['format_id']), audio=str(companion['format_id']) if companion else None,
                            ext=ext, label=label))
    if not choices:
        raise ValueError('no formats')
    captions = {}
    for lang, tracks in (info.get('subtitles') or {}).items():
        if not re.fullmatch(r'[a-zA-Z0-9_-]{1,24}', lang) or len(captions) >= 40:
            continue
        for t in tracks:
            if (t.get('ext') in ('vtt', 'srt') and t.get('url', '').startswith('https://')
                    and allowed(host_of(t['url']))):
                captions[lang] = t['url']
                choices.append(dict(caption=lang, ext=t['ext'], label=lang))
                break
    if 'choice' not in job:
        title = info.get('title') or source
        if '://' in title or '?' in title or source not in SITES:
            title = 'Video'
            base = urlsplit(url).path.split('/')[-1]
            if re.fullmatch(r'[a-zA-Z][a-zA-Z0-9_ -]{0,40}\.(?:mp4|mov|mkv|webm|mpd|m3u8)', base, re.I):
                title = base.rsplit('.', 1)[0].replace('_', ' ')
        return dict(title=title[:140], source=source, duration=info.get('duration'), choices=choices)
    choice = job['choice']
    if choice not in choices:
        raise ValueError('choice expired')
    if 'caption' in choice:
        with dl.urlopen(captions[choice['caption']]) as fp:
            data = fp.read(2**20 + 1)
        if len(data) > 2**20 or '-->' not in data.decode('utf8') or b'<html' in data.lower():
            raise ValueError('invalid captions')
        with open('output.' + choice['ext'], 'wb') as out:
            out.write(data)
        return dict(ext=choice['ext'])

    demux = ['-protocol_whitelist', 'file,pipe', '-format_whitelist',
             'mov,matroska,webm,mpegts,aac,mp3']
    decode = [*demux, '-threads', '2', '-i']
    inputs = []
    for track in ('video', 'audio'):
        if choice[track] is None:
            continue
        f = next(f for f in formats if str(f['format_id']) == choice[track])
        if not drivers[f['protocol']](dl, opts).download(track, f)[0]:
            raise ValueError('incomplete')
        inputs.extend([*decode, track])

    def run(args):
        subprocess.run([ffmpeg, '-nostdin', '-v', 'error', '-xerror', *args], check=True,
                       stdout=subprocess.DEVNULL, timeout=120)

    clip = job.get('clip')
    ext = 'mp4' if clip else choice['ext']
    dest = 'output.' + ext
    if clip or choice['audio'] is not None or f['protocol'] != 'https' or f.get('ext') != ext:
        args = ['-map', '0:v:0', '-map', '1:a:0' if choice['audio'] is not None else '0:a:0?']
        if clip:
            args += ['-ss', str(clip['start']), '-t', str(clip['end'] - clip['start']),
                     '-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac']
        else:
            args += ['-c', 'copy']
        run([*inputs, *args, '-map_metadata', '-1', dest])
    else:
        os.rename('video', dest)
    # Decode the start, then check the resulting tracks and requested cut length.
    run([*decode, dest, '-map', '0:v:0', '-frames:v', '1', '-f', 'null', '-'])
    probe = os.path.join(os.path.dirname(ffmpeg), 'ffprobe')
    inspected = json.loads(subprocess.check_output([
        probe, '-v', 'error', *demux, '-show_entries', 'stream=codec_type:format=duration',
        '-of', 'json', dest], timeout=12))
    tracks = {s.get('codec_type') for s in inspected.get('streams', [])}
    if 'video' not in tracks or (choice['audio'] is not None and 'audio' not in tracks):
        raise ValueError('missing track')
    if clip and abs(float(inspected['format']['duration']) - (clip['end'] - clip['start'])) > 0.25:
        raise ValueError('incomplete clip')
    return dict(ext=ext)


def main(job):
    try:
        source, allowed = policy(job)
    except ValueError:
        print('{"unsupported":true}')
        return
    parent, child = multiprocessing.Pipe()
    pid = os.fork()
    if pid == 0:
        parent.close()
        restrict()
        try:
            result = extract(job, child, source)
        except Exception as error:
            if type(error).__name__ not in ('DownloadError', 'ExtractorError', 'HTTPError'):
                raise
            result = {'unavailable': True}
        print(json.dumps(result), flush=True)
        os._exit(0)
    child.close()
    try:
        broker(parent, allowed, 'choice' in job)
    except (EOFError, BrokenPipeError):
        pass
    finally:
        parent.close()
    if os.waitpid(pid, 0)[1]:
        sys.exit(1)


if __name__ == '__main__':
    main(json.load(sys.stdin))
