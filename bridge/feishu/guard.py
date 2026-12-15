"""Fail-closed Claude Code PreToolUse hook, also used by the two local wrappers."""
import fnmatch
import hashlib
import itertools
import json
import logging
import os
import re
import shlex
import subprocess
import sys
import time
import unicodedata
from pathlib import Path
from urllib.parse import unquote, urlsplit

BASE = Path(__file__).resolve().parent
AUTOPUB = Path(__file__).resolve().parents[2] / 'bin/autopub.mjs'
DISPATCH = BASE / 'dispatch_pi.sh'
TRASH = BASE / 'trash.sh'
READ_TOOLS = ('Read', 'Grep', 'Glob')
SUPERVISOR_TOOLS = (*READ_TOOLS, 'Edit', 'Write', 'Bash')
READER_TOOLS = ('WebFetch', 'WebSearch')
PLATFORMS = ('douyin.com', 'iesdouyin.com', 'kuaishou.com', 'weixin.qq.com',
             'xiaohongshu.com', 'xhslink.com', 'bilibili.com', 'b23.tv')
DENY_DIRS = (
    '~/.ssh', '~/.aws', '~/.gnupg', '~/.lark-cli', '~/.codex', '~/Library', '~/.config',
    '~/.pi', '~/.gemini', '~/.grok', '~/.openchatcut', '~/.ollama', '~/.t3/userdata', '~/.t3/runtime', '~/.t3/caches', '~/.t3/tools', '~/.t3/bin', '~/.docker',
    '~/.kube', '~/pi-fresh', '~/.claude/projects', '~/.claude/daemon', '~/.rest-client',
    '~/.boss-greet', '~/.workbuddy*', '~/.*-bi-chrome', '~/Movies/JianyingPro/User Data',
    '~/Documents/ChatCut卸载备份-*', '~/.autopub/bridge', '~/.autopub/sau',
    '**/.ssh', '**/.aws', '**/.gnupg', '**/.lark-cli', '**/*卸载备份*',
    '**/Local Storage', '**/Session Storage', '**/IndexedDB', '**/leveldb',
    '**/*_profile', '**/*-profile', '**/openlist', '**/.pi', '**/.codex', '**/.gemini', '**/.config',
)
DENY_FILES = (
    '~/.autopub/bridge.json', '~/.claude.json', '~/.git-credentials', '~/.netrc', '~/.npmrc',
    '**/.env', '**/.env.*', '**/*secret*', '**/*token*', '**/*credential*', '**/*.pem',
    '**/*.key', '**/id_*', '**/auth.json*', '**/*cookie*', '**/Cookies*', '**/Login Data*',
    '**/Web Data*', '**/*api_key*', '**/*apikey*', '**/*creds*', '**/*oauth*', '**/.dev.vars*',
    '**/.envrc', '**/*.enc', '**/master.key*', '**/.*_history',
    '**/*.env', '**/.npmrc', '**/.pypirc', '**/.netrc', '**/.git-credentials', '**/.mcp.json',
    '**/settings.local.json', '**/*keys*.json', '**/*.p12', '**/*.pfx', '**/*.p8', '**/*.jks',
    '**/*.keystore', '**/*.kdbx', '**/*.har', '**/*.ldb', '**/models.json', '**/accounts.json',
    '**/*.db', '**/*.sqlite', '**/*.sqlite3', '**/*backup*',
    '**/*.db-*', '**/*.sqlite-*', '**/*.sqlite3-*', '**/*-wal', '**/*-shm', '**/*-journal',
    '**/Account Web Data*', '**/*accesskeys*', '**/*access_key*',
)
DEFAULT_DENY = DENY_DIRS + DENY_FILES
RULE_PREFIXES = ('agents', 'claude', 'gemini', 'codex', 'skill', 'copilot-instructions',
                 'conventions', '.cursorrules', '.windsurfrules', '.clinerules', 'codebuddy', 'workbuddy')
# Local agent rule directories; sources for the inventory (not write grants).
AGY_DIRS = ('.agents', '.agent', '_agents', '_agent')  # agy embedded Skills / Workflows docs
AGENT_RULE_DIRS = {
    'Antigravity': AGY_DIRS,
    'Claude Code': ('.claude',),  # Claude Code docs: Memory, Subagents
    'Codex': ('.codex', '.agents'),  # Codex docs: Config reference / Agent Skills
    'pi': ('.pi',),  # pi README: System Prompt / Skills
    'Gemini CLI': ('.gemini',),  # Gemini CLI docs: Configuration
    'CodeBuddy': ('.codebuddy',),  # CodeBuddy docs: Rules
    'WorkBuddy': ('.workbuddy',),  # WorkBuddy docs: project rules
    'Cursor': ('.cursor',),  # Cursor docs: Rules
}
PROJECT_DIRS = {'.git', '.claude', *AGY_DIRS, '.pi', '.codebuddy', '.workbuddy'}
PROJECT_FILES = {'agents.md', 'claude.md', 'gemini.md', 'codebuddy.md', 'workbuddy.md', 'agents.override.md'}
RULE_DIRS = (*itertools.chain.from_iterable(AGENT_RULE_DIRS.values()), '.git', '.github', 'node_modules',
             '.clinerules', '.windsurf', '.kiro', '.roo', '.continue', '.vscode', '.idea',
             '.husky', '.devcontainer', '.config')
EXEC_FILES = ('requirements*.txt', '*requirements*.txt', 'constraints*.txt', 'cmakelists.txt',
              '*crontab*', 'runtime.txt', 'pip.conf', '*.pth')
SKILL_ROOTS = ('.claude/skills', '.agents/skills', '.codex/skills', '.pi/agent/skills', '.gemini/skills')
RULE_LIMIT = 256 * 1024
PROTECTED_MAX_AGE = 60 * 60
TREE_LIMIT = 200000
BUILD_SECONDS = 60
SKIP_TREES = {'node_modules', '.git', '.venv', 'venv', 'dist', 'build', '__pycache__'}
SEARCH_LIMIT = 20000
SEARCH_TIME = 2
CONTRACT_NAME = re.compile(r'[A-Za-z0-9][A-Za-z0-9_.-]*')
DOC_SUFFIXES = ('.md', '.txt', '.csv')


class Denied(ValueError):
    """Never echo file content, config values or commands."""


def folded(value):
    return unicodedata.normalize('NFC', str(value)).casefold()


def is_rule_file(name):
    return unicodedata.normalize('NFKC', name).casefold().startswith(RULE_PREFIXES)


def path_limit(raw):
    if not isinstance(raw, str) or len(raw.encode()) > 1024 or len(Path(raw).parts) > 64:
        raise Denied('路径超过 1024 字节或 64 段')


def absolute(raw, cwd=None):
    if not isinstance(raw, str) or not raw or re.search(r'[\x00-\x1f]', raw):
        raise Denied('路径为空或含控制字符')
    path = Path(raw).expanduser()
    if not path.is_absolute():
        if cwd is None:
            raise Denied('配置需要绝对路径')
        path = cwd / path
    return path


