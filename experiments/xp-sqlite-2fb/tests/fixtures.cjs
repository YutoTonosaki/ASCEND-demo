const {workout}=require('../../../my-app/tests/fixtures/session-progression.cjs');
const activation={activatedAt:'2026-09-21T00:00:00.000Z',excludedSessionIds:[]};
function session(count=1, offset=20, day='2026-09-21'){
 const s=workout([['squat',Array.from({length:Math.max(1,count)},()=>({type:'reps',reps:count?5:4}))]],offset).completed;
 s.startedAt=s.startedAt.replace('2026-09-21',day);s.completedAt=s.completedAt.replace('2026-09-21',day);
 for(const e of s.exercises)for(const set of e.sets)set.result.confirmedAt=set.result.confirmedAt.replace('2026-09-21',day);
 s.completionContext={version:1,completedAt:s.completedAt,localDay:day,timeZone:'UTC',offsetMinutes:0};return s;
}
function representative(n){
 const base=workout(['push-up','squat','bench-press','plank'].map(id=>[id,Array.from({length:3},()=>id==='plank'?{type:'time',seconds:30}:id==='bench-press'?{type:'weight_reps',reps:8,weightKg:40}:{type:'reps',reps:10})]),20).completed;
 return Array.from({length:n},(_,i)=>{const s=structuredClone(base);s.id=`00000000-0000-4000-8000-${String(i).padStart(12,'0')}`;const d=new Date(Date.UTC(2026,8,21+Math.floor(i/2),12+i%2));s.startedAt=new Date(+d-20000).toISOString();s.completedAt=d.toISOString();for(const e of s.exercises)for(const set of e.sets)set.result.confirmedAt=s.completedAt;s.completionContext={version:1,completedAt:s.completedAt,localDay:s.completedAt.slice(0,10),timeZone:'UTC',offsetMinutes:0};return s;});
}
module.exports={activation,session,representative};
