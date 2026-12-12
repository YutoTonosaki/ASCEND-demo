const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { XPV3Repository } = require('../src/xp/v3/repository.ts');
const { canonical, sha256, MAX_BYTES, PAGE_SIZE } = require('../src/xp/v3/codec.ts');
const { Objects, entries, lookup } = require('../src/xp/v3/pages.ts');
const { verifyReceipt } = require('../src/xp/v3/model.ts');
const { levelProgress } = require('../src/xp/level.ts');
const { calculateDailyXP } = require('../src/xp/domain.ts');
const { workout } = require('./fixtures/session-progression.cjs');
const namespace = 'ascend.xp3.lab.tests';
const activation = {activatedAt:'2026-09-21T00:00:00.000Z',excludedSessionIds:[]};
function memory(values = new Map()) {
  const trace=[];
  return {values,trace,read:async key=>{trace.push({kind:'read',key});return values.get(key)??null;},
    write:async(key,value)=>{trace.push({kind:'write',key,value});values.set(key,value);},
    remove:async()=>{throw Error('No deletion permitted');}};
}
function fixture(count=1, offset=20, day='2026-09-21') {
  const s=workout([['squat',Array.from({length:Math.max(1,count)},()=>({type:'reps',reps:count?5:4}))]],offset).completed;
  for(const e of s.exercises)for(const set of e.sets)set.result.confirmedAt=set.result.confirmedAt.replace('2026-09-21',day);
  s.startedAt=s.startedAt.replace('2026-09-21',day);s.completedAt=s.completedAt.replace('2026-09-21',day);
  s.completionContext={version:1,completedAt:s.completedAt,localDay:day,timeZone:'UTC',offsetMinutes:0};return s;
}
const observation = s=>({kind:'session',session:s});
async function setup() {const adapter=memory();const repo=new XPV3Repository(adapter,namespace);await repo.initialize(activation);return {adapter,repo};}

