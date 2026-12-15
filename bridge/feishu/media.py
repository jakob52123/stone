"""Feishu message resources. No shell, user identity, or raw CLI diagnostics."""
import json
import os
import re
import secrets
import stat
import subprocess
import tempfile
import time
from pathlib import Path
from xml.etree import ElementTree

from guard import Policy

MB = 1024 * 1024
LIMIT = {'image': 20 * MB, 'file': 50 * MB}
LABEL = {'image': '图片', 'file': '文件'}
TOO_LARGE = '附件超过上限没下载'
FORMATS = {'.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'}
MARKER = re.compile(r'!\[[^\]\n]*\]\((img_[\w-]+)\)')


class MediaError(ValueError):
    pass


def message_parts(event):
    """Return user text and ordered (kind, key, size, name) references, not local paths."""
    kind, value = event['message_type'], event.get('content')
    refs = []
    if kind not in ('text', 'image', 'file', 'post'):
        return '', [], f'这类消息（{kind}）暂不支持，发图片或文字'
    if kind != 'text' and isinstance(value, str) and value.lstrip().startswith('{'):
        try:
            value = json.loads(value)
        except ValueError:
            pass

    def add(typ, data):
        key = data.get('image_key' if typ == 'image' else 'file_key', data.get('key'))
        sizes = [d.get(k) for d in (data, event) for k in ('file_size', 'image_size', 'size_bytes', 'size')]
        sizes = [int(s) for s in sizes if re.fullmatch(r'[0-9]{1,20}', str(s))]
        refs.append((typ, key, max(sizes, default=0), data.get('file_name', data.get('name', ''))))

    if kind == 'text':
        body = value.get('text') if isinstance(value, dict) else value
    elif kind in ('image', 'file'):
        body = ''
        data = value if isinstance(value, dict) else {}
        if isinstance(value, str):
            match = MARKER.fullmatch(value.strip())
            if match:
                data = {'key': match[1]}
            elif value.strip().startswith('<file '):
                try:
                    data = ElementTree.fromstring(value.strip()).attrib
                except ElementTree.ParseError:
                    pass
            elif re.fullmatch(r'(?:img|file)_[\w-]+', value.strip()):
                data = {'key': value.strip()}
        body = data.get('text', '')
        add(kind, data)
    elif isinstance(value, dict):
        post = value.get('post', value)
        if isinstance(post, dict) and 'content' not in post:
            post = post.get('zh_cn', next((v for v in post.values() if isinstance(v, dict) and 'content' in v), post))
        post = post if isinstance(post, dict) else {}
        lines = [post.get('title', ''), post.get('text', '')]
        rows = post.get('content', [])
        for row in rows if isinstance(rows, list) else ():
            parts = []
            for node in row if isinstance(row, list) else ():
                if not isinstance(node, dict):
                    continue
                if node.get('tag') == 'img':
                    add('image', node)
                else:
                    parts.extend(v for v in (node.get('text'), node.get('href')) if isinstance(v, str))
            lines.append(''.join(parts))
        body = '\n'.join(line for line in lines if isinstance(line, str) and line)
    else:
        body = value
    if kind == 'post' and isinstance(body, str):
        for match in MARKER.finditer(body):
            add('image', {'key': match[1]})
        body = MARKER.sub('', body)
    return body if isinstance(body, str) else '', refs, ''


def safe_dir(path):
    if path.resolve() != path:
        raise MediaError('附件目录经过符号链接')
    path.mkdir(mode=0o700, exist_ok=True)
    return path


def cleanup(inbox):
    cutoff = time.time() - 7 * 86400
    for day in safe_dir(inbox).iterdir():
        if day.is_symlink() or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', day.name) or not day.is_dir():
            continue
        for entry in day.iterdir():
            info = entry.lstat()
            if stat.S_ISREG(info.st_mode) and info.st_mtime < cutoff:
                entry.unlink(missing_ok=True)
        if not any(day.iterdir()):
            day.rmdir()


def run(bot, words, cwd):
    try:
        result = subprocess.run(bot.args(*words), cwd=cwd, env=bot.env, stdin=subprocess.DEVNULL,
                                capture_output=True, timeout=90)
    except subprocess.TimeoutExpired:
        raise MediaError('飞书 CLI 超时') from None
    if result.returncode:
        # Classify, never echo: arbitrary credentials can occur anywhere in stderr.
        error = (result.stderr + result.stdout).lower()
        if re.search(rb'234002|14005', error):
            raise MediaError('机器人无权访问这条消息，或资源已被删除')
        if re.search(rb'scope|permission|forbidden|999916\d+|im:resource|403', error):
            raise MediaError('飞书应用权限不足，请在开发者后台核对 im:resource 和 im:message:readonly 并发布新版本')
        if re.search(rb'network|timeout|connection|dial tcp', error):
            raise MediaError('连接飞书失败，请检查网络')
        raise MediaError(f'lark-cli 退出码 {result.returncode}，请核对资源是否可访问及机器人权限')
    return result.stdout


