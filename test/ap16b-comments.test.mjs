import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDecision, prefilter, replyBlocked } from '../src/ai.mjs';

function checkReply(text, blocked) {
  assert.equal(replyBlocked(text), blocked, text);
  const candidate = JSON.stringify({ decision: 'reply', reason: '互动', text });
  assert.equal(parseDecision(candidate, {}, '讲得真好').decision, blocked ? 'escalate' : 'reply', text);
}

test('rv16-comments-1: 日期和重复数字不能拆开联系词', () => {
  for (const text of ['加2026我', '加2026-12-14我', '微2026信', '私2026信', '扫2026码', '主2026页',
    '公2026众号', '二维2026码', '威2026信', '加2026群', '橱2026窗', '加666666我', '二维666666码',
    '加我', '微信', '13800138000', '138-0013-8000', '2026-12-14 13800138000', '66666613800138000']) {
    assert.equal(prefilter(text)?.decision, 'skip', text);
    checkReply(text, true);
  }
  for (const text of ['电2026话', '搜666666我', '扣666666']) checkReply(text, true);
  for (const text of ['2026-12-14', '666666', '2026年第一次刷到']) {
    assert.equal(prefilter(text), undefined, text);
    checkReply(text, false);
  }
});

test('rv16-comments-2: 单位字和最多两个杂字不打断谐音号码', () => {
  const phone = '腰伞扒灵灵腰伞扒灵灵灵';
  for (const text of [phone, '腰伞扒灵灵年腰伞扒灵灵灵', '腰伞扒灵灵哈哈腰伞扒灵灵灵',
    ...[...'十百千万亿年'].map(unit => [...phone].join(unit)), '腰伞扒哈哈灵灵腰伞']) {
    assert.equal(prefilter(text)?.decision, 'skip', text);
    checkReply(text, true);
  }
  for (const text of ['腰伞扒哈哈哈灵灵腰伞', '就要ooo', '十万八千里也要追更', '二〇二六年十二月见']) {
    assert.equal(prefilter(text), undefined, text);
    checkReply(text, false);
  }
});