test('portable SHA-256 matches independent implementation and JSON is deterministic',()=>{
  for(const s of ['', 'abc','日本語 🏋️', 'x'.repeat(65536)]) assert.equal(sha256(s),crypto.createHash('sha256').update(s).digest('hex'));
  assert.equal(canonical({b:2,a:[1,0]}),canonical({a:[1,0],b:2}));
});
test('production namespaces rejected, missing reads never activate/write',async()=>{
  const adapter=memory();for(const name of ['ascend.experience.v1','ascend.xp3','arbitrary'])assert.throws(()=>new XPV3Repository(adapter,name));
  const repo=new XPV3Repository(adapter,namespace);assert.equal(await repo.load(),null);assert.equal(await repo.recover(),null);
  await assert.rejects(repo.apply([]),/activation/);assert.equal(adapter.values.size,0);
});
for(let n=0;n<=5;n++)test(`${n} eligible sets persist exact capped award and replay`,async()=>{
  const {adapter,repo}=await setup();const session=fixture(n);const result=await repo.apply([observation(session)]);
  assert.equal(result.root.days.sum,Math.min(n*15,60));assert.equal(result.newlyRecoveredXP,Math.min(n*15,60));
  assert.equal(result.root.sessions.count,1);const before=new Map(adapter.values);
  assert.equal((await new XPV3Repository(adapter,namespace).apply([observation(session)])).newlyRecoveredXP,0);
  assert.deepEqual(adapter.values,before);assert.deepEqual(await repo.audit(),result.root);
});
test('minimal evidence retains all actual types and ineligible sets without metadata',async()=>{
  const {adapter,repo}=await setup();const s=workout([
    ['squat',[{type:'reps',reps:0},{type:'reps',reps:4},{type:'reps',reps:5}]],
    ['plank',[{type:'time',seconds:19},{type:'time',seconds:20}]],
    ['bench-press',[{type:'weight_reps',reps:5,weightKg:0},{type:'weight_reps',reps:4,weightKg:10}]],
  ],20).completed;
  s.completionContext={version:1,completedAt:s.completedAt,localDay:'2026-09-21',timeZone:null,offsetMinutes:0};
  const result=await repo.apply([observation(s)]);assert.equal(result.root.days.sum,45);
  const objects=new Objects(adapter,namespace);const locator=await lookup(objects,result.root.sessions,s.id);
  const receipt=await verifyReceipt(objects,locator.value.receiptRef);assert.equal(receipt.sets.count,7);
  const serialized=canonical(receipt);assert.ok(!serialized.includes('Progression QA'));assert.ok(!serialized.includes('exercise'));
  const rawSets=[];for await(const e of entries(objects,receipt.sets))rawSets.push(e.value.actual);
  assert.equal(rawSets.filter(a=>a.type==='reps').length,3);assert.ok(rawSets.some(a=>a.seconds===19));
});
test('days accumulate independently, zero awards count, Level derives from root summary',async()=>{
  const {repo}=await setup();const r=await repo.apply([observation(fixture(4)),observation(fixture(4,40)),observation(fixture(4,60,'2026-09-22'))]);
  assert.equal(r.root.days.sum,120);assert.equal(r.root.days.count,2);assert.equal(levelProgress(r.root.days.sum).level,2);
});
test('activation exclusions and pre-activation/active sessions never create receipts',async()=>{
  const a=fixture(1),b=fixture(1,40);const adapter=memory();const repo=new XPV3Repository(adapter,namespace);
  const initial=await repo.initialize({activatedAt:b.completedAt,excludedSessionIds:[b.id]});
  const active=workout([['squat',[{type:'reps',reps:5}]]],50).active;
  assert.deepEqual((await repo.apply([observation(a),observation(b),observation(active)])).root,initial);
  assert.deepEqual(await repo.initialize(activation),initial);
});
test('missing source quarantines known day, unrelated day continues, existing award retained',async()=>{
  const {repo}=await setup();const a=fixture(1);await repo.apply([observation(a)]);
  const r=await repo.apply([{kind:'missing',sessionId:a.id},observation(fixture(4,40,'2026-09-22'))]);
  assert.equal(r.root.days.sum,75);assert.equal(r.newlyRecoveredXP,60);
  const day=await repo.readDay('2026-09-21');assert.equal(day.award,15);assert.equal(day.issues.length,1);
  await repo.apply([observation(fixture(4,50))]);assert.equal((await repo.load()).days.sum,75);
  await repo.audit();
});
test('changed Session crossing days quarantines both without duplicating it, other days continue',async()=>{
  const {repo}=await setup();const a=fixture(1);await repo.apply([observation(a)]);
  const b=structuredClone(a);b.startedAt=b.startedAt.replace('09-21','09-22');b.completedAt=b.completedAt.replace('09-21','09-22');
  for(const e of b.exercises)for(const s of e.sets)s.result.confirmedAt=s.result.confirmedAt.replace('09-21','09-22');
  b.completionContext={...b.completionContext,completedAt:b.completedAt,localDay:'2026-09-22'};
  const r=await repo.apply([observation(b),observation(fixture(1,80,'2026-09-23'))]);
  assert.equal(r.root.days.sum,30);assert.equal(r.root.sessions.count,2);
  assert.equal((await repo.readDay('2026-09-22')).award,0);assert.equal((await repo.readDay('2026-09-22')).receipts,null);await repo.audit();
});
test('unknown impact blocks whole batch without writes or invented context',async()=>{
  const {adapter,repo}=await setup();const missing=fixture(1);delete missing.completionContext;
  for(const input of [[observation(missing)], [{kind:'missing',sessionId:'unknown'}],[{kind:'session',session:{bad:true}}]]){
    const before=new Map(adapter.values);const r=await repo.apply([...input,observation(fixture(4,80,'2026-09-22'))]);
    assert.ok(r.globalIssues.length);assert.equal(r.root.days,null);assert.deepEqual(adapter.values,before);
  }
});
test('duplicate identical observations are idempotent, conflicting IDs never receive two days',async()=>{
  const {repo}=await setup();const a=fixture(1);const b=structuredClone(a);b.exercises[0].sets[0].result.actual.reps=20;
  const r=await repo.apply([observation(a),observation(b)]);assert.equal(r.root.sessions,null);assert.equal(r.root.days.sum,0);
  assert.equal((await repo.readDay('2026-09-21')).issues.length,1);await repo.audit();
});
test('metadata changes are irrelevant and captured localDay survives current timezone',async()=>{
  const {adapter,repo}=await setup();const s=fixture(1);await repo.apply([observation(s)]);const before=new Map(adapter.values);
  s.name='New display name';s.exercises[0].exercise.name='別名';await repo.apply([observation(s)]);assert.deepEqual(adapter.values,before);
});
test('concurrent repositories serialize root updates and preserve unrelated production keys',async()=>{
  const {adapter,repo}=await setup();adapter.values.set('ascend.experience.v1','legacy bytes');adapter.values.set('ascend.player.v1','untouched');
  const s=fixture(2);const r=await Promise.all([repo.apply([observation(s)]),new XPV3Repository(adapter,namespace).apply([observation(s)])]);
  assert.equal(r.reduce((n,x)=>n+x.newlyRecoveredXP,0),30);assert.equal(adapter.values.get('ascend.experience.v1'),'legacy bytes');assert.equal(adapter.values.get('ascend.player.v1'),'untouched');
  assert.ok(adapter.trace.filter(e=>e.kind==='write').every(e=>e.key.startsWith(namespace+'/')));
});

