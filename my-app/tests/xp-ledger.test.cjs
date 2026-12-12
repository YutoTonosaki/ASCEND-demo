const { test } = require('node:test');
const assert = require('node:assert/strict');
const { XPRepository, XP_KEY } = require('../src/storage/xp-repository.ts');
const { SESSION_KEY } = require('../src/storage/session-repository.ts');
const { parseXPData } = require('../src/xp/activation.ts');
const { totalXP, sessionXPAttribution } = require('../src/xp/ledger.ts');
const { levelProgress } = require('../src/xp/level.ts');
const { captureCompletionContext } = require('../src/sessions/calendar.ts');
const { workout } = require('./fixtures/session-progression.cjs');
const activation = { activatedAt: '2026-09-21T00:00:00.000Z', excludedSessionIds: [] };
function session(count, offset=20, day='2026-09-21') {
  const s = workout([['squat', Array.from({length: Math.max(1,count)},()=>({type:'reps',reps:count ? 5 : 4}))]],offset).completed;
  if(day !== '2026-09-21') {
    s.startedAt = s.startedAt.replace('2026-09-21',day);
    s.completedAt = s.completedAt.replace('2026-09-21',day);
    for(const e of s.exercises) for(const set of e.sets) set.result.confirmedAt=set.result.confirmedAt.replace('2026-09-21',day);
  }
  s.completionContext = captureCompletionContext(new Date(s.completedAt),null);
  return s;
}
function setup(completed=[]) {
  const values = new Map([[XP_KEY,JSON.stringify({version:1,activation})], [SESSION_KEY,JSON.stringify({version:1,active:null,completed})],['ascend.player.v1','untouched'],['ascend.rewards.v1','untouched']]);
  const writes=[];
  const adapter={ read:async k=>values.get(k)??null, write:async(k,v)=>{writes.push(k);values.set(k,v);},remove:async k=>values.delete(k) };
  return {values,writes,adapter,repo:new XPRepository(adapter), save: list=>values.set(SESSION_KEY,JSON.stringify({version:1,active:null,completed:list}))};
}
for(let n=0;n<=5;n++) test(`${n} eligible sets, receipt even at zero, cap and reload`,async()=>{
  const f=setup([session(n)]);const r=await f.repo.reconcile();
  assert.equal(totalXP(r.data),Math.min(n*15,60));assert.equal(r.data.receipts.length,1);
  assert.equal(r.newlyRecoveredXP,Math.min(n*15,60));
  assert.equal((await new XPRepository(f.adapter).reconcile()).newlyRecoveredXP,0);
  assert.equal(f.writes.length,1);assert.ok(f.writes.every(k=>k===XP_KEY));
});
test('multiple sessions/days and derived Level',async()=>{
  const f=setup([session(3),session(4,40),session(4,60,'2026-09-22')]);
  const r=await f.repo.reconcile();assert.equal(totalXP(r.data),120);assert.equal(levelProgress(totalXP(r.data)).level,2);
  assert.equal(sessionXPAttribution(r.data).reduce((n,s)=>n+s.attributedXP,0),120);
  assert.equal(f.values.get('ascend.player.v1'),'untouched');assert.equal(f.values.get('ascend.rewards.v1'),'untouched');
});
test('late evidence changes attribution but not a full daily award',async()=>{
  const late=session(4,40),early=session(2,20);const f=setup([late]);await f.repo.reconcile();
  f.save([late,early]);const r=await f.repo.reconcile();assert.equal(r.newlyRecoveredXP,0);
  assert.deepEqual(sessionXPAttribution(r.data).map(s=>s.attributedXP),[30,30]);
});
for(const mode of ['before','ack','readback','mismatch']) test(`recovery ${mode}`,async()=>{
  const f=setup([session(2)]);const {write,read}=f.adapter;
  f.adapter.write=async(k,v)=>{if(mode==='before')throw Error('disk');await write(k,v);if(mode==='ack')throw Error('ack');};
  f.adapter.read=async k=>{if(k===XP_KEY&&f.writes.length){if(mode==='readback')throw Error('readback');if(mode==='mismatch')return JSON.stringify({version:1,activation});}return read(k);};
  await assert.rejects(f.repo.reconcile());f.adapter.write=write;f.adapter.read=read;
  const r=await new XPRepository(f.adapter).reconcile();assert.equal(totalXP(r.data),30);
  assert.equal(r.newlyRecoveredXP,mode==='before'?30:0);assert.equal(f.writes.length,1);
});
test('concurrent repositories credit once',async()=>{
  const f=setup([session(4)]);const r=await Promise.all([f.repo.reconcile(),new XPRepository(f.adapter).reconcile()]);
  assert.equal(r.reduce((n,x)=>n+x.newlyRecoveredXP,0),60);assert.equal(f.writes.length,1);
});
for(const mode of ['missing','changed','context'])test(`unresolved ${mode} preserves awards and blocks entire mutation`,async()=>{
  const a=session(2),f=setup([a]);await f.repo.reconcile();const bytes=f.values.get(XP_KEY);
  const b=session(4,80,'2026-09-22');
  if(mode==='missing')f.save([b]);
  else if(mode==='changed'){a.exercises[0].sets[0].result.actual.reps=8;f.save([a,b]);}
  else{delete b.completionContext;f.save([a,b]);}
  const r=await f.repo.reconcile();assert.equal(r.issues.length,1);assert.equal(r.newlyRecoveredXP,0);
  assert.equal(totalXP(r.data),30);assert.equal(f.values.get(XP_KEY),bytes);
});
for(const conflict of [false,true])test(`duplicate Session ids reject (${conflict})`,async()=>{
  const a=session(1),b=structuredClone(a);if(conflict)b.exercises[0].sets[0].result.actual.reps=10;
  const f=setup([a,b]);await assert.rejects(f.repo.reconcile());assert.equal(f.writes.length,0);
});
test('historical exclusions, active sessions, and absent activation',async()=>{
  const old=session(1),excluded=session(1,40),active=workout([['squat',[{type:'reps',reps:5}]]],60).active;
  const f=setup([old,excluded]);f.values.set(XP_KEY,JSON.stringify({version:1,activation:{activatedAt:excluded.completedAt,excludedSessionIds:[excluded.id]}}));
  f.values.set(SESSION_KEY,JSON.stringify({version:1,active,completed:[old,excluded]}));
  assert.equal(totalXP((await f.repo.reconcile()).data),0);assert.equal(f.writes.length,0);
  f.values.delete(XP_KEY);await assert.rejects(f.repo.reconcile(),/activation/);assert.equal(f.writes.length,0);
});
test('malformed, unsupported and inconsistent ledgers preserved',async()=>{
  const f=setup([session(1)]);const valid=(await f.repo.reconcile()).data;
  const mutations=[v=>v.dailyAwards[0].amount=60,v=>v.receipts.push(v.receipts[0]),v=>v.receipts[0].eligibleSetIds=[],v=>v.receipts[0].version=2,v=>v.dailyAwards[0].id='bad'];
  const bad=['{broken',JSON.stringify({version:3})];
  for(const change of mutations){const v=structuredClone(valid);change(v);bad.push(JSON.stringify(v));}
  for(const raw of bad){f.values.set(XP_KEY,raw);await assert.rejects(f.repo.reconcile());assert.equal(f.values.get(XP_KEY),raw);}
  assert.equal(totalXP(parseXPData(JSON.stringify(valid))),15);
});
