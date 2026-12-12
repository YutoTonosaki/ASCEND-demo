// Deliberately pure Node: keep process-kill tests independent of TS transpiler startup.
const {DatabaseSync}=require('node:sqlite');
const [file,mode,commands]=process.argv.slice(2);
const db=new DatabaseSync(file);db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; BEGIN IMMEDIATE;');
if(db.prepare('PRAGMA foreign_keys').get().foreign_keys!==1)throw Error('FK off');
if(mode==='before')db.exec("INSERT INTO xp_daily_awards VALUES ('2099-01-01','uncommitted-probe',0)");
else{
 for(const command of JSON.parse(commands))db.prepare(command.sql).run(...command.params);
 db.exec('COMMIT');
}
process.stdout.write('READY\n');setInterval(()=>{},1000);
