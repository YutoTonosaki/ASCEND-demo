const {test}=require('node:test');const assert=require('node:assert/strict');
const {mkdtempSync}=require('node:fs');const os=require('node:os');const path=require('node:path');
const {SQLiteXPRepository}=require('../../experiments/xp-sqlite-2fb/src/repository.ts');
const {NodeLabDatabase}=require('../../experiments/xp-sqlite-2fb/tests/node-database.cjs');
const {activation,session}=require('../../experiments/xp-sqlite-2fb/tests/fixtures.cjs');
const {calculateDailyXP}=require('../src/xp/domain.ts');
const name='ascend-xp-sqlite-lab-tests.db';
async function setup(t,active=true){const dir=mkdtempSync(path.join(os.tmpdir(),'ascend-xp-sqlite-'));const file=path.join(dir,name);const db=new NodeLabDatabase(file,name);const repo=new SQLiteXPRepository(db);t.after(()=>db.close());await repo.initialize();if(active)await repo.activate(activation);return{db,repo,file};}
const obs=s=>({kind:'session',session:s});
for(let n=0;n<=5;n++)test(`actual SQLite ${n} eligible sets, cap, zero receipt, retry`,async t=>{
 const{repo}=await setup(t);const s=session(n);const result=await repo.apply([obs(s)]);
 assert.equal(result.state.totalXP,Math.min(n*15,60));assert.equal(result.state.receipts,1);assert.equal(result.state.sets,Math.max(n,1));
 assert.equal(result.newlyRecoveredXP,Math.min(n*15,60));assert.equal((await repo.apply([obs(s),obs(s)])).newlyRecoveredXP,0);assert.deepEqual(await repo.audit(),result.state);
});
test('actual SQLite multiple Sessions/day and days match XP-1/Level',async t=>{
 const{repo}=await setup(t);const list=[session(2),session(4,80),session(4,120,'2026-09-22')];const result=await repo.apply(list.map(obs));
 const expected=calculateDailyXP(list.map(s=>({session:s,completionDay:s.completionContext})),activation).reduce((n,d)=>n+d.entitlement,0);
 assert.equal(result.state.totalXP,expected);assert.equal(result.state.level,2);await repo.audit();
});
test('actual SQLite inactive/old/excluded Sessions and inclusive activation',async t=>{
 const{repo,db}=await setup(t,false);await assert.rejects(repo.apply([obs(session(1))]),/activation/);
 const old=session(1),excluded=session(1,80),fresh=session(1,120);await repo.activate({activatedAt:excluded.completedAt,excludedSessionIds:[excluded.id]});
 const active=structuredClone(fresh);active.status='active';active.completedAt=null;delete active.completionContext;active.exercises[0].sets[0].result=null;
 assert.equal((await repo.apply([obs(old),obs(excluded),obs(active),obs(fresh)])).state.totalXP,15);
 const id=session(1,160);id.completedAt=excluded.completedAt;id.startedAt=old.startedAt;id.exercises[0].sets[0].result.confirmedAt=id.completedAt;id.completionContext.completedAt=id.completedAt;
 assert.equal((await repo.apply([obs(id)])).state.totalXP,30);assert.equal((await db.transaction(tx=>tx.all('PRAGMA foreign_keys'),true))[0].foreign_keys,1);
});
test('actual SQLite schema constraints prevent duplicate sets and invalid awards/FKs',async t=>{
 const{repo,db}=await setup(t);const s=session(1);await repo.apply([obs(s)]);
 await assert.rejects(db.transaction(tx=>tx.run('INSERT INTO xp_set_evidence SELECT * FROM xp_set_evidence')));
 await assert.rejects(db.transaction(tx=>tx.run('UPDATE xp_daily_awards SET amount=61')));
 await assert.rejects(db.transaction(tx=>tx.run("INSERT INTO xp_set_evidence VALUES ('missing','x','now','{}',0)")));
 const bad=session(2,80);bad.exercises[0].sets[1].id=bad.exercises[0].sets[0].id;assert.ok((await repo.apply([obs(bad)])).globalIssues.length);await repo.audit();
});
test('actual SQLite known missing/changed sources quarantine only provable days',async t=>{
 const{repo}=await setup(t);const a=session(1);await repo.apply([obs(a)]);
 const r=await repo.apply([{kind:'missing',sessionId:a.id},obs(session(4,80,'2026-09-22'))]);assert.equal(r.state.totalXP,75);assert.equal(r.state.quarantinedDays,1);
 await repo.apply([obs(session(4,100))]);assert.equal((await repo.read()).totalXP,75);
 const changed=structuredClone(a);changed.startedAt=changed.startedAt.replace('09-21','09-23');changed.completedAt=changed.completedAt.replace('09-21','09-23');changed.exercises[0].sets[0].result.confirmedAt=changed.completedAt;changed.completionContext={...changed.completionContext,completedAt:changed.completedAt,localDay:'2026-09-23'};
 const r2=await repo.apply([obs(changed),obs(session(1,140,'2026-09-24'))]);assert.equal(r2.state.totalXP,90);assert.equal(r2.state.quarantinedDays,2);assert.equal(r2.state.receipts,3);await repo.audit();
});
test('actual SQLite global unknown/missing calendar blocks batch without partial inserts',async t=>{
 const{repo}=await setup(t);const s=session(1);delete s.completionContext;
 for(const input of [[obs(s)],[{kind:'missing',sessionId:'unknown'}]]){
 const before=await repo.audit();const r=await repo.apply([...input,obs(session(4,80,'2026-09-22'))]);assert.ok(r.globalIssues.length);assert.deepEqual(await repo.audit(),before);}
});
test('actual SQLite metadata-only changes do not conflict, new duplicate conflicts cannot award',async t=>{
 const{repo}=await setup(t);const s=session(1);await repo.apply([obs(s)]);s.name='Other';s.exercises[0].exercise.name='変更';assert.equal((await repo.apply([obs(s)])).state.quarantinedDays,0);
 const a=session(1,100,'2026-09-22'),b=structuredClone(a);b.exercises[0].sets[0].result.actual.reps=20;const r=await repo.apply([obs(a),obs(b)]);assert.equal(r.state.totalXP,15);assert.equal(r.state.quarantinedDays,1);await repo.audit();
});
test('actual SQLite concurrent connections and close/reopen retain one award',async t=>{
 const f=await setup(t);const second=new NodeLabDatabase(f.file,name);t.after(()=>second.close());const other=new SQLiteXPRepository(second);await other.initialize();const s=session(3);
 const r=await Promise.all([f.repo.apply([obs(s)]),other.apply([obs(s)])]);assert.equal(r.reduce((n,x)=>n+x.newlyRecoveredXP,0),45);
 await f.db.close();await second.close();const reopened=new NodeLabDatabase(f.file,name);t.after(()=>reopened.close());assert.equal((await new SQLiteXPRepository(reopened).audit()).totalXP,45);
});
test('actual SQLite all intermediate write failures rollback receipt/sets/awards/issues',async t=>{
 const initial=await setup(t);const s=session(2);initial.db.trace.length=0;await initial.repo.apply([obs(s)]);const writes=initial.db.trace.filter(sql=>/^(INSERT|UPDATE)/.test(sql));
 for(let target=0;target<writes.length;target++)await t.test(`write ${target}`,async child=>{
 const f=await setup(child);const before=await f.repo.read();let at=0;f.db.fail=sql=>{if(/^(INSERT|UPDATE)/.test(sql)&&at++===target)throw Error('injected');};
 await assert.rejects(f.repo.apply([obs(s)]),/injected/);f.db.fail=null;assert.deepEqual(await f.repo.audit(),before);assert.equal((await f.repo.apply([obs(s)])).state.totalXP,30);
 });
});
test('actual SQLite quarantine and unrelated day writes rollback together',async t=>{
 const{repo,db}=await setup(t);const a=session(1);await repo.apply([obs(a)]);const before=await repo.audit();db.fail=sql=>{if(sql.startsWith('INSERT INTO xp_session_receipts'))throw Error('disk full fixture');};
 await assert.rejects(repo.apply([{kind:'missing',sessionId:a.id},obs(session(1,80,'2026-09-22'))]),/disk full/);db.fail=null;assert.deepEqual(await repo.audit(),before);
});
test('actual SQLite lost acknowledgment after COMMIT recovers by reread without recredit',async t=>{
 const{repo,db}=await setup(t);const s=session(2);db.afterCommit=()=>{throw Error('ack lost');};await assert.rejects(repo.apply([obs(s)]),/ack lost/);db.afterCommit=null;
 assert.equal((await repo.apply([obs(s)])).newlyRecoveredXP,0);assert.equal((await repo.audit()).totalXP,30);
});
test('actual SQLite unsupported schema and corrupted evidence preserve rows',async t=>{
 const{repo,db}=await setup(t);const s=session(1);await repo.apply([obs(s)]);await db.transaction(tx=>tx.run('PRAGMA user_version=99'));
 await assert.rejects(repo.initialize(),/Unsupported/);await assert.rejects(repo.apply([obs(session(1,80))]));await db.transaction(tx=>tx.run('PRAGMA user_version=1'));
 await db.transaction(tx=>tx.run("UPDATE xp_set_evidence SET actual_json='{}'"));await assert.rejects(repo.audit());await assert.rejects(repo.apply([obs(s)]));
 assert.equal((await db.transaction(tx=>tx.all('SELECT actual_json FROM xp_set_evidence'),true))[0].actual_json,'{}');
});

