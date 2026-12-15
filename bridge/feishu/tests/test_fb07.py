"""Offline FB-07 acceptance: real subprocess boundaries, isolated HOME and CLI fixtures."""
import json
import os
import time
from pathlib import Path
from unittest.mock import patch

from test_bridge import BridgeFixture, b

PNG = b'\x89PNG\r\n\x1a\nfixture'
FAKE_MEDIA = r'''#!/usr/bin/python3
import json, os, sys
from pathlib import Path
args = sys.argv[1:]
home = Path.home()
record = dict(args=args, cwd=os.getcwd(), config=os.getenv('LARKSUITE_CLI_CONFIG_DIR'))
with (home/'bot.calls').open('a') as f:
    print(json.dumps(record), file=f)
assert args[args.index('--as')+1] == 'bot'
assert args[:2] == ['--profile', 'test-profile']
if '+messages-resources-download' in args:
    key = args[args.index('--file-key')+1]
    if key == 'img_private':
        print('403 permission denied im:resource Bearer fake-private-value', file=sys.stderr)
        sys.exit(1)
    dst = Path(args[args.index('--output')+1]); assert not dst.is_absolute()
    if not dst.suffix:
        dst = dst.with_suffix('.png')
    dst.write_bytes(b'\x89PNG\r\n\x1a\nfixture')
    if key == 'img_giant':
        with dst.open('ab') as f:
            f.truncate(20*1024*1024+1)
elif 'images' in args:
    name = args[args.index('--file')+1].split('=',1)[1]
    assert not Path(name).is_absolute() and Path(name).read_bytes().startswith(b'\x89PNG')
    assert json.loads(args[args.index('--data')+1]) == {'image_type':'message'}
    print(json.dumps({'ok':True, 'data': {'image_key':'img_uploaded'}}))
'''


