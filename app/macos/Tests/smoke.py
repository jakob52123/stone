"""Integration check; real executable and WebKit, private fixture home, no visible window."""
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess as sp
import tempfile
import time

SRC = Path(__file__).resolve().parents[1]


def run(*args, **kwargs):
    return sp.run(args, check=True, timeout=90, **kwargs)


def wait(check):
    until = time.monotonic() + 15
    while not check():
        if time.monotonic() >= until:
            raise RuntimeError('等待本地测试状态超时')
        time.sleep(.1)


def stop(p, expected, sig=signal.SIGTERM):
    if p.poll() is None:
        cmd = run('ps', '-o', 'command=', '-p', str(p.pid), capture_output=True, text=True).stdout
        assert str(expected) in cmd, 'PID 与测试命令不匹配'
        p.send_signal(sig)
    p.wait(timeout=10)


def smoke(root):
    home, dest, config = root / 'data', root / 'Applications', root / 'app.json'
    env = dict(os.environ, AUTOPUB_APP_CONFIG=str(config), AUTOPUB_APP_OFFSCREEN='1', AUTOPUB_HOME=str(home))
    install = ['sh', SRC / 'install.sh', '--home', home, '--dest', dest]
    run(*install, '--print', env=env)
    assert not dest.exists() and not config.exists()
    run(*install, env=env)
    app = dest / 'Stone.app'
    exe = app / 'Contents/MacOS/Stone'
    run('codesign', '--verify', '--strict', app)
    run('plutil', '-lint', app / 'Contents/Info.plist')
    cfg = json.loads(config.read_text())
    assert cfg['home'] == str(home) and cfg['port'] == 47321 and cfg['repo'] == str(SRC.parents[1])
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0)); port = sock.getsockname()[1]
    stub = SRC / 'Tests/stub-server.mjs'
    config.write_text(json.dumps(dict(cfg, port=port, serverScript=str(stub))))
    info = home / 'app/server.json'
    def child_gone(pid):
        try: os.kill(pid, 0)
        except ProcessLookupError: return True
        return False

    with (root / 'app.out').open('wb') as log:
        # Launch the installed, unmodified executable. It owns this fresh server.
        p = sp.Popen([exe], env=env, stdout=log, stderr=log)
        try:
            wait(info.exists)
            pid = json.loads(info.read_text())['pid']
            assert p.poll() is None
        finally: stop(p, exe)
        wait(lambda: not info.exists() and child_gone(pid))

        # Another process already owns a healthy service: SIGINT must leave it alone.
        other = sp.Popen([cfg['node'], stub, 'app-server', '--port', str(port)], env=env, stdout=log, stderr=log)
        try:
            wait(info.exists)
            p = sp.Popen([exe], env=env, stdout=log, stderr=log)
            try: time.sleep(2); assert p.poll() is None
            finally: stop(p, exe, signal.SIGINT)
            assert other.poll() is None and json.loads(info.read_text())['pid'] == other.pid
            # Inspect the real NSWindow, WKWebView and NSStatusItem from inside AppKit.
            testapp = root / 'probe' / app.name
            shutil.copytree(app, testapp)
            probe = testapp / exe.relative_to(app)
            run('xcrun', 'swiftc', '-target', os.uname().machine + '-apple-macosx14.0',
                *(f for f in sorted((SRC/'Sources').glob('*.swift')) if f.name != 'main.swift'), SRC/'Tests/Smoke.swift', '-o', probe)
            run('codesign', '--force', '--deep', '-s', '-', testapp)
            run(probe, env=env)
            for language, expected in [('zh-Hans', '磐石'), ('zh-Hant', '磐石'), ('en', 'Stone')]:
                result = run(probe, '-AppleLanguages', f'({language})', env=env, stdout=sp.PIPE, text=True)
                assert f'display={expected} window={expected}' in result.stdout
                print(result.stdout, end='')
            assert other.poll() is None
        finally: stop(other, stub)
    assert not (home / 'app/violation').exists(), '未验证服务身份就发送口令或加载页面'
    token = (home / 'app/token').read_bytes().strip()
    assert token and all(token not in f.read_bytes() for f in [root/'app.out', home/'logs/app-server.log'])
    run('sh', SRC/'uninstall.sh', '--dest', dest, env=env)
    assert not config.exists() and not app.exists() and (home/'app/token').is_file()
    print('LIFECYCLE_OK: 安装/卸载、SIGTERM 清理、SIGINT 保留已有服务、日志无口令')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as tmp:
        smoke(Path(tmp))
