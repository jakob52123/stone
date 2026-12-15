import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { recordReadback, routes } from '../src/wb-copy.mjs';
import { rules } from '../src/wb-copy-rules.mjs';
import { validateSpec } from '../src/jobs.mjs';
import { platforms, readConfig } from '../src/config.mjs';
import { fingerprint } from '../src/media.mjs';
import { parseSchedule } from '../src/time.mjs';

const projectId = 'coast';
const draft = (platform, extras = {}) => ({ title:'退潮后的海岸线',desc:'礁石间的水洼映着晚霞。',
  tags:platform === 'tencent' ? ['海岸','潮汐','海边','日落','晚霞'] : ['日落','潮汐'],
  platformExtra:platform === 'bilibili' ? {category:'小剧场'} : {},...extras });
const five = () => Object.fromEntries(platforms.map(platform => [platform,draft(platform)]));
const contents = file => JSON.parse(readFileSync(file,'utf8'));
function fixture(t) {
  const home = mkdtempSync(path.join(tmpdir(),"wb copy's-"));
  t.after(() => rmSync(home,{force:true,recursive:true}));
  const file = (name, bytes) => { const f = path.join(home,name); writeFileSync(f,bytes); return f; };
  const video = file('movie.mp4','video1'), cover = file('cover.jpg','cover1');
  const dir = path.join(home,'workbench','copy');
  const config = overrides => file('config.json', JSON.stringify({platforms:overrides}));
  let revision = 0;
  async function send(action, data = {}, status = 200) {
    // Construct a fresh router every time: approval and revision must survive a restart.
    const route = routes({home}).find(r => r.path === '/api/wb/copy/' + action);
    assert.equal(route.method,action === 'state' ? 'GET' : 'POST');
    const url = new URL(route.path,'http://localhost');
    url.searchParams.set('projectId',data.projectId ?? projectId);
    const response = await route.handle({},url,action === 'state' ? undefined : {projectId,revision,...data});
    assert.equal(response.status,status,response.json.error ?? action);
    if (response.json.revision !== undefined && !data.projectId) revision = response.json.revision;
    return response.json;
  }
  const seed = (drafts = five()) => send('save',{video,drafts});
  const approve = (platform = 'douyin',status) => send('approve',{platform},status);
  return {home,video,cover,file,config,dir,send,seed,approve};
}

test('five drafts use core checks and configured bounds; invalid copy cannot advance', async t => {
  const {dir,seed,approve,send,video} = fixture(t);
  assert.ok(rules.every(r => r.source && r.check));
  const drafts = five();
  drafts.douyin.desc = drafts.douyin.title + '，晚霞落在脚边。';
  drafts.kuaishou.tags = ['潮汐','水洼','海岸','日落'];
  drafts.tencent.title = '海'.repeat(17);
  drafts.xiaohongshu.title = '光'.repeat(19) + '🌊夕阳';
  drafts.bilibili = draft('bilibili',{title:'夜'.repeat(81),platformExtra:{}});
  const s = await seed(drafts);
  assert.deepEqual(Object.keys(s.drafts),platforms);
  assert.equal(s.videoHash,fingerprint(video).sha256);
  assert.equal(contents(path.join(dir,projectId+'.json')).revision,s.revision);
  for (const p of Object.values(s.drafts)) {
    assert.equal(p.state,'draft'); assert.equal(p.readback,null);
    assert.deepEqual(p.manual,['登录过期','验证码','结果未知']);
    assert.equal(p.aiDeclared,true); assert.ok(parseSchedule(p.scheduleAt) > Date.now());
    await approve(p.platform,409);
  }
  const {douyin,kuaishou,tencent,xiaohongshu,bilibili} = s.drafts;
  assert.match(douyin.checks.join(),/首句重复标题/);
  assert.match(kuaishou.checks.join(),/超过 3/);
  assert.match(tencent.checks.join(),/超过 16/);
  assert.deepEqual(xiaohongshu.preview,[['标题','光'.repeat(19)]]);
  assert.equal(xiaohongshu.title,drafts.xiaohongshu.title);
  assert.match(bilibili.checks.join(),/超过 80.*分区/);
  const next = await send('save',{drafts:{bilibili:{title:'短片',platformExtra:{tid:123}},kuaishou:{tags:['潮汐','水洼'],desc:'＃海岸 #日落'}}});
  assert.deepEqual(next.drafts.bilibili.checks,[]);
  assert.match(next.drafts.kuaishou.checks.join(),/超过 3/);
});

