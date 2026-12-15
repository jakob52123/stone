"""FB-05: all roots, CLI calls and git metadata are local disposable fixtures."""
import json
import os
import shlex
import subprocess
from pathlib import Path
from unittest.mock import patch

from test_bridge import BridgeFixture, b, guard, notify


class Git(BridgeFixture):
    def git(self, *args):
        return subprocess.run(['git', '-C', self.project, *args], check=True, timeout=5,
                              capture_output=True, text=True).stdout.strip()

    # fb04-git-bash-1, fb04-confirm-flow-5
    def test_exact_safe_keys(self):
        for key, value in [('push.default', 'simple'), ('push.autoSetupRemote', 'true'),
                           ('core.hooksPath', '.hooks'), ('core.sparseCheckout', 'true'),
                           ('core.sparseCheckoutCone', 'true')]:
            with self.subTest(key=key):
                self.git('config', key, value)
                self.assertTrue(self.bash(f'git -C {self.project} status'))
                self.assertTrue(guard.Policy(self.cfg).validate(self.push.split()))
                self.git('config', '--unset', key)
        self.assertIn(('core.hooksPath', '/dev/null'), guard.GIT_SETTINGS)

    def test_no_push_family_grant(self):
        self.git('config', 'push.recurseSubmodules', 'on-demand')
        for op in ('status', 'push'):
            with self.assertRaisesRegex(guard.Denied, 'recurse'):
                guard.Policy(self.cfg).validate(['git', '-C', str(self.project), op])

    # fb04-git-bash-2
    def test_no_lazy_fetch(self):
        self.git('config', 'remote.origin.promisor', 'true')
        self.git('config', 'remote.origin.partialclonefilter', 'blob:none')
        self.assertTrue(self.bash(f'git -C {self.project} log --stat'))
        for env in guard.git_env(), b.claude_env(self.cfg):
            self.assertEqual(env['GIT_NO_LAZY_FETCH'], '1')

    def test_remote_rejections(self):
        for option in ('receivepack', 'uploadpack', 'mirror', 'push', 'vcs', 'proxy'):
            key = 'remote.test.origin.' + option
            self.git('config', key, 'true')
            for op in ('push', 'status'):
                with self.assertRaisesRegex(guard.Denied, option):
                    guard.Policy(self.cfg).validate(['git', '-C', str(self.project), op])
            self.git('config', '--unset', key)

    def test_push_destination(self):
        # Tracking refs must not determine the displayed destination.
        self.git('-c', 'user.name=test', '-c', 'user.email=t@example.invalid',
                 'commit', '--allow-empty', '-qm', 'local')
        branch = self.git('branch', '--show-current')
        self.git('remote', 'add', 'other', str(self.home / 'pull'))
        self.git('update-ref', 'refs/remotes/other/' + branch, 'HEAD')
        for key, value in [('push.default', 'current'), ('remote.pushDefault', 'other'),
                           (f'branch.{branch}.pushRemote', 'other'), ('remote.other.pushurl', 'https://example.invalid/dest')]:
            self.git('config', key, value)
        with patch.object(b.subprocess, 'run', wraps=subprocess.run) as run:
            _, req = b.proposal(self.cfg, '执行：' + self.push + '\n' + b.CONFIRM_LINE)
        self.assertIn(f'推到：https://example.invalid/dest refs/heads/{branch}', b.confirmation_block(req))
        for call in run.call_args_list:
            self.assertEqual(call.kwargs['timeout'], 5)
            self.assertEqual(call.kwargs['env']['GIT_NO_LAZY_FETCH'], '1')

    def test_push_unresolved(self):
        _, req = b.proposal(self.cfg, '执行：' + self.push + '\n' + b.CONFIRM_LINE)
        self.assertIn('推到：未能解析，请在电脑上核对', b.confirmation_block(req))

    # fb03-git-bash-2-reopen
    def test_checked_out_gitlink(self):
        child = self.project / '子 项目'
        self.git('init', '-q', child)
        self.git('-C', child, 'config', 'filter.x.clean', 'unused')
        (child / '.gitattributes').write_text('* filter=x')
        (self.project / '.gitmodules').write_text('[submodule "child"]\npath = 子 项目\nignore = none\n')
        self.git('update-index', '--add', '--cacheinfo', '160000,' + '1'*40 + ',' + child.name)
        for op in ('status', 'diff --stat', 'log', 'show -s'):
            with self.assertRaisesRegex(guard.Denied, '仓库含已检出的子模块，只读 git 不可用'):
                guard.Policy(self.cfg).validate(['git', '-C', str(self.project), *op.split()])
        self.assertTrue(self.bash(f'git -C {self.project} branch'))
        child.rename(self.home / 'away')
        self.assertTrue(self.bash(f'git -C {self.project} status'))


