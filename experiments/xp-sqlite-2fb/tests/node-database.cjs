const { DatabaseSync } = require('node:sqlite');
const { serialize, checkLabName } = require('../src/database.ts');
class NodeLabDatabase {
  constructor(path, name, options={}) {
    (options.authorizeName??checkLabName)(name);this.name=name;this.path=path;this.closed=false;this.trace=[];this.fail=options.fail??null;this.afterCommit=options.afterCommit??null;
    this.connection=new DatabaseSync(path,{timeout:250});
    this.connection.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=250; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
    if(this.connection.prepare('PRAGMA foreign_keys').get().foreign_keys!==1)throw Error('foreign keys off');
  }
  transaction(work,readOnly=false) {
    return serialize(this.path,async()=>{
      if(this.closed)throw Error('Database is closed');
      const invoke=(sql,params,all)=>{
        this.trace.push(sql);this.fail?.(sql,this.trace.length);
        const statement=this.connection.prepare(sql);
        return all?statement.all(...params):statement.run(...params);
      };
      this.connection.exec(readOnly?'BEGIN':'BEGIN IMMEDIATE');
      let committed=false;
      try {
        const result=await work({all:async(sql,params=[])=>invoke(sql,params,true),run:async(sql,params=[])=>{invoke(sql,params,false);}});
        this.connection.exec('COMMIT');committed=true;
        if(this.afterCommit)await this.afterCommit();return result;
      } catch(error) {
        if(!committed){try{this.connection.exec('ROLLBACK');}catch(rollback){this.closed=true;this.connection.close();error.rollbackFailure=rollback;}}
        throw error;
      }
    });
  }
  close(){return serialize(this.path,async()=>{if(!this.closed){this.connection.close();this.closed=true;}});}
}
module.exports={NodeLabDatabase};
