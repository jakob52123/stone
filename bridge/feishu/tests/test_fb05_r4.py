"""Exercise permission boundaries under a temporary HOME, never real TCC settings."""
import json
import os
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch

from test_bridge import BridgeFixture, b, guard
from test_fb05_r2 import issue_names


def fail_at(owner, method, *paths, error=PermissionError):
    original = getattr(owner, method)

    def selective(path, *args, **kwargs):
        if Path(path) in paths:
            raise error('private error details')
        return original(path, *args, **kwargs)

    return patch.object(owner, method, selective)


@issue_names
class PermissionBoundaries(BridgeFixture):
    issue = 'fb05-r4'

    def rebuild(self):
        b.refresh_protected(self.root, self.cfg, force=True)
        return json.loads(Path(self.cfg['protectedTable']).read_text())

    def test_scandir_only_blocks_unreadable_children(self):
        blocked = [self.project / name for name in ('locked', 'offline')]
        for child in blocked:
            child.mkdir()
        # The same failed directory can be seen via is_project_root and walk.
        (self.project / 'AGENTS.md').write_text('locked/\n')
        good = self.project / 'sibling'
        good.mkdir()
        (good / 'AGENTS.md').write_text('../still-protected.md')
        with fail_at(os, 'scandir', blocked[0]), fail_at(os, 'scandir', blocked[1], error=OSError), \
                self.assertLogs(b.LOG, 'WARNING') as logs:
            table = self.rebuild()
        self.assertEqual(set(table['dirs']), set(map(str, blocked)))
        self.assertEqual(len(logs.records), 1)
        self.assertIn(f'{self.project}：权限不足，2 个子目录按受保护处理', logs.output[0])
        self.assertNotIn('private error details', logs.output[0])
        for child in blocked:
            self.assertFalse(self.write_allowed(child / 'new.md', 'x'))
        self.assertTrue(self.write_allowed(good / 'new.md', 'x'))
        self.assertTrue(self.write_allowed(self.target, 'x'))
        self.assertFalse(self.write_allowed(self.project / 'still-protected.md', 'x'))

    def test_root_scandir_still_blocks_entire_root(self):
        other = self.home / 'Other'
        other.mkdir()
        self.cfg['readRoots'].append(str(other))
        self.cfg['writeRoots'].append(str(other))
        with fail_at(os, 'scandir', self.project), self.assertLogs(b.LOG, 'WARNING') as logs:
            table = self.rebuild()
        self.assertEqual(table['dirs'], [str(self.project)])
        self.assertEqual(len(logs.records), 1)
        self.assertFalse(self.write_allowed(self.spec, 'x'))
        self.assertFalse(self.write_allowed(self.target, 'x'))
        self.assertTrue(self.write_allowed(other / 'free.md', 'x'))

    def test_rule_resolve_stat_open_protect_only_source_directories(self):
        sources = {}
        for method in ('resolve', 'stat', 'open'):
            path = self.project / method / 'AGENTS.md'
            path.parent.mkdir()
            path.touch()
            sources[method] = path
        (self.project / 'CLAUDE.md').write_text('docs/keep.md')
        with ExitStack() as stack, self.assertLogs(b.LOG, 'WARNING') as logs:
            for method, path in sources.items():
                stack.enter_context(fail_at(Path, method, path))
            table = self.rebuild()
        self.assertEqual(set(table['dirs']), {str(p.parent) for p in sources.values()})
        self.assertEqual(len(logs.records), 1)
        self.assertIn('权限不足，3 个子目录按受保护处理', logs.output[0])
        self.assertIn(str(self.project / 'docs/keep.md'), table['files'])
        self.assertTrue(self.write_allowed(self.spec, 'x'))
        for path in sources.values():
            self.assertFalse(self.write_allowed(path.parent / 'new.md', 'x'))

    def test_unreadable_external_rule_symlink_does_not_lock_project(self):
        external = self.home / 'Documents/CLAUDE.md'
        external.parent.mkdir()
        external.touch()
        (self.project / 'CLAUDE.md').symlink_to(external)
        (self.project / 'AGENTS.md').write_text('docs/good.md')
        with fail_at(Path, 'open', external):
            table = self.rebuild()
        self.assertEqual(table['dirs'], [])
        self.assertIn(str(self.project / 'docs/good.md'), table['files'])
        self.assertTrue(self.write_allowed(self.target, 'x'))

    def test_unreadable_import_does_not_interrupt_other_references(self):
        source = self.project / 'imports/step.md'
        source.parent.mkdir()
        source.touch()
        (self.project / 'AGENTS.md').write_text('@imports/step.md\nother/file.md')
        with fail_at(Path, 'open', source), self.assertLogs(b.LOG, 'WARNING'):
            table = self.rebuild()
        self.assertEqual(table['dirs'], [str(source.parent)])
        self.assertIn(str(self.project / 'other/file.md'), table['files'])
        self.assertTrue(self.write_allowed(self.spec, 'x'))

    def test_reference_probe_fallback_and_write_root_boundary(self):
        doc = self.project / 'docs/guide.md'
        unknown = self.project / 'docs/no-extension'
        folder = self.project / 'docs/rules'
        outside = self.home / 'Documents/outside.md'
        (self.project / 'AGENTS.md').write_text(
            f'docs/guide.md docs/no-extension docs/rules/ {outside} docs/after.md')
        with fail_at(os.path, 'realpath', doc, folder, outside), fail_at(Path, 'is_dir', unknown):
            table = self.rebuild()
        self.assertEqual(table['dirs'], [str(folder)])
        self.assertEqual(set(table['files']), {str(doc), str(unknown), str(self.project / 'docs/after.md')})
        self.assertFalse(self.write_allowed(doc, 'x'))
        self.assertTrue(self.write_allowed(doc.parent / 'sibling.md', 'x'))
        self.assertFalse(self.write_allowed(folder / 'new.md', 'x'))
        self.assertTrue(self.write_allowed(self.target, 'x'))

    def test_one_linked_skill_fails_but_other_skill_still_protects(self):
        registry = self.home / '.claude/skills'
        bad = self.home / 'Documents/unreadable'
        bad.mkdir(parents=True)
        (bad / 'SKILL.md').touch()
        (registry / 'bad').symlink_to(bad)
        good = registry / 'good'
        (good / 'references').mkdir(parents=True)
        (good / 'SKILL.md').write_text(str(self.spec))
        (good / 'references/details.md').write_text('~/repo/ref.md')
        for method, target in [('is_dir', bad), ('open', bad / 'SKILL.md'), ('resolve', registry / 'bad')]:
            with self.subTest(method=method), fail_at(Path, method, target), self.assertLogs(b.LOG, 'WARNING') as logs:
                table = self.rebuild()
            self.assertEqual(len(logs.records), 1)
            self.assertIn('skill unavailable: .claude/skills/bad', logs.output[0])
            self.assertNotIn(str(registry), table['dirs'])
            self.assertNotIn(str(bad), table['dirs'])
            self.assertIn(str(self.spec), table['files'])
            self.assertIn(str(self.project / 'ref.md'), table['files'])
            self.assertFalse(self.write_allowed(self.spec, 'x'))
            self.assertTrue(self.write_allowed(self.target, 'x'))

    def test_registry_itself_unreadable_is_protected(self):
        blocked = self.home / '.claude/skills'
        other = self.home / '.agents/skills/good'
        other.mkdir(parents=True)
        (other / 'SKILL.md').write_text(str(self.spec))
        with fail_at(os, 'scandir', blocked), self.assertLogs(b.LOG, 'WARNING') as logs:
            table = self.rebuild()
        self.assertIn(str(blocked), table['dirs'])
        self.assertIn('skill registry unavailable', logs.output[0])
        self.assertIn(str(self.spec), table['files'])
        self.assertTrue(self.write_allowed(self.target, 'x'))