class Paths(BridgeFixture):
    def rebuild(self):
        b.refresh_protected(self.root, self.cfg, force=True)
        return json.loads(Path(self.cfg['protectedTable']).read_text())

    def rule(self, name, text):
        source = self.project / name
        source.parent.mkdir(parents=True, exist_ok=True)
        source.write_text(text)

    # fb04-paths-global-skill-refs
    def test_registered_rules_across_roots(self):
        skill = self.home / 'external'
        (skill / 'references').mkdir(parents=True)
        (self.home / '.claude/skills/mock').symlink_to(skill)
        (skill / 'SKILL.md').write_text(f'先读 `{self.spec}` 和 ~/\n工作目录 {self.target.parent}/')
        (skill / 'references/detail.md').write_text('参考 ~/repo/other.md')
        (self.project / 'other.md').touch()
        table = self.rebuild()
        for name in (self.spec, self.project / 'other.md'):
            self.assertIn(str(name), table['files'])
            self.assertFalse(self.allowed('Edit', file_path=str(name)))
        self.assertIn(str(self.home), table['skipped'])
        self.assertIn(str(self.target.parent), table['skipped'])
        self.assertTrue(self.write_allowed(self.target.parent / 'free.md', 'x'))

    # fb04-paths-path-guard-5-reopen
    def test_single_grep_pattern_hook(self):
        for pattern in ('*.md **/.e*', '*.md,**/.e*', 'README.md .env.production', '*.md *',
                        '*.md\u3000*', '*.md\t*', '*.{md,txt},*', '*.{md,txt}'):
            event = dict(tool_name='Grep', tool_input=dict(path=str(self.project), glob=pattern, pattern='x'))
            result = subprocess.run(['/usr/bin/python3', '-I', b.BASE / 'guard.py'], env=b.claude_env(self.cfg),
                                    input=json.dumps(event), text=True, timeout=10, capture_output=True)
            self.assertEqual(result.returncode, 0 if pattern == '*.{md,txt}' else 2)
            if result.returncode:
                self.assertIn('glob 只能写一条', result.stderr)

    # fb04-paths-injection-autonomy-4-reopen
    def test_rule_sources(self):
        sources = ('.claude/agents/a.md', '.claude/rules/a.md', '.claude/commands/c.md', '.codebuddy/rules/r.md',
                   'skills/a/SKILL.md', '.pi/skills/b/references/r.md', '.claude/skills/c/references/r.md')
        for i, source in enumerate(sources):
            self.rule(source, f'读 [说明](docs/{i}%E6%8C%87%E5%8D%97.md)')
        self.rebuild()
        for i, source in enumerate(sources):
            self.assertFalse(self.write_allowed(self.project / f'docs/{i}指南.md', 'x'), source)
        self.assertTrue(self.write_allowed(self.project / 'docs/ok.md', 'x'))

    def test_relative_cross_root_and_import(self):
        extra = self.home / 'extra'
        extra.mkdir()
        self.cfg['writeRoots'].append(str(extra))
        self.cfg['readRoots'].append(str(extra))
        self.rule('sub/AGENTS.md', '../docs/plan.md\n~/extra/hello.md\n@../docs/guide.md')
        self.rule('docs/guide.md', '@import next.md')
        self.rule('docs/next.md', 'read ../final.md')
        table = self.rebuild()
        for path in (extra / 'hello.md', self.project / 'docs/plan.md', self.project / 'docs/next.md', self.project / 'final.md'):
            self.assertIn(str(path), table['files'])
            self.assertFalse(self.write_allowed(path, 'x'))

    def test_dir_exceptions_and_tree(self):
        child = self.project / 'nested'
        (child / '.git').mkdir(parents=True)
        self.rule('nested/AGENTS.md', f'先读 docs/rules/ 下所有文件，工作区 {child}/ 和 {self.home}/ 及 {self.project}')
        table = self.rebuild()
        self.assertTrue(set(map(str, (child, self.project, self.home))).issubset(table['skipped']))
        self.assertFalse(self.write_allowed(child / 'docs/rules/a/b.md', 'x'))
        self.assertTrue(self.write_allowed(child / 'docs/else.md', 'x'))

    def test_limits_and_ignored_subtrees(self):
        for folder in guard.SKIP_TREES:
            self.rule(folder + '/AGENTS.md', str(self.spec))
        self.assertNotIn(str(self.spec), self.rebuild()['files'])
        for field in ('TREE_LIMIT', 'BUILD_SECONDS'):
            with patch.object(guard, field, 0), self.assertLogs(b.LOG, 'WARNING'):
                self.assertIn(str(self.project), self.rebuild()['dirs'])
                self.assertFalse(self.write_allowed(self.spec, 'x'))

    def test_bad_table_fail_closed(self):
        table = Path(self.cfg.pop('protectedTable'))
        self.assertFalse(self.write_allowed(self.spec, 'x'))
        self.cfg['protectedTable'] = str(table)
        table.unlink()
        self.assertFalse(self.write_allowed(self.spec, 'x'))
        for bad in ('bad', '[]', '{}', '{"version": 1}', json.dumps(dict(version=2, built=1, files=[], dirs=[], skipped=[])),
                    json.dumps(dict(version=1, built=1, files=['relative'], dirs=[], skipped=[]))):
            table.write_text(bad)
            self.assertFalse(self.write_allowed(self.spec, 'x'))
            self.assertFalse(self.write_allowed(self.prompts / 'sup-new/contracts/ABC.md', 'x'))
            self.assertTrue(self.write_allowed('notes/a.md', 'x'))
            self.assertTrue(self.write_allowed(self.target, 'x'))

    def test_table_age_mode_and_propagation(self):
        path = Path(self.cfg['protectedTable'])
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(json.loads(b.claude_env(self.cfg)['WB_GUARD_CONFIG'])['protectedTable'], str(path))
        built = self.cfg['_built']
        with patch.object(b, 'build_protected', wraps=guard.build_protected) as build:
            for elapsed in (600, 601):
                with patch.object(b.time, 'time', return_value=built+elapsed):
                    self.bridge.ask('chat', 'hi')
                    if self.bridge.rebuilder:
                        self.bridge.rebuilder.join(timeout=10)
                        self.assertFalse(self.bridge.rebuilder.is_alive())
                self.assertEqual(build.call_count, int(elapsed > 600))

    # fb04-paths-workbuddy-rules
    def test_buddy(self):
        for name in ('CODEBUDDY.md', 'CODEBUDDY.local.md', 'WorkBuddy.txt', '.codebuddy/rules/r.md', '.workbuddy/x.md'):
            self.assertFalse(self.write_allowed(self.project / name, 'x'))
        self.assertIn('Edit(//**/.workbuddy/**)', b.deny_rules(self.cfg))

    # fb04-paths-sqlite-sidecar
    def test_sidecars_and_access_keys(self):
        for name in ('x.db-old', 'x.sqlite-wal', 'x.sqlite3-shm', 'x-wal', 'x-shm', 'x-journal',
                     'Account Web Data1', 'me_accessKeys.csv', 'my_access_key.csv'):
            (self.project / name).touch()
            self.assertFalse(self.allowed('Read', file_path=str(self.project / name)))

    def test_chromium_by_structure(self):
        root = self.project / 'anonymous'
        (root / 'Default').mkdir(parents=True)
        self.assertTrue(self.write_allowed(root / 'test.md', 'x'))
        (root / 'Local State').touch()
        self.assertFalse(self.write_allowed(root / 'test.md', 'x'))
        self.assertFalse(self.allowed('Read', file_path=str(root / 'Default/Preferences')))
        self.assertFalse(self.allowed('Grep', path=str(root), pattern='x'))

    # fb04-paths-merge-note-blocked
    def test_notes_not_named(self):
        note = 'notes/项目清单-待合并.md'
        self.role.write_text(note + '\n' + str(self.spec))
        self.rebuild()
        self.assertTrue(self.write_allowed(note, 'x'))
        self.assertTrue(self.allowed('Edit', file_path=note))
        self.assertFalse(self.write_allowed(self.spec, 'x'))

    # fb04-paths-contract-squat
    def test_supervisor_batch_only_for_new(self):
        self.assertFalse(self.write_allowed(self.contract.with_name('B.md'), 'x'))
        self.assertTrue(self.write_allowed(self.prompts / 'sup-2026-01-01-demo/contracts/B.md', 'x'))
        self.assertTrue(guard.Policy(self.cfg).validate([str(guard.DISPATCH), 'A', str(self.contract), str(self.project)]))


