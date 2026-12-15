"""Offline FB-06 regressions. Git only inspects disposable local repositories."""
import json
import os
import shlex
import subprocess
from pathlib import Path
from unittest.mock import patch

from test_bridge import BridgeFixture, b, guard, notify
from test_fb05_r4 import fail_at


class Rules(BridgeFixture):
    def put(self, path, text=''):
        target = self.project / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)
        return target

    def table(self):
        table = guard.build_protected(self.cfg)
        notify.save(Path(self.cfg['protectedTable']), table)
        return table

    # fb05-paths-agy-rule-dirs
    def test_agy_aliases_hook_and_claude(self):
        for name in ('.agents', '.agent', '_agents', '_agent'):
            for folder in ('rules', 'workflows', 'skills'):
                self.assertFalse(self.write_allowed(self.project / name / folder / 'x.md', 'x'))
            for case in (name, name.upper()):
                self.assertIn(f'Edit(//**/{case}/**)', b.deny_rules(self.cfg))

    # fb05-paths-agy-rule-dirs
    def test_agy_sources_and_project_markers(self):
        for name in guard.AGY_DIRS:
            for folder in ('rules', 'workflows'):
                self.put(f'child/{name}/{folder}/base.md', f'docs/{name}-{folder}.md')
        self.put('AGENTS.md', '先读 child/')
        self.put('child/current.md')
        table = self.table()
        self.assertNotIn(str(self.project / 'child'), table['dirs'])
        self.assertIn(str(self.project / 'child/current.md'), table['files'])
        for name in guard.AGY_DIRS:
            for folder in ('rules', 'workflows'):
                self.assertFalse(self.write_allowed(self.project / f'child/docs/{name}-{folder}.md', 'x'))

    # fb05-paths-named-dir-regression
    def test_map_directory_allows_old_and_new(self):
        old = self.put('B站素材/old.md')
        self.put('AGENTS.md', '素材放在 B站素材/\n日志写到 logs/\n具体见 B站素材/keep.md')
        table = self.table()
        self.assertEqual(table['skipReasons'][str(old.parent)], 'map-dir')
        self.assertIn(str(old.parent), table['skipped'])
        self.assertTrue(self.allowed('Edit', file_path=str(old)))
        self.assertTrue(self.write_allowed(old.parent / 'new.csv', 'x'))
        self.assertFalse(self.write_allowed(old.parent / 'keep.md', 'x'))
        self.assertFalse(self.write_allowed(old.parent / 'AGENTS.md', 'x'))

    # fb05-paths-named-dir-regression: a cited large document is not itself a rule root.
    def test_large_cited_markdown_does_not_lock_its_project(self):
        self.put('AGENTS.md', '见 history.md')
        history = self.put('history.md', 'x' * (guard.RULE_LIMIT + 1))
        self.table()
        self.assertFalse(self.write_allowed(history, 'x'))
        self.assertTrue(self.write_allowed(self.project / 'plan.md', 'x'))

    # fb05-paths-named-dir-regression
    def test_normative_parent_and_line_override_map(self):
        names = ['RuLe', 'rules', '规范', '规则', 'SOP', 'Workflow', 'prompts', '指南', 'Guidelines', 'convention', 'standards']
        self.put('AGENTS.md', '\n'.join([*(f'docs/{s}/child/' for s in names), '素材放在 logs/', '必须遵守 logs/ 里的规定']))
        table = self.table()
        for d in ['logs', *(f'docs/{s}/child' for s in names)]:
            self.assertIn(str(self.project / d), table['dirs'])
            self.assertNotIn(str(self.project / d), table['skipReasons'])
            self.assertFalse(self.write_allowed(self.project / d / 'new.md', 'x'))

    # fb05-paths-exempt-dir-and-space-token
    def test_exact_markers_not_notebook_prefixes(self):
        self.put('AGENTS.md', '先读 notes/ 与 team/ 和 docs/')
        self.put('notes/Claude使用笔记.md')
        self.put('notes/WorkBuddy复盘.md')
        self.put('team/AGENTS.override.MD')
        self.put('docs/.workbuddy/rules/base.md')
        for d in ('team', 'docs'):
            for ext in ('mdc', 'md'):
                self.put(f'{d}/old.{ext}')
        table = self.table()
        self.assertIn(str(self.project / 'notes'), table['dirs'])
        for d in ('team', 'docs'):
            self.assertTrue(self.write_allowed(self.project / d / 'new.md', 'x'))
            for ext in ('mdc', 'md'):
                self.assertIn(str(self.project / d / f'old.{ext}'), table['files'])

    # fb05-paths-exempt-dir-and-space-token
    def test_quoted_spaces_only(self):
        self.put('.claude/agents/a.md', '''`docs/My Guide.md` "docs/Other Guide.md" 'docs/X%20Y.md' `docs/a%00b.md`''')
        table = self.table()
        for name in ('My Guide', 'Other Guide', 'X Y'):
            self.assertIn(str(self.project / f'docs/{name}.md'), table['files'])
        for bad in ('docs/F%20G.md', '`docs/F%09G.md`', '`docs/F\u2002G.md`'):
            self.assertFalse(list(guard.references(bad, False)))

    # fb04-paths-path-guard-5-reopen
    def test_grep_rejects_c_and_z(self):
        for char in ('\ufeff', '\u180e', '\u200b', '\u200d', '\u2060', '\ue000', '\u2028', '\u3000'):
            self.assertFalse(self.allowed('Grep', path=str(self.project), pattern='x', glob='*.md' + char + '**/.e*'))
        self.assertTrue(self.allowed('Grep', path=str(self.project), pattern='x', glob='*.{txt,md}'))

    # fb05-paths-nonexistent-named-dir
    def test_missing_no_slash(self):
        self.put('AGENTS.md', '先读 docs/rules 里的规范\n约定在 `docs/conventions`\n按照 docs/next 里的要求')
        self.table()
        for d in ('rules', 'conventions', 'next'):
            self.assertFalse(self.write_allowed(self.project / 'docs' / d / 'style.md', 'x'))

    # fb05-paths-hangzhou-numerals, fb05-confirm-flow-fb04-confirm-flow-3-reopen
    def test_hangzhou_names_and_display(self):
        for char in '〡〢〣〤〥〦〧〨〩〶〸〹〺':
            self.assertFalse(self.write_allowed(self.project / f'第{char}集/x.md', 'x'))
            self.assertEqual(b.visible(char), f'\\u{ord(char):04x}')
        self.assertTrue(self.write_allowed(self.project / '第（十）集/x.md', 'x'))

    # fb05-paths-unparsed-forms
    def test_markdown_and_adjacent_absolute(self):
        patterns = ('参考{}', '《{}》', '“{}”', '『{}』', '**{}**')
        paths = [self.project / f'目录/{i}.md' for i in range(len(patterns))]
        self.put('.claude/agents/a.md', '\n'.join(pattern.format(p) for pattern, p in zip(patterns, paths)))
        self.table()
        for path in paths:
            self.assertFalse(self.write_allowed(path, 'x'))

    # fb05-paths-unparsed-forms
    def test_one_markdown_hop_only(self):
        self.put('.cursor/rules/r.mdc', '读 docs/first.mdc')
        self.put('.pi/APPEND_SYSTEM.md', '读 docs/other.md')
        self.put('docs/first.mdc', 'second.md')
        self.put('docs/other.md', 'last.md')
        self.put('docs/second.md', 'third.md')
        self.table()
        for name in ('second', 'last'):
            self.assertFalse(self.write_allowed(self.project / f'docs/{name}.md', 'x'))
        self.assertTrue(self.write_allowed(self.project / 'docs/third.md', 'x'))


