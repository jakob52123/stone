import { defaults, isObject } from '../config.mjs';
import { checkLimits } from './limits.mjs';
import { compact, scanWords } from './wordlists.mjs';

// Keep AP-08's public limit summary; the underlying values live in config.mjs.
export const limits = Object.fromEntries(Object.entries(defaults.platforms).map(([name, p]) =>
  [name, { title: p.titleMax ?? p.descMax, desc: p.descMax, tags: p.tagsMax }]));

export const categories = ['小剧场', '鬼畜', '人工智能'];
const religiousFigures = /如来|佛祖|佛陀|菩萨|观音|观世音|菩提祖师|玉帝|玉皇大帝|王母|太上老君|老君/u;
const nonempty = value => typeof value === 'string' && value.trim().length > 0;

function repeatedOpening(title, desc) {
  const first = text => text.split(/[。！？!?；;\r\n]+/u).map(compact).find(Boolean);
  const start = first(title);
  return !!start && (start === first(desc) || compact(desc).startsWith(compact(title)));
}

function checkTarget(t, limits, report) {
  const { platform, title, desc, tags, platformExtra } = t;
  checkLimits(t, limits, report);
  if (t.aiDeclared !== true) report('aiDeclared', '必须声明 AI 生成');
  if (!['public', 'private', 'friends'].includes(t.visibility)) report('visibility', '可见范围无效');
  if (!isObject(platformExtra)) report('platformExtra', '须为对象');
  if (platform === 'bilibili') {
    const { category, tid } = platformExtra ?? {};
    if (category !== undefined ? !categories.includes(category) : !Number.isSafeInteger(tid) || tid <= 0) {
      report('platformExtra.category', `分区须为${categories.join('、')}之一，或显式指定正整数 tid`);
    }
  }
  if (platform === 'tencent' && nonempty(platformExtra?.shortTitle)) {
    for (const reason of scanWords(platformExtra.shortTitle)) report('platformExtra.shortTitle', reason);
  }
  if (platform === 'xiaohongshu' && platformExtra?.declareOriginal) report('platformExtra', '不得自行声明原创');

  const textHits = new Set();
  if (!nonempty(title) || !compact(title) || title.trim() !== title || /[\r\n]/u.test(title)) report('title', '须为无首尾空白的非空单行标题');
  if (typeof desc !== 'string') report('desc', '须为字符串，可为空串');
  for (const [field, text] of [['title', title], ['desc', desc]]) {
    if (typeof text !== 'string') continue;
    for (const reason of scanWords(text)) {
      textHits.add(reason);
      report(field, reason);
    }
  }
  // 两端合并展示，防止禁词被拆在标题末尾和正文开头。
  if (['douyin', 'kuaishou'].includes(platform) && nonempty(title) && nonempty(desc)) {
    for (const reason of scanWords(title + desc)) {
      if (!textHits.has(reason)) report('title/desc', reason);
    }
  }
  if (platform === 'douyin' && nonempty(title) && nonempty(desc) && repeatedOpening(title, desc)) {
    report('desc', '正文首句重复标题，换角度或留空');
  }
  if (!Array.isArray(tags) || !tags.length) return report('tags', '须为非空话题数组');
  const seen = new Set();
  for (const [i, tag] of tags.entries()) {
    const field = `tags[${i}]`;
    if (!nonempty(tag) || /[#＃\s]/u.test(tag) || !compact(tag)) {
      report(field, '话题须为非空的裸词，不带 #、空格');
      continue;
    }
    if (seen.has(compact(tag))) report(field, '话题重复');
    seen.add(compact(tag));
    for (const reason of scanWords(tag)) report(field, reason);
  }
  const copy = [title, desc, ...tags].filter(nonempty).join(' ');
  if (platform === 'xiaohongshu' && (/逃课|翘课|打老师/u.test(copy) || religiousFigures.test(copy))) {
    report('title/desc/tags', '小红书敏感题材：神佛、逃课或打老师，须人工复核');
  }
}

// platforms 由调用方传入以校验整批，不能让模型少写、多写或重复交付。
export function lintCopy(targets, { platforms, source = '', reference, limits = defaults.platforms } = {}) {
  const issues = [], warnings = [];
  const add = (platform, field, reason) => issues.push({ platform, field, reason });
  const seen = new Set();
  if (!Array.isArray(targets) || !targets.length) add(null, 'targets', '须为非空数组');
  for (const t of Array.isArray(targets) ? targets : []) {
    if (!isObject(t) || typeof t.platform !== 'string' || !Object.hasOwn(limits, t.platform)) {
      add(null, 'platform', '目标缺少合法平台');
      continue;
    }
    const p = t.platform;
    if (p === 'douyin' && [t.title, t.desc, ...(Array.isArray(t.tags) ? t.tags : [])].some(s => typeof s === 'string' &&
        /扫码登录|扫码验证|扫码确认|验证码|登录抖音|请先登录|重新登录|短信验证|安全验证|身份验证|实名核验|实名认证|拖动滑块|^登录$/m.test(s))) {
      warnings.push({ platform: p, field: 'title/desc/tags', reason: '抖音文案含登录或核验提示词，请核对页面是否真的要求验证' });
    }
    if (platforms && !platforms.includes(p)) add(p, 'platform', '未请求该平台');
    if (seen.has(p)) add(p, 'platform', '平台重复');
    seen.add(p);
    checkTarget(t, limits[p], (field, reason) => add(p, field, reason));
    if (reference && t.desc !== reference) add(p, 'desc', '翻拍须沿用参考视频原文案');
  }
  for (const p of platforms ?? []) if (!seen.has(p)) add(p, 'platform', '缺少该平台');
  if ((platforms?.includes('xiaohongshu') || seen.has('xiaohongshu')) && (religiousFigures.test(source) || /打老师/u.test(source))) {
    add('xiaohongshu', 'source', '素材涉及神佛或打老师，仅供拟稿，须人工复核');
  }
  return { ok: issues.length === 0, issues, ...(warnings.length ? { warnings } : {}) };
}