test('only the chosen platform advances; export validates, uses one target, executes nothing',async t => {
  const {home,dir,video,cover,seed,send,approve} = fixture(t);
  const drafts = five();
  Object.assign(drafts.douyin,{cover,visibility:'friends'});
  await seed(drafts);
  await send('spec',{platform:'douyin'},409);
  const state = await approve();
  assert.deepEqual(Object.values(state.drafts).map(p => p.state),['approved','draft','draft','draft','draft']);
  await send('spec',{platform:'tencent'},409);
  const result = await send('spec',{platform:'douyin'});
  assert.equal(path.dirname(result.path),path.join(dir,'specs'));
  assert.match(result.command,/^autopub job create --spec '.*' --dry-run$/);
  assert.ok(result.command.includes("'\\''"));
  assert.match(result.notice,/不接受 --dry-run/);
  const spec = contents(result.path);
  const validated = validateSpec(spec,readConfig(home),Date.now());
  assert.deepEqual(spec.targets.map(p => p.platform),['douyin']);
  assert.equal(validated.targets[0].visibility,'friends');
  assert.equal(validated.targets[0].scheduleAt,state.drafts.douyin.scheduleAt);
  assert.equal(spec.aiDeclared,true); assert.equal(spec.video,realpathSync(video)); assert.equal(spec.cover,realpathSync(cover));
  assert.equal(existsSync(path.join(home,'data')),false);
  assert.deepEqual(readdirSync(path.join(dir,'specs')),[path.basename(result.path)]);
  assert.deepEqual(await send('state'),state);
});

test('platform edits are independent; identical text and identical video bytes retain approvals',async t => {
  const {seed,send,approve,file} = fixture(t);
  await seed();
  for (const p of platforms) await approve(p);
  const unchanged = await send('save',{video:file('copy.mp4','video1'),drafts:{douyin:draft('douyin')}});
  assert.ok(Object.values(unchanged.drafts).every(p => p.state === 'approved'));
  const edited = await send('save',{drafts:{kuaishou:{desc:'暮色里还有光。'}}});
  assert.equal(edited.drafts.kuaishou.state,'draft');
  assert.equal(edited.drafts.kuaishou.version,2);
  for (const p of platforms.filter(p => p !== 'kuaishou')) assert.deepEqual(edited.drafts[p],unchanged.drafts[p]);
  await approve('kuaishou');
  const changed = await send('save',{video:file('replacement.mov','video2')});
  assert.notEqual(changed.videoHash,unchanged.videoHash);
  assert.ok(Object.values(changed.drafts).every(p => p.state === 'draft' && !p.approvedAt));
  await send('spec',{platform:'douyin'},409);
});

test('same-path media replacement and account changes invalidate affected approvals before export',async t => {
  const {seed,send,approve,video,cover,config} = fixture(t);
  const drafts = five(); drafts.douyin.cover = cover;
  await seed(drafts); await approve(); await approve('tencent');
  writeFileSync(cover,'cover2');
  await send('spec',{platform:'douyin'},409);
  const changed = await send('state');
  assert.equal(changed.drafts.douyin.state,'draft'); assert.equal(changed.drafts.tencent.state,'approved');
  await approve();
  config({tencent:{nickname:'海岸短片'}});
  const s = await send('state');
  assert.equal(s.drafts.douyin.state,'approved'); assert.equal(s.drafts.tencent.state,'draft');
  await approve('tencent');
  writeFileSync(video,'video2');
  await send('spec',{platform:'douyin'},409);
  assert.ok(Object.values((await send('state')).drafts).every(p => p.state === 'draft'));
});