def canonical(raw):
    if not os.path.isabs(raw) or raw.startswith('//') or os.path.normpath(raw) != raw:
        raise Denied('请用规范绝对路径')
    return raw


def normalize_deny(raw):
    if not isinstance(raw, str) or not raw:
        raise Denied('denyPaths 无效')
    # Only the literal prefix can be realpathed. In particular /var → /private/var.
    parts = Path(raw).parts
    for i, part in enumerate(parts):
        if re.search(r'[*?\[]', part):
            if '..' in parts[i:]:
                raise Denied('denyPaths 无效')
            if not i:
                return raw
            return str(absolute(str(Path(*parts[:i]))).resolve().joinpath(*parts[i:]))
    return str(absolute(raw).resolve())


def within(path, roots):
    return any(path.parts[:len(root.parts)] == root.parts for root in roots)


def command_id(argv):
    return hashlib.sha256(json.dumps(argv).encode()).hexdigest()


def split_command(command):
    if len(command.encode()) > 8192:
        raise Denied('命令超过 8 KB')
    if (re.search(r'[;&|$`<>\\(){}*?\[\]#!\x00-\x1f]', command)
            or any(unicodedata.category(c) in ('Cc', 'Cf') for c in command)):
        raise Denied('只允许单条无展开、无重定向的前台命令')
    argv = shlex.split(command)
    if any(arg.startswith('~') or '=~' in arg for arg in argv):
        raise Denied('请使用绝对路径')
    for i, arg in enumerate(argv):
        option, sep, value = arg.partition('=')
        if sep and option in ('--video', '--cover', '--card'):
            path_limit(value)
        elif ('/' in arg or (i and argv[i-1] in ('-C', '--video', '--cover', '--card'))
              or argv[0] in (str(DISPATCH), str(TRASH))):
            path_limit(arg)
    return argv


def live_command(argv):
    if (len(argv) not in (7, 8) or argv[:2] != ['node', str(AUTOPUB)]
            or argv[2] not in ('publish', 'retry') or argv[4] != '--platform'
            or not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_-]*', argv[3])
            or not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_-]*', argv[5])):
        return False
    return argv[6:] == ['--live'] or (argv[2] == 'retry' and argv[6:] == ['--force', '--live'])


def glob_matchers(pattern):
    # Expand ordinary rg brace alternatives with a hard cap; reject ambiguous syntax.
    if pattern.startswith('!') or '[[' in pattern:
        raise Denied('请简化 glob')
    todo, result = [pattern.replace('[^', '[!')], []
    while todo:
        item = todo.pop()
        group = re.search(r'\{([^{}]*)\}', item)
        if group:
            choices = group[1].split(',')
            if not all(choices) or len(todo) + len(result) + len(choices) > 64:
                raise Denied('请简化 glob')
            todo.extend(item[:group.start()] + choice + item[group.end():] for choice in choices)
        elif re.search(r'[{}\[\]]', re.sub(r'\[[^\[\]]+\]', '', item)):
            raise Denied('请简化 glob')
        else:
            result.append(tuple(item.split('/')))
    return result


def glob_matches(pattern, parts):
    if len(pattern) == 1:
        return fnmatch.fnmatchcase(parts[-1], pattern[0])
    # Reachable path offsets; ** consumes zero or more whole components.
    offsets = {0}
    for part in pattern:
        if not offsets:
            return False
        if part == '**':
            offsets = set(range(min(offsets), len(parts) + 1))
        else:
            offsets = {i+1 for i in offsets if i < len(parts) and fnmatch.fnmatchcase(parts[i], part)}
    return len(parts) in offsets


# Keep path tokens intact until after splitting Markdown (notably %20 and %23).
REFERENCE = re.compile(r'''(?P<import>@(?:import[ \t]+)?)?(?:`([^`\n]+)`|"([^"\n]+)"|'([^'\n]+)'|'''
                       r'''《([^》\n]+)》|“([^”\n]+)”|『([^』\n]+)』|\*\*([^*\n]+)\*\*|'''
                       r'''([^\s`"'@<>\[\](){}|,:;!?，。：；！？、（）【】「」《》“”『』*]+))''')
RULE_FOLDERS = {('.claude', 'agents'), ('.claude', 'rules'), ('.claude', 'commands'), ('.codebuddy', 'rules'),
                ('.cursor', 'rules'), *((d, sub) for d in AGY_DIRS for sub in ('rules', 'workflows'))}
NORM_DIR = re.compile('rules?|规范|规则|sop|workflows?|prompts?|指南|guidelines?|conventions?|standards?')
NORM_LINE = re.compile('读|遵守|遵循|照做|按照|参照|必须|规范|规则')


def text_rule(path):
    # Source eligibility is narrower than is_rule_file's write prohibition.
    return (path.suffix.casefold() in ('.md', '.mdc') or
            path.name.casefold() in ('.cursorrules', '.windsurfrules', '.clinerules'))


def references(text, global_skill):
    text = re.sub(r'(?<=[\u4e00-\u9fff])(?=~/)', ' ', text)
    for match in REFERENCE.finditer(text):
        marker, *fields = match.groups()
        token = next(s for s in fields if s)
        if token not in ('.', '..'):
            token = token.rstrip('.')
        if token.startswith('@'):
            marker, token = '@', token[1:]
        token = unquote(token.split('#', 1)[0].split('?', 1)[0])
        if (not token or len(token) > 4096 or not token.strip('./') or '\ufffd' in token
                or any(unicodedata.category(c)[0] in 'CZ' and not (c == ' ' and not fields[-1]) for c in token)):
            continue
        # Also try a bare absolute path touching prose. Don't break 素材/ or 中文/子目录/.
        if fields[-1] and not token.startswith(('/', '~/')):
            absolute_part = re.search(r'(?<=[\u4e00-\u9fff])/.+', token)
            if absolute_part:
                yield absolute_part.group(), bool(marker)
        if global_skill and not token.startswith(('/', '~/')):
            continue
        if '/' in token or '.' in token or marker or not fields[-1]:
            yield token, bool(marker)


def registry_path(path):
    # A single inaccessible symlink must not abort enumeration of its siblings.
    try:
        return os.path.realpath(path)
    except OSError:
        return os.path.abspath(path)