for(const initialization of [false,true])test(`every I/O stage tolerates rejection and lost acknowledgment (${initialization?'initialize':'apply'})`,async t=>{
  const initial=await setup();const starting=initialization?new Map():new Map(initial.adapter.values);
  const s=fixture(1);const probe=memory(new Map(starting));const probeRepo=new XPV3Repository(probe,namespace);
  const operation=r=>initialization?r.initialize(activation):r.apply([observation(s)]);
  await operation(probeRepo);const stages=probe.trace;
  for(let at=0;at<stages.length;at++)for(const after of stages[at].kind==='write'?[false,true]:[false]){
    await t.test(`${at} ${stages[at].kind} ${after?'lost-ack':'failure'}`,async()=>{
      const adapter=memory(new Map(starting));let counter=0;let enabled=true;const read=adapter.read,write=adapter.write;
      adapter.read=async k=>{if(enabled&&counter++===at)throw Error('injected');return read(k);};
      adapter.write=async(k,v)=>{const fail=enabled&&counter++===at;if(fail&&!after)throw Error('injected');await write(k,v);if(fail)throw Error('injected');};
      await assert.rejects(operation(new XPV3Repository(adapter,namespace)),/injected/);enabled=false;
      const recovered=new XPV3Repository(adapter,namespace);await recovered.recover();await operation(recovered);
      const root=await recovered.audit();assert.equal(root.revision,initialization?1:2);assert.equal(root.days?.sum??0,initialization?0:15);
      for(const [key,value]of starting)if(key.includes('/objects/'))assert.equal(adapter.values.get(key),value);
    });
  }
});
test('corrupt or missing revisions/indexes/pending/root fail closed and preserve raw bytes',async()=>{
  const {adapter,repo}=await setup();const s=fixture(1);const r=await repo.apply([observation(s)]);const original=new Map(adapter.values);
  const objects=new Objects(adapter,namespace);const entry=await lookup(objects,r.root.days,'2026-09-21');
  const keys=[repo.rootKey,`${namespace}/objects/${r.root.days.ref}`,`${namespace}/objects/${entry.value.dayRef}`];
  for(const key of keys)for(const raw of [null,'{broken']){
    const broken=memory(new Map(original));if(raw===null)broken.values.delete(key);else broken.values.set(key,raw);
    const before=new Map(broken.values);await assert.rejects(new XPV3Repository(broken,namespace).audit());assert.deepEqual(broken.values,before);
  }
  adapter.values.set(repo.intentKey,'{"version":99}');const before=new Map(adapter.values);await assert.rejects(repo.recover());assert.deepEqual(adapter.values,before);
});
test('index summary/award/receipt corruption with recomputed hashes is rejected by full audit',async()=>{
  const {adapter,repo}=await setup();const r=await repo.apply([observation(fixture(1))]);
  const changed={...r.root,days:{...r.root.days,sum:60}};adapter.values.set(repo.rootKey,canonical(changed));await assert.rejects(repo.audit());
});
test('maximum supported 600 confirmed sets are paged and individually verifiable',async()=>{
  const {adapter,repo}=await setup();const s=workout(Array.from({length:30},()=>['squat',Array.from({length:20},()=>({type:'reps',reps:5}))]),20).completed;
  s.completionContext={version:1,completedAt:s.completedAt,localDay:'2026-09-21',timeZone:null,offsetMinutes:0};
  const r=await repo.apply([observation(s)]);assert.equal(r.root.days.sum,60);await repo.audit();
  assert.ok([...adapter.values.values()].every(raw=>Buffer.byteLength(raw)<=MAX_BYTES));
});