test('readback is revision-bound and separate from estimates; truncation blocks export',async t => {
  const {home,seed,send,approve} = fixture(t);
  await seed(); const s = await approve();
  const input = {home,projectId,revision:s.revision,platform:'douyin'};
  const filled = {...draft('douyin'),title:'退潮后'};
  await assert.rejects(recordReadback({...input,filled:{...filled,title:'autopub-dryrun-12345'}}));
  await send('save',{drafts:{douyin:{readback:filled}}},400);
  const next = await recordReadback({...input,filled});
  assert.equal(next.drafts.douyin.state,'draft');
  assert.equal(next.drafts.douyin.readback.title,'退潮后');
  assert.match(next.drafts.douyin.checks.join(),/平台回读/);
  await assert.rejects(recordReadback({...input,filled}),/变化/);
  await send('state'); await approve('douyin',409);
  const revised = await send('save',{drafts:{douyin:{title:filled.title}}});
  assert.equal(revised.drafts.douyin.readback,null);
  await recordReadback({...input,revision:revised.revision,filled});
  assert.deepEqual((await send('state')).drafts.douyin.checks,[]);
  await approve();
});

test('Tencent short title, configured limits, time, disabled targets and return',async t => {
  const {seed,send,approve,config} = fixture(t);
  config({kuaishou:{descMax:12},xiaohongshu:{titleMax:5}});
  const s = await seed();
  assert.equal(s.drafts.kuaishou.preview[0][1].length,12);
  assert.equal(s.drafts.xiaohongshu.preview[0][1].length,5);
  await approve('tencent');
  const spec = contents((await send('spec',{platform:'tencent'})).path);
  assert.equal(spec.targets[0].platformExtra.shortTitle,s.drafts.tencent.title);
  await approve('bilibili');
  assert.match((await send('spec',{platform:'bilibili'},400)).error,/平台已关闭/);
  const returned = await send('return',{platform:'tencent'});
  assert.equal(returned.drafts.tencent.state,'returned');
  await approve('tencent',409);
  await send('save',{drafts:{tencent:{scheduleAt:'2000-01-01 12:00'}}});
  await approve('tencent',409);
  await send('save',{drafts:{tencent:{scheduleAt:null}}});
  await approve('tencent');
});

test('visibility, schedule and custom covers are review inputs, never cross platforms',async t => {
  const {home,seed,approve,send,config,cover} = fixture(t);
  config({kuaishou:{enabled:true}});
  await seed();
  await approve();
  let state = await approve('kuaishou');
  const original = state.drafts.douyin;
  for (const patch of [{visibility:'private'},{cover},{scheduleAt:null}]) {
    state = await send('save',{drafts:{kuaishou:patch}});
    assert.equal(state.drafts.kuaishou.state,'draft');
    assert.deepEqual(state.drafts.douyin,original);
    await send('spec',{platform:'kuaishou'},409);
    await approve('kuaishou');
  }
  const spec = contents((await send('spec',{platform:'kuaishou'})).path);
  const result = validateSpec(spec,readConfig(home),Date.now());
  assert.equal(result.cover,realpathSync(cover));
  assert.equal(result.targets.length,1);
  assert.equal(result.targets[0].platform,'kuaishou');
  assert.equal(result.targets[0].visibility,'private');
  assert.equal(result.targets[0].scheduleAt,null);
});

test('reject forged state, path traversal, unselected media, stale requests and partial writes',async t => {
  const {send,approve,seed,dir} = fixture(t);
  await send('state',{projectId:'../outside'},400);
  await send('save',{drafts:{douyin:{state:'approved'}}},400);
  await send('save',{drafts:{douyin:{aiDeclared:false}}},400);
  await send('save',{video:'relative.mp4'},400);
  assert.equal(existsSync(dir),false);
  await send('save',{drafts:five()});
  await approve('douyin',409);
  const s = await seed();
  await send('save',{drafts:{douyin:{title:'覆盖'},tencent:{tags:'bad'}}},400);
  assert.deepEqual(await send('state'),s);
  await send('approve',{platform:'all'},400);
  await Promise.all([send('save',{drafts:{douyin:{title:'换一版'}}}),send('approve',{platform:'douyin',revision:s.revision},409)]);
  assert.equal((await send('state')).drafts.douyin.state,'draft');
  assert.equal((await send('state',{projectId:'other'})).revision,0);
});