class Confirmation(BridgeFixture):
    def propose(self, *cmds):
        return b.proposal(self.cfg, '\n'.join(['说明', *('执行：' + shlex.join(c) for c in cmds), b.CONFIRM_LINE]))

    def dispatch(self):
        return [str(guard.DISPATCH), 'A', str(self.contract), str(self.project)]

    # fb04-confirm-flow-1
    def test_canonical_paths(self):
        for path in ('relative', str(self.project) + '/.', str(self.project) + '/', str(self.project) + '/a/../b',
                     str(self.project) + '//x'):
            for cmd in (['git', '-C', path, 'push'], [str(guard.TRASH), path],
                        [*self.dispatch()[:2], path, str(self.project)], [*self.dispatch()[:3], path]):
                with self.assertRaisesRegex(guard.Denied, '请用规范绝对路径'):
                    guard.Policy(self.cfg).validate(cmd)
                self.assertIsNone(self.propose(cmd)[1])

    def test_live_media_no_extra_grant(self):
        policy = guard.Policy(dict(self.cfg, livePublish=True))
        for flag in ('--video', '--cover', '--card'):
            cmd = ['node', str(guard.AUTOPUB), 'publish', 'job', '--platform', 'x', '--live', flag]
            with self.assertRaisesRegex(guard.Denied, '规范绝对路径'):
                policy.validate(cmd + ['relative'])
            with self.assertRaises(guard.Denied):
                policy.validate(cmd + [str(self.spec)])

    def test_real_target_in_block(self):
        alias = self.home / 'alias'
        alias.symlink_to(self.project)
        _, req = self.propose(['git', '-C', str(alias), 'push'], [str(guard.TRASH), str(alias / self.spec.name)])
        block = b.confirmation_block(req)
        for path in (self.project, self.spec):
            self.assertIn('实际目标：' + str(path), block)

    # fb04-confirm-flow-2
    def test_body_masked_and_complete(self):
        self.contract.write_text('# ' + '标题'*80 + '\napi_key：' + 'Q'*32 + '\n末尾Ａ⼀')
        message, req = self.propose(self.dispatch())
        self.assertIsNone(req)
        self.assertNotIn('Q'*16, message)
        self.assertIn('契约含疑似凭据', message)
        self.contract.write_text('# ' + '标题'*80 + '\n末尾Ａ⼀')
        _, req = self.propose(self.dispatch())
        block = b.confirmation_block(req)
        self.assertIn(r'末尾\uff21\u2f00', block)
        self.assertEqual(len(next(iter(req['titles'].values()))), 60)

    def test_over_limit_no_partial_pending(self):
        self.contract.write_text('字'*3000)
        self.assertIsNotNone(self.propose(self.dispatch())[1])
        self.contract.write_text('字'*3001)
        text, req = self.propose(self.push.split(), self.dispatch())
        self.assertIn('契约较长，请在电脑上核对后再派', text)
        self.assertIsNone(req)

    def test_two_part_review_keeps_summary_with_code(self):
        self.contract.write_text('字'*3000)
        cmd = self.dispatch()
        req = self.propose(cmd, self.push.split())[1]
        req['targets'][guard.command_id(cmd)] = ['/' + '一'*300]
        parts = list(b.confirmation_chunks(b.confirmation_block(req)))
        self.assertEqual(len(parts), 2)
        self.assertIn('字'*3000, parts[0])
        self.assertIn('SHA-256', parts[1])
        self.assertIn('回我「确认 ' + req['code'], parts[1])

    def test_long_confirmation_code_last(self):
        self.contract.write_text('字'*3000)
        cmd = self.dispatch()
        _, req = self.propose(cmd, [cmd[0], 'B', *cmd[2:]])
        self.bot.post(b.confirmation_block(req), 'confirm:long')
        chunks = self.texts()
        self.assertGreater(len(chunks), 1)
        self.assertTrue(all(len(c) <= 3500 for c in chunks))
        self.assertNotIn('回我「确认', ''.join(chunks[:-1]))
        self.assertIn('回我「确认 ' + req['code'], chunks[-1])
        self.assertEqual(''.join(chunks), b.confirmation_block(req))

    # fb04-confirm-flow-fb03-confirm-flow-4-reopen
    def test_workspace_aliases(self):
        for path in ('~/project', '$HOME/project', '${home}/project', f'{self.home}/./project',
                     f'{self.home}//project', '～／ｐｒｏｊｅｃｔ'):
            self.contract.write_text('照 ' + path + '/notes/steps.md')
            self.assertIsNone(self.propose(self.dispatch())[1], path)

    def test_external_references_warn_only(self):
        for text in (str(self.spec), 'https://example.invalid/doc'):
            self.contract.write_text(text)
            _, req = self.propose(self.dispatch())
            self.assertIn('契约含外部引用，请人工核对', b.confirmation_block(req))

    # fb04-confirm-flow-3
    def test_radicals(self):
        for char in ('\u2e80', '\u2f00', '\u2fdf'):
            self.assertEqual(b.visible(char), f'\\u{ord(char):04x}')
            self.assertFalse(self.write_allowed(self.project / (char + '.md'), 'x'))
            self.assertFalse(self.write_allowed(self.project / char / 'a.md', 'x'))
        self.assertTrue(self.write_allowed(self.project / '第（一）集.md', 'x'))

    # fb04-confirm-flow-4
    def test_codes_skip_last_twenty_across_restart(self):
        self.bridge.state['recentCodes'] = [f'{i:04d}' for i in range(20)]
        with patch.object(b.secrets, 'randbelow', return_value=1), patch.dict(os.environ, ANSWER='执行：' + self.push + '\n' + b.CONFIRM_LINE):
            self.accept()
            code = self.bridge.state['pending']['code']
            self.assertEqual(code, '0021')
            self.bridge = b.Bridge(self.root, self.bot)
            self.accept(2, content='确认 ' + code)
            self.assertNotEqual(code, self.bridge.state['pending']['code'])
            self.assertEqual(len(self.bridge.state['recentCodes']), 20)

    # fb04-outbound-ops-5 b
    def test_nfkc_extra_commands_and_visible(self):
        for prefix in ('执行:', '执行﹕', '执行：'):
            text = prefix + self.push + '\n执行：' + self.push + '\n' + b.CONFIRM_LINE
            self.assertIsNone(b.proposal(self.cfg, text)[1])
        self.assertEqual(b.visible('Ａ１，。！？；：（）'), r'\uff21\uff11，。！？；：（）')


