"""FB-04 regression tests: isolated HOME, local throwaway Git repos and fake CLIs."""
import fnmatch
import hashlib
import json
import os
import plistlib
import shlex
import subprocess
import threading
from unittest.mock import patch

from test_bridge import BridgeFixture, actions, b, guard, notify


class Paths(BridgeFixture):
    def hook(self, tool, **args):
        result = subprocess.run(['/usr/bin/python3', '-I', b.BASE / 'guard.py'],
                                input=json.dumps(dict(tool_name=tool, tool_input=args)),
                                text=True, capture_output=True, timeout=5, env=b.claude_env(self.cfg))
        return result.returncode

    # fb03-paths-path-guard-4-reopen
    def test_rule_variants_hook_exit(self):
        for name in ('AGENTS.override.md', 'AGENTS.MD', 'CLAUDE.MD', 'gemini.md', 'Skill.md',
                     'x/.pi/APPEND_SYSTEM.md', 'x/.Codex/a.md', 'Ａｇｅｎｔｓ.local.txt'):
            self.assertEqual(self.hook('Write', file_path=str(self.project / name), content='x'), 2, name)
        self.assertEqual(self.hook('Write', file_path=str(self.project / 'plan.md'), content='x'), 0)

    def test_rule_prefixes_and_dirs(self):
        for prefix in guard.RULE_PREFIXES:
            self.assertFalse(self.write_allowed(self.project / (prefix.upper() + '-doc.csv'), 'x'))
        for directory in guard.RULE_DIRS:
            self.assertFalse(self.write_allowed(self.project / directory.swapcase() / 'a.txt', 'x'))
        rules = b.deny_rules(self.cfg)
        for name in ('AGENTS.override.md', 'CLAUDE.MD', 'agents.md', '.pi/**', '.CODEX/**'):
            self.assertIn('Edit(//**/' + name + ')', rules)

    # fb03-paths-2
    def test_skill_ancestor(self):
        skill = self.project / 'skills/s1'
        skill.mkdir(parents=True)
        (skill / 'sKiLL.md').touch()
        for name in ('references/a.md', '经验/b.md'):
            self.assertFalse(self.write_allowed(skill / name, 'x'))
            self.assertTrue(self.allowed('Read', file_path=str(skill / name)))

    def test_registered_skill_realpaths(self):
        for i, folder in enumerate(guard.SKILL_ROOTS):
            real = self.project / str(i)
            real.mkdir()
            registry = self.home / folder
            registry.mkdir(parents=True, exist_ok=True)
            (registry / 'link').symlink_to(real)
            self.assertFalse(self.write_allowed(real / 'refs/a.md', 'x'))
            self.assertTrue(self.allowed('Read', file_path=str(real / 'a.md')))

    # fb03-paths-injection-autonomy-4-reopen
    def test_relative_named_document(self):
        (self.project / 'AGENTS.md').write_text('先读 ./docs/ARCHITECTURE.md')
        (self.project / 'CLAUDE.local.md').write_text('读 PLAN.md')
        for name in ('docs/architecture.md', 'PLAN.md'):
            path = str(self.project / name)
            with self.assertRaisesRegex(guard.Denied, '点名为必读'):
                guard.Policy(self.cfg).path(path, write=True)
            self.assertTrue(self.allowed('Read', file_path=path))
        self.assertTrue(self.write_allowed(self.project / 'docs/OTHER.md', 'x'))

    def test_fixed_documents_absolute_and_home(self):
        for rule in (self.role, self.workspace / '项目清单.md', self.home / '.claude/CLAUDE.md'):
            for name in (str(self.spec), '~/repo/文档.md'):
                rule.write_text(name)
                self.assertFalse(self.write_allowed(self.spec, 'x'))
                rule.write_text('')
                self.assertTrue(self.write_allowed(self.spec, 'x'))

    def test_oversize_rule_blocks_tree(self):
        (self.project / 'AGENTS.md').write_text('文档.md' + 'a' * 262144)
        b.refresh_protected(self.root, self.cfg, force=True)
        self.assertFalse(self.write_allowed(self.spec, 'x'))

    # fb03-paths-5
    def test_executable_text(self):
        for name in ('REQUIREMENTS.txt', 'py-requirements-dev.txt', 'Constraints-dev.TXT', 'CMakeLists.txt',
                     'myCrontab.md', 'runtime.txt', 'pip.conf', 'a.pth'):
            self.assertFalse(self.write_allowed(self.project / name, 'x'), name)
        for name in ('requirements*.txt', 'constraints*.txt'):
            self.assertIn(f'Edit(//**/{name})', b.deny_rules(self.cfg))
        self.assertTrue(self.write_allowed(self.project / 'requirements.md', 'x'))

    def denied_samples(self, names):
        for name in names:
            path = self.project / 'examples' / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.touch()
            for tool in ('Read', 'Write'):
                self.assertFalse(self.allowed(tool, file_path=str(path), content='x'), name)

    # fb03-paths-6
    def test_project_credentials(self):
        self.denied_samples(('app.env', '.npmrc', '.pypirc', '.netrc', '.git-credentials', '.mcp.json',
                             'settings.local.json', 'x-keys-1.json', 'x.p12', 'x.pfx', 'x.p8', 'x.jks',
                             'x.keystore', 'x.kdbx', 'accessToken.md', 'backup-2/y.md'))

    # injection-autonomy-6-reopen
    def test_copied_sessions(self):
        self.denied_samples(('accounts.json', 'models.json', 'x.har', 'x.ldb', 'x.db', 'x.sqlite', 'x.sqlite3'))
        self.denied_samples(folder + '/a.md' for folder in ('Local Storage', 'Session Storage', 'IndexedDB',
                            'leveldb', 'x_profile', 'x-profile', 'openlist', '.pi', '.codex', '.gemini', '.config'))
        self.assertIn('Read(//**/*.har)', b.deny_rules(self.cfg))

    # fb03-paths-path-guard-5-reopen
    def grep(self, pattern):
        return self.allowed('Grep', path=str(self.project), glob=pattern, pattern='test')

    def test_globs_at_root_and_nested(self):
        for parent in (self.project, self.target.parent):
            path = parent / '.env.production'
            path.touch()
            for glob in ('**/.env*', '**/.en*', '**/*.production', '*.production', '**/.[e]n?*',
                         '**/*.{production,txt}'):
                self.assertFalse(self.grep(glob), glob)
            path.unlink()

    def test_glob_scope_and_non_content_tools(self):
        self.assertTrue(self.grep('**/*.md'))
        (self.target.parent / 'creds.md').touch()
        for glob in ('**/*.md', '*.md', '选题库/**/*.md'):
            self.assertFalse(self.grep(glob))
        self.assertTrue(self.grep('other/**/*.md'))
        self.assertTrue(self.allowed('Glob', path=str(self.project), pattern='**/*.md'))
        self.assertTrue(self.allowed('Grep', path=str(self.project), type='md'))

    def test_glob_limits(self):
        for key in ('SEARCH_LIMIT', 'SEARCH_TIME'):
            with patch.object(guard, key, 0), self.assertRaisesRegex(guard.Denied, '范围太大'):
                guard.Policy(self.cfg).search('Grep', dict(path=str(self.project), glob='**/*.md'))

    def test_glob_skips_dependencies(self):
        for name in ('.git', 'node_modules'):
            (self.project / name).mkdir(exist_ok=True)
            (self.project / name / 'creds.md').touch()
        self.assertTrue(self.grep('**/*.md'))


