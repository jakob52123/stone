#!/usr/bin/python3
"""Local outbox producer; never calls Feishu."""
import argparse
import json
import os
import re
import sys
import tempfile
import time
import uuid
from pathlib import Path


def runtime():
    return Path.home() / '.autopub' / 'bridge'


def save(path, data, staging=None):
    with tempfile.NamedTemporaryFile(dir=staging or path.parent, delete=False,
                                     mode='w', encoding='utf-8') as f:
        try:
            json.dump(data, f, ensure_ascii=False)
            f.flush()
            os.fsync(f.fileno())
            f.close()
            os.replace(f.name, path)
        finally:
            Path(f.name).unlink(missing_ok=True)


def enqueue(root, text, urgent=False, reply_key=None, *, images=None, restricted=True):
    if (not text.strip() and not images) or '\0' in text:
        raise ValueError('invalid text')
    outbox = root / 'outbox'
    dest = outbox / ('now' if urgent or reply_key else 'normal')
    name = f'{time.time_ns()}-{uuid.uuid4().hex}.json'
    item = {'key': reply_key or 'notify:' + name, 'text': text, 'created': time.time()}
    if images:
        item.update(images=images, restricted=restricted)
    # The consumer can rename normal/ to batch/ between mkdir and replace.
    # Stage outside both, so a batch always contains only complete messages.
    for attempt in range(3):
        dest.mkdir(mode=0o700, parents=True, exist_ok=True)
        try:
            save(dest / name, item, staging=outbox)
            return
        except FileNotFoundError:
            if attempt == 2:
                raise


def main():
    parser = argparse.ArgumentParser(description='将通知放入 Bot 主管飞书发件箱')
    parser.add_argument('text')
    parser.add_argument('--urgent', action='store_true', help='仅限两小时内要发的任务被卡住')
    args = parser.parse_args()
    os.umask(0o077)
    try:
        blocked = re.match(r'^\S+ · (?:needs_user|needs_attention)：', args.text)
        enqueue(runtime(), args.text, args.urgent or bool(blocked))
    except (OSError, ValueError) as exc:
        print('通知未入队：', type(exc).__name__, file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