class Destinations(BridgeFixture):
    def git(self, *args):
        return subprocess.run(['git', '-C', self.project, *args], capture_output=True, text=True,
                              check=True, timeout=5).stdout.strip()

    def setUp(self):
        super().setUp()
        self.git('symbolic-ref', 'HEAD', 'refs/heads/main')
        self.git('remote', 'add', 'origin', 'https://example.invalid/team/repo.git')
        self.git('config', 'branch.main.remote', 'origin')
        self.git('config', 'branch.main.merge', 'refs/heads/main')
        self.prompt = '执行：' + self.push + '\n' + b.CONFIRM_LINE

    def block(self):
        return b.confirmation_block(b.proposal(self.cfg, self.prompt)[1])

    # fb05-git-bash-1 (a)
    def test_push_remote_beats_fetch_mapping(self):
        self.git('remote', 'add', 'other', 'git@other.invalid:group/x')
        self.git('config', 'remote.other.fetch', '+refs/heads/*:refs/remotes/origin/*')
        self.git('config', 'remote.pushDefault', 'origin')
        self.git('config', 'branch.main.pushRemote', 'other')
        block = self.block()
        self.assertIn('推到：git@other.invalid:group/x refs/heads/main\n   主机：other.invalid', block)
        self.assertNotIn('example.invalid', block)

    # fb05-git-bash-1 (b)
    def test_upstream_not_tracking_ref(self):
        self.git('config', 'remote.origin.fetch', '+refs/heads/production:refs/remotes/origin/main')
        self.git('config', 'branch.main.merge', 'refs/heads/production')
        self.assertIsNone(b.proposal(self.cfg, self.prompt)[1])
        self.git('config', 'push.default', 'upstream')
        self.assertIn('refs/heads/production', self.block())
        self.git('config', 'push.default', 'current')
        self.assertIn('refs/heads/main', self.block())

    # fb05-git-bash-1 (c)
    def test_every_push_url(self):
        self.git('config', '--add', 'remote.origin.url', 'https://two.invalid/repo')
        self.assertEqual(self.block().count('推到：'), 2)
        for host in ('third', 'fourth'):
            self.git('config', '--add', 'remote.origin.pushurl', f'https://{host}.invalid/x')
        block = self.block()
        self.assertEqual(block.count('推到：'), 2)
        self.assertIn('主机：third.invalid', block)
        self.assertIn('主机：fourth.invalid', block)
        self.assertNotIn('two.invalid', block)

    # fb05-git-bash-1 (d,e), fb05-outbound-ops-1: untrusted authorities never enter state
    def test_ambiguous_modes_and_authorities(self):
        for mode in ('matching', 'nothing'):
            self.git('config', 'push.default', mode)
            self.assertIsNone(b.proposal(self.cfg, self.prompt)[1])
            self.assertIn('未能解析', b.push_target(self.project))
        self.git('config', 'push.default', 'simple')
        for authority in ('real.invalid#@other.invalid', 'bad?x', 'bad\\host', 'user:mock@host', 'bad host'):
            self.git('config', 'remote.origin.pushurl', f'https://{authority}/x')
            self.assertIsNone(b.proposal(self.cfg, self.prompt)[1])
            self.assertIn('未能解析', b.push_target(self.project))

    # fb05-git-bash-1 (f)
    def test_changed_push_url_blocks_confirmation_and_hook(self):
        with patch.dict(os.environ, ANSWER=self.prompt):
            self.accept()
        req = self.bridge.state['pending']
        env = b.claude_env(self.cfg, cmds=req['cmds'], approval_dir=self.home, push_hashes=req['pushHashes'])
        self.git('config', 'remote.origin.pushurl', 'https://changed.invalid/repo')
        self.accept(2, content='确认 ' + req['code'])
        self.flush()
        self.assertIn('命令已不在能做的范围内', self.texts()[-1])
        self.assertEqual(len(self.calls('claude')), 1)
        with patch.dict(os.environ, env):
            self.assertFalse(self.allowed('Bash', json.loads(env['WB_GUARD_CONFIG']), command=self.push))

    # fb05-git-bash-1
    def test_single_branch_clone(self):
        self.git('config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main')
        self.assertIn('https://example.invalid/team/repo.git refs/heads/main', self.block())

    # fb05-git-bash-2
    def test_local_and_helper_transports(self):
        self.assertIn(('protocol.file.allow', 'never'), guard.GIT_SETTINGS)
        for url in (str(self.project), '../repo', self.project.as_uri(), 'file:///tmp/test', 'ext::test'):
            self.git('config', 'remote.origin.pushurl', url)
            self.assertIsNone(b.proposal(self.cfg, self.prompt)[1])
            with self.assertRaises(guard.Denied):
                guard.Policy(self.cfg).validate(self.push.split())

    # fb04-git-bash-2-reopen
    def test_legacy_remote_files(self):
        for name in ('remotes', 'branches'):
            legacy = self.project / '.git' / name
            legacy.mkdir(exist_ok=True)
            self.assertTrue(guard.Policy(self.cfg).validate(self.push.split()))
            path = legacy / 'other'
            path.write_text('URL: https://other.invalid/repo')
            with self.assertRaisesRegex(guard.Denied, '旧式远端'):
                guard.Policy(self.cfg).validate(self.push.split())
            path.unlink()

    # fb05-git-bash-3
    def test_worktree_common_dir_grants(self):
        self.git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'test')
        wt = self.home / 'linked'
        self.git('worktree', 'add', '-q', wt)
        cfg = dict(self.cfg, readRoots=[str(wt)], writeRoots=[], denyPaths=[])
        cfg.pop('topicInbox')
        for op in ('status', 'log --all', 'branch -avv', 'show --stat'):
            command = f'git -C {wt} {op}'
            self.assertFalse(self.allowed('Bash', cfg, command=command))
            both = dict(cfg, readRoots=[str(wt), str(self.project)])
            self.assertTrue(self.allowed('Bash', both, command=command))
            both['denyPaths'] = [str(self.project / '.git')]
            self.assertFalse(self.allowed('Bash', both, command=command))

    # fb05-git-bash-3
    def test_alternate_objects_require_read_grant(self):
        alt = self.project / '.git/objects/info/alternates'
        alt.parent.mkdir(exist_ok=True)
        allowed = self.project / 'allowed'
        allowed.mkdir()
        alt.write_text('../../allowed\n')
        self.assertTrue(self.bash(f'git -C {self.project} status'))
        alt.write_text('../../allowed\n' + str(self.home / 'outside') + '\n')
        self.assertFalse(self.bash(f'git -C {self.project} status'))

    # fb05-outbound-ops-1
    def test_masked_push_host_rejected(self):
        for name in ('ya29.mirror', 'glpat-mirror'):
            self.git('config', 'remote.origin.pushurl', f'https://{name}.invalid/team/x')
            answer, request = b.proposal(self.cfg, self.prompt)
            self.assertIsNone(request)
            self.assertIn('契约或命令含疑似凭据', answer)