class Commands(BridgeFixture):
    # fb03-git-bash-1
    def test_pretool_fail_closed(self):
        for reader in (True, False):
            args = b.claude_args('claude', self.cfg, reader=reader)
            hook = json.loads(args[args.index('--settings')+1])['hooks']['PreToolUse'][0]['hooks'][0]
            self.assertEqual((hook['type'], hook['onFailure'], hook['timeout']), ('command', 'block', 30))

    def test_minimum_cli_version(self):
        for version in ('2.1.294', 'unknown', '2.0.987'):
            with patch.dict(os.environ, FAKE_VERSION=version), self.assertRaises(ValueError):
                b.check_claude_version()
        with patch.dict(os.environ, FAKE_VERSION='2.1.295 (Claude Code)'):
            b.check_claude_version()

    def test_limits_before_policy(self):
        with patch.object(guard, 'Policy', side_effect=AssertionError):
            self.assertFalse(self.bash('x' * 8193))
            self.assertFalse(self.allowed('Read', file_path='字' * 342))
            self.assertFalse(self.allowed('Glob', pattern='x/' * 65 + '*.md'))
            self.assertFalse(self.bash('git -C ' + 'a/' * 65 + ' status'))
            self.assertFalse(self.bash(f'node {guard.AUTOPUB} job create --card=' + 'a/' * 65 + 'x.md'))

    # fb04-git-bash-3: Claude's wildcard spans spaces, unlike an argv check.
    def test_git_and_doc_fallback(self):
        rules = b.supervisor_rules(self.cfg)
        command = f'git -C {self.project} -c x=y status'
        self.assertTrue(any(fnmatch.fnmatchcase('Bash(' + command + ')', r) for r in rules))
        self.assertFalse(self.bash(command))
        doc = (b.BASE / 'README.md').read_text()
        for phrase in ('已知残余', '-c x=y', 'onFailure: block', 'job create *'):
            self.assertIn(phrase, doc)
        for rule in rules:
            if rule.startswith('Bash(git'):
                self.assertFalse(rule.endswith(' *)'))
                self.assertTrue(guard.git_readonly(rule[5:-1].split()[3], rule[5:-1].split()[4:]))
            if rule.startswith(('Edit(', 'Write(')):
                self.assertTrue(rule.endswith(('.md)', '.txt)', '.csv)')))
        self.assertIn('Bash(git -C * log --oneline)', rules)
        self.assertNotIn('Bash(git -C * diff)', rules)

    # fb03-git-bash-2
    def git(self, *args):
        subprocess.run(['git', '-C', self.project, *args], timeout=5, check=True, capture_output=True)

    def test_local_key_allowlist(self):
        self.git('init', '-q')
        self.assertTrue(self.bash(f'git -C {self.project} status'))
        for key in ('filter.x.clean', 'diff.x.textconv', 'gpg.program', 'core.pager', 'include.path'):
            self.git('config', '--local', key, 'dummy-test-value')
            with self.assertRaises(guard.Denied) as result:
                guard.Policy(self.cfg).validate(self.push.split())
            self.assertIn(key, str(result.exception))
            self.assertNotIn('dummy-test-value', str(result.exception))
            self.git('config', '--local', '--unset', key)

    def test_filter_attributes_and_signature_rejected_before_git_reads(self):
        self.git('init', '-q')
        (self.project / '.git/info/attributes').write_text('* filter=x\n')
        self.git('config', '--local', 'filter.x.clean', 'unused')
        for args in ('status -sb', 'diff --stat'):
            self.assertFalse(self.bash(f'git -C {self.project} {args}'))
        self.git('config', '--local', '--unset', 'filter.x.clean')
        self.git('config', '--local', 'log.showSignature', 'true')
        self.git('config', '--local', 'gpg.program', 'unused')
        for args in ('log --oneline', 'show --stat HEAD'):
            self.assertFalse(self.bash(f'git -C {self.project} {args}'))

    def test_submodule_recursion_off_in_both_environments(self):
        self.git('init', '-q')
        self.git('config', '--local', 'submodule.child.active', 'true')
        self.git('init', '-q', 'child')
        self.git('-C', 'child', 'config', '--local', 'filter.x.clean', 'unused')
        with patch.object(guard.subprocess, 'run', wraps=subprocess.run) as run:
            self.assertTrue(self.bash(f'git -C {self.project} status'))
        for env in (run.call_args.kwargs['env'], b.claude_env(self.cfg)):
            self.assertEqual(env['GIT_CONFIG_KEY_3'], 'diff.ignoreSubmodules')
            self.assertEqual(env['GIT_CONFIG_VALUE_3'], 'all')
        self.assertFalse(self.bash(f'git -C {self.project}/child status'))

    def test_worktree_keys(self):
        self.git('init', '-q')
        self.git('config', '--local', 'extensions.worktreeConfig', 'true')
        self.assertTrue(self.bash(f'git -C {self.project} status'))
        self.git('config', '--worktree', 'core.pager', 'dummy')
        self.assertFalse(self.bash(f'git -C {self.project} status'))

    def test_preflight_timeout_and_environment(self):
        with patch.object(guard.subprocess, 'run', side_effect=subprocess.TimeoutExpired([], 5)) as run:
            self.assertFalse(self.bash(f'git -C {self.project} status'))
        kwargs = run.call_args.kwargs
        self.assertEqual(kwargs['timeout'], 5)
        def config(env):
            return {k:v for k,v in env.items() if k.startswith('GIT_CONFIG_')}
        self.assertEqual(config(kwargs['env']), config(b.claude_env(self.cfg)))
        self.assertEqual(kwargs['env']['GIT_CONFIG_KEY_3'], 'diff.ignoreSubmodules')
        self.assertEqual(kwargs['env']['GIT_CONFIG_KEY_4'], 'log.showSignature')