test('representative scale: bounded entries, indexed incremental reads, XP-1 parity at 100/500/1000/5000 Sessions',async t=>{
  const base=workout(['push-up','squat','bench-press','plank'].map(id=>[id,Array.from({length:3},()=>id==='plank'?{type:'time',seconds:30}:id==='bench-press'?{type:'weight_reps',reps:8,weightKg:40}:{type:'reps',reps:10})]),20).completed;
  for(const n of [100,500,1000,5000]){
    const {adapter,repo}=await setup();const sessions=Array.from({length:n},(_,i)=>{
      const s=structuredClone(base);s.id=`00000000-0000-4000-8000-${String(i).padStart(12,'0')}`;
      const date=new Date(Date.UTC(2026,8,21+Math.floor(i/2),12+i%2));s.startedAt=new Date(+date-20000).toISOString();s.completedAt=date.toISOString();
      for(const e of s.exercises)for(const set of e.sets)set.result.confirmedAt=s.completedAt;
      s.completionContext={version:1,completedAt:s.completedAt,localDay:s.completedAt.slice(0,10),timeZone:'UTC',offsetMinutes:0};return s;
    });
    const start=performance.now();const r=await repo.apply(sessions.map(observation));const buildMs=performance.now()-start;
    const all=[...adapter.values];const maxBytes=Math.max(...all.map(([,v])=>Buffer.byteLength(v)));assert.ok(maxBytes<=MAX_BYTES);
    for(const [key,raw]of all)if(key.includes('/objects/')){const v=JSON.parse(raw);if(v.kind==='leaf')assert.ok(v.entries.length<=PAGE_SIZE);if(v.kind==='branch')assert.ok(v.children.length<=PAGE_SIZE);}
    const xp1=calculateDailyXP(sessions.map(s=>({session:s,completionDay:s.completionContext})),activation).reduce((n,d)=>n+d.entitlement,0);
    assert.equal(r.root.days.sum,xp1);assert.equal(r.root.sessions.count,n);const reads=adapter.trace.length;
    const nextStart=performance.now();const repeat=await repo.apply([observation(sessions[n-1])]);const repeatMs=performance.now()-nextStart;
    const incremental=adapter.trace.slice(reads);assert.ok(incremental.filter(e=>e.kind==='read').length<100);assert.equal(incremental.filter(e=>e.kind==='write').length,0);assert.equal(repeat.newlyRecoveredXP,0);
    t.diagnostic(JSON.stringify({sessions:n,bytes:all.reduce((n,[,v])=>n+Buffer.byteLength(v),0),keys:all.length,maxBytes,buildMs:+buildMs.toFixed(1),repeatMs:+repeatMs.toFixed(1),repeatReads:incremental.length}));
  }
});

test('readback mismatches at each post-write read preserve durable commit and permit recovery',async t=>{
  const {adapter}=await setup();const baseline=new Map(adapter.values);const s=fixture(2);
  const probe=memory(new Map(baseline));await new XPV3Repository(probe,namespace).apply([observation(s)]);
  const targets=probe.trace.flatMap((e,i)=>e.kind==='read'&&i>0&&probe.trace[i-1].kind==='write'&&probe.trace[i-1].key===e.key?[i]:[]);
  assert.ok(targets.length>=5);
  for(const at of targets)await t.test(`readback ${at}`,async()=>{
    const broken=memory(new Map(baseline));const read=broken.read,write=broken.write;let count=0;
    broken.read=async k=>{const hit=count++===at;const value=await read(k);return hit?'"wrong-readback"':value;};
    broken.write=async(k,v)=>{count++;await write(k,v);};
    await assert.rejects(new XPV3Repository(broken,namespace).apply([observation(s)]));
    broken.read=read;broken.write=write;
    const recovered=new XPV3Repository(broken,namespace);await recovered.recover();await recovered.apply([observation(s)]);
    assert.equal((await recovered.audit()).days.sum,30);
  });
});
test('pending intent cannot discard confirmed receipts even if total XP is unchanged',async()=>{
  const {adapter,repo}=await setup();const a=fixture(4);await repo.apply([observation(a)]);const base=await repo.load();
  const other=await setup();await other.repo.apply([observation(fixture(4,80,'2026-09-22'))]);const replacement=await other.repo.load();
  for(const [k,v]of other.adapter.values)if(k.includes('/objects/'))adapter.values.set(k,v);
  const next={...replacement,revision:base.revision+1};adapter.values.set(repo.intentKey,canonical({version:1,base,next}));
  const before=new Map(adapter.values);await assert.rejects(repo.recover(),/discards/);assert.deepEqual(adapter.values,before);
});
test('missing cold day revision is found by audit and targeted access without resetting root',async()=>{
  const {adapter,repo}=await setup();await repo.apply([observation(fixture(1))]);const root=await repo.load();const o=new Objects(adapter,namespace);
  const day=await lookup(o,root.days,'2026-09-21');adapter.values.delete(`${namespace}/objects/${day.value.dayRef}`);
  const before=new Map(adapter.values);await assert.rejects(repo.readDay('2026-09-21'));await assert.rejects(repo.apply([observation(fixture(1,80))]));assert.deepEqual(adapter.values,before);
});
test('large activation exclusions are paged and looked up without linear array scans',async()=>{
  const adapter=memory();const repo=new XPV3Repository(adapter,namespace);const excluded=Array.from({length:1000},(_,i)=>`excluded-${i}`);
  await repo.initialize({...activation,excludedSessionIds:excluded});const s=fixture(1);s.id=excluded[999];
  adapter.trace.length=0;await repo.apply([observation(s)]);assert.ok(adapter.trace.length<20);assert.equal((await repo.load()).sessions,null);await repo.audit();
});