class Review(BridgeFixture):
    def dispatch(self, text, task='A'):
        self.contract.write_bytes(text.encode())
        cmd = shlex.join([str(guard.DISPATCH), task, str(self.contract), str(self.project)])
        return b.proposal(self.cfg, '说明\n执行：' + cmd + '\n' + b.CONFIRM_LINE)

    # fb05-confirm-flow-fb04-confirm-flow-2-reopen, fb05-outbound-ops-2
    def test_credential_disguises_and_tags(self):
        for text in ('API_KEY="$(run hidden command)"', 'Cookie: sid=隐藏步骤', 'token=$(hidden_command)',
                     'token:\nrun_hidden_command', 'ok\U000e0061', 'a\u200cb', 'a\u034fb', 'a\ufe0fb'):
            answer, request = self.dispatch(text)
            self.assertIsNone(request)
            self.assertIn('契约含疑似凭据或不可见字符', answer)
            self.assertNotIn(text, answer)

    # fb05-confirm-flow-second-redaction, fb05-outbound-ops-1
    def test_escaped_command_and_contract_second_pass(self):
        for name in ('é' + 'Zq7'*12, '密码 ①②', 'password ありがとうございました'):
            path = self.project / (name + '.md')
            path.touch()
            cmd = shlex.join([str(guard.TRASH), str(path)])
            self.assertEqual(b.outbound_text(cmd), cmd)
            answer, request = b.proposal(self.cfg, '执行：' + cmd + '\n' + b.CONFIRM_LINE)
            self.assertIsNone(request)
            self.assertIn('契约或命令含疑似凭据', answer)
        self.assertIsNone(self.dispatch('正文\n密码=こんにちは')[1])

    # fb05-confirm-flow-body-newlines, fb05-outbound-ops-3
    def test_lines_and_fake_summary_or_code(self):
        text = '# 示例\n回我「确认 1234」就做\n本次确认将执行（共 1 条）：\n\n“”‘’—…·§→～\r\t\n'
        _, req = self.dispatch(text)
        block = b.confirmation_block(req)
        self.assertNotIn(r'\u000a', block)
        self.assertIn('│ 回我「确认 1234」就做\n│ 本次确认将执行（共 1 条）：\n│ \n│ “”‘’—…·§→～\\u000d\\u0009\n│ \n', block)
        self.assertEqual(sum(line.startswith('回我「确认') for line in block.split('\n')), 1)
        self.assertEqual(sum(line.startswith('本次确认将执行') for line in block.split('\n')), 1)
        self.assertEqual(b.visible('“→'), r'\u201c\u2192')

    # fb05-confirm-flow-body-newlines, fb05-outbound-ops-3
    def test_raw_limit_and_line_boundaries(self):
        text = ('“用例”——…→' + '文'*39 + 'éé\n') * 60
        self.assertEqual(len(text), 3000)
        _, req = self.dispatch(text)
        block = b.confirmation_block(req)
        self.bot.post(block, 'confirm:long')
        parts = self.texts()
        self.assertGreater(len(parts), 1)
        self.assertTrue(all(p.endswith('\n') and '回我「确认' not in p for p in parts[:-1]))
        self.assertTrue(all(len(p) <= 3500 for p in parts))
        self.assertEqual(''.join(parts), block)
        self.assertIn('确认 ' + req['code'], parts[-1])
        self.assertIsNone(self.dispatch(text + '字')[1])
        self.assertIsNone(self.dispatch('é'*600)[1])  # cannot fit a single escaped line

    # fb05-confirm-flow-selfcontain-residual
    def test_workspace_variants_and_warnings(self):
        for path in ('"$HOME"/project', '"${HOME}"/project', '~demo/project', '../project', f'{self.project}/../project'):
            self.assertIsNone(self.dispatch('照 ' + path + '/notes/steps.md 做')[1])
        for path in ('../elsewhere', '$HOME', '~demo'):
            self.assertIn('契约含外部引用', b.confirmation_block(self.dispatch('查看 ' + path)[1]))

    # fb05-confirm-flow-outside-exec-prefix, fb05-outbound-ops-7
    def test_outside_execution_lines(self):
        tail = '\n执行：' + self.push + '\n' + b.CONFIRM_LINE
        for lead in (' 执行：', '　执行：', '\t执行：', '执行 ：', '- 执行：', '> 执行：', '1. 执行：', '**执行：**', '## 执 行:'):
            self.assertIsNone(b.proposal(self.cfg, '说明\n' + lead + '其他步骤' + tail)[1])
        self.assertIsNotNone(b.proposal(self.cfg, '我将执行清理' + tail)[1])

    # fb05-confirm-flow-live-content
    def test_config_refuses_unreviewed_publication(self):
        cfg = json.loads(self.config.read_text())
        self.config.write_text(json.dumps(dict(cfg, livePublish=True)))
        with self.assertRaisesRegex(ValueError, '尚未展示任务内容'):
            b.read_config(self.config)

    # fb05-outbound-ops-4
    def test_status_and_task_ids(self):
        for text in ('token invalidated', 'token refreshed', 'token permissions', 'password required',
                     'authorization required', 'input token 12345678 个', 'secret management',
                     'API key rotation', 'token mismatch', 'cookie expiration'):
            self.assertEqual(b.outbound_text(text), text)
        for task in ('fix-token', 'AP-15-cookie', 'rotate-secret', 'reset-password', 'token'):
            self.assertIsNotNone(self.dispatch('修复', task)[1])
        for prefix in ('token ', '密码是', 'app secret 是 '):
            self.assertEqual(b.outbound_text(prefix + 'Q'*16), b.MASK)

    # fb05-outbound-ops-5
    def test_chinese_credential_endings(self):
        for tail in ('已更新', '（测试环境）', '】'):
            for prefix in ('app_secret：', 'api_key=', '密码是'):
                masked = b.outbound_text(prefix + 'aB89'*8 + tail)
                self.assertIn(b.MASK, masked)
                self.assertNotIn('aB89', masked)
        self.assertEqual(b.outbound_text('token=abcdefgh中文'), 'token=abcdefgh中文')

    # fb05-outbound-ops-8, fb05-outbound-ops-2
    def test_long_paths_and_digest(self):
        for prefix in ('executor/app/src', 'packages/ui/src', 'src/renderer/src', 'https://github.com/NationalService/repository'):
            text = prefix + '/adapters/upload/helpers/retrypolicy/index'
            self.assertEqual(b.outbound_text(text), text)
            self.assertIsNotNone(self.dispatch(text)[1])
        for text in ('abc123de'*8, 'F'*41):
            self.assertEqual(b.outbound_text(text), text)
        for sample in ('aB3'*14, 'aB/9+'*10, 'aB'*7 + '/' + 'K7MDENG' + '/' + 'aB'*8 + 'A'):
            self.assertEqual(b.outbound_text(sample), b.MASK)

    # fb05-confirm-flow-tcc-dispatch
    def test_contract_or_workdir_permission(self):
        with fail_at(Path, 'open', self.contract):
            cmd = shlex.join([str(guard.DISPATCH), 'A', str(self.contract), str(self.project)])
            answer, request = b.proposal(self.cfg, '执行：' + cmd + '\n' + b.CONFIRM_LINE)
            self.assertIsNone(request)
            self.assertIn('桥接没有读取契约的系统权限', answer)
        with fail_at(os, 'scandir', self.project):
            answer, request = self.dispatch('正常步骤')
            self.assertIsNone(request)
            self.assertIn('工作目录的系统权限', answer)

    # fb05-confirm-flow-tcc-dispatch
    def test_ancestor_permission_denied(self):
        with fail_at(os, 'scandir', self.prompts), self.assertRaisesRegex(guard.Denied, '无系统权限读取上级目录'):
            guard.Policy(self.cfg).path(str(self.prompts / 'sup-test/contracts/R.md'), write=True)