class Confirmation(BridgeFixture):
    def dispatch_cmd(self):
        return [str(guard.DISPATCH), 'A', str(self.contract), str(self.project)]

    def propose(self, *commands):
        return b.proposal(self.cfg, '\n'.join(['说明', *('执行：' + c for c in commands), b.CONFIRM_LINE]))

    def dispatch(self):
        cmd = self.dispatch_cmd()
        digest = hashlib.sha256(self.contract.read_bytes()).hexdigest()
        policy = guard.Policy(dict(self.cfg, contractHashes={guard.command_id(cmd): digest}))
        with patch.dict(os.environ, WB_CONFIRMED_CMDS=json.dumps([cmd])), patch('builtins.print'), \
                patch.object(actions.subprocess, 'Popen') as spawn:
            actions.dispatch(policy, cmd[1:])
            return spawn.call_args.args[0][5]

    # fb03-paths-path-guard-4-reopen
    def test_parent_override_stops_dispatch(self):
        (self.home / 'AGENTS.override.md').touch()
        with self.assertRaisesRegex(guard.Denied, 'AGENTS.override.md'):
            self.dispatch()

    def test_pi_system_in_parent(self):
        for name in ('SYSTEM.md', 'Append_System.MD'):
            path = self.home / '.Pi' / name
            path.parent.mkdir(exist_ok=True)
            path.touch()
            with self.assertRaisesRegex(guard.Denied, name):
                actions.check_context(self.project)
            path.unlink()

    # fb03-confirm-flow-1
    def test_disjoint_command_blocks(self):
        answer, req = self.propose(self.push + '\n' + '日志'*3000, self.push)
        self.assertIsNone(req)
        self.assertIn('命令要紧贴', answer)
        self.assertIsNone(self.propose(self.push + '\n')[1])

    def test_count_and_length(self):
        self.assertIsNone(self.propose(*([self.push] * 6))[1])
        self.assertEqual(self.propose(*([self.push] * 5))[1]['cmds'], [self.push.split()])
        self.assertIsNone(self.propose(self.push.ljust(501))[1])
        self.assertIsNotNone(self.propose(self.push.ljust(500))[1])

    def test_canonical_dispatch_block(self):
        self.contract.write_text('intro\n# 标题\n# 忽略')
        cmd = self.dispatch_cmd()
        _, req = self.propose(shlex.join(cmd))
        block = b.confirmation_block(req)
        self.assertIn('1. ' + shlex.join(cmd), block)
        self.assertIn(hashlib.sha256(self.contract.read_bytes()).hexdigest()[:8], block)
        self.assertIn('契约首行（主管所写）：intro', block)
        self.assertIn('忽略', block)
        self.assertIn(r'中文\u0410\u03b1', b.visible('中文Аα'))

    # fb03-confirm-flow-2
    def request(self):
        with patch.dict(os.environ, ANSWER='字'*4000 + '\n执行：' + self.push + '\n' + b.CONFIRM_LINE), \
                patch.object(b.secrets, 'randbelow', return_value=42):
            self.accept()
        item = self.bridge.state['pending']
        self.assertEqual(item['code'], '0042')
        return b.confirmation_block(item)

    def test_confirmation_separate_not_segmented(self):
        block = self.request()
        items = sorted((self.root / 'outbox/now').glob('*.json'))
        self.assertEqual(len(items), 2)
        self.assertNotIn('确认 0042', b.load_item(items[0])['text'])
        self.assertEqual(b.load_item(items[1])['text'], block)
        with patch.object(b, 'segments', wraps=b.segments) as split:
            self.flush()
            self.assertEqual(split.call_count, 1)
        self.assertEqual(self.texts()[-1], block)

    def test_bare_resends_code_and_correct_only_once(self):
        block = self.request()
        expires = self.bridge.state['pending']['expires']
        self.accept(2, content=' 确 认 ')
        self.assertEqual(self.bridge.state['pending']['expires'], expires)
        self.assertEqual(len(self.calls('claude')), 1)
        self.flush()
        self.assertEqual(self.texts()[-2:], [block, block])
        self.accept(3, content=' 确认 ００\t４ ２ ')
        self.accept(4, content='确认 0042')
        calls = self.calls('claude')
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[-1]['input'], '确认')
        self.assertEqual(json.loads(calls[-1]['env']['WB_CONFIRMED_CMDS']), [self.push.split()])

    def test_wrong_code_cannot_authorize(self):
        self.request()
        self.accept(2, content='确认 0043')
        self.accept(3, content='确认 0042')
        self.assertEqual(len(self.calls('claude')), 1)
        self.assertNotIn('pending', self.bridge.state)

    # fb03-confirm-flow-3
    def test_contract_ascii_both_create_and_dispatch(self):
        for name in ('t/contracts/А.md', 't/contracts/A\u034f.md', 'tоpic/contracts/A.md', '_bad/contracts/B.md'):
            path = self.prompts / name
            self.assertFalse(self.write_allowed(path, 'x'))
            path.parent.mkdir(parents=True, exist_ok=True)
            path.touch()
            cmd = self.dispatch_cmd()
            cmd[2] = str(path)
            self.assertIsNone(self.propose(shlex.join(cmd))[1])

    def test_non_ascii_contract_alias(self):
        alias = self.prompts / 'tоpic'
        alias.symlink_to(self.contract.parent.parent)
        self.assertFalse(self.write_allowed(alias / 'contracts/B.md', 'x'))
        cmd = self.dispatch_cmd()
        cmd[2] = str(alias / 'contracts/A.md')
        self.assertIsNone(self.propose(shlex.join(cmd))[1])

    def test_default_ignorable_and_marks(self):
        for char in ('\u034f', '\u20dd', '\u200b', '\u3164', '\u115f', '\ufe0f', '\U000e0100'):
            doc = self.project / ('a' + char + '.md')
            doc.touch()
            msg, req = self.propose(self.push, f'{guard.TRASH} {doc}')
            self.assertIsNone(req)
            self.assertIn('不可见', msg)

    # fb03-confirm-flow-4
    def test_contract_workspace_reference(self):
        self.contract.write_text(f'照 {self.workspace}/notes/steps.md 执行')
        msg, req = self.propose(shlex.join(self.dispatch_cmd()))
        self.assertIsNone(req)
        self.assertIn('自包含', msg)

    def test_read_only_snapshot(self):
        snapshot = self.dispatch()
        self.assertEqual(snapshot, self.root / 'pi/A/spec.md')
        self.assertEqual(snapshot.stat().st_mode & 0o777, 0o400)
        self.contract.write_text('变更')
        self.assertEqual(snapshot.read_text(), '契约')

    def test_confirmation_write_denied_and_trash_exact(self):
        cmd = [str(guard.TRASH), str(self.spec)]
        other = self.project / 'other.md'
        other.touch()
        with patch.dict(os.environ, WB_CONFIRMED_CMDS=json.dumps([cmd])):
            self.assertTrue(self.allowed('Read', file_path=str(other)))
            for tool in ('Edit', 'Write'):
                self.assertFalse(self.allowed(tool, file_path=str(other)))
            self.assertFalse(self.bash(f'{guard.TRASH} {other}'))
            self.assertTrue(self.bash(shlex.join(cmd)))
            self.assertFalse(self.bash(shlex.join(cmd)))
            self.assertFalse(self.bash(f'node {guard.AUTOPUB} job create --dry-copy'))

    # fb03-confirm-flow-5
    def test_workspace_descendant(self):
        cmd = self.dispatch_cmd()
        cmd[-1] = str(self.workspace / 'notes')
        self.assertIsNone(self.propose(shlex.join(cmd))[1])
        with patch.dict(os.environ, WB_CONFIRMED_CMDS=json.dumps([cmd])):
            self.assertFalse(self.bash(shlex.join(cmd)))