test('actual SQLite lost activation row cannot trigger silent reactivation',async t=>{
 const{repo,db}=await setup(t);await db.transaction(tx=>tx.run('DELETE FROM xp_activation'));
 await assert.rejects(repo.read(),/activation evidence/);await assert.rejects(repo.activate(activation),/activation evidence/);
 assert.equal((await db.transaction(tx=>tx.all('SELECT * FROM xp_activation'),true)).length,0);
});
test('actual SQLite unrelated asynchronous operations cannot join and rollback with another transaction',async t=>{
 const{repo,db}=await setup(t);let release;const gate=new Promise(resolve=>{release=resolve;});let entered;const ready=new Promise(resolve=>{entered=resolve;});
 const held=db.transaction(async tx=>{await tx.run("INSERT INTO xp_daily_awards VALUES ('2099-01-01','probe',0)");entered();await gate;throw Error('rollback held');});
 const rejected=assert.rejects(held,/rollback held/);await ready;let completed=false;
 const other=repo.apply([obs(session(1))]).then(r=>{completed=true;return r;});await new Promise(resolve=>setTimeout(resolve,10));assert.equal(completed,false);
 release();await rejected;assert.equal((await other).state.totalXP,15);await repo.audit();
});
test('actual SQLite transaction termination before COMMIT rolls back on fresh connection',async t=>{
 const f=await setup(t);f.db.connection.exec("BEGIN IMMEDIATE; INSERT INTO xp_daily_awards VALUES ('2099-01-01','uncommitted-probe',0);");
 await f.db.close();const fresh=new NodeLabDatabase(f.file,name);t.after(()=>fresh.close());assert.equal((await new SQLiteXPRepository(fresh).audit()).totalXP,0);
});