def download(bot, root, day, mid, ref):
    typ, key, size, name = ref
    if size > LIMIT[typ]:
        raise MediaError(TOO_LARGE)
    if (not re.fullmatch(r'[A-Za-z0-9_-]{1,150}', mid) or not isinstance(key, str)
            or not re.fullmatch(r'[A-Za-z0-9_-]{1,250}', key)):
        raise MediaError('缺少有效的消息或附件标识')
    ext = Path(name).suffix.lower() if isinstance(name, str) else ''
    ext = ext if re.fullmatch(r'\.[a-z0-9]{1,10}', ext) else ''
    with tempfile.TemporaryDirectory(dir=root, prefix='.download-') as tmp:
        run(bot, ['im', '+messages-resources-download', '--message-id', mid, '--file-key', key,
                  '--type', typ, '--output', './resource' + ext], tmp)
        files = list(Path(tmp).glob('resource*'))  # CLI may infer an extension
        if len(files) != 1 or files[0].is_symlink() or not files[0].is_file():
            raise MediaError('飞书 CLI 未生成附件文件')
        file = files[0]
        if file.stat().st_size > LIMIT[typ]:
            raise MediaError(TOO_LARGE)
        if not file.stat().st_size:
            raise MediaError('飞书 CLI 返回空文件')
        ext = file.suffix.lower()
        if typ == 'image' and ext not in FORMATS:
            with file.open('rb') as fp:
                ext = image_ext(fp.read(16)) or '.img'
        ext = ext if re.fullmatch(r'\.[a-z0-9]{1,10}', ext) else '.bin'
        dest = safe_dir(safe_dir(root / 'inbox') / day) / f'{mid}-{secrets.token_hex(8)}{ext}'
        file.chmod(0o600)
        file.rename(dest)
        return dest


def image_ext(data):
    for magic, ext in ((b'\x89PNG\r\n\x1a\n', '.png'), (b'\xff\xd8\xff', '.jpg'), (b'GIF87a', '.gif'),
                       (b'GIF89a', '.gif'), (b'BM', '.bmp')):
        if data.startswith(magic):
            return ext
    return '.webp' if data.startswith(b'RIFF') and data[8:12] == b'WEBP' else None


def upload(bot, raw, restricted):
    path = Path(raw)
    if not path.is_absolute():
        raise MediaError('需要绝对路径')
    if path.suffix.lower() not in FORMATS:
        raise MediaError('不支持的图片格式')
    if restricted:
        try:
            path = Policy(bot.cfg).read_file(raw)
        except (ValueError, RuntimeError):
            raise MediaError('不在允许读取的范围内') from None
    try:
        info = path.stat()
    except FileNotFoundError:
        raise MediaError('文件不存在') from None
    if not stat.S_ISREG(info.st_mode) or (restricted and info.st_nlink != 1):
        raise MediaError('不是可发送的普通文件')
    if info.st_size > 10 * MB:
        raise MediaError('图片超过 10 MB')
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW), 'rb') as stream:
        if not os.path.samestat(info, os.fstat(stream.fileno())):
            raise MediaError('文件已变化')
        data = stream.read(10 * MB + 1)
    if len(data) > 10 * MB:
        raise MediaError('图片超过 10 MB')
    ext = image_ext(data)
    if not ext or (ext != path.suffix.lower() and not (ext == '.jpg' and path.suffix.lower() == '.jpeg')):
        raise MediaError('内容与图片格式不符')
    # Upload the verified bytes, not a path that might change while the CLI runs.
    with tempfile.TemporaryDirectory() as tmp:
        name = 'upload' + ext
        (Path(tmp) / name).write_bytes(data)
        raw_json = run(bot, ['im', 'images', 'create', '--data', '{"image_type":"message"}',
                             '--file', 'image=./' + name], tmp)
    try:
        result = json.loads(raw_json)
        key = result.get('data', result).get('image_key')
        if isinstance(key, str) and re.fullmatch(r'img_[a-zA-Z0-9_-]+', key):
            return key
    except (ValueError, AttributeError):
        pass
    raise MediaError('上传没有返回有效的图片标识')