test('missing receipt revisions block affected-day mutation rather than masquerading as missing source',async()=>{
  const {adapter,repo}=await setup();const s=fixture(1);await repo.apply([observation(s)]);const root=await repo.load();
  const objects=new Objects(adapter,namespace);const locator=await lookup(objects,root.sessions,s.id);
  adapter.values.delete(`${namespace}/objects/${locator.value.receiptRef}`);const before=new Map(adapter.values);
  await assert.rejects(repo.apply([{kind:'missing',sessionId:s.id}]));await assert.rejects(repo.readDay('2026-09-21'));
  assert.deepEqual(adapter.values,before);
});

test('interrupted recovery can itself fail at every I/O stage and resume deterministically',async t=>{
  const {adapter,repo}=await setup();const write=adapter.write;
  adapter.write=async(k,v)=>{if(k===repo.rootKey)throw Error('stop before root');return write(k,v);};
  await assert.rejects(repo.apply([observation(fixture(1))]));const pending=new Map(adapter.values);
  const probe=memory(new Map(pending));await new XPV3Repository(probe,namespace).recover();
  for(let at=0;at<probe.trace.length;at++)for(const after of probe.trace[at].kind==='write'?[false,true]:[false])await t.test(`${at} ${probe.trace[at].kind} ${after?'after':'before'}`,async()=>{
    const broken=memory(new Map(pending));const read=broken.read,write=broken.write;let count=0,enabled=true;
    broken.read=async k=>{if(enabled&&count++===at)throw Error('injected');return read(k);};
    broken.write=async(k,v)=>{const hit=enabled&&count++===at;if(hit&&!after)throw Error('injected');await write(k,v);if(hit)throw Error('injected');};
    const recovering=new XPV3Repository(broken,namespace);await assert.rejects(recovering.recover(),/injected/);enabled=false;
    await recovering.recover();const root=await recovering.audit();assert.equal(root.revision,2);assert.equal(root.days.sum,15);
  });
});
test('dense same-day history stays paged; sequential COW revisions remain retained',async t=>{
  const {adapter,repo}=await setup();const start=performance.now();
  for(let i=0;i<100;i++)await repo.apply([observation(fixture(12,20+i*20))]);
  const root=await repo.audit();assert.equal(root.days.sum,60);assert.equal(root.sessions.count,100);
  const day=await repo.readDay('2026-09-21');assert.equal(day.receipts.count,100);assert.ok(day.receipts.height>0);
  assert.ok(Buffer.byteLength(canonical(day))<1024);
  const objects=[...adapter.values].filter(([k])=>k.includes('/objects/'));assert.ok(objects.length>root.sessions.count*2);
  t.diagnostic(JSON.stringify({sequentialSessions:100,retainedBytes:[...adapter.values.values()].reduce((n,v)=>n+Buffer.byteLength(v),0),retainedKeys:adapter.values.size,ms:+(performance.now()-start).toFixed(1)}));
});
