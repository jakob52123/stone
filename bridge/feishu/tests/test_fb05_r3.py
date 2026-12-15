"""Directory reference exceptions from the third FB-05 ruling."""
import json
from pathlib import Path

from test_bridge import BridgeFixture, b, guard
from test_fb05_r2 import issue_names


@issue_names
class DirectoryReferences(BridgeFixture):
    issue = 'fb05-r3'

    def rebuild(self):
        b.refresh_protected(self.root, self.cfg, force=True)
        return json.loads(Path(self.cfg['protectedTable']).read_text())

    def test_pure_dots_and_slashes_disappear(self):
        refs = '. ./ .. ../ ../../ ../../../ / // ..././ @../ `%2E%2E%2F`'
        self.assertEqual(list(guard.references(refs, False)), [])
        source = self.project / 'workspace/project/.pi/skills/example/SKILL.md'
        source.parent.mkdir(parents=True)
        source.write_text(refs)
        table = self.rebuild()
        for key in ('files', 'dirs', 'skipped'):
            self.assertEqual(table[key], [])
        self.assertTrue(self.write_allowed(self.project / 'workspace/project/new.md', 'x'))

    def test_source_directory_and_ancestors(self):
        parent = self.project / 'workspace'
        rules = parent / 'group/sub'
        rules.mkdir(parents=True)
        (rules / 'AGENTS.md').write_text(f'{rules}/ {parent}/ {rules.parent}/ ../plan.md')
        table = self.rebuild()
        for directory in (rules, rules.parent, parent):
            self.assertIn(str(directory), table['skipped'])
            self.assertNotIn(str(directory), table['dirs'])
            self.assertTrue(self.write_allowed(directory / 'free.md', 'x'))
        self.assertIn(str(rules.parent / 'plan.md'), table['files'])
        self.assertFalse(self.write_allowed(rules.parent / 'plan.md', 'x'))

    def test_sibling_projects_by_direct_markers(self):
        projects = []
        for i, name in enumerate(('.git', '.claude', '.agents', '.pi', '.codebuddy', 'AGENTS.local.md', 'codex.err', '.git')):
            project = self.project / f'project{i}'
            project.mkdir()
            marker = project / name
            if i < 5:
                marker.mkdir()
            else:
                marker.touch()  # includes gitfile and a rule prefix excluded from text scanning
            projects.append(project)
        (self.project / 'AGENTS.md').write_text(' '.join(f'{p.name}/' for p in projects))
        table = self.rebuild()
        for project in projects:
            self.assertIn(str(project), table['skipped'])
            self.assertNotIn(str(project), table['dirs'])
            self.assertTrue(self.write_allowed(project / 'new.md', 'x'))

    def test_write_root_and_containing_directory(self):
        parent = self.project / 'collection'
        nested = parent / 'nested'
        nested.mkdir(parents=True)
        self.cfg['writeRoots'].append(str(nested))
        (self.project / 'AGENTS.md').write_text('collection/ collection/nested/')
        table = self.rebuild()
        for directory in (parent, nested):
            self.assertIn(str(directory), table['skipped'])
            self.assertNotIn(str(directory), table['dirs'])
            self.assertTrue(self.write_allowed(directory / 'free.md', 'x'))

    def test_explicit_documents_and_ordinary_subtrees_still_protected(self):
        other = self.project / 'other'
        (other / '.git').mkdir(parents=True)
        rules = other / 'docs/rules'
        (rules / 'child/.git').mkdir(parents=True)  # descendant marker is not direct
        (rules / '.agents').touch()  # not a directory
        (rules / 'skills').mkdir()  # not a rule file
        (self.project / 'AGENTS.md').write_text('other/ other/docs/rules/ other/README.md other/future/')
        table = self.rebuild()
        self.assertIn(str(other), table['skipped'])
        self.assertIn(str(other / 'README.md'), table['files'])
        self.assertIn(str(rules), table['dirs'])
        self.assertFalse(self.write_allowed(rules / 'sub/file.md', 'x'))
        self.assertEqual(table['skipReasons'][str(other / 'future')], 'map-dir')
        self.assertTrue(self.write_allowed(other / 'future/sub/file.md', 'x'))
        self.assertFalse(self.write_allowed(other / 'README.md', 'x'))
        self.assertTrue(self.write_allowed(other / 'other.md', 'x'))
