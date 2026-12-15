import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const account = { enabled: true, nickname: '', scheduleDays: 7, descMax: 1000 };
export const defaults = {
  brand: '',
  defaultPublishTime: '12:00',
  quietHours: '23:00-09:00',
  tickMinutes: 10,
  commentsIntervalMinutes: 60,
  commentsDailyLimit: 100,
  commentsAutoReply: false,
  replyMaxChars: 30,
  replyMaxEmoji: 1,
  platforms: {
    douyin: { ...account, scheduleDays: 13, titleMax: 30, tagsMax: 5 },
    kuaishou: { ...account, enabled: false, scheduleDays: 13, descMax: 500, tagsMax: 3 },
    // AP-06: 31 days observed in December; the page checks the exact picker range.
    tencent: { ...account, scheduleDays: 31, titleMax: 16, shortTitleMin: 6, tagsMin: 5, tagsMax: 6 },
    xiaohongshu: { ...account, enabled: false, titleMax: 20, tagsMax: 10 },
    bilibili: { ...account, enabled: false, titleMax: 80, descMax: 2000, tagsMax: 10 },
  },
};
export const platforms = Object.keys(defaults.platforms);
export const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function checkKeys(overrides, template, name) {
  if (!isObject(overrides)) throw new Error(`${name} 必须是对象`);
  for (const key of Object.keys(overrides)) {
    if (!Object.hasOwn(template, key)) throw new Error(`${name} 未知字段 ${key}`);
  }
}

export function configFor(overrides = {}) {
  checkKeys(overrides, defaults, 'config');
  if ('platforms' in overrides) checkKeys(overrides.platforms, defaults.platforms, 'platforms');
  const config = { ...defaults, ...overrides, platforms: {} };
  if (typeof config.commentsAutoReply !== 'boolean') throw new Error('config.commentsAutoReply 应为 true 或 false');
  if (typeof config.brand !== 'string') throw new Error('config.brand 应为字符串');
  if (typeof config.defaultPublishTime !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(config.defaultPublishTime)) {
    throw new Error('defaultPublishTime 应为北京时间 HH:MM');
  }
  if (config.quietHours !== false && (typeof config.quietHours !== 'string' ||
      !/^(?:[01]\d|2[0-3]):[0-5]\d-(?:[01]\d|2[0-3]):[0-5]\d$/.test(config.quietHours) ||
      config.quietHours.slice(0,5) === config.quietHours.slice(6))) {
    throw new Error('config.quietHours 应为北京时间 HH:MM-HH:MM（起止不同）或 false');
  }
  for (const key of ['tickMinutes', 'commentsIntervalMinutes', 'commentsDailyLimit']) {
    if (!Number.isSafeInteger(config[key]) || config[key] < 1) throw new Error(`config.${key} 应为正整数`);
  }
  if (config.tickMinutes > 15) throw new Error('config.tickMinutes 不得超过 15（本机定时只有 20 分钟开始窗口）');
  if (config.commentsDailyLimit > 100) throw new Error('commentsDailyLimit 不能超过 100');
  for (const key of ['replyMaxChars', 'replyMaxEmoji']) {
    const min = key === 'replyMaxEmoji' ? 0 : 1;
    if (!Number.isSafeInteger(config[key]) || config[key] < min || config[key] > defaults[key]) {
      throw new Error(`config.${key} 应为 ${min}～${defaults[key]} 的整数`);
    }
  }
  for (const name of platforms) {
    const base = defaults.platforms[name];
    const patch = overrides.platforms?.[name];
    if (patch !== undefined) checkKeys(patch, base, name);
    const p = { ...base, ...patch };
    if (typeof p.enabled !== 'boolean' || typeof p.nickname !== 'string' || (p.nickname !== '' && !p.nickname.trim()) ||
        !Number.isSafeInteger(p.scheduleDays) || p.scheduleDays < 0) throw new Error(`${name} 平台配置不合法`);
    for (const key of ['titleMax', 'descMax', 'tagsMax']) {
      if (key in base && (!Number.isSafeInteger(p[key]) || p[key] < 1 || p[key] > base[key])) {
        throw new Error(`${name}.${key} 超出平台上限或不是正整数`);
      }
    }
    if (base.shortTitleMin && (p.shortTitleMin !== base.shortTitleMin || p.tagsMin !== base.tagsMin ||
        p.tagsMax < p.tagsMin || p.titleMax < p.shortTitleMin)) throw new Error(`${name} 平台下限不合法`);
    if (p.enabled && !existsSync(new URL(`../adapters/${name}/`, import.meta.url))) throw new Error(`${name}：该平台尚无适配器`);
    config.platforms[name] = p;
  }
  return config;
}

// Emergency notifications must still work if the normal store cannot be opened.
export function emergencyQuietHours(home) {
  try { return readConfig(home).quietHours; } catch { return defaults.quietHours; }
}

export function readConfig(home) {
  const file = path.join(home, 'config.json');
  try { return configFor(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}); }
  catch (error) { if (error instanceof SyntaxError) error.message = `${file}: ${error.message}`; throw error; }
}
