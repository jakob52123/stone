import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// mod-bots imports the browser auth bootstrap. No network, DOM or session is needed here.
const observer = class { observe() {} };
Object.assign(globalThis, { location: { hash: '' }, window: { addEventListener() {} }, document: {},
  IntersectionObserver: observer, MutationObserver: observer });
const { cardStates, plainPreview, rowText } = await import('../app/workbench/mod-bots.js');

const issue = period => ({ id: period, role: 'delivery', delivery: { period, status: 'delivered', items: [{ id: 'i1' }, { id: 'i2' }] } });

test('追问、回复和计划消息不改变交付状态；退回或整期完成采纳才淡化', () => {
  const card = issue('2026-12-16'), messages = [card];
  const state = () => cardStates(messages).get(card.id);
  assert.equal(state(), 'pending');
  messages.push({ role: 'user', period: card.id, itemId: 'i1', text: '第一镜怎么拍？' });
  assert.equal(state(), 'pending');
  messages.push({ role: 'assistant', text: '先拍倒影。' }, { id: 'plan', proposal: { state: 'pending' } });
  assert.equal(state(), 'pending');
  card.delivery.status = 'rejected';
  assert.equal(state(), 'shelved');
  card.delivery.status = 'adopted';
  card.delivery.adopted = { itemId: 'i2' };
  assert.equal(state(), 'shelved');
});

test('只替换旧期，漏跑和补跑旧期不影响当前候选', () => {
  const a = issue('2026-12-15'), b = issue('2026-12-16');
  const missed = { id: 'missed', delivery: { period: '2026-12-17', status: 'missed', items: [] } };
  for (const messages of [[a, b, missed], [b, missed, a]]) {
    const states = cardStates(messages);
    assert.equal(states.get(a.id), 'shelved');
    assert.equal(states.get(b.id), 'pending');
  }
});

test('改计划在有后续消息时仍待选，取消或确认后才淡化', () => {
  for (const state of ['pending', 'cancelled', 'confirmed']) {
    const states = cardStates([{ id: 'plan', proposal: { state } }, issue('2026-12-16')]);
    assert.equal(states.get('plan'), state === 'pending' ? 'pending' : 'shelved');
  }
});

test('交付、巡检与计划共用的卡片不再从透明状态入场', () => {
  const css = readFileSync(new URL('../app/workbench/workbench.css', import.meta.url), 'utf8');
  const base = /^\.delivery\s*\{([^}]*)\}/m.exec(css)[1];
  assert.doesNotMatch(base, /opacity:|animation:\s*appear/);
  assert.match(css, /\.delivery\[data-state=shelved\]\s*\{\s*opacity:\s*\.55/);
});

test('左栏摘要去 Markdown，保留原文、链接文字和普通标点', () => {
  for (const [input, expected] of [
    ['**抖音** 《雨停后的石桥》已发布', '抖音 《雨停后的石桥》已发布'],
    ['# 标题', '标题'], ['`code`', 'code'], ['[链接](http://x)', '链接'], ['- 列表', '列表'],
    ['### **进度**\n1. [石桥](http://x/a(b))\n  * `a_b`\n+ __晨雾__', '进度 石桥 a_b 晨雾'],
    ['[镜头](http://examp', '镜头'], ['#话题 3.14 A-B + 2', '#话题 3.14 A-B + 2'],
    ['**`post__id`** [**链接**](http://x)', 'post__id 链接'],
  ]) assert.equal(plainPreview(input), expected);
  assert.match(rowText('巡检', '**抖音** [<石桥>](http://x)'), /class="botPreview cut">抖音 &lt;石桥&gt;<\/span>/);
});
