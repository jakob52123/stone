"""Trusted entry points for dispatch_pi.sh and trash.sh; no shell evaluation."""
import hashlib
import itertools
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from guard import DISPATCH, Denied, Policy, command_id, folded
from notify import enqueue, runtime


def pi_script():
    return Path.home() / '.claude/skills/pi-prompt/scripts/pi_task.sh'


def check_context(directory):
    directory = directory.resolve(strict=True)
    for parent in itertools.chain((directory,), directory.parents):
        with os.scandir(parent) as entries:
            for entry in entries:
                if folded(entry.name) == 'agents.override.md':
                    raise Denied('不能派单，发现 ' + entry.path)
                if folded(entry.name) == '.pi' and entry.is_dir():
                    with os.scandir(entry.path) as files:
                        for item in files:
                            if folded(item.name) in ('system.md', 'append_system.md'):
                                raise Denied('不能派单，发现 ' + item.path)


def dispatch(policy, args):
    task, spec, directory = policy.dispatch(args)
    check_context(directory)
    data = spec.read_bytes()
    expected = policy.hashes.get(command_id([str(DISPATCH), *args]))
    if not expected or expected != hashlib.sha256(data).hexdigest():
        raise ValueError('契约已变更，请重新确认')
    if not os.access(pi_script(), os.X_OK):
        raise FileNotFoundError('pi_task.sh')
    parent = runtime() / 'pi'
    parent.mkdir(parents=True, exist_ok=True)
    # No colliding status files, including repeated IDs. pi_task owns sessions/ and USAGE.md.
    batch = parent / task
    try:
        batch.mkdir(mode=0o700)
    except FileExistsError:
        batch = Path(tempfile.mkdtemp(prefix=task + '-', dir=parent))
    spec = batch / 'spec.md'
    with spec.open('xb') as snapshot:
        os.fchmod(snapshot.fileno(), 0o400)
        snapshot.write(data)  # exactly the bytes hashed above, never reopen the original
    logs = batch / 'logs'
    logs.mkdir()
    keep = ('HOME', 'USER', 'LOGNAME', 'PATH', 'TMPDIR', 'LANG', 'LC_ALL',
            'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY')
    env = {k: os.environ[k] for k in keep if k in os.environ}
    env['TZ'] = 'Asia/Shanghai'
    subprocess.Popen([sys.executable, '-Es', __file__, 'worker', task, spec, directory, logs],
                     env=env, cwd=batch, start_new_session=True, stdin=subprocess.DEVNULL,
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    print(f'已派给 pi：{task}；完成后通知。')


def worker(task, spec, directory, logs):
    result = '未能启动'
    try:
        rc = subprocess.run([pi_script(), task, 'high', spec, directory, logs], cwd=directory, check=False).returncode
        result = f'未交付（退出码 {rc}）'
        if rc == 0:
            status = (Path(logs) / (task + '.status')).read_text(errors='replace')
            if any(line.startswith('DONE ' + task + ' ') for line in status.splitlines()):
                result = '已交付，待验收'
    except OSError:
        pass
    finally:
        enqueue(runtime(), f'pi {task}：{result}。日志：{logs}')


def trash(policy, args):
    source = policy.trash(args)
    folder = Path.home() / '.Trash'
    if folder.is_symlink() or not folder.is_dir():
        raise ValueError('invalid Trash')
    dest = folder / source.name
    if os.path.lexists(dest):
        raise FileExistsError('name collision')
    subprocess.run(['/bin/mv', '-n', source, dest], check=True)
    if source.exists():
        raise FileExistsError('name collision')
    print('已移到废纸篓。')


if __name__ == '__main__':
    os.umask(0o077)
    try:
        action, *values = sys.argv[1:]
        if action == 'worker':
            worker(*values)
        else:
            policy = Policy(json.loads(os.environ['WB_GUARD_CONFIG']))
            {'dispatch': dispatch, 'trash': trash}[action](policy, values)
    except PermissionError:
        print('系统权限不足（macOS 文稿），请在电脑上核对路径后操作', file=sys.stderr)
        sys.exit(2)
    except Denied as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(2)
    except (KeyError, TypeError, ValueError, OSError, RuntimeError, subprocess.CalledProcessError) as exc:
        print('操作未完成，请核对授权、路径和文件是否重名：', type(exc).__name__, file=sys.stderr)
        sys.exit(2)