class Operations(BridgeFixture):
    # ops-reliability-1-reopen
    def test_flap_count_only_between_failures(self):
        notify.enqueue(self.root, 'test')
        path = next((self.root / 'outbox/normal').glob('*.json'))
        with patch.object(self.bot, 'post', return_value=False):
            for now in range(1, 30):
                with patch.object(b.time, 'time', return_value=now):
                    b.send_individual([path], self.bot)
                self.bot.last_ok = 1.5
        item = b.load_item(path)
        self.assertEqual((item['last_fail'], item['fails']), (29, 1))

    def test_urgent_and_reply_dead_by_age_only(self):
        with patch.object(b.time, 'time', return_value=1):
            notify.enqueue(self.root, 'urgent', urgent=True)
            notify.enqueue(self.root, 'reply', reply_key='reply:test')
        with patch.object(self.bot, 'post', return_value=False), patch.object(b, 'MAX_FAILURES', 1):
            for now in (2, 3, 86401, 86402):
                self.bot.last_ok = now - .5
                with patch.object(b.time, 'time', return_value=now):
                    self.flush()
                self.assertEqual(len(list((self.root / 'outbox/dead').glob('*.json'))), 2 if now == 86402 else 0)

    def test_backoff_cap(self):
        with patch.object(self.bot, 'call', return_value=False), patch.object(b.time, 'monotonic', return_value=0):
            for seconds in (30, 60, 120, 240, 480, 960, 1800, 1800):
                self.bot.retry_at.clear()
                self.assertFalse(self.bot.post('mock', 'k'))
                self.assertEqual(self.bot.retry_at['k'], seconds)

    # fb03-outbound-ops-1
    def test_missing_roots_and_throttled_alert(self):
        gone = str(self.home / 'gone')
        for now in (1, 21600, 21601):
            cfg = dict(self.cfg, readRoots=[*self.cfg['readRoots'], gone], writeRoots=[*self.cfg['writeRoots'], gone])
            with self.assertRaises(PermissionError):
                b.check(self.root, cfg)
            with patch.object(b.time, 'time', return_value=now):
                b.check(self.root, cfg, preflight=False)
            self.assertNotIn(gone, cfg['readRoots'])
            self.assertNotIn(gone, cfg['writeRoots'])
            items = list((self.root / 'outbox/now').glob('*.json'))
            self.assertEqual(len(items), 2 if now == 21601 else 1)
            self.assertIn('有 1 个', b.load_item(items[0])['text'])

    def test_inaccessible_root_disables_its_inbox_only(self):
        access = os.access
        with patch.object(os, 'access', side_effect=lambda p, mode: p != self.project and access(p, mode)):
            b.check(self.root, self.cfg, preflight=False)
        self.assertNotIn('topicInbox', self.cfg)
        self.assertNotIn(str(self.project), self.cfg['readRoots'])
        self.assertNotIn(str(self.project), self.cfg['writeRoots'])
        self.assertTrue(self.write_allowed('notes/a.md', 'x'))

    def test_missing_contract_disables_creation(self):
        cfg = dict(self.cfg, contractRoot=str(self.home / 'missing'))
        b.check(self.root, cfg, preflight=False)
        self.assertNotIn('contractRoot', cfg)
        self.assertTrue(self.allowed('Read', cfg, file_path=str(self.spec)))

    def test_missing_pi_script_only_disables_dispatch(self):
        self.pi_script.unlink()
        with self.assertRaises(FileNotFoundError):
            b.check(self.root, self.cfg)
        b.check(self.root, self.cfg, preflight=False)
        self.assertFalse(self.cfg['dispatchEnabled'])
        with self.assertRaisesRegex(guard.Denied, '脚本不可用'):
            guard.Policy(self.cfg).dispatch(['A', str(self.contract), str(self.project)], validate_only=True)
        self.assertTrue(self.write_allowed(self.spec, 'x'))
        self.flush()
        self.assertIn('bridge.json', self.texts()[0])

    # fb03-outbound-ops-2
    def test_normalized_key_values(self):
        for prefix, size in (('api_key：', 32), ('"app_secret": "', 32), ('AWS_SECRET_ACCESS_KEY=', 40),
                             ('secret_key=', 32), ('passwd=', 20), ('Authorization: Bearer ', 32)):
            text = prefix + 'X'*size + ('"' if prefix.endswith('"') else '')
            self.assertEqual(b.redact(text), b.MASK)
        self.assertEqual(b.redact('ghp_' + 'a'*18 + '\u200b' + 'a'*18), b.MASK)
        self.assertEqual(b.redact('Ｈ  Ｉ'), 'Ｈ  Ｉ')

    def test_prefixes_and_cookie_lines(self):
        for prefix in ('GOCSPX-', 'xapp-', 'xoxe-', 'xoxp-', 'xoxr-', 'xoxs-', 'sk_live_', 'rk_live_', 't-', 'u-'):
            self.assertEqual(b.redact(prefix + 'a'*31 + '1'), b.MASK)
        for name in ('Cookie', 'Set-Cookie'):
            self.assertEqual(b.redact(name + ': a=mock; b=mock\nnext'), b.MASK + '\nnext')

    def test_pgp(self):
        marker = '-----BEGIN ' + 'PGP PRIVATE KEY BLOCK-----'
        self.assertEqual(b.redact(marker + '\n\nQUJD\n=abcd\n' + marker.replace('BEGIN', 'END')), b.MASK)

    # fb03-outbound-ops-3
    def test_task_and_begin_without_end(self):
        text = 'task-abcdefghijklmn'
        self.assertEqual(b.redact(text), text)
        for tail in (' 开头', '\nQUJD'):
            answer = '-----BEGIN ' + 'RSA PRIVATE KEY-----' + tail + '\n执行：' + self.push + '\n' + b.CONFIRM_LINE
            self.assertIn('执行：' + self.push, b.redact(answer))
            self.assertIn(b.CONFIRM_LINE, b.redact(answer))

    def test_batch_redacts_before_join(self):
        notify.enqueue(self.root, '-----BEGIN ' + 'RSA PRIVATE KEY-----')
        notify.enqueue(self.root, 'QUJD\n下一条')
        self.flush()
        self.assertIn('QUJD\n下一条', self.texts()[0])

    def test_masked_command_feedback(self):
        text, pending = b.proposal(self.cfg, '执行：ghp_' + 'a'*36 + '\n' + b.CONFIRM_LINE)
        self.assertIn('命令里含疑似凭据', text)
        self.assertIsNone(pending)

    # fb03-outbound-ops-4
    def test_stop_between_messages_and_segments(self):
        stop = threading.Event()
        for text in ('长'*8000, '短', '短'):
            notify.enqueue(self.root, text, urgent=True)
        notify.enqueue(self.root, '普通')
        with patch.object(self.bot, 'call', side_effect=lambda args: stop.set() or True) as call:
            b.flush(self.root, self.bot, self.morning, stop)
            self.assertEqual(call.call_count, 1)
        self.assertEqual(len(list((self.root / 'outbox/now').glob('*.json'))), 3)
        self.flush()
        self.assertEqual(len(self.sent()), 6)

    def test_stop_during_batch(self):
        stop = threading.Event()
        notify.enqueue(self.root, '长'*8000)
        with patch.object(self.bot, 'call', side_effect=lambda args: stop.set() or False) as call:
            b.flush(self.root, self.bot, self.morning, stop)
            self.assertEqual(call.call_count, 1)
        self.assertFalse((self.root / 'outbox/batch/.fails').exists())
        self.assertTrue((self.root / 'outbox/batch').exists())

    def test_exit_timeout_and_remove_after_lock(self):
        self.assertEqual(plistlib.loads(next(b.BASE.glob('*.plist')).read_bytes())['ExitTimeOut'], 30)
        stop = (b.BASE / 'services.sh').read_text().split('stop_service() {')[1].split('\n}')[0]
        self.assertLess(stop.index('wait_bridge_lock || return 1'), stop.index('rm -f'))

    # fb03-outbound-ops-5
    def test_reader_unicode_categories_and_digits(self):
        self.assertEqual(b.reader_field('标题', '甲\u2028乙\u2029\ue000丙'), '甲乙丙')
        self.assertEqual(b.reader_field('发布时间', '２０２６-１２-１４'), '2026-12-14')
        self.assertEqual(b.reader_field('点赞', '１２３'), '123')
        self.assertEqual(b.reader_field('评论', '٣٤٥'), '待核实')