class Operations(BridgeFixture):
    # fb04-outbound-ops-5 a
    def test_wire_preserves_original(self):
        text = '今天，好！（测试）～'
        self.assertEqual(b.outbound_text(text), text)
        self.assertEqual(b.outbound_text('①㎡ api_key：' + 'Q'*32 + '，好！'), '①㎡ ' + b.MASK + '，好！')
        for key in ('reply:1', 'confirm:2', None):
            notify.enqueue(self.root, text, reply_key=key)
        self.flush()
        self.assertEqual(self.texts(), [text]*3)

    # fb03-outbound-ops-2-reopen
    def test_ignorable_credentials(self):
        for c in ('\u034f', '\ufe00', '\ufe0f', '\u115f', '\u1160', '\u3164', '\uffa0', '\u200b'):
            self.assertEqual(b.outbound_text('ghp_' + c + 'X'*36), b.MASK)
            self.assertEqual(b.outbound_text('api' + c + '_key=' + 'X'*32), b.MASK)

    def test_aws_bearer_keys(self):
        for prefix in ('AKIA' + 'A'*16 + ',', '应用密钥：', 'app secret 是 ', 'API Key: ', 'Bearer ', 'access key: '):
            self.assertEqual(b.outbound_text(prefix + 'Q'*40), b.MASK)

    # fb04-outbound-ops-2
    def test_chinese_status_not_credentials(self):
        for text in ('token：过期了，要重新登录', 'cookie：失效', 't-shirt-design-2026-collection-for-summer',
                     'Cookie: 过期，快手正常', 't-' + 'x'*35, 'secret=small', 'token=abcdefgh中文'):
            self.assertEqual(b.outbound_text(text), text)
        self.assertEqual(b.outbound_text('api_key=' + 'x'*8), b.MASK)

    # fb04-outbound-ops-3
    def test_invisible_and_table_fields(self):
        self.assertEqual(b.reader_field('标题', 'a｜b|c\u2800'), 'a｜b｜c')
        self.assertEqual(b.reader_field('标题', '\u2800\u3164\u115f'), '待核实')

    def test_columns(self):
        header = '# 标题\n|列1|列2|\n|---|---|\n'
        self.assertFalse(self.write_allowed(self.target, header + '|a|b|c|'))
        self.target.write_text(header + '|a|b|')
        for line, expected in [(r'|a\|b|c|', True), (r'|a\\|b|c|', False), ('|a|b|c|', False), ('|a｜b|c|', True)]:
            self.assertEqual(self.allowed('Edit', file_path=str(self.target), old_string='|a|b|',
                                          new_string='|a|b|\n' + line), expected)

    # fb04-outbound-ops-1
    def test_recovery_unblocks_every_queue(self):
        notify.enqueue(self.root, '回复', reply_key='reply:old')
        notify.enqueue(self.root, '紧急', urgent=True)
        notify.enqueue(self.root, '普通')
        with patch.object(b.time, 'monotonic') as clock, patch.object(self.bot, 'call', return_value=False) as call:
            for clock.return_value in (0, 30, 90, 210, 450, 930, 1890):
                self.flush()
            self.assertEqual(list(self.bot.retry_at.values()), [2190, 2190, 3690])
            clock.return_value = 1925
            call.return_value = True
            self.assertTrue(self.bot.post('新回复', 'reply:new'))
            self.assertEqual(list(self.bot.delays.values()), [300, 300, 1800])
            self.assertEqual(list(self.bot.retry_at.values()), [0]*3)
            clock.return_value += 1
            self.flush()
            self.assertFalse(self.bot.retry_at)
            self.assertFalse((self.root / 'outbox/batch').exists())

    # fb04-outbound-ops-4
    def test_unreadable_skill_registry(self):
        registry = self.home / '.claude/skills'
        scan = os.scandir
        def unreadable(p):
            if p == registry:
                raise PermissionError
            return scan(p)
        with patch.object(os, 'scandir', unreadable):
            self.assertIn(Path(guard.folded(registry)), guard.Policy(self.cfg).skills)
            b.check(self.root, self.cfg, preflight=False)

    def test_bad_inbox_shapes(self):
        self.target.mkdir()
        self.assertNotIn('topicInbox', b.read_config(self.config))
        self.target.rmdir()
        os.link(self.spec, self.target)
        self.assertNotIn('topicInbox', b.read_config(self.config))
        self.target.unlink()
        self.target.parent.rmdir()
        self.target.parent.symlink_to(self.workspace)
        self.assertNotIn('topicInbox', b.read_config(self.config))

    def test_inbox_degrade_and_dedup(self):
        self.target.touch(mode=0o700)
        result = self.cli('bridge.py', '--check')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('topicInbox', result.stderr)
        for _ in range(2):
            cfg = b.read_config(self.config)
            b.check(self.root, cfg, preflight=False)
            self.assertNotIn('topicInbox', cfg)
        items = list((self.root / 'outbox/now').glob('*.json'))
        self.assertEqual(len(items), 1)
        self.assertIn('topicInbox', b.load_item(items[0])['text'])

    # fb04-outbound-ops-6
    def test_version_service_blocks_reader_and_supervisor(self):
        with patch.dict(os.environ, FAKE_VERSION='2.1.294'):
            for _ in range(2):
                b.check(self.root, self.cfg, preflight=False)
            self.assertEqual(self.bridge.ask('chat', 'https://example.invalid/'), b.VERSION_HELP)
        self.assertFalse(self.calls('claude'))
        self.assertEqual(len(list((self.root / 'outbox/now').glob('*.json'))), 1)
        self.assertEqual(self.bridge.claude, os.environ['WB_CLAUDE'])

    def test_installer_path_and_order(self):
        script = (b.BASE / 'install.sh').read_text()
        self.assertIn('PATH="$service_path" command -v claude', script)
        self.assertIn('export WB_CLAUDE', script)
        self.assertLess(script.index('--check --no-lock'), script.index('stop_bridges'))
        self.assertLess(script.index('stop_bridges'), script.rindex('--check'))

    # fb04-outbound-ops-7
    def test_no_lock_still_strict(self):
        before = (self.root / 'protected.json').stat().st_ino
        with b.instance(self.root):
            result = self.cli('bridge.py', '--check', '--no-lock')
            self.assertEqual(result.returncode, 0)
            self.assertIn('构建耗时', result.stdout)
            self.assertEqual((self.root / 'protected.json').stat().st_ino, before)
            cfg = json.loads(self.config.read_text())
            gone = str(self.home / 'gone')
            cfg['readRoots'].append(gone)
            self.config.write_text(json.dumps(cfg))
            result = self.cli('bridge.py', '--check', '--no-lock')
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(gone, result.stderr)
        self.assertNotEqual(self.cli('bridge.py', '--no-lock').returncode, 0)

    def test_pin_only_present(self):
        (self.workspace / '项目清单.md').unlink()
        self.assertEqual(self.cli('bridge.py', '--pin').returncode, 0)
        self.assertEqual(list(json.loads(self.config.read_text())['pins']), ['CLAUDE.md'])

    # fb04-outbound-ops-8
    def test_add_dir_after_removal(self):
        path = self.home / 'top'
        path.mkdir()
        self.cfg['readRoots'].append(str(path))
        b.check(self.root, self.cfg, preflight=False)
        path.rmdir()
        self.cfg['readRoots'].extend([str(self.home / 'fake-claude'), '/', str(self.home), str(self.spec)])
        args = b.claude_args('claude', self.cfg)
        dirs = args[args.index('--add-dir')+1:args.index('--append-system-prompt')]
        self.assertIn(str(self.project), dirs)
        for excluded in (str(self.home), '/', str(path)):
            self.assertNotIn(excluded, dirs)
