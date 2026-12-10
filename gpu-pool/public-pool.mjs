import {slots,shuffled,chooseSlot} from "./slots.mjs";
import {framed,validJob,MAX_REF,MAX_WAV} from "./peer.mjs";
const Peer=globalThis.peerjs?.Peer;
const settings={secure:true,debug:0,config:{iceServers:[{urls:"stun:stun.l.google.com:19302"}]}};
const service="ai-voice-public-v1";
const models={
  large:{label:"1.7B",ref:"hf:Qwen/Qwen3-TTS-12Hz-1.7B-Base@fd4b254389122332181a7c3db7f27e918eec64e3"},
  small:{label:"0.6B",ref:"hf:Qwen/Qwen3-TTS-12Hz-0.6B-Base@5d83992436eae1d760afd27aff78a71d676296fc"}
};
const ids="form ref txt transcript language quality sendPermit make cancel status result audio wav givePermit give stop model giveStatus";
const ui=Object.fromEntries(ids.split(" ").map(i=>[i,document.getElementById("public-"+i)]));
let donor=null,request=null,out=null,Vox=null;
document.getElementById("gpu-public").hidden=false;
if(Peer)document.getElementById("cloud-providers").open=false;
const msg=s=>{ui.status.textContent=s;};
const giveMsg=s=>{ui.giveStatus.textContent=s;};
const why=e=>e?.message || String(e);
function sync(){
  ui.make.disabled=!Peer || !ui.sendPermit.checked || !!request;
  ui.cancel.disabled=!request;
  ui.give.disabled=!Peer || !!donor || !ui.givePermit.checked;
  ui.stop.disabled=!donor;
  ui.model.disabled=!!donor;
}
function clearAudio(){
  if(!out)return;
  ui.audio.pause();ui.audio.removeAttribute("src");ui.audio.load();ui.wav.removeAttribute("href");ui.result.hidden=true;
  URL.revokeObjectURL(out);out=null;
}
function stopGiving(status="Потужність більше не надається."){
  const old=donor;donor=null;
  if(old){
    old.abort.abort();old.task?.abort();old.reservation?.close();old.peer?.destroy();
    if(old.model)try{old.model.dispose();}catch{}
    old.cache=null;old.model=null;
  }
  ui.givePermit.checked=false;giveMsg(status);sync();
}
function stopRequest(status="Запит скасовано."){
  const old=request;request=null;
  if(old){old.abort.abort();old.connection?.close();old.peer?.destroy();}
  msg(status);sync();
}
function openPeer(id,signal){
  return new Promise((resolve,reject)=>{
    signal.throwIfAborted();
    const p=id?new Peer(id,settings):new Peer(settings);
    let finished=false;
    const clean=()=>{
      clearTimeout(timer);p.off("open",opened);p.off("error",failed);signal.removeEventListener("abort",aborted);
    };
    const failed=e=>{if(finished)return;finished=true;clean();p.destroy();reject(e);};
    const opened=()=>{if(finished)return;finished=true;clean();resolve(p);};
    const aborted=()=>failed(signal.reason);
    const timer=setTimeout(()=>failed(Error("Служба зʼєднання не відповіла вчасно.")),9000);
    p.on("open",opened);p.on("error",failed);signal.addEventListener("abort",aborted,{once:true});
  });
}
async function reserve(signal){
  for(const id of shuffled(slots)){
    try{return await openPeer(id,signal);}
    catch(e){signal.throwIfAborted();if(e?.type!=="unavailable-id")throw e;}
  }
  throw Error("Усі місця в тестовому пулі зайняті. Спробуй пізніше.");
}
function receiveConnections(h,con){
  if(donor!==h || con.label!==service || con.metadata?.v!==1){con.close();return;}
  if((h.pending || 0)>=5){con.close();return;}
  h.pending=(h.pending || 0)+1;
  let pending=true;
  const endPending=()=>{
    if(!pending)return;
    pending=false;
    clearTimeout(pre);h.pending--;
  };
  const pre=setTimeout(()=>{endPending();if(!con.open)con.close();},4500);
  con.on("close",endPending);con.on("error",()=>{endPending();con.close();});
  con.on("open",()=>{
    endPending();
    const dc=con.dataChannel;
    if(!dc || donor!==h){con.close();return;}
    if(!h.model || h.reservation || h.task ||
      !["any",h.variant].includes(con.metadata.quality)){
      dc.send(JSON.stringify({kind:"busy"}));setTimeout(()=>con.close(),500);return;
    }
    h.reservation=con;
    let already=false;
    const release=()=>{
      clearTimeout(limit);
      if(h.reservation===con){h.reservation=null;h.task?.abort();}
    };
    con.on("close",release);dc.addEventListener("close",release,{once:true});
    const limit=setTimeout(()=>{if(!already)con.close();release();},22000);
    const l=framed(dc,{
      allow(meta){return !already && donor===h && h.reservation===con && meta.kind==="job" && validJob(meta);},
      control(meta){if(meta.kind==="cancel" && meta.id===h.jobId)h.task?.abort();},
      frame(meta,bytes){already=true;clearTimeout(limit);void compute(h,con,l,meta,bytes);},
      error(){con.close();release();}
    });
    l.sendControl({kind:"ready",value:true,model:h.variant});
  });
}
async function compute(h,con,l,meta,bytes){
  const run=new AbortController(),signal=run.signal,m=h.model;
  h.task=run;h.jobId=meta.id;
  const timer=setTimeout(()=>run.abort(),240000);
  giveMsg("Твій ПК озвучує один запит через WebGPU…");
  try{
    if(!h.cache || h.cache.language!==meta.language || h.cache.transcript!==meta.transcript ||
      h.cache.bytes.length!==bytes.length || bytes.some((b,i)=>b!==h.cache.bytes[i])){
      const voice=await m.cloneVoice(new Blob([bytes],{type:"audio/wav"}),meta.transcript,{language:meta.language,maxSeconds:12,xvectorOnly:!meta.transcript,signal});
      signal.throwIfAborted();
      h.cache={voice,bytes,language:meta.language,transcript:meta.transcript};
    }
    const {pcm,sampleRate}=await m.synthesize(meta.text,{voice:h.cache.voice,language:meta.language,signal});
    signal.throwIfAborted();
    if(!pcm.length)throw Error("Модель не повернула звук.");
    const wav=Vox.wav(pcm,sampleRate);
    if(wav.size>MAX_WAV)throw Error("Результат завеликий.");
    await l.send({kind:"wav",id:meta.id},wav,signal);
    if(donor===h)giveMsg("WAV надіслано. GPU доступна для наступного запиту.");
  }catch(e){
    try{l.sendControl({kind:"error",id:meta.id});}catch{}
    if(donor===h)giveMsg(signal.aborted?"Запит зупинено.":why(e));
  }finally{
    clearTimeout(timer);h.task=null;h.jobId=null;if(h.reservation===con)h.reservation=null;
  }
}
ui.givePermit.onchange=()=>{if(!ui.givePermit.checked && donor)stopGiving();else sync();};
ui.give.onclick=async()=>{
  if(!Peer || donor || !ui.givePermit.checked)return;
  const h={abort:new AbortController(),variant:ui.model.value};donor=h;sync();
  try{
    giveMsg("Перевіряю апаратний WebGPU…");
    const a=await navigator.gpu?.requestAdapter({powerPreference:"high-performance"}),i=a?.info;
    if(!a || (i?.isFallbackAdapter??a.isFallbackAdapter)!==false || /swiftshader|lavapipe|llvmpipe|software|warp/i.test([i?.vendor,i?.architecture,i?.description].join(" ")))throw Error("Апаратний WebGPU недоступний. На CPU не перемикаюся.");
    h.abort.signal.throwIfAborted();
    giveMsg("Підʼєдную GPU до спільного пулу…");
    const p=await reserve(h.abort.signal);
    if(donor!==h){p.destroy();return;}
    h.peer=p;
    p.on("connection",con=>receiveConnections(h,con));
    p.on("disconnected",()=>{if(donor===h)stopGiving("Зʼєднання з пулом втрачено.");});
    p.on("error",e=>{if(donor===h && e?.type!=="peer-unavailable")stopGiving(why(e));});
    giveMsg("Завантажую ваги Qwen…");
    Vox ??= (await import("./vox.mjs")).default;
    const m=await Vox.load(models[h.variant].ref,{backend:"webgpu",hardwareOnly:true,cache:true,quant:"q8",dtype:"bf16",loadingSignal:h.abort.signal,onProgress(_p,a,b){if(b && donor===h)giveMsg("Ваги: "+Math.round(a/1e6)+" / "+Math.round(b/1e6)+" МБ");}});
    if(donor!==h){m.dispose();return;}
    if(m.info.backend!=="webgpu"){m.dispose();throw Error("GPU недоступна.");}
    h.model=m;
    m.gpu?.device?.lost?.then(()=>{if(donor===h)stopGiving("GPU стала недоступна.");});
    giveMsg("GPU готова. Запити приймаються, поки ця вкладка відкрита.");
  }catch(e){if(donor===h)stopGiving(why(e));}
};
ui.stop.onclick=()=>stopGiving();
function probe(peer,id,quality,signal){
  return new Promise((resolve,reject)=>{
    signal.throwIfAborted();
    const con=peer.connect(id,{label:service,serialization:"raw",reliable:true,metadata:{v:1,quality}});
    if(!con){reject(Error("Немає каналу."));return;}
    let done=false;
    const onError=e=>{if(e?.type==="peer-unavailable" && String(e.message).endsWith(id))fail(e);};
    const aborted=()=>fail(signal.reason);
    const clean=()=>{clearTimeout(timer);peer.off("error",onError);signal.removeEventListener("abort",aborted);};
    const fail=e=>{if(done)return;done=true;clean();con.close();reject(e);};
    const h={close:()=>con.close(),con};
    const timer=setTimeout(()=>fail(Error("GPU не відповіла.")),4400);
    peer.on("error",onError);
    signal.addEventListener("abort",aborted,{once:true});
    con.on("close",()=>{if(done)h.failed?.(Error("ПК відʼєднався."));else fail(Error("Зʼєднання закрилось."));});
    con.on("error",e=>{if(done)h.failed?.(e);else fail(e);});
    con.on("open",()=>{
      if(done)return;
      if(!con.dataChannel){fail(Error("Канал недоступний."));return;}
      h.link=framed(con.dataChannel,{
        allow:m=>h.allow?.(m)===true,
        frame:(m,b)=>h.frame?.(m,b),
        error:e=>{if(done)h.failed?.(e);else fail(e);},
        control(m){
          if(done){h.control?.(m);return;}
          if(m.kind==="busy"){fail(Error("GPU зайнята."));return;}
          if(m.kind==="ready" && m.value===true && Object.hasOwn(models,m.model) && [m.model,"any"].includes(quality)){
            done=true;clean();h.model=m.model;resolve(h);
          }
        }
      });
    });
  });
}
async function sampleWav(file){
  if(file.size>25*1024*1024)throw Error("Вибери зразок до 25 МіБ.");
  const ac=new AudioContext();let input;
  try{input=await ac.decodeAudioData(await file.arrayBuffer());}finally{await ac.close();}
  const rate=24000,len=Math.floor(Math.min(12,input.duration)*rate);
  if(len<rate)throw Error("Потрібна хоча б секунда запису.");
  const ctx=new OfflineAudioContext(1,len,rate),src=ctx.createBufferSource();
  src.buffer=input;src.connect(ctx.destination);src.start();
  const audio=await ctx.startRendering();
  Vox ??= (await import("./vox.mjs")).default;
  const wav=Vox.wav(audio.getChannelData(0),rate);
  if(wav.size>MAX_REF)throw Error("Зразок завеликий.");
  return wav;
}
ui.sendPermit.onchange=()=>{if(!ui.sendPermit.checked && request)stopRequest();else sync();};
ui.ref.onchange=()=>{if(request)stopRequest();ui.sendPermit.checked=false;sync();};
ui.cancel.onclick=()=>{try{request?.connection?.link.sendControl({kind:"cancel",id:request.id});}catch{}stopRequest();};
ui.form.onsubmit=async e=>{
  e.preventDefault();
  if(!Peer || request || !ui.sendPermit.checked || !ui.ref.files[0])return;
  const meta={kind:"job",id:crypto.randomUUID(),text:ui.txt.value.trim(),transcript:ui.transcript.value.trim(),language:ui.language.value};
  if(!validJob(meta))return;
  const h={id:meta.id,abort:new AbortController()},signal=h.abort.signal,quality=ui.quality.value;
  request=h;sync();clearAudio();
  try{
    msg("Готую короткий зразок на твоєму пристрої…");
    const sample=await sampleWav(ui.ref.files[0]);signal.throwIfAborted();
    msg("Шукаю вільний ПК, що надає GPU…");
    const p=await openPeer(null,signal);
    if(request!==h){p.destroy();return;}
    h.peer=p;
    const c=await chooseSlot(shuffled(slots),(id,s)=>probe(p,id,quality,s),signal);
    if(!c)throw Error("Зараз немає вільного сумісного ПК. Спробуй пізніше або увімкни «Поділитися GPU» на іншому пристрої.");
    if(request!==h){c.close();return;}
    h.connection=c;
    c.allow=m=>m.kind==="wav" && m.id===meta.id;
    let finish;
    const complete=new Promise((resolve,reject)=>{
      const expiry=setTimeout(()=>reject(Error("Немає результату за 5 хвилин.")),300000);
      finish=()=>{clearTimeout(expiry);signal.removeEventListener("abort",aborted);};
      const aborted=()=>reject(signal.reason);
      signal.addEventListener("abort",aborted,{once:true});
      c.failed=reject;
      c.control=m=>{if(m.kind==="error" && m.id===meta.id)reject(Error("Вибраний ПК не завершив озвучку."));};
      c.frame=(m,bytes)=>resolve(bytes);
    });
    // Observe a failure during upload before awaiting the final result.
    void complete.catch(()=>{});
    try{
      msg("Вибрано ПК з Qwen "+models[c.model].label+". Озвучую…");
      await c.link.send(meta,sample,signal);
      const bytes=await complete;
      signal.throwIfAborted();
      out=URL.createObjectURL(new Blob([bytes],{type:"audio/wav"}));
      ui.audio.src=out;ui.wav.href=out;ui.result.hidden=false;
      stopRequest("Озвучка готова. WAV отримано з іншого ПК.");
    }finally{finish();}
  }catch(e){if(request===h)stopRequest(why(e));}
};
window.addEventListener("pagehide",()=>{if(request)stopRequest();if(donor)stopGiving();});
if(!Peer)msg("Не вдалося завантажити бібліотеку зʼєднання.");
sync();
