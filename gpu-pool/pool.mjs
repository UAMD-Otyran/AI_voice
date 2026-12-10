import {PoolQueue} from "./queue.mjs";
import {framed,validJob,MAX_REF,MAX_WAV} from "./peer.mjs";
const Peer=globalThis.peerjs?.Peer;
const ids="controller volunteer start end invite copy count submit reference transcript text language sendConsent enqueue jobs variant shareConsent share stopShare status";
const el=Object.fromEntries(ids.split(" ").map(id=>[id,document.getElementById(id)]));
const room=/^#room=(avp-[a-f0-9]{32})$/.exec(location.hash)?.[1] || null;
const options={secure:true,debug:0,config:{iceServers:[{urls:"stun:stun.l.google.com:19302"}]}};
const choices={
  large:"hf:Qwen/Qwen3-TTS-12Hz-1.7B-Base@fd4b254389122332181a7c3db7f27e918eec64e3",
  small:"hf:Qwen/Qwen3-TTS-12Hz-0.6B-Base@5d83992436eae1d760afd27aff78a71d676296fc"
};
let status=s=>{el.status.textContent=s;},operator=null,accepting=false,preparing=false, volunteer=null, Vox=null;
const openPeers=new Map(), cards=new Map();
const clean=e=>e?.message || String(e);
const sds={waiting:"Очікує вільного ПК",running:"Озвучує інший ПК",finished:"Готово",failed:"Не виконано",cancelled:"Скасовано"};
const q=new PoolQueue(render);
function render(){
  const ready=[...q.workers.values()].filter(w=>w.ready).length;
  const busy=[...q.workers.values()].filter(w=>w.active).length;
  el.count.textContent=operator?"ПК у кімнаті: "+q.workers.size+" · готових: "+ready+" · зайнятих: "+busy:"";
  el.start.disabled=!!operator || !Peer;
  el.end.disabled=!operator;
  el.copy.disabled=!el.invite.value;
  el.enqueue.disabled=!accepting || preparing || !el.sendConsent.checked || q.jobs.size>=12;
  el.share.disabled=!room || !!volunteer || !el.shareConsent.checked || !Peer;
  el.stopShare.disabled=!volunteer;
  el.variant.disabled=!!volunteer;
  for(const [id,card] of cards){if(!q.jobs.has(id)){card.el.remove();cards.delete(id);}}
  for(const j of q.jobs.values()){
    let card=cards.get(j.id);
    if(!card){
      const root=document.createElement("article"), title=document.createElement("p"), state=document.createElement("p");
      const audio=document.createElement("audio"), link=document.createElement("a"), action=document.createElement("button"), row=document.createElement("div");
      title.textContent=j.meta.text;audio.controls=true;audio.preload="none";
      link.download="voice-"+j.id.slice(0,8)+".wav";link.textContent="Скачати WAV";
      action.type="button";action.className="secondary";
      action.onclick=()=>{const now=q.jobs.get(j.id);if(["waiting","running"].includes(now?.state))q.stopJob(j.id);else q.discard(j.id);};
      row.className="job-actions";row.append(link,action);root.append(title,state,audio,row);el.jobs.append(root);
      cards.set(j.id,card={el:root,state,audio,link,action});
    }
    const done=j.state==="finished";
    card.state.textContent=sds[j.state]+(j.state==="failed" && j.result?" · "+j.result:"");
    card.audio.hidden=card.link.hidden=!done;
    if(done && card.link.getAttribute("href")!==j.result){card.audio.src=j.result;card.link.href=j.result;}
    card.action.textContent=["waiting","running"].includes(j.state)?"Скасувати":"Прибрати";
  }
}
function closeRoom(){
  const p=operator;
  operator=null;accepting=false;
  for(const c of openPeers.values())c.close();
  openPeers.clear();p?.destroy();el.invite.value="";
  q.reset();render();
}
function attachWorker(con,p){
  if(operator!==p || con.label!=="voice-pool-v1" || openPeers.size>=12 || openPeers.has(con.peer)){con.close();return;}
  const id=con.peer;openPeers.set(id,con);
  const drop=()=>{
    if(openPeers.get(id)!==con)return;
    openPeers.delete(id);q.removeWorker(id);
  };
  const timeout=setTimeout(()=>{if(!con.open){con.close();drop();}},20000);
  con.on("close",()=>{clearTimeout(timeout);drop();});
  con.on("error",()=>{clearTimeout(timeout);con.close();drop();});
  con.on("open",()=>{
    clearTimeout(timeout);
    if(openPeers.get(id)!==con || !con.dataChannel){con.close();drop();return;}
    const l=framed(con.dataChannel,{
      allow(h){return h.kind==="wav" && q.workers.get(id)?.active===h.id;},
      control(h){
        if(h.kind==="ready")q.ready(id,h.value===true);
        if(h.kind==="error")q.seal(id,h.id,"failed","Інший ПК не зміг виконати запит.");
      },
      frame(h,bytes){
        const url=URL.createObjectURL(new Blob([bytes],{type:"audio/wav"}));
        if(!q.seal(id,h.id,"finished",url))URL.revokeObjectURL(url);
      },
      error(){con.close();drop();}
    });
    if(!q.addWorker(id,j=>l.send(j.meta,j.payload),jobId=>l.sendControl({kind:"cancel",id:jobId})))con.close();
    // Wait until the worker has negotiated its channel and explicitly reports readiness.
  });
}
el.start.onclick=()=>{
  if(operator || !Peer || room)return;
  try{
    const id="avp-"+crypto.randomUUID().replace(/-/g,"");
    const p=new Peer(id,options);operator=p;render();status("Створюю кімнату…");
    p.on("error",e=>{if(operator===p){closeRoom();status("Помилка зʼєднання: "+clean(e));}});
    p.on("disconnected",()=>{if(operator===p){closeRoom();status("Служба зʼєднання недоступна. Спробуй створити кімнату ще раз.");}});
    p.on("connection",c=>attachWorker(c,p));
    p.on("open",()=>{
      if(operator!==p)return;
      const url=new URL(location.href);url.hash="room="+id;el.invite.value=url.href;
      accepting=true;render();status("Кімната готова. Надішли посилання тим, хто хоче поділитися GPU.");
    });
  }catch(e){closeRoom();status(clean(e));}
};
el.end.onclick=()=>{closeRoom();status("Кімната закрита.");};
el.copy.onclick=async()=>{try{await navigator.clipboard.writeText(el.invite.value);status("Посилання скопійовано.");}catch{el.invite.focus();el.invite.select();}};
el.sendConsent.onchange=render;
el.reference.onchange=()=>{el.sendConsent.checked=false;render();};
async function shortWav(file){
  if(file.size>25*1024*1024)throw Error("Вибери зразок до 25 МіБ.");
  const ac=new AudioContext();
  let input;
  try{input=await ac.decodeAudioData(await file.arrayBuffer());}finally{await ac.close();}
  const rate=24000,len=Math.floor(Math.min(12,input.duration)*rate);
  if(len<rate)throw Error("Потрібна щонайменше секунда запису.");
  const ctx=new OfflineAudioContext(1,len,rate),src=ctx.createBufferSource();src.buffer=input;src.connect(ctx.destination);src.start();
  const audio=await ctx.startRendering();
  Vox ??= (await import("./vox.mjs")).default;
  const wav=Vox.wav(audio.getChannelData(0),rate);
  if(wav.size>MAX_REF)throw Error("Зразок завеликий.");
  return wav;
}
el.submit.onsubmit=async ev=>{
  ev.preventDefault();
  if(!operator || !accepting || preparing || !el.sendConsent.checked || !el.reference.files[0])return;
  const meta={kind:"job",id:crypto.randomUUID(),text:el.text.value.trim(),transcript:el.transcript.value.trim(),language:el.language.value};
  if(!validJob(meta))return;
  preparing=true;render();
  const p=operator,file=el.reference.files[0];
  try{
    const payload=await shortWav(file);
    if(operator!==p || el.reference.files[0]!==file || !el.sendConsent.checked)return;
    if(!q.addJob({id:meta.id,meta,payload}))throw Error("Черга повна. Прибери завершене завдання.");
    status("Запит у черзі. Диспетчер обере один вільний ПК.");
  }catch(e){status(clean(e));}finally{preparing=false;render();}
};