test('actual SQLite busy lock is bounded and explicit retry succeeds',async t=>{
 const f=await setup(t);const second=new NodeLabDatabase(f.file,name);t.after(()=>second.close());const other=new SQLiteXPRepository(second);await other.initialize();
 f.db.connection.exec('BEGIN IMMEDIATE');try{await assert.rejects(other.apply([obs(session(1))]),/locked|busy/i);}finally{f.db.connection.exec('ROLLBACK');}
 assert.equal((await other.apply([obs(session(1))])).state.totalXP,15);await other.audit();
});
test('actual SQLite SQLITE_FULL aborts atomically under bounded page quota',async t=>{
 const f=await setup(t);const pages=f.db.connection.prepare('PRAGMA page_count').get().page_count;f.db.connection.exec(`PRAGMA max_page_count=${pages}`);
 const {workout}=require('./fixtures/session-progression.cjs');const large=workout(Array.from({length:30},()=>['squat',Array.from({length:20},()=>({type:'reps',reps:5}))]),20).completed;large.completionContext={version:1,completedAt:large.completedAt,localDay:'2026-09-21',timeZone:'UTC',offsetMinutes:0};
 await assert.rejects(f.repo.apply([obs(large)]),/full/i);
 await f.db.close();const reopened=new NodeLabDatabase(f.file,name);t.after(()=>reopened.close());const repo=new SQLiteXPRepository(reopened);assert.equal((await repo.audit()).totalXP,0);
 reopened.connection.exec('PRAGMA max_page_count=1073741823');assert.equal((await repo.apply([obs(session(1))])).state.totalXP,15);
});