def build_protected(cfg):
    """Build an in-memory snapshot. Only the bridge publishes it, never the hook."""
    deadline = time.monotonic() + BUILD_SECONDS
    roots = Policy.roots(cfg['writeRoots'])
    # A scanner may read skill Markdown in .pi/.codex/.gemini even though the
    # supervisor may not. Keep all other denials, including user-supplied paths.
    registries = {normalize_deny(p) for p in ('~/.pi', '~/.codex', '~/.gemini', '**/.pi', '**/.codex', '**/.gemini')}
    denied = {folded(normalize_deny(p)) for p in (*DEFAULT_DENY, *cfg.get('denyPaths', []))}
    skill_denied = denied - set(map(folded, registries))
    files, dirs, skipped, visited = set(), set(), set(), set()
    map_dirs, normative, project_docs = set(), set(), set()
    root_names = tuple(Path(folded(p)) for p in roots)
    root_ancestors = {parent for r in root_names for parent in (r, *r.parents)}
    root_order = sorted(zip(root_names, roots), key=lambda pair: len(pair[0].parts), reverse=True)
    project_markers = {}  # snapshot-local; never reuse the previous scan's directory layout
    logger = logging.getLogger('supervisor')
    inaccessible = {}

    class ScanLimit(Exception):
        # TimeoutError is an OSError: it must not be absorbed by local I/O recovery.
        pass

    def budget():
        if time.monotonic() >= deadline:
            raise ScanLimit

    def protect_unreadable(directory):
        # Entries come from resolved roots or resolved sources. Never require a
        # second successful stat/resolve on the path that just failed.
        name = Path(folded(directory))
        for prefix, root in root_order:
            if within(name, (prefix,)):
                dirs.add(str(directory))
                inaccessible.setdefault(root, set()).add(name)
                break  # count once under the most specific grant, preserving its spelling

    def is_project_root(directory):
        # Direct children only. A prefix match on a notebook is not a marker.
        if directory not in project_markers:
            found = False
            try:
                with os.scandir(directory) as entries:
                    for entry in entries:
                        budget()
                        name = unicodedata.normalize('NFKC', entry.name).casefold()
                        if (name == '.git' or (name in PROJECT_FILES and entry.is_file())
                                or (name in PROJECT_DIRS and entry.is_dir())):
                            found = True
                            break
            except (FileNotFoundError, NotADirectoryError):
                pass  # a named future directory is still protected
            except OSError:
                protect_unreadable(directory)
            project_markers[directory] = found
        return project_markers[directory]

    def named_directory(target, name, source_dir, inside, required):
        label = str(target)
        skipped.add(label)
        if not inside:
            return
        if not required and not any(NORM_DIR.fullmatch(part) for part in name.parts):
            map_dirs.add(label)
            return
        normative.add(label)
        if is_project_root(target):
            if target not in project_docs:
                project_docs.add(target)
                try:
                    with os.scandir(target) as children:
                        for child in children:
                            budget()
                            if child.name.casefold().endswith(('.md', '.mdc')) and child.is_file():
                                files.add(child.path)
                except OSError:
                    protect_unreadable(target)
        elif name not in root_ancestors and not within(source_dir, (name,)):
            dirs.add(label)

    def scan(source, project, global_skill=False, depth=0, *, indirect=False):
        budget()
        if not text_rule(source):
            return
        location = source.parent
        try:
            try:
                source = source.resolve()
            except OSError:
                if indirect:
                    # The caller already protected this Markdown path. Failure to
                    # resolve an optional hop says nothing about its siblings.
                    return
                raise
            if not text_rule(source):  # a .md alias must not opt a binary into the scan
                return
            key = (source, project, global_skill, depth, indirect)
            if key in visited:
                return
            visited.add(key)
            if not source.is_file():
                return
            info = source.stat()
            if info.st_size > RULE_LIMIT or info.st_nlink != 1:
                # The extra Markdown hop is not itself a rule. Its file is
                # already protected; don't promote e.g. a large linked changelog
                # to a directory-wide denial. Direct rules/imports still fail closed.
                if not indirect:
                    dirs.add(str(location.resolve()))
                return
            skill_md = source.suffix.lower() == '.md' and (global_skill or 'skills' in map(folded, source.parts))
            pi_rule = folded(source.parent.name) == '.pi' and folded(source.name) == 'append_system.md'
            patterns = skill_denied if (skill_md or pi_rule) and not depth else denied
            if any(fnmatch.fnmatchcase(name, p) for name in map(folded, (source, *source.parents)) for p in patterns):
                return
            if any(chromium(p) for p in source.parents):
                return
            with source.open('rb') as stream:
                data = stream.read(RULE_LIMIT + 1)
        except (OSError, RuntimeError):
            protect_unreadable(source.parent)
            if global_skill and not depth:
                raise  # the per-skill handler logs once and continues with the next skill
            return
        if len(data) > RULE_LIMIT:
            if not indirect:
                dirs.add(str(source.parent))
            return
        source_dir = Path(folded(source.parent))

        def tokens():
            for line in data.decode('utf-8', errors='replace').split('\n'):
                required = bool(NORM_LINE.search(line))
                for raw, imported in references(line, global_skill and not depth):
                    yield raw, imported, required

        for raw, imported, required in tokens():
            budget()
            path = Path(raw)
            if any(len(part.encode()) > 255 for part in path.parts):
                continue
            if raw.startswith('~/'):
                path = Path.home() / raw[2:].lstrip('/')
            bases = (source.parent,) if path.is_absolute() else dict.fromkeys((source.parent, project))
            for base in bases:
                uncertain = False
                try:
                    target = Path(os.path.realpath(base / path))
                except OSError:
                    target = Path(os.path.abspath(base / path))
                    uncertain = True
                if len(os.fsencode(target)) > 1024:  # already outside the hook's path budget
                    continue
                name = Path(folded(target))
                inside = within(name, root_names)
                if not inside and not global_skill and name not in root_ancestors:
                    continue
                if indirect and target.suffix.casefold() not in ('.md', '.mdc'):
                    continue
                # On a failed probe only a trailing slash implies a directory;
                # never escalate a bad reference into a failed source or root.
                directory = raw.endswith('/')
                markdown = target.suffix.casefold() in ('.md', '.mdc')
                named_file = uncertain or imported or markdown or target.suffix.lower() in DOC_SUFFIXES
                if not directory and not uncertain:
                    try:
                        directory = target.is_dir()
                        if inside and not directory and not named_file:
                            named_file = target.is_file()
                            # A missing path without a final slash can still name a rules tree.
                            directory = not named_file and '/' in raw and not target.exists()
                    except OSError:
                        named_file = True
                if directory:
                    # Only Markdown files participate in a second ordinary hop;
                    # don't reinterpret a cited document's directory map as rules.
                    if not indirect:
                        named_directory(target, name, source_dir, inside, required)
                elif inside and named_file:
                    files.add(str(target))
                    if not indirect and imported and depth < 2 and text_rule(target):
                        scan(target, project, global_skill, depth + 1)
                    elif not depth and markdown:
                        scan(target, project, global_skill, 1, indirect=True)

    def project_boundary(directory):
        for name in PROJECT_DIRS:
            marker = directory / name
            try:
                if (marker.exists() if name == '.git' else marker.is_dir()):
                    return True
            except OSError:
                protect_unreadable(marker)
        return False

    def walk(root):
        count = 0
        stack = [(root, root)]
        while stack:
            budget()
            directory, project = stack.pop()
            try:
                directory_name = folded(directory)
                if chromium(directory) or any(fnmatch.fnmatchcase(directory_name, p) for p in skill_denied):
                    continue
                if project_boundary(directory):
                    project = directory
                parts = tuple(map(folded, directory.parts))
                rules = any(pair in RULE_FOLDERS for pair in zip(parts, parts[1:]))
                refs = parts[-1] == 'references' and parts[-3:-2] == ('skills',)
                with os.scandir(directory) as entries:
                    for entry in entries:
                        budget()
                        count += 1
                        if count > TREE_LIMIT:
                            raise ScanLimit
                        name = folded(entry.name)
                        if name in SKIP_TREES:
                            continue
                        try:
                            child_dir = entry.is_dir(follow_symlinks=False)
                        except OSError:
                            protect_unreadable(Path(entry.path))
                            continue
                        if child_dir:
                            stack.append((Path(entry.path), project))
                        elif (is_rule_file(entry.name) or ((rules or refs) and name.endswith(('.md', '.mdc')))
                              or (parts[-1] == '.pi' and name == 'append_system.md')):
                            # Never reinterpret a global skill's working directories as project rules.
                            if (directory in skills and name == 'skill.md') or (refs and directory.parent in skills):
                                continue
                            scan(Path(entry.path), project)
            except OSError:
                protect_unreadable(directory)

    # Resolve registry symlinks, deduplicate shared skill directories. No recursive
    # walk of an arbitrary global skill tree or of its named working directories.
    skills = set()

    def scan_skill(path):
        skill = Path(path).resolve()
        if skill in skills or not skill.is_dir():
            return
        skills.add(skill)
        scan(skill / 'SKILL.md', skill, True)
        refs = skill / 'references'
        if refs.is_dir():
            with os.scandir(refs) as documents:
                for ref in documents:
                    budget()
                    if ref.name.casefold().endswith('.md'):
                        scan(Path(ref.path), skill, True)

    for registry in SKILL_ROOTS:
        try:
            budget()
            with os.scandir(Path.home() / registry) as entries:
                for entry in entries:
                    budget()
                    try:
                        scan_skill(entry.path)
                    except (OSError, RuntimeError):
                        logger.warning('skill unavailable: %s/%s', registry, entry.name)
        except FileNotFoundError:
            continue
        except ScanLimit:
            break  # the expired deadline also closes all remaining write roots below
        except OSError:
            dirs.add(registry_path(Path.home() / registry))
            logger.warning('skill registry unavailable: %s', registry)
    for root in roots:
        try:
            walk(root)
        except (ScanLimit, RuntimeError, OverflowError):
            dirs.add(str(root))
            logger.warning('protected scan incomplete; blocking root: %s', root)
    # Keep skipped as canonical paths for the v1 guard. A stronger citation wins.
    reasons = {p: 'map-dir' for p in sorted(map_dirs - normative - dirs)}
    return dict(version=1, built=int(time.time()), files=sorted(files), dirs=sorted(dirs),
                skipped=sorted(skipped - dirs), skipReasons=reasons,
                inaccessible={str(r): len(v) for r, v in inaccessible.items()})


