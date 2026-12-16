import test from 'node:test';
import assert from 'node:assert/strict';

// Same offline bootstrap as bot03-cards. Exercise the actual card action without a browser.
const observer = class { observe() {} };
Object.assign(globalThis, { location: { hash: '' }, window: { addEventListener() {} }, document: {},
  IntersectionObserver: observer, MutationObserver: observer });
const { adoptCandidate } = await import('../app/workbench/mod-bots.js');

test('交付卡：选题直接采纳，不调用项目选择；复盘仍要选择项目', async () => {
  const period = '2026-12-16';
  const button = { closest: selector => selector === '[data-item]' && { dataset: { item: 'i2' } } };
  const projects = [{ id: 'one', name: '短片' }];
  const posts = [], pickers = [];
  const post = (...args) => posts.push(args), insert = (_, html) => pickers.push(html);
  await adoptCandidate(button, { botId: 'topic', period }, projects, post, insert);
  assert.deepEqual(posts, [['adopt', { period, itemId: 'i2' }]]);
  assert.deepEqual(pickers, []);
  await adoptCandidate(button, { botId: 'retro', period }, projects, post, insert);
  assert.equal(posts.length, 1); assert.equal(pickers.length, 1);
  assert.match(pickers[0], /projectPicker/); assert.match(pickers[0], /data-project="one"/);
});