for(const mode of ['before','after'])test(`actual SQLite process termination ${mode} COMMIT preserves atomic state`,async t=>{
 const f=await setup(t);await f.db.close();const {spawn}=require('node:child_process');
 const worker=path.resolve(__dirname,'../../experiments/xp-sqlite-2fb/tests/kill-worker.cjs');
 const evidenceModule=require('../../experiments/xp-sqlite-2fb/src/evidence.ts');const source=session(1);const e=evidenceModule.project(source),c=e.completion;
 const commands=[{sql:'INSERT INTO xp_daily_awards VALUES (?,?,?)',params:[c.localDay,require('../src/xp/domain.ts').dailyXPAwardIdentity(c.localDay),15]},
 {sql:'INSERT INTO xp_session_receipts VALUES (?,?,?,?,?,?,?,?,?)',params:[e.sessionId,c.localDay,e.startedAt,c.completedAt,1,c.timeZone,c.offsetMinutes,evidenceModule.fingerprint(e),1]},
 ...e.sets.map(s=>({sql:'INSERT INTO xp_set_evidence VALUES (?,?,?,?,?)',params:[e.sessionId,s.setId,s.confirmedAt,evidenceModule.canonical(s.actual),1]}))];
 const child=spawn(process.execPath,[worker,f.file,mode,JSON.stringify(commands)],{stdio:['ignore','pipe','pipe']});
 let stderr='';child.stderr.on('data',b=>{stderr+=b;});t.after(()=>{if(child.exitCode===null)child.kill('SIGKILL');});
 await new Promise((resolve,reject)=>{let output='';const timer=setTimeout(()=>reject(Error('Worker timeout '+stderr)),15000);child.stdout.on('data',b=>{output+=b;if(output.includes('READY')){clearTimeout(timer);resolve();}});child.once('exit',code=>{clearTimeout(timer);reject(Error('Early worker exit '+code+' '+stderr));});});
 const exit=new Promise(resolve=>child.once('exit',resolve));child.kill('SIGKILL');await exit;
 const reopened=new NodeLabDatabase(f.file,name);t.after(()=>reopened.close());const state=await new SQLiteXPRepository(reopened).audit();assert.equal(state.totalXP,mode==='before'?0:15);
});

test('actual SQLite interrupted schema creation leaves no partial schema',async t=>{
 const statements=require('../../experiments/xp-sqlite-2fb/src/schema.ts').schema.length+2;
 for(let target=0;target<statements;target++)await t.test(`schema write ${target}`,async child=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'ascend-xp-sqlite-schema-'));const db=new NodeLabDatabase(path.join(dir,name),name);child.after(()=>db.close());const repo=new SQLiteXPRepository(db);let count=0;
  db.fail=sql=>{if(/^(CREATE|INSERT|PRAGMA user_version=)/.test(sql)&&count++===target)throw Error('schema interrupted');};
  await assert.rejects(repo.initialize(),/schema interrupted/);db.fail=null;
  assert.equal(db.connection.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name LIKE 'xp_%'").get().n,0);
  assert.equal(db.connection.prepare('PRAGMA user_version').get().user_version,0);await repo.initialize();assert.equal((await repo.read()).activatedAt,null);
 });
});
test('actual SQLite interrupted activation is all-or-nothing and retry preserves boundary',async t=>{
 for(let target=0;target<5;target++)await t.test(`activation operation ${target}`,async child=>{
  const{repo,db}=await setup(child,false);let count=0;
  db.fail=sql=>{if((/^(INSERT|UPDATE)/.test(sql)||sql.startsWith('SELECT session_id FROM xp_excluded_sessions ORDER'))&&count++===target)throw Error('activation interrupted');};
  await assert.rejects(repo.activate({...activation,excludedSessionIds:['old-a','old-b']}),/activation interrupted/);db.fail=null;
  assert.equal((await repo.audit()).activatedAt,null);assert.equal(db.connection.prepare('SELECT COUNT(*) AS n FROM xp_excluded_sessions').get().n,0);
  const saved=await repo.activate({...activation,excludedSessionIds:['old-a','old-b']});assert.deepEqual(await repo.activate({...activation,activatedAt:'2026-09-22T00:00:00.000Z'}),saved);
 });
});
