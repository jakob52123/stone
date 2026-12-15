import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transition } from '../src/state.mjs';

const verified = ['verified_scheduled', 'verified_reviewing', 'verified_published'];
const states = ['planned', 'dry_run_ok', 'queued', 'publishing', 'submitted', 'unknown', 'needs_attention', 'failed', 'cancelled', ...verified];
const graph = {
  planned: { cancel: 'cancelled', dry_ok: 'dry_run_ok' },
  dry_run_ok: { cancel: 'cancelled', authorize: 'queued', invalidate_media: 'planned' },
  queued: { cancel: 'cancelled', begin: 'publishing', invalidate_media: 'planned', duplicate: 'failed' },
  publishing: { evidence: 'submitted', uncertain: 'unknown' },
};
const events = ['cancel', 'dry_ok', 'authorize', 'duplicate', 'invalidate_media', 'begin', 'evidence', 'uncertain', 'publish', 'anything'];

// Enumerate both legal and illegal edges, including every possible readback destination.
for (const state of states) {
  test(`state / ${state}: ordinary events, no shortcuts`, () => {
    for (const event of events) {
      const next = graph[state]?.[event];
      if (next) assert.equal(transition(state, event), next);
      else assert.throws(() => transition(state, event), /禁止/);
    }
  });
  test(`state / ${state}: all readback edges`, () => {
    for (const to of states) {
      const pending = ['submitted', 'unknown'].includes(state);
      const legal = (pending && to === 'needs_attention') || ((pending || state === 'needs_attention') && verified.includes(to));
      if (legal) assert.equal(transition(state, 'readback', { to }), to);
      else assert.throws(() => transition(state, 'readback', { to }), /禁止/);
      assert.throws(() => transition(state, to), /禁止/);
    }
  });
  test(`state / ${state}: force and fresh absence are BOTH mandatory for retry`, () => {
    for (const force of [true, false, 1]) for (const absent of [true, false, undefined]) {
      const act = () => transition(state, 'retry', { force, absent });
      if (force === true && absent === true && state === 'needs_attention') {
        assert.equal(act(), 'queued');
      } else assert.throws(act, /禁止/);
    }
  });
}