def chromium(path):
    return (path / 'Local State').is_file() and (path / 'Default').is_dir()


def pipes(line):
    # Even runs of backslashes leave the following separator unescaped.
    return len(re.findall(r'(?<!\\)(?:\\\\)*\|', line))


def check_columns(content, lines):
    header = next((row for row in content.splitlines() if pipes(row)), '')
    if any(pipes(row) != pipes(header) for row in lines):
        raise Denied('收件箱新行列数与表头不符')


class Policy:
    def __init__(self, cfg):
        self.skills = set()
        for root in SKILL_ROOTS:
            try:
                with os.scandir(Path.home() / root) as entries:
                    self.skills.update(Path(folded(registry_path(e.path))) for e in entries)
            except FileNotFoundError:
                continue
            except OSError:
                self.skills.add(Path(folded(registry_path(Path.home() / root))))
        self.table = cfg.get('protectedTable')
        self.dispatch_enabled = cfg.get('dispatchEnabled', True)
        self.workspace = absolute(cfg['workspace']).resolve()
        self.read = self.roots(cfg['readRoots'])
        self.read_dirs = tuple(p for p in self.read if os.path.isdir(p))
        self.write = self.roots(cfg['writeRoots'])
        self.contract = absolute(cfg['contractRoot']).resolve() if 'contractRoot' in cfg else None
        self.live = cfg.get('livePublish') is True
        self.approval_dir = absolute(cfg.get('approvalDir', str(self.workspace)))
        self.hashes = cfg.get('contractHashes', {})
        self.pushes = {}
        self.push_hashes = cfg.get('pushHashes')
        self.contract_unavailable = cfg.get('contractUnavailable', False)
        self.unavailable = tuple(map(Path, cfg.get('unavailableRoots', [])))
        extra = cfg.get('denyPaths', [])
        if not isinstance(extra, list):
            raise Denied('denyPaths 无效')
        self.deny = tuple(dict.fromkeys(normalize_deny(p) for p in (*DEFAULT_DENY, *extra)))
        self.patterns = {folded(p) for p in self.deny}
        # fnmatch matches across '/', but **/ must also match zero directories.
        self.patterns.update(folded(p.replace('**/', '')) for p in self.deny if '/**/' in p)
        self.inbox = None
        if 'topicInbox' in cfg:
            raw = cfg['topicInbox']
            if not isinstance(raw, str) or not Path(raw).is_absolute():
                raise Denied('topicInbox')
            path = absolute(raw)
            if os.path.islink(path) or os.path.islink(path.parent):
                raise Denied('收件箱不能经过链接')
            if not path.parent.is_dir() or not os.access(path.parent, os.W_OK | os.X_OK):
                raise Denied('topicInbox')
            self.inbox = self.path(raw, write=True, tool='configure')
            if (self.inbox.suffix.lower() != '.md' or not within(self.inbox, self.read)
                    or (os.path.exists(self.inbox) and not self.inbox.is_file())):
                raise Denied('topicInbox')

    @staticmethod
    def roots(paths):
        if not isinstance(paths, list):
            raise Denied('根目录列表无效')
        return tuple(absolute(p).resolve() for p in paths)

    def config(self):
        cfg = {'workspace': str(self.workspace), 'readRoots': list(map(str, self.read)),
               'writeRoots': list(map(str, self.write)), 'denyPaths': list(self.deny)}
        if self.contract:
            cfg['contractRoot'] = str(self.contract)
        cfg['protectedTable'] = self.table
        cfg['livePublish'] = self.live
        cfg['dispatchEnabled'] = self.dispatch_enabled
        cfg['contractUnavailable'] = self.contract_unavailable
        cfg['unavailableRoots'] = list(map(str, self.unavailable))
        if self.inbox:
            cfg['topicInbox'] = str(self.inbox)
        return cfg

    def read_file(self, raw):
        """Only Read (not tree search, Bash or Write) gets the attachment exception."""
        inbox = Path.home() / '.autopub/bridge/inbox'
        original = absolute(raw, self.workspace)
        if inbox not in self.read or not within(original, (inbox,)):
            return self.path(raw)
        path_limit(raw)
        if original.resolve() != original or not original.is_file() or original.stat().st_nlink != 1:
            raise Denied('附件不是独立普通文件')
        if self.blocked(original, skip_runtime=True):
            raise Denied('命中 denyPaths')
        return original

    def blocked(self, path, *, skip_runtime=False):
        for parent in itertools.chain((path,), path.parents):
            name = folded(parent)
            if skip_runtime and parent == Path.home() / '.autopub/bridge':
                patterns = self.patterns - {name}
            else:
                patterns = self.patterns
            if any(fnmatch.fnmatchcase(name, pattern) for pattern in patterns) or chromium(parent):
                return True
        return False

    def is_contract(self, path):
        # Resolve aliases above the grant (e.g. /var), not the two displayed names.
        return (self.contract is not None and '..' not in path.parts
                and path.parent.parent.parent.resolve() == self.contract
                and path.parent.name == 'contracts' and path.suffix == '.md'
                and bool(CONTRACT_NAME.fullmatch(path.parent.parent.name))
                and bool(CONTRACT_NAME.fullmatch(path.name)))

    def rule_text(self, path):
        try:
            if not path.is_file() or path.stat().st_size > RULE_LIMIT:
                return ''
            if self.blocked(path) or self.blocked(path.resolve()) or path.stat().st_nlink != 1:
                raise Denied('规矩文件无法安全核对')
            with path.open('rb') as stream:
                return folded(stream.read(RULE_LIMIT).decode('utf-8', errors='replace'))
        except FileNotFoundError:
            return ''

    def check_protected(self, target):
        try:
            if not isinstance(self.table, str) or not os.path.isabs(self.table):
                raise ValueError
            table = json.loads(Path(self.table).read_text(encoding='utf-8'))
            if (not isinstance(table, dict) or type(table.get('version')) is not int or table['version'] != 1
                    or type(table.get('built')) not in (int, float) or not 0 < table['built'] < float('inf')
                    or time.time() - table['built'] > PROTECTED_MAX_AGE):
                raise ValueError
            for key in ('files', 'dirs', 'skipped'):
                if not isinstance(table.get(key), list) or not all(
                        isinstance(p, str) and '\0' not in p and canonical(p) for p in table[key]):
                    raise ValueError
        except (ValueError, OSError, RecursionError):
            if target == self.inbox:
                return
            raise Denied('受保护文档表不可用，仅可写 notes 和收件箱') from None
        name = Path(folded(target))
        if folded(target) in map(folded, table['files']) or within(name, (Path(folded(p)) for p in table['dirs'])):
            raise Denied('受保护文档或目录不可改')

    def named_by_rules(self, target):
        try:
            return self._named_by_rules(target)
        except PermissionError:
            raise Denied('无系统权限读取上级目录（macOS 文稿）') from None

    def _named_by_rules(self, target):
        notes = within(target, (self.workspace / 'notes',))
        parent = target.parent
        for directory in itertools.islice(itertools.chain((parent,), parent.parents), 64):
            relative = folded(target.relative_to(directory).as_posix())
            try:
                with os.scandir(directory) as entries:
                    for entry in entries:
                        if folded(entry.name) == 'skill.md':
                            raise Denied('不可写技能目录')
                        if not notes and is_rule_file(entry.name) and relative in self.rule_text(Path(entry.path)):
                            return entry.path  # also matches ./<relative>
            except FileNotFoundError:  # Write can create missing parents
                continue
        if notes:
            return None
        names = [folded(target)]
        if within(target, (Path.home(),)):
            names.append('~/' + folded(target.relative_to(Path.home())))
        for rule in (self.workspace / 'CLAUDE.md', self.workspace / '项目清单.md', Path.home() / '.claude/CLAUDE.md'):
            text = self.rule_text(rule)
            if any(name in text for name in names):
                return rule
        return None

    def path(self, raw, write=False, *, tool='Write'):
        path_limit(raw)
        original = absolute(raw, self.workspace)
        if self.blocked(original):
            raise Denied('命中 denyPaths')
        target = original.resolve()
        path_limit(str(target))
        if target != original and self.blocked(target):
            raise Denied('命中 denyPaths')
        if not write:
            if target not in self.read and not within(target, self.read_dirs):
                raise Denied('超出 readRoots')
            return target
        for name in (target, original):
            if (any(folded(p) in RULE_DIRS for p in name.parts)
                    or within(Path(folded(name)), (Path(folded(BASE)), *self.skills))):
                raise Denied('受保护目录')
        if tool == 'dispatch':
            if (not within(target, self.write) or not target.is_dir()
                    or within(Path(folded(target)), (Path(folded(self.workspace)),))):
                raise Denied('派单需要独立的可写项目目录')
            return target
        for name in (original, target):
            if (folded(name.suffix) not in DOC_SUFFIXES or folded(name.name).startswith('verify')
                    or is_rule_file(name.name)
                    or any(fnmatch.fnmatchcase(folded(name.name), pat) for pat in EXEC_FILES)
                    or folded(name) == folded(self.workspace / '项目清单.md')):
                raise Denied('仅可写普通项目文档')
        if self.contract and within(Path(folded(target)), (Path(folded(self.contract)),)):
            if (tool != 'Write' or not self.is_contract(target) or os.path.lexists(target)
                    or not self.is_contract(original) or not original.parent.parent.name.startswith('sup-')
                    or not target.parent.parent.name.startswith('sup-')):
                raise Denied('契约仅可在指定目录新建')
        elif not within(target, self.write):
            raise Denied('超出 writeRoots')
        if (within(Path(folded(target)), (Path(folded(self.workspace)),))
                and not within(target, (self.workspace / 'notes',))):
            raise Denied('主管笔记只写 notes')
        if os.path.islink(original):
            raise Denied('不可写符号链接')
        if os.path.lexists(target):
            stat = target.stat()
            if not target.is_file() or stat.st_nlink != 1 or stat.st_mode & 0o111:
                raise Denied('不可写硬链接、可执行文件或非普通文件')
        elif any(re.search('[\u2e80-\u2fdf\u3021-\u3029\u3036\u3038-\u303a]', str(p)) for p in (target, original)):
            raise Denied('新建名称不可包含部首字符')
        if tool != 'configure':
            if not within(target, (self.workspace / 'notes',)):
                self.check_protected(target)
            rule = self.named_by_rules(target)
            if rule:
                raise Denied(f'这份文档被 {rule} 点名为必读，不能改')
        return target

    def search(self, tool, args):
        root = self.path(args.get('path', '.'))
        pattern = args.get('pattern' if tool == 'Glob' else 'glob', '')
        if tool == 'Grep' and isinstance(pattern, str):
            depth = 0
            for c in pattern:
                if unicodedata.category(c)[0] in 'CZ' or (c == ',' and depth == 0):
                    raise Denied('glob 只能写一条')
                depth += (c == '{') - (c == '}')
                if depth < 0:
                    raise Denied('请简化 glob')
            if depth:
                raise Denied('请简化 glob')
        if any(not re.search(r'[*?\[]', p) and within(Path(p), (Path(folded(root)),))
               for p in self.patterns):
            raise Denied('请在具体项目目录内搜索')
        if (not isinstance(pattern, str) or re.search(r'(^[/~]|\.\.|[\\\x00-\x1f])', pattern)
                or (tool == 'Glob' and re.search(r'[{}\[\]?]', pattern))):
            raise Denied('搜索模式不能改根目录')
        if tool == 'Grep' and re.search(r'[*?\[{]', pattern):
            self.check_glob(root, pattern)
        elif re.search(r'[}\]]', pattern):
            raise Denied('搜索模式无效')
        # An explicit filename or a symlinked literal prefix is a path too.
        prefix = re.split(r'[*?\[{}]', pattern, 1)[0]
        if prefix:
            self.path(str(root / prefix))
        if pattern and pattern != prefix:
            self.path(str(root / pattern))  # e.g. explicit **/.env or **/credentials*

    def check_glob(self, root, pattern):
        deadline = time.monotonic() + SEARCH_TIME
        matchers = glob_matchers(pattern)
        count = 0

        def budget():
            if count > SEARCH_LIMIT or time.monotonic() > deadline:
                raise Denied('范围太大，缩小 path 或改用 type 参数')

        def unreadable(_):
            raise Denied('无法核对搜索范围，请缩小 path 或改用 type 参数')

        for current, dirs, files in os.walk(root, onerror=unreadable):
            dirs[:] = [d for d in dirs if d not in ('.git', 'node_modules')]
            count += len(dirs) + len(files)
            budget()
            directory = Path(current)
            parts = directory.relative_to(root).parts
            for name in files:
                budget()
                if any(glob_matches(pat, parts + (name,)) for pat in matchers):
                    try:
                        self.path(str(directory / name))
                    except Denied:
                        raise Denied('这个 glob 会搜到禁区文件，换个写法或用 type 参数') from None
        budget()

    def write_file(self, tool, args):
        raw = args['file_path']
        target = self.path(raw, write=True, tool=tool)
        original = absolute(raw, self.workspace)
        if target != self.inbox:
            # 不能把选题表写入普通项目文件。按约定的表头、待预检行和收件箱名识别，
            # 不因普通 Markdown 也使用表格或追加段落就禁掉项目文档编辑。
            text = args.get('new_string', args.get('content', ''))
            if (folded(target.name) in ('收件箱.md', 'inbox.md')
                    or (self.inbox and folded(target.name) == folded(self.inbox.name))
                    or re.search(r'日期[^\n]*[|｜][^\n]*来源[^\n]*[|｜][^\n]*链接|待预检', text)):
                raise Denied('仅可向配置的 topicInbox 追加选题')
            return
        if (original.is_symlink() or original.parent.is_symlink() or not target.parent.is_dir()
                or (target.exists() and not target.is_file())):
            raise Denied('收件箱不能经过链接')
        if tool == 'Write':
            if target.exists() or not args['content'].strip():
                raise Denied('Write 仅可新建收件箱')
            rows = args['content'].splitlines()
            header = next((i for i, row in enumerate(rows) if pipes(row)), len(rows))
            check_columns(args['content'], rows[header+1:])
            return
        old, new = args['old_string'], args['new_string']
        content = target.read_text(encoding='utf-8')
        if args.get('replace_all') or not old or content.count(old) != 1:
            raise Denied('请唯一匹配收件箱末行')
        result = content.replace(old, new, 1)
        tail = result[len(content):]
        line = tail if content.endswith('\n') else tail.removeprefix('\n')
        if (not result.startswith(content) or not line.strip() or len(line.splitlines()) != 1
                or (not content.endswith('\n') and not tail.startswith('\n'))):
            raise Denied('收件箱只能在末尾追加一行')
        check_columns(content, [line])

    def dispatch(self, args, *, validate_only=False):
        if self.contract_unavailable:
            raise PermissionError('contractRoot')
        if not self.dispatch_enabled:
            raise Denied('派单脚本不可用')
        if len(args) != 3 or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,79}', args[0]):
            raise Denied('派单需要 ID、契约绝对路径和工作目录')
        contract = self.path(canonical(args[1]))
        try:
            if within(Path(args[2]), self.unavailable):
                raise PermissionError
            directory = self.path(canonical(args[2]), write=True, tool='dispatch')
            if not os.access(directory, os.R_OK | os.X_OK):
                raise PermissionError
            with os.scandir(directory) as entries:
                next(entries, None)
        except PermissionError:
            raise Denied('桥接没有读取工作目录的系统权限（macOS 文稿），请在电脑上派') from None
        if (not self.is_contract(contract) or not self.is_contract(Path(args[1]))
                or not contract.is_file() or contract.stat().st_nlink != 1):
            raise Denied('契约不在指定范围内')
        if not os.access(contract, os.R_OK):
            raise PermissionError('contract')
        with contract.open('rb'):
            pass
        if not validate_only:
            self.claim([str(DISPATCH), *args], wrapper=True)
        return args[0], contract, directory

    def trash(self, args, *, validate_only=False):
        if len(args) != 1:
            raise Denied('移至废纸篓需指定单个文件')
        target = self.path(canonical(args[0]), write=True, tool='trash')
        if (absolute(args[0], self.workspace).is_symlink() or not target.is_file()
                or (self.inbox and folded(target) == folded(self.inbox))):
            raise Denied('只可移动普通文件，不能移动收件箱')
        if not validate_only:
            self.claim([str(TRASH), *args], wrapper=True)
        return target

    def claim(self, argv, *, wrapper=False):
        commands = json.loads(os.environ.get('WB_CONFIRMED_CMDS') or '[]')
        if not isinstance(commands, list) or argv not in commands:
            raise Denied('需确认这条完整命令')
        # Hook and wrapper each run once in separate processes. Standalone hook
        # callers without a round directory share a conservative workspace scope.
        phase = 'action' if wrapper else 'hook'
        marker = self.approval_dir / ('.' + phase + '-' + command_id(argv))
        try:
            os.close(os.open(marker, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))
        except FileExistsError:
            raise Denied('这条命令本轮已经放行过') from None

    def validate(self, argv):
        """Pure preflight: return True only for actions requiring confirmation."""
        if argv[:2] == ['node', str(AUTOPUB)] and len(argv) >= 3:
            options = {arg.partition('=')[0] for arg in argv[2:]}
            if options.intersection(('--spec', '--allow-duplicate')):
                raise Denied('不允许使用此发布参数')
            for i, arg in enumerate(argv[2:], 2):
                option, sep, value = arg.partition('=')
                if option in ('--video', '--cover', '--card'):
                    if not sep and i + 1 >= len(argv):
                        raise Denied('媒体参数需要文件路径')
                    raw = value if sep else argv[i + 1]
                    if '--live' in options:
                        canonical(raw)
                    self.path(raw)
                    # Node resolves '..' lexically before opening a media file.
                    if '..' in Path(raw).parts:
                        self.path(os.path.normpath(absolute(raw, self.workspace)))
            if '--live' in options:
                if not self.live or not live_command(argv):
                    raise Denied('未开启真发或命令格式不符')
                return True
            return False
        if argv[:2] == ['git', '-C'] and len(argv) >= 4:
            if argv[3] == 'push':
                canonical(argv[2])
            directory = self.path(argv[2])
            dotgit = directory / '.git'
            if (not directory.is_dir() or not os.path.lexists(dotgit) or dotgit.is_symlink()
                    or not (dotgit.is_file() or dotgit.is_dir())):
                raise Denied('git 需要可读的仓库根目录')
            op, rest = argv[3], argv[4:]
            if (op == 'push' and not rest) or git_readonly(op, rest):
                self.check_git_storage(directory)
                check_git_config(directory)
                if op == 'push':
                    destination = push_destination(directory)
                    self.pushes[command_id(argv)] = destination
                    if (self.push_hashes is not None and
                            self.push_hashes.get(command_id(argv)) != command_id(destination)):
                        raise Denied('推送目标已变，请重新确认')
                if op in ('status', 'diff', 'log', 'show'):
                    check_submodules(directory)
                return op == 'push'
        if argv[:1] == [str(DISPATCH)]:
            self.dispatch(argv[1:], validate_only=True)
            return True
        if argv[:1] == [str(TRASH)]:
            self.trash(argv[1:], validate_only=True)
            return True
        raise Denied('命令不在主管白名单内')

    def check_git_storage(self, directory):
        paths = git_output(directory, 'rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir').split('\n')
        if len(paths) != 2 or not all(os.path.isabs(p) for p in paths):
            raise Denied('无法核对 git 仓库目录')
        _, common = map(self.path, paths)
        for name in ('remotes', 'branches'):
            try:
                with os.scandir(self.path(str(common / name))) as entries:
                    if next(entries, None) is not None:
                        raise Denied('仓库含旧式远端文件')
            except FileNotFoundError:
                pass
            except OSError:
                raise Denied('无法检查旧式远端文件') from None
        # Alternates are relative to the object database, not its info/ folder.
        todo, seen = [common / 'objects'], set()
        while todo:
            db = self.path(str(todo.pop()))
            if db in seen:
                continue
            seen.add(db)
            if len(seen) > 64:
                raise Denied('git 对象库过多')
            alt = self.path(str(db / 'info/alternates'))
            try:
                if not alt.is_file():
                    if alt.exists():
                        raise Denied('无法检查 git 对象库')
                    continue
                with alt.open('rb') as f:
                    data = f.read(65537)
            except FileNotFoundError:
                continue
            except OSError:
                raise Denied('无法检查 git 对象库') from None
            if len(data) > 65536 or b'"' in data:
                raise Denied('无法检查 git 对象库')
            for line in os.fsdecode(data).split('\n'):
                if line and not line.startswith('#'):
                    todo.append(db / line)

    def bash(self, args, argv=None):
        if args.get('run_in_background') or args.get('dangerouslyDisableSandbox'):
            raise Denied('只允许前台命令')
        if argv is None:
            argv = split_command(args['command'])
        if self.validate(argv):
            self.claim(argv)
        elif os.environ.get('WB_CONFIRMED_CMDS') and argv[0] == 'node' and argv[2] not in ('status', '--help'):
            raise Denied('确认轮只能读取或执行确认过的命令')


