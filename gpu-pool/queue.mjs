export class PoolQueue {
  constructor(onChange=()=>{}){this.workers=new Map();this.jobs=new Map();this.onChange=onChange;}
  addWorker(id,assign,cancel){
    if(this.workers.has(id) || this.workers.size>=12)return false;
    this.workers.set(id,{id,assign,cancel,ready:false,active:null});this.changed();return true;
  }
  ready(id,ready){const w=this.workers.get(id);if(!w)return;w.ready=ready===true;this.dispatch();}
  addJob(job){
    if(this.jobs.size>=12 || this.jobs.has(job.id))return false;
    this.jobs.set(job.id,{...job,state:"waiting"});this.dispatch();return true;
  }
  seal(workerId,jobId,state,result){
    const w=this.workers.get(workerId), j=this.jobs.get(jobId);
    if(!w || !j || w.active!==jobId || j.state!=="running")return false;
    w.active=null;w.ready=false;clearTimeout(j.timer);
    this.workers.delete(workerId);this.workers.set(workerId,w);
    j.state=state;j.result=result;j.payload=null;this.dispatch();return true;
  }
  stopJob(id){
    const j=this.jobs.get(id);if(!j || !["waiting","running"].includes(j.state))return;
    const w=this.workers.get(j.worker);
    if(w?.active===id){w.cancel(id);this.seal(w.id,id,"cancelled");}
    else {j.state="cancelled";j.payload=null;this.dispatch();}
  }
  removeWorker(id){
    const w=this.workers.get(id);if(!w)return;
    this.workers.delete(id);
    const j=this.jobs.get(w.active);
    if(j?.state==="running"){clearTimeout(j.timer);j.state="failed";j.result="Другий ПК відʼєднався.";j.payload=null;}
    this.dispatch();
  }
  discard(id){
    const job=this.jobs.get(id);
    if(!job || ["waiting","running"].includes(job.state))return;
    if(job.state==="finished")URL.revokeObjectURL(job.result);
    this.jobs.delete(id);this.changed();
  }
  reset(){
    for(const j of this.jobs.values()){
      clearTimeout(j.timer);
      if(j.state==="finished")URL.revokeObjectURL(j.result);
    }
    this.workers.clear();this.jobs.clear();this.changed();
  }
  changed(){this.onChange(this);}
  dispatch(){
    for(const j of this.jobs.values()){
      if(j.state!=="waiting")continue;
      const w=[...this.workers.values()].find(x=>x.ready && !x.active);
      if(!w)break;
      w.active=j.id;w.ready=false;j.state="running";j.worker=w.id;
      j.timer=setTimeout(()=>{
        if(w.active!==j.id)return;
        w.cancel(j.id);
        this.seal(w.id,j.id,"failed","Другий ПК не відповів за 5 хвилин.");
      },300000);
      void Promise.resolve().then(()=>{if(j.state==="running")return w.assign(j);})
        .catch(()=>this.seal(w.id,j.id,"failed","Не вдалося надіслати запит."));
    }
    this.changed();
  }
}