function stopVolunteer(text="Участь вимкнено.",uncheck=true){
  const h=volunteer;volunteer=null;
  if(h){
    h.abort.abort();h.job?.abort();h.con?.close();h.peer?.destroy();
    if(h.model)try{h.model.dispose();}catch{}
    h.model=null;h.cache=null;
  }
  if(uncheck)el.shareConsent.checked=false;
  status(text);render();
}
function workerConnection(h,con){
  let model=h.model;
  const dc=con.dataChannel;
  if(volunteer!==h || !model || !dc){con.close();return;}
  const ready=()=>l.sendControl({kind:"ready",value:volunteer===h && !h.job});
  const l=framed(dc,{
    allow(meta){return volunteer===h && !h.job && meta.kind==="job" && validJob(meta);},
    control(meta){if(meta.kind==="cancel" && meta.id===h.jobId)h.job?.abort();},
    frame(meta,bytes){void synth(meta,bytes);},
    error(e){if(volunteer===h)stopVolunteer("Зʼєднання закрито: "+clean(e));}
  });
  async function synth(meta,bytes){
    const ctrl=new AbortController(),signal=ctrl.signal;
    h.job=ctrl;h.jobId=meta.id;
    const timer=setTimeout(()=>ctrl.abort(),240000);
    status("Виконую одну озвучку на GPU…");
    try{
      if(!h.cache || h.cache.lang!==meta.language || h.cache.transcript!==meta.transcript ||
        h.cache.bytes.length!==bytes.length || bytes.some((b,i)=>b!==h.cache.bytes[i])){
        const v=await model.cloneVoice(new Blob([bytes],{type:"audio/wav"}),meta.transcript,{language:meta.language,xvectorOnly:!meta.transcript,maxSeconds:12,signal});
        signal.throwIfAborted();h.cache={lang:meta.language,transcript:meta.transcript,bytes,voice:v};
      }
      const {pcm,sampleRate}=await model.synthesize(meta.text,{voice:h.cache.voice,language:meta.language,signal});
      signal.throwIfAborted();
      if(!pcm.length)throw Error("Модель не повернула звук.");
      const wav=Vox.wav(pcm,sampleRate);
      if(wav.size>MAX_WAV)throw Error("Результат завеликий.");
      await l.send({kind:"wav",id:meta.id},wav,signal);
      if(volunteer===h)status("Готово. Результат надіслано. Чекаю наступного запиту.");
    }catch(e){
      l.sendControl({kind:"error",id:meta.id});
      if(volunteer===h)status(signal.aborted?"Запит зупинено.":clean(e));
    }finally{clearTimeout(timer);h.job=null;h.jobId=null;if(volunteer===h)ready();}
  }
  ready();
  status("GPU підʼєднано. Чекаю на запит із цієї кімнати.");
}
el.shareConsent.onchange=()=>{if(!el.shareConsent.checked && volunteer)stopVolunteer();else render();};
el.share.onclick=async()=>{
  if(volunteer || !el.shareConsent.checked || !room || !Peer)return;
  const h={abort:new AbortController()};volunteer=h;render();
  try{
    status("Перевіряю апаратний WebGPU…");
    const a=await navigator.gpu?.requestAdapter({powerPreference:"high-performance"});
    const info=a?.info;
    if(!a || (info?.isFallbackAdapter ?? a.isFallbackAdapter)!==false ||
      /swiftshader|lavapipe|llvmpipe|software|warp/i.test([info?.vendor,info?.architecture,info?.description].join(" ")))throw Error("Апаратний WebGPU недоступний. На CPU не перемикаю.");
    h.abort.signal.throwIfAborted();
    Vox ??= (await import("./vox.mjs")).default;
    h.abort.signal.throwIfAborted();
    status("Завантажую ваги моделі…");
    const m=await Vox.load(choices[el.variant.value],{backend:"webgpu",hardwareOnly:true,cache:true,dtype:"bf16",quant:"q8",loadingSignal:h.abort.signal,onProgress(_p,a,b){if(b && volunteer===h)status("Ваги: "+Math.round(a/1e6)+" / "+Math.round(b/1e6)+" МБ");}});
    if(volunteer!==h){m.dispose();return;}
    if(m.info.backend!=="webgpu"){m.dispose();throw Error("GPU недоступний.");}
    h.model=m;
    m.gpu?.device?.lost?.then(()=>{if(volunteer===h)stopVolunteer("GPU став недоступний.");});
    status("Підʼєднуюсь до кімнати…");
    const p=new Peer(options);h.peer=p;
    p.on("error",e=>{if(volunteer===h)stopVolunteer("Не вдалося підʼєднатися: "+clean(e));});
    p.on("disconnected",()=>{if(volunteer===h)stopVolunteer("Зʼєднання втрачено.");});
    p.on("open",()=>{
      if(volunteer!==h)return;
      const con=p.connect(room,{label:"voice-pool-v1",serialization:"raw",reliable:true});
      if(!con){stopVolunteer("Кімната недоступна.");return;}
      h.con=con;
      const timer=setTimeout(()=>{if(volunteer===h && !con.open)stopVolunteer("Пряме зʼєднання не вдалося. Перевір, чи кімната ще відкрита.");},20000);
      con.on("open",()=>{clearTimeout(timer);workerConnection(h,con);});
      con.on("close",()=>{clearTimeout(timer);if(volunteer===h)stopVolunteer("Кімната закрилась або втрачено зʼєднання.");});
      con.on("error",()=>{clearTimeout(timer);if(volunteer===h)stopVolunteer("Помилка прямого зʼєднання.");});
    });
  }catch(e){if(volunteer===h)stopVolunteer(clean(e));}
};
el.stopShare.onclick=()=>stopVolunteer();
window.addEventListener("pagehide",()=>{closeRoom();if(volunteer)stopVolunteer();});
el.controller.hidden=!!room;el.volunteer.hidden=!room;
if(!Peer)status("Бібліотека PeerJS не завантажилась. Онови сторінку.");
else if(room)status("Твоя GPU ще не використовується.");
render();
