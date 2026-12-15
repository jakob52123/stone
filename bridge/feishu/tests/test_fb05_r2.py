"""Protected-table source selection and service refresh; no live commands."""
import json
import threading
from pathlib import Path
from unittest.mock import patch

from test_bridge import BridgeFixture, b, guard


def issue_names(cls):
    # unittest discovers methods by string, so literal issue IDs work with -k.
    for name, test in list(vars(cls).items()):
        if name.startswith('test_'):
            setattr(cls, name.replace('test_', f'test_{cls.issue}_', 1), test)
            delattr(cls, name)
    return cls


@issue_names
class ProtectedTable(BridgeFixture):
    issue = 'fb05-r2'

    def test_non_text_sources_never_scanned(self):
        for name in ('claude-x.png', 'codex.err', 'skills-lock.json', 'Codex补图.py'):
            (self.project / name).write_bytes(b'\xff\x00 docs/x.md docs/garbage/ ')
        for suffix in ('tar', 'mp4', 'gz'):
            (self.project / ('claude-archive.' + suffix)).write_bytes(b'x' * (guard.RULE_LIMIT + 1))
        (self.project / 'AGENTS.md').symlink_to(self.project / 'codex.err')
        table = guard.build_protected(self.cfg)
        self.assertEqual(table['files'], [])
        self.assertEqual(table['dirs'], [])
        self.assertTrue(guard.is_rule_file('Codex补图.py'))
        self.assertFalse(self.write_allowed(self.project / 'codex.txt', 'x'))

    def test_text_sources_exact_names(self):
        for i, name in enumerate(('.cursorrules', '.WindsurfRules', '.CLINERULES', 'AGENTS.MDC', 'CLAUDE.MD')):
            (self.project / name).write_text(f'docs/{i}.md')
        (self.project / '.cursorrules.bak').write_text('docs/not-a-rule.md')
        table = guard.build_protected(self.cfg)
        self.assertEqual(set(table['files']), {str(self.project / f'docs/{i}.md') for i in range(5)})

    def test_replacement_controls_and_separators(self):
        for space in (' ', '%20'):
            self.assertEqual(list(guard.references(f'`docs/{space}good.md`', False)), [('docs/ good.md', False)])
        for char in ('\ufffd', '\x01', '\u200b', '\ue000', '\u0378', '\ud800', '\u2028', '\u2029',
                     '%EF%BF%BD', '%00', '%C2%A0', '%FF'):
            with self.subTest(char=ascii(char)):
                self.assertEqual(list(guard.references(f'`docs/{char}bad.md`', False)), [])
        (self.project / 'AGENTS.md').write_bytes(b'docs/\xffbad/ docs/ok.md')
        table = guard.build_protected(self.cfg)
        self.assertEqual(table['files'], [str(self.project / 'docs/ok.md')])
        self.assertEqual(table['dirs'], [])

    def join_worker(self):
        self.assertIsNotNone(self.bridge.rebuilder)
        self.bridge.rebuilder.join(timeout=10)
        self.assertFalse(self.bridge.rebuilder.is_alive())

    def test_session_uses_old_table_during_single_background_rebuild(self):
        rule = self.project / '.claude/rules/example.md'
        rule.parent.mkdir(parents=True)
        rule.write_text('docs/old.md')
        b.refresh_protected(self.root, self.cfg, force=True)
        path = Path(self.cfg['protectedTable'])
        before = path.stat().st_ino
        built = self.cfg['_built']
        rule.write_text('docs/new.md')
        entered, release = threading.Event(), threading.Event()

        def delayed_build(cfg):
            entered.set()
            if not release.wait(timeout=15):
                raise TimeoutError('session did not return while rebuild was pending')
            return guard.build_protected(cfg)

        with patch.object(b.time, 'time', return_value=built + 601), \
                patch.object(b, 'build_protected', side_effect=delayed_build) as build:
            try:
                self.assertEqual(self.bridge.ask('chat', 'hi'), '模拟回复')
                self.assertTrue(entered.wait(timeout=5))
                self.assertTrue(self.bridge.rebuilder.is_alive())
                self.assertEqual(self.bridge.ask('chat', 'again'), '模拟回复')
                self.assertEqual(build.call_count, 1)
                self.assertEqual(path.stat().st_ino, before)
                self.assertFalse(self.write_allowed(self.project / 'docs/old.md', 'x'))
                self.assertTrue(self.write_allowed(self.project / 'docs/new.md', 'x'))
            finally:
                release.set()
                self.join_worker()
            self.assertNotEqual(path.stat().st_ino, before)
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            self.assertEqual(self.cfg['_built'], built + 601)
            self.assertTrue(self.write_allowed(self.project / 'docs/old.md', 'x'))
            self.assertFalse(self.write_allowed(self.project / 'docs/new.md', 'x'))

    def test_failed_rebuild_keeps_last_good_table(self):
        path = Path(self.cfg['protectedTable'])
        original = path.read_bytes()
        built = self.cfg['_built']
        with patch.object(b.time, 'time', return_value=built + 601), \
                patch.object(b, 'build_protected', side_effect=OSError('private text')) as build, \
                self.assertLogs(b.LOG, 'ERROR') as logs:
            self.bridge.maintain_protected()
            self.join_worker()
            self.bridge.maintain_protected()
            self.assertEqual(build.call_count, 1)
            self.assertTrue(self.write_allowed(self.spec, 'x'))
        self.assertNotIn('private text', str(logs.output))
        self.assertEqual(path.read_bytes(), original)
        self.assertEqual(self.cfg['_built'], built)
        self.assertFalse(list((self.root / 'outbox/now').glob('*.json')))

    def test_expired_table_fails_closed_notifies_once_and_recovers(self):
        built = self.cfg['_built']
        policy = guard.Policy(self.cfg)
        with patch.object(b.time, 'time', return_value=built + 3600):
            self.assertTrue(self.write_allowed(self.spec, 'x'))
        with patch.object(b.time, 'time', return_value=built + 3601), \
                patch.object(b, 'build_protected', side_effect=RuntimeError), self.assertLogs(b.LOG, 'ERROR'):
            # Already-running hooks must enforce age even before the service ticks.
            with self.assertRaises(guard.Denied):
                policy.path(str(self.spec), write=True)
            self.assertFalse(self.write_allowed(self.prompts / 'sup-demo/contracts/T.md', 'x'))
            self.assertTrue(self.write_allowed('notes/a.md', 'x'))
            self.assertTrue(self.write_allowed(self.target, 'x'))
            self.assertTrue(self.allowed('Read', file_path=str(self.spec)))
            for _ in range(2):
                self.bridge = b.Bridge(self.root, self.bot)
                self.bridge.maintain_protected()
                self.join_worker()
            alerts = list((self.root / 'outbox/now').glob('*.json'))
            self.assertEqual(len(alerts), 1)
            self.assertIn('60 分钟', json.loads(alerts[0].read_text())['text'])
        with patch.object(b.time, 'time', return_value=built + 3662):
            self.bridge.maintain_protected()
            self.join_worker()
            self.assertEqual(policy.path(str(self.spec), write=True), self.spec)
            self.assertEqual(len(list((self.root / 'outbox/now').glob('*.json'))), 1)