# branch <name> writes; git's --output, --ext-diff, --no-index, etc. are not read-only.
GIT_FLAGS = {
    'status': {'-s', '-b', '-sb', '-bs', '--porcelain', '--short', '--branch', '--untracked-files=no'},
    'branch': {'-a', '-r', '-v', '-vv', '-av', '-avv', '--list', '--all', '--remotes', '--show-current'},
    'log': {'--oneline', '--graph', '--all', '--decorate', '--stat', '--name-only', '--name-status'},
    'show': {'--stat', '--oneline', '--name-only', '--name-status', '-s'},
    'diff': {'--stat', '--cached', '--staged', '--name-only', '--name-status', '--shortstat'},
}


GIT_SETTINGS = (('safe.bareRepository', 'explicit'), ('core.fsmonitor', 'false'),
                ('core.hooksPath', '/dev/null'), ('diff.ignoreSubmodules', 'all'), ('log.showSignature', 'false'),
                ('protocol.file.allow', 'never'), ('protocol.allow', 'never'),
                ('protocol.https.allow', 'always'), ('protocol.ssh.allow', 'always'))
# core.hookspath relies on command-scope /dev/null AND non-local transport:
# a local receive-pack clears GIT_CONFIG_* and would execute destination hooks.
LOCAL_KEYS = re.compile(r'core\.(?:repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|'
                        r'precomposeunicode|symlinks|hookspath|sparsecheckout|sparsecheckoutcone)|'
                        r'push\.(?:default|autosetupremote)|(?:branch|user)\..+|submodule\..+\.(?:url|active)|'
                        r'remote\.(?!.+\.(?:uploadpack|receivepack|vcs|mirror|push|proxy)$).+|'
                        r'extensions\.(?:objectformat|worktreeconfig)')


