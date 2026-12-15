import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { setImmediate } from 'node:timers/promises';

// Run the panel's actual selection callback with a WebKit-like media element:
// changing src loses the position, and an expired Range may stall without error.
function panel() {
  let now = 0, signatures = 0, selected = 0;
  const nodes = [];
  class Element {
    currentTime = 0; paused = true; isConnected = true;
    append() {} replaceChildren() {} setAttribute() {} removeAttribute() {}
    classList = { add() {} };
    set src(value) { this.url = value; this.currentTime = 0; this.paused = true; }
    async play() { this.paused = false; }
  }
  const document = {
    querySelector: s => s === '#pause' ? null : new Element(), querySelectorAll: () => [],
    createTextNode:s => s,
    createElement(tag) { const n = new Element(); n.tag = tag; nodes.push(n); return n; },
  };
  const request = async (url, init) => {
    const data = JSON.parse(init.body);
    const result = url === '/api/select' ? { id:++selected, url:'/api/file/' + selected } : { url:data.path + '?' + ++signatures };
    return { ok:true, json:async () => result };
  };
  const source = readFileSync('app/web/app.js', 'utf8').replace(/^import .*$/m, '').replace(/^export /gm, '');
  vm.runInNewContext(source + '\nview = { accounts:[], defaultAt:"2027-03-14 12:00" }; newPage();', {
    document, window:{ addEventListener() {} }, request, Date:{ now:() => now }, shortError:String,
    mediaSource:node => { node.src = 'old'; node.onerror = () => {}; },
  });
  const input = nodes.find(n => n.tag === 'input');
  return { video:nodes.find(n => n.tag === 'video'), advance:ms => now += ms, count:() => signatures,
    async select(value) { input.value = value; await input.onchange(); await setImmediate(); } };
}
for (const event of ['seeking', 'waiting', 'stalled', 'error']) test(`SEC-AUTH-4: ${event} 重签保留位置和播放状态`, async () => {
  const p = panel(), v = p.video;
  await p.select('a.mp4');
  v.onloadedmetadata?.();
  for (const paused of [false, true]) {
    v.currentTime = 270.5;
    v.paused = paused;
    const old = v.url;
    p.advance(75000);
    v['on' + event]?.();
    v.onwaiting?.();
    await setImmediate();
    assert.notEqual(v.url, old);
    v.onloadedmetadata();
    assert.equal(v.currentTime, 270.5);
    assert.equal(v.paused, paused);
    v.onseeking?.();
    await setImmediate();
  }
  assert.equal(p.count(), 3);
});