class Fb07Tests(BridgeFixture):
    def setUp(self):
        super().setUp()
        Path(os.environ['WB_LARK_CLI']).write_text(FAKE_MEDIA)
        self.cfg['larkConfigDir'] = str(self.home / 'fake-config')
        self.bot = b.Bot(self.cfg)
        self.bridge = b.Bridge(self.root, self.bot)

    def downloads(self):
        return [r for r in self.calls() if '+messages-resources-download' in r['args']]

    def test_fb07_image_reaches_claude_once(self):
        img = dict(message_type='image', content='![Image](img_test)')
        self.accept(sender_id='another', **img)
        self.assertFalse(self.downloads())
        self.accept(**img)
        self.accept(**img)
        path, = (self.root/'inbox').glob('*/*.png')
        self.assertIn('m1', path.name)
        self.assertEqual(self.calls('claude')[0]['input'], f'附件：{path}（图片，用 Read 查看）')
        call, = self.downloads()
        self.assertEqual(call['config'], self.cfg['larkConfigDir'])
        self.assertNotIn('/inbox/', call['cwd'])
        self.assertTrue(self.allowed('Read', file_path=str(path)))
        self.assertFalse(self.write_allowed(path.with_suffix('.txt'), 'x'))
        self.assertFalse(self.allowed('Read', file_path=str(self.root/'state.json')))
        args = self.calls('claude')[0]['args']
        self.assertIn(f'Read(/{self.root}/inbox/**)', args)
        self.assertNotIn(f'Read(/{self.root}/**)', json.loads(args[args.index('--settings')+1])['permissions']['deny'])

    def test_fb07_post_structured_and_rendered(self):
        nodes = [{'tag':'text', 'text':'看看'}, {'tag':'img', 'image_key':'img_one'}, {'tag':'img', 'image_key':'img_two'}]
        self.accept(message_type='post', content=json.dumps({'zh_cn': {'title':'题目', 'content':[nodes]}}))
        self.accept(2, message_type='post', content='这里 ![Image](img_three)')
        inputs = [r['input'] for r in self.calls('claude')]
        self.assertIn('题目\n看看', inputs[0])
        self.assertEqual([s.count('附件：') for s in inputs], [2, 1])
        self.assertEqual([r['args'][r['args'].index('--file-key')+1] for r in self.downloads()],
                         ['img_one', 'img_two', 'img_three'])

    def test_fb07_file_and_unsupported(self):
        self.accept(message_type='file', content='<file key="file_test" name="../别名.pdf"/>')
        dest, = (self.root/'inbox').glob('*/*.pdf')
        self.assertIn(str(dest) + '（文件', self.calls('claude')[0]['input'])
        self.accept(2, message_type='audio')
        self.flush()
        self.assertIn('这类消息（audio）暂不支持，发图片或文字', self.texts())
        self.assertEqual(len(self.calls('claude')), 1)

    def test_fb07_download_failures_and_caps(self):
        self.accept(message_type='image', content={'image_key':'img_private'})
        self.accept(2, message_type='file', content={'file_key':'file_skip','file_size':50*1024**2+1})
        self.accept(3, message_type='image', content={'image_key':'img_skip','size':20*1024**2+1})
        self.accept(4, message_type='image', content={'image_key':'img_giant'})
        self.flush()
        replies = '\n'.join(self.texts())
        self.assertIn('权限不足', replies)
        self.assertIn('im:resource', replies)
        self.assertNotIn('fake-private', replies)
        self.assertEqual(replies.count('附件超过上限没下载'), 3)
        self.assertEqual(len(self.downloads()), 2)
        self.assertFalse(list((self.root/'inbox').iterdir()) or list(self.root.glob('.download-*')))
        self.assertFalse(self.calls('claude'))

    def test_fb07_image_reply_order_and_bot(self):
        files = [self.project/name for name in ('a.png','b.png')]
        for path in files:
            path.write_bytes(PNG)
        with patch.dict(os.environ, ANSWER=f'第一段\n发图：{files[0]}\n第二段\n发图：{files[1]}'):
            self.accept()
        self.flush()
        calls = [r for r in self.calls() if 'images' in r['args'] or '+messages-send' in r['args']]
        self.assertEqual(['text' if '--text' in r['args'] else 'send' if '--image' in r['args'] else 'upload'
                          for r in calls], ['text','upload','send','upload','send'])
        self.assertEqual(calls[0]['args'][calls[0]['args'].index('--text')+1], '第一段\n第二段')
        for r in calls:
            self.assertEqual(r['config'], self.cfg['larkConfigDir'])
            if '--user-id' in r['args']:
                self.assertIn(self.cfg['ownerOpenId'], r['args'])
        self.assertNotEqual(calls[2]['args'][-1], calls[4]['args'][-1])

    def test_fb07_rejected_images_explained(self):
        paths = [self.project/'missing.jpg', self.project/'bad.svg', self.project/'large.png', self.home/'other.png',
                 self.project/'link.png', self.project/'six.png']
        paths[2].touch()
        with paths[2].open('ab') as f:
            f.truncate(10*1024**2+1)
        paths[3].write_bytes(PNG)
        paths[4].symlink_to(paths[3])
        with patch.dict(os.environ, ANSWER='\n'.join('发图：' + str(p) for p in paths)):
            self.accept()
        self.flush()
        replies = '\n'.join(self.texts())
        for path in paths:
            self.assertIn('发图：' + str(path), replies)
        for reason in ('文件不存在','不支持的图片格式','超过 10 MB','允许读取的范围','最多 5 张'):
            self.assertIn(reason, replies)
        self.assertFalse(any('images' in r['args'] for r in self.calls()))

    def test_fb07_full_cli_check_confirmation_and_outside_image(self):
        cfg = dict(self.raw, permissionLevel='full')
        self.config.write_text(json.dumps(cfg))
        (self.root/'protected.json').unlink()
        result = self.cli('bridge.py', '--check')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('full', result.stdout)
        self.cfg = b.read_config(self.config)
        self.bot = b.Bot(self.cfg)
        self.bridge = b.Bridge(self.root, self.bot)
        path = self.home/'outside.png'
        path.write_bytes(PNG)
        with patch.dict(os.environ, ANSWER=f'发图：{path}\n执行：{self.push}\n{b.CONFIRM_LINE}'):
            self.accept(content='确认 1234')
        self.flush()
        call, = self.calls('claude')
        self.assertEqual(call['input'], '确认 1234')
        self.assertEqual(call['cwd'], str(self.workspace))
        self.assertIn('bypassPermissions', call['args'])
        for flag in ('--restricted','--allowedTools','--settings','--tools'):
            self.assertNotIn(flag, call['args'])
        self.assertNotIn('WB_GUARD_CONFIG', call['env'])
        self.assertNotIn('pending', self.bridge.state)
        self.assertFalse((self.root/'protected.json').exists())
        self.assertTrue(any('--image' in r['args'] for r in self.calls()))

    def test_fb07_restricted_default_and_invalid_levels(self):
        self.assertEqual(self.cfg['permissionLevel'], 'restricted')
        self.assertIn('restricted', self.cli('bridge.py', '--check').stdout)
        args = b.claude_args('fake', self.cfg)
        self.assertTrue(all(flag in args for flag in ('--restricted','--allowedTools','--settings','dontAsk')))
        self.assertIn('guard.py', args[args.index('--settings')+1])
        for level in ('Full', None, True, {}):
            self.config.write_text(json.dumps(dict(self.raw, permissionLevel=level)))
            with self.assertRaisesRegex(ValueError, 'permissionLevel'):
                b.read_config(self.config)

    def test_fb07_cleanup_only_old_inbox_files(self):
        day = self.root/'inbox/2025-01-01'
        day.mkdir()
        old, fresh = day/'old.png', day/'fresh.png'
        old.touch(); fresh.touch()
        os.utime(old, (0, time.time()-8*86400))
        alias = self.root/'inbox/2024-01-01'
        alias.symlink_to(self.project)
        b.Bridge(self.root, self.bot)
        self.assertFalse(old.exists())
        self.assertTrue(fresh.exists() and self.spec.exists() and alias.is_symlink())