def git_env():
    env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_CONFIG_')}
    env.update(GIT_CONFIG_COUNT=str(len(GIT_SETTINGS)), GIT_OPTIONAL_LOCKS='0', GIT_NO_LAZY_FETCH='1')
    for i, (key, value) in enumerate(GIT_SETTINGS):
        env[f'GIT_CONFIG_KEY_{i}'] = key
        env[f'GIT_CONFIG_VALUE_{i}'] = value
    return env


class UnknownPush(Denied):
    def __init__(self):
        super().__init__('未能解析，请在电脑上核对')


def git_output(directory, *args, optional=False):
    try:
        p = subprocess.run(['git', '-C', directory, *args], env=git_env(), timeout=5,
                           stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        if optional and p.returncode == 1 and not p.stdout:
            return None
        if p.returncode or b'\r' in p.stdout:
            raise ValueError
        if '--null' in args:
            if b'\n' in p.stdout or not p.stdout.endswith(b'\0'):
                raise ValueError
            return p.stdout[:-1].decode().replace('\0', '\n')
        if b'\0' in p.stdout:
            raise ValueError
        return p.stdout.decode().removesuffix('\n')
    except (OSError, ValueError, subprocess.SubprocessError):
        raise Denied('git 目标预检失败') from None


def push_host(url):
    if not url or any(c.isspace() or unicodedata.category(c)[0] == 'C' for c in url):
        raise UnknownPush
    if '://' not in url:
        scp = re.fullmatch(r'(?:[\w.-]+@)?([\w.-]+):(?!:).+', url)
        if not scp or scp.group(1).startswith('-'):
            raise UnknownPush
        return scp.group(1)
    try:
        parsed = urlsplit(url)
        authority = url.split('://', 1)[1].split('/', 1)[0]
        if (parsed.scheme not in ('https', 'ssh') or not parsed.hostname or parsed.port == 0
                or re.search(r'[#?\\@%]', authority) or parsed.query or parsed.fragment):
            raise ValueError
        return parsed.hostname
    except ValueError:
        raise UnknownPush from None


def push_destination(directory):
    # @{push} is a local tracking ref, controlled by fetch refspecs. Never infer
    # a remote from it. Resolve only the single-branch modes we can describe.
    def values(key):
        return git_output(directory, 'config', '--null', '--get-all', key, optional=True)

    def config(key):
        value = values(key)
        if value is not None and (not value or '\n' in value):
            raise UnknownPush
        return value

    branch = git_output(directory, 'symbolic-ref', '--short', 'HEAD')
    if not branch or '\n' in branch or git_output(directory, 'symbolic-ref', 'HEAD') != 'refs/heads/' + branch:
        raise UnknownPush
    prefix = 'branch.' + branch + '.'
    upstream = config(prefix + 'remote')
    remote = config(prefix + 'pushRemote') or config('remote.pushDefault') or upstream or 'origin'
    mode = (config('push.default') or 'simple').lower()
    if mode not in ('simple', 'current', 'upstream') or remote.startswith('-') or remote == '.':
        raise UnknownPush
    urls = values('remote.' + remote + '.url')
    if not urls:
        # A fresh repository has no destination at all. Preserve the diagnostic
        # for this case only; another remote must never be silently inferred.
        if remote == 'origin' and not git_output(directory, 'remote'):
            return ()
        raise UnknownPush
    ref = 'refs/heads/' + branch
    if mode != 'current':
        merge = config(prefix + 'merge')
        if mode == 'upstream':
            if remote != upstream or not merge or not merge.startswith('refs/heads/'):
                raise UnknownPush
            ref = merge
        elif remote == (upstream or 'origin') and merge != ref:
            raise UnknownPush
    destinations = git_output(directory, 'remote', 'get-url', '--push', '--all', remote).split('\n')
    raw = values('remote.' + remote + '.pushurl')
    if len(destinations) != len((raw if raw is not None else urls).split('\n')):
        raise UnknownPush
    return tuple((url, ref, push_host(url)) for url in destinations)


def check_git_config(directory):
    try:
        result = subprocess.run(['git', '-C', directory, 'config', '--list', '--show-scope', '--name-only',
                                 '--includes'], env=git_env(), timeout=5, check=True, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    except (OSError, ValueError, subprocess.SubprocessError):
        raise Denied('git 配置预检失败') from None
    for line in result.stdout.splitlines():
        scope, sep, key = line.partition('\t')
        if not sep or scope not in ('local', 'worktree', 'system', 'global', 'command'):
            raise Denied('git 配置预检失败')
        if scope in ('local', 'worktree') and not LOCAL_KEYS.fullmatch(key.lower()):
            raise Denied('git 配置不在白名单：' + key)


def check_submodules(directory):
    try:
        result = subprocess.run(['git', '-C', directory, 'ls-files', '-s', '-z'], env=git_env(), timeout=5,
                                check=True, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    except (OSError, ValueError, subprocess.SubprocessError):
        raise Denied('git 子模块预检失败') from None
    for record in result.stdout.split(b'\0'):
        if record.startswith(b'160000 '):
            path = os.fsdecode(record.split(b'\t', 1)[1])
            if os.path.lexists(directory / path / '.git'):
                raise Denied('仓库含已检出的子模块，只读 git 不可用')


def git_readonly(op, args):
    if op not in GIT_FLAGS:
        return False
    # show defaults to a patch even without -p.
    if op == 'show' and not {'--stat', '--name-only', '--name-status', '-s'}.intersection(args):
        return False
    if op == 'diff' and not {'--stat', '--name-only', '--name-status', '--shortstat'}.intersection(args):
        return False
    it = iter(args)
    for arg in it:
        if arg in GIT_FLAGS[op]:
            continue
        if op == 'log' and (re.fullmatch(r'(?:-n?\d+|--max-count=\d+)', arg)
                            or (arg == '-n' and next(it, '').isdigit())):
            continue
        if op == 'show' and re.fullmatch(r'HEAD(?:[~^]\d+)?', arg):
            continue
        if op in ('diff', 'log') and re.fullmatch(r'(?:HEAD(?:[~^]\d*)?|[0-9a-fA-F]{4,40})', arg):
            continue
        return False
    return True


def web_host(url):
    if not isinstance(url, str) or re.search(r'[\\\s\x00-\x1f]', url):
        return None
    try:
        parsed = urlsplit(url)
        if parsed.scheme in ('http', 'https') and parsed.username is None and parsed.port in (None, 80, 443):
            return parsed.hostname
    except ValueError:
        pass
    return None


def allowed_url(url):
    host = web_host(url)
    return bool(host and (url in os.environ.get('WB_FETCH_URLS', '').splitlines() or
                          any(host == d or host.endswith('.' + d) for d in PLATFORMS)))


def authorize(event, cfg):
    name, args = event['tool_name'], event['tool_input']
    if not isinstance(args, dict):
        raise Denied('工具参数无效')
    for key in ('file_path', 'path', 'pattern' if name == 'Glob' else 'glob'):
        if key in args:
            path_limit(args[key])
    argv = split_command(args['command']) if name == 'Bash' else None
    if name in ('Write', 'Edit') and os.environ.get('WB_CONFIRMED_CMDS'):
        raise Denied('确认轮不可写文件')
    policy = Policy(cfg)
    role = cfg.get('role')
    if role not in (None, 'reader', 'supervisor'):
        raise Denied('未知角色')
    if role == 'reader' and name not in READER_TOOLS:
        raise Denied('reader 只有网页工具')
    if name in READER_TOOLS:
        if role == 'supervisor' or (name == 'WebFetch' and not allowed_url(args['url'])):
            raise Denied('只读助手仅可抓取本条原始 URL 或平台域名')
    elif name == 'Read':
        policy.read_file(args['file_path'])
    elif name in ('Grep', 'Glob'):
        policy.search(name, args)
    elif name in ('Edit', 'Write'):
        policy.write_file(name, args)
    elif name == 'Bash':
        policy.bash(args, argv)
    elif name in ('Task', 'Agent') and role is None and args.get('subagent_type') == 'reader':
        # Only relevant to clients using --agents; the standalone reader needs neither.
        return
    else:
        raise Denied('工具不在白名单内')


if __name__ == '__main__':
    try:
        authorize(json.load(sys.stdin), json.loads(os.environ['WB_GUARD_CONFIG']))
    except PermissionError:
        print('主管权限：无系统权限读取目标（macOS 文稿）', file=sys.stderr)
        sys.exit(2)
    except Denied as exc:
        print('主管权限：' + str(exc), file=sys.stderr)
        sys.exit(2)
    except Exception:  # noqa: BLE001 - every hook failure must return 2, never implicit allow
        print('主管权限：配置、路径或工具输入无效', file=sys.stderr)
        sys.exit(2)
