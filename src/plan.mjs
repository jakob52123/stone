import { draftCopy } from './copy/draft.mjs';
import { checkPlatform, file, validateSpec } from './jobs.mjs';
import { delivery, nextPublishTime, parseSchedule } from './time.mjs';

// Draft before taking the global lock: model retries must not block a due tick.
export async function draftPlan(options, config, now) {
  const video = file(options.video, 'video');
  const cover = options.cover === undefined ? null : file(options.cover, 'cover');
  const cardPath = file(options.card, 'card');
  const platforms = options.platforms === undefined
    ? Object.keys(config.platforms).filter(p => config.platforms[p].enabled)
    : options.platforms.split(',').map(p => p.trim());
  for (const p of platforms) checkPlatform(config, p);
  if (options.at !== undefined && parseSchedule(options.at) <= now) throw new Error('--at 必须晚于现在（北京时间）');
  const { targets, lint, notes } = await draftCopy({ cardPath, platforms, limits: config.platforms });
  if (!lint.ok) {
    const errors = lint.issues.map(i => `${i.platform ?? '素材'}.${i.field}: ${i.reason}`);
    throw new Error(`文案 lint 未通过，未建任务：\n${errors.join('\n')}`);
  }
  for (const warning of lint.warnings ?? []) console.error(`提醒：${warning.platform} ${warning.reason}`);
  return { video, cover, targets, notes, at: options.at };
}

export function previewPlan(plan, config, now) {
  const scheduleAt = plan.at ?? nextPublishTime(now, config.defaultPublishTime);
  const spec = {
    video: plan.video, cover: plan.cover, aiDeclared: true,
    targets: plan.targets.map(({ aiDeclared, ...target }) => ({ ...target, scheduleAt })),
  };
  validateSpec(spec, config, now);
  for (const t of spec.targets) {
    const kind = delivery(scheduleAt, now, config.platforms[t.platform].scheduleDays);
    console.log(`${t.platform} · ${scheduleAt} 北京时间 · ${kind === 'native' ? '平台定时' : '本机定时'} (${kind})`);
    console.log(`  ${t.platform === 'kuaishou' ? '描述首行' : '标题'}：${t.title}`);
    if (t.desc) console.log(`  正文：${t.desc}`);
    console.log(`  话题：${t.tags.map(tag => '#' + tag).join(' ')}`);
  }
  for (const note of plan.notes) console.log(note);
  return spec;
}
