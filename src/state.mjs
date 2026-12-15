// State changes are event-labelled: even a valid destination is forbidden without its cause.
const edges = {
  planned: { dry_ok: 'dry_run_ok' },
  dry_run_ok: { authorize: 'queued', invalidate_media: 'planned' },
  queued: { begin: 'publishing', invalidate_media: 'planned', duplicate: 'failed' },
  publishing: { evidence: 'submitted', uncertain: 'unknown' },
};
export const pending = state => state === 'submitted' || state === 'unknown';
const verified = ['verified_scheduled', 'verified_reviewing', 'verified_published'];

export function attemptedPublish(r) {
  return r.status === 'submitted' || r.attempted === true ||
    (r.attempted !== false && ['needs_user', 'unknown', 'runner_error'].includes(r.status));
}

// A retry resets only the current authorization boundary, never historical evidence.
export function replay(store, jobId, platform, events = store.events()) {
  const facts = { state: 'planned', begun: false, attempted: false, post: false, ambiguous: false, cancelReason: null };
  let unclassifiedRead = false;
  for (const e of events) {
    if (e.jobId !== jobId || e.platform !== platform) continue;
    if (e.type === 'transition') {
      if (e.event === 'evidence') facts.attempted = true;
      facts.state = e.to;
      if (e.event === 'begin' || e.event === 'retry') {
        facts.begun = e.event === 'begin';
        facts.lastPublish = null;
        unclassifiedRead = false;
      }
      if (e.event === 'uncertain' && !facts.lastPublish) facts.attempted = true; // interrupted before adapter result
      if (e.event === 'cancel') facts.cancelReason = e.reason ?? null;
      if (e.event === 'readback' && e.to.startsWith('verified_')) facts.post = true;
      // Older adapter records did not distinguish an empty list from a rejected or ambiguous post.
      if (e.event === 'readback' && e.to === 'needs_attention' && unclassifiedRead) facts.ambiguous = true;
    } else if (e.type === 'adapter' && e.action === 'publish' && e.mode === 'live') {
      facts.attempted ||= attemptedPublish(e);
      if (facts.begun) facts.lastPublish = e;
    } else if (e.type === 'adapter' && e.action === 'readback' && e.ok && facts.begun) {
      unclassifiedRead = true;
    } else if (e.type === 'readback') {
      unclassifiedRead = false;
      facts.post ||= !!e.post;
      facts.ambiguous ||= !!e.ambiguous;
    }
  }
  return facts;
}

export function inspectReplay(store, jobId, t, events) {
  const facts = replay(store, jobId, t.platform, events);
  if (facts.state !== t.state) facts.mismatch = `任务文件和事件记录对不上：${jobId}/${t.platform}，请人工核对`;
  // JSON may add evidence of a click, but can never erase a logged attempt.
  facts.attempted ||= t.attempted === true || t.submitEvidence != null;
  return facts;
}

export function checkedReplay(store, jobId, t, events) {
  const facts = inspectReplay(store, jobId, t, events);
  if (facts.mismatch) throw new Error(facts.mismatch);
  return facts;
}

export function neverClicked(facts) {
  return facts.state === 'needs_attention' && facts.begun && !facts.post && !facts.ambiguous && !facts.attempted &&
    facts.lastPublish?.status === 'failed' && facts.lastPublish.attempted === false;
}

export function transition(state, event, proof = {}) {
  if (state === 'needs_attention' && event === 'cancel' && neverClicked(proof)) return 'cancelled';
  if (event === 'cancel' && ['planned', 'dry_run_ok', 'queued'].includes(state) && proof.attemptAt == null) return 'cancelled';
  if (Object.hasOwn(edges, state) && Object.hasOwn(edges[state], event)) return edges[state][event];
  if (pending(state) || state === 'needs_attention') {
    if (event === 'readback' && (verified.includes(proof.to) || (pending(state) && proof.to === 'needs_attention'))) {
      return proof.to;
    }
    if (state === 'needs_attention' && event === 'retry' && proof.force === true && proof.absent === true) return 'queued';
  }
  throw new Error(`禁止状态转换: ${state} / ${event}`);
}
