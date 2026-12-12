const {mkdtempSync,statSync}=require('node:fs');const {tmpdir}=require('node:os');const path=require('node:path');const {performance}=require('node:perf_hooks');
const {NodeLabDatabase}=require('./node-database.cjs');const {SQLiteXPRepository}=require('../src/repository.ts');const {activation,representative}=require('./fixtures.cjs');
const runs=Number(process.env.XP_SQLITE_BENCH_RUNS??3);
function stats(values){const a=[...values].sort((a,b)=>a-b);return{median:+a[Math.floor(a.length/2)].toFixed(2),p95:+a[Math.min(a.length-1,Math.ceil(a.length*.95)-1)].toFixed(2),samples:a.length};}
function footprint(file){const size=p=>{try{return statSync(p).size;}catch{return 0;}};const db=size(file),wal=size(file+'-wal'),shm=size(file+'-shm');return{db,wal,shm,total:db+wal+shm};}
async function open(){const name='ascend-xp-sqlite-lab-benchmark.db';const file=path.join(mkdtempSync(path.join(tmpdir(),'ascend-xp-sqlite-bench-')),name);const db=new NodeLabDatabase(file,name);const repo=new SQLiteXPRepository(db);await repo.initialize();await repo.activate(activation);return{db,repo,file,name};}
(async()=>{
 console.log(JSON.stringify({environment:{node:process.version,sqlite:new (require('node:sqlite').DatabaseSync)(':memory:').prepare('SELECT sqlite_version() AS v').get().v,platform:process.platform,arch:process.arch,runs,synchronous:'FULL',journal:'WAL',note:'Actual Node SQLite, not Expo/Hermes. IPC/bridge absent. Quantiles from 3 bulk runs have low statistical strength.'}}));
 for(const n of [100,500,1000,5000]){
  const sessions=representative(n);const bulk=[],sequential=[],single=[],repeat=[],total=[],lookup=[],audit=[],reopen=[],footprints=[],checkpoints=[],closed=[],sequentialFootprints=[];
  for(let run=0;run<runs;run++){
   const f=await open();let start=performance.now();await f.repo.apply(sessions.map(session=>({kind:'session',session})));bulk.push(performance.now()-start);
   for(let sample=0;sample<20;sample++){
    start=performance.now();await f.repo.apply([{kind:'session',session:sessions[n-1]}]);repeat.push(performance.now()-start);
    start=performance.now();await f.repo.read();total.push(performance.now()-start);
    start=performance.now();await f.repo.receipt(sessions[n-1].id);lookup.push(performance.now()-start);
   }
   start=performance.now();const state=await f.repo.audit();audit.push(performance.now()-start);if(state.totalXP!==Math.ceil(n/2)*60)throw Error('XP mismatch');
   footprints.push(footprint(f.file));f.db.connection.exec('PRAGMA wal_checkpoint(TRUNCATE)');checkpoints.push(footprint(f.file));await f.repo.close();closed.push(footprint(f.file));
   start=performance.now();const reopened=new NodeLabDatabase(f.file,f.name);const reader=new SQLiteXPRepository(reopened);await reader.initialize();await reader.read();reopen.push(performance.now()-start);await reopened.close();
   const seq=await open();start=performance.now();
   for(const session of sessions){const tick=performance.now();await seq.repo.apply([{kind:'session',session}]);single.push(performance.now()-tick);}
   sequential.push(performance.now()-start);const seqState=await seq.repo.audit();if(seqState.totalXP!==state.totalXP)throw Error('Sequential parity');sequentialFootprints.push(footprint(seq.file));await seq.repo.close();
  }
  console.log(JSON.stringify({sessions:n,bulkMs:stats(bulk),sequentialTotalMs:stats(sequential),singleSessionMs:stats(single),repeatMs:stats(repeat),totalReadMs:stats(total),receiptLookupMs:stats(lookup),auditMs:stats(audit),connectionReopenMs:stats(reopen),beforeCheckpoint:footprints,afterCheckpoint:checkpoints,afterClose:closed,sequentialFootprints,nodeProcessPeakRSSMiB:+(process.resourceUsage().maxRSS/1024).toFixed(1)}));
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