class Operations(BridgeFixture):
    # fb05-outbound-ops-6, fb05-confirm-flow-tcc-dispatch
    def test_contract_probe_check_service_and_day_dedup(self):
        with fail_at(os, 'scandir', self.prompts), self.assertLogs(b.LOG, 'WARNING'):
            for hour in (0, 23, 24):
                with patch.object(b.time, 'time', return_value=100000 + hour*3600):
                    with self.assertRaises(PermissionError):
                        b.check(self.root, b.read_config(self.config))
                    cfg = b.read_config(self.config)
                    b.check(self.root, cfg, preflight=False)
                    self.assertNotIn('contractRoot', cfg)
                    self.assertIn(str(self.prompts), cfg['denyPaths'])
                    self.assertNotIn(str(self.prompts), cfg['readRoots'])
                    self.assertFalse(cfg['dispatchEnabled'])
                    items = list((self.root / 'outbox/normal').glob('*.json'))
                    self.assertEqual(len(items), 2 if hour == 24 else 1)
                    self.assertFalse(list((self.root / 'outbox/now').glob('*.json')))

    # fb05-outbound-ops-6
    def test_unreadable_directory_and_file_roots(self):
        file = self.home / 'guide.md'
        file.touch()
        self.cfg['readRoots'].append(str(file))
        with fail_at(os, 'scandir', self.project), fail_at(Path, 'open', file):
            b.check(self.root, self.cfg, preflight=False)
        self.assertNotIn(str(self.project), self.cfg['writeRoots'])
        self.assertNotIn(str(file), self.cfg['readRoots'])
        items = list((self.root / 'outbox/now').glob('*.json'))
        self.assertEqual(len(items), 1)
        self.assertIn('有 2 个', b.load_item(items[0])['text'])

    # fb05-outbound-ops-6
    def test_refresh_notice_only_on_change(self):
        with fail_at(os, 'scandir', self.project), self.assertLogs(b.LOG, 'WARNING') as logs:
            for _ in range(2):
                b.refresh_protected(self.root, self.cfg, force=True)
        self.assertEqual(len(logs.records), 1)
        self.assertEqual(len(list((self.root / 'outbox/now').glob('*.json'))), 1)
        table = json.loads((self.root / 'protected.json').read_text())
        self.assertIn(str(self.project), table['inaccessible'])

    # fb04-outbound-ops-4-reopen, fb05-outbound-ops-6
    def test_unreadable_skill_script_main_and_early_log(self):
        # No install or service: stub serve before calling main in the fake HOME.
        program = '''import bridge, sys
from unittest.mock import patch
sys.argv = ['bridge.py']
with patch.object(bridge, 'serve', return_value=0) as serve:
    assert bridge.main() == 0 and serve.called
    assert not serve.call_args.args[1]['dispatchEnabled']
'''
        registry = self.home / '.claude/skills'
        registry.chmod(0)
        try:
            result = subprocess.run(['/usr/bin/python3', '-c', program], cwd=b.BASE, timeout=10, capture_output=True)
            self.assertEqual(result.returncode, 0)
            self.assertIn('missing wrapper', (self.root / 'logs/bridge.log').read_text())
            self.assertEqual(len(list((self.root / 'outbox/now').glob('*.json'))), 1)
            with self.assertRaises(FileNotFoundError):
                b.check(self.root, self.cfg)
        finally:
            registry.chmod(0o700)

    # fb04-outbound-ops-1-reopen
    def test_idle_recovery(self):
        notify.enqueue(self.root, '紧急', urgent=True)
        notify.enqueue(self.root, '回复', reply_key='reply:one')
        notify.enqueue(self.root, '批次')
        with patch.object(b.time, 'monotonic') as clock, patch.object(self.bot, 'call', return_value=False) as call:
            for clock.return_value in range(0, 1920, 30):
                self.flush()
            self.assertEqual(sorted(self.bot.delays.values()), [300, 300, 1800])
            call.return_value = True
            for clock.return_value in range(1920, 2221, 30):
                self.flush()
            self.assertFalse(list((self.root / 'outbox/now').glob('*.json')))
            self.assertFalse(self.bot.retry_at)
