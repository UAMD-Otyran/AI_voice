import {encodeCode,decodeCode,gather,framed,validJob,MAX_REF,MAX_WAV} from "./peer.mjs";
const ids="role internet instructions in out offer answer connect disconnect copy connection worker host model load release jobPreview approve decline sample transcript text lang consent request cancel audio download work";
const el=Object.fromEntries(ids.split(" ").map(k=>[k,document.getElementById(k)]));
const choices={
  large:"hf:Qwen/Qwen3-TTS-12Hz-1.7B-Base@fd4b254389122332181a7c3db7f27e918eec64e3",
  small:"hf:Qwen/Qwen3-TTS-12Hz-0.6B-Base@5d83992436eae1d760afd27aff78a71d676296fc"
};
let pc,dc,link,establish=false,remoteReady=false,model,Vox,loading=false,waiting,workerRun,hostRun,voiceCache,wavURL;
const isHost=()=>el.role.value==="host";
const connection=s=>{el.connection.textContent=s;};
const work=s=>{el.work.textContent=s;};
const human=e=>e?.message || String(e);
const open=()=>dc?.readyState==="open";
function sync(){
  const host=isHost(), connected=open();
  el.worker.hidden=host;el.host.hidden=!host;
  el.offer.hidden=el.connect.hidden=!host;el.answer.hidden=host;
  el.role.disabled=!!pc || establish || loading || !!model;
  el.internet.disabled=!!pc || establish;
  el.offer.disabled=!!pc || establish;el.answer.disabled=!!pc || establish;
  el.connect.disabled=establish || pc?.signalingState!=="have-local-offer" || connected;
  el.disconnect.disabled=!pc || establish;
  el.copy.disabled=!el.out.value;
  el.approve.disabled=!waiting || !model || !connected || !!workerRun;
  el.decline.disabled=!waiting && !workerRun;
  el.load.disabled=host || loading || !!model;
  el.release.disabled=!model || !!workerRun;
  el.model.disabled=loading || !!model;
  el.request.disabled=!connected || !remoteReady || !!hostRun || !el.consent.checked;
  el.cancel.disabled=!hostRun;
  el.instructions.textContent=host?"Створи запрошення і надішли код другому ПК. Встав його код відповіді та натисни «Підʼєднати відповідь».":"Встав запрошення з першого ПК. Натисни «Прийняти запрошення» і надішли йому свій код відповіді.";
}
function readiness(){
  link?.sendControl({kind:"ready",value:!!model && !workerRun && !waiting});
}
function cleanWait(){waiting=null;el.jobPreview.textContent="";el.jobPreview.hidden=true;}
function clearHost(){
  if(!hostRun)return;
  clearTimeout(hostRun.timer);
  hostRun.ctrl.abort();hostRun=null;
}
function clearWav(){
  el.audio.pause();el.audio.removeAttribute("src");el.audio.load();el.audio.hidden=true;
  el.download.removeAttribute("href");el.download.hidden=true;
  if(wavURL)URL.revokeObjectURL(wavURL);
  wavURL=null;
}
function disconnect(msg="Відʼєднано."){
  const old=pc;
  pc=null;dc=null;link=null;remoteReady=false;
  clearHost();cleanWait();workerRun?.ctrl.abort();voiceCache=null;
  old?.close();el.out.value="";el.in.value="";
  connection(msg);sync();
}
function bindChannel(channel,owner,host){
  if(pc!==owner || dc || channel.label!=="ai-voice-v1"){channel.close();return;}
  dc=channel;
  link=framed(dc,{
    allow(h){
      if(host)return h.kind==="wav" && h.id===hostRun?.id;
      return h.kind==="job" && validJob(h) && !!model && !workerRun && !waiting;
    },
    control(h){
      if(host){
        if(h.kind==="ready" && typeof h.value==="boolean"){
          remoteReady=h.value;
          if(!hostRun)work(remoteReady?"Інший ПК готовий до запиту.":"Інший ПК готує модель або зайнятий.");
        }else if(h.id===hostRun?.id && hostRun){
          if(h.kind==="status")work("Інший ПК прийняв запит.");
          if(h.kind==="error"){clearHost();work("Інший ПК відхилив або не зміг виконати запит.");}
        }
      }else if(h.kind==="cancel" && typeof h.id==="string"){
        if(waiting?.h.id===h.id){cleanWait();work("Запит скасовано.");readiness();}
        if(workerRun?.id===h.id)workerRun.ctrl.abort();
      }
      sync();
    },
    frame(h,bytes){
      if(host){
        clearHost();clearWav();
        wavURL=URL.createObjectURL(new Blob([bytes],{type:"audio/wav"}));
        el.audio.src=wavURL;el.audio.hidden=false;el.download.href=wavURL;el.download.hidden=false;
        work("WAV отримано від іншого ПК.");
      }else{
        waiting={h,bytes};
        link.sendControl({kind:"status",id:h.id});
        el.jobPreview.textContent="Підʼєднаний ПК просить озвучити: "+h.text;
        el.jobPreview.hidden=false;
        work("Чекаю на твій дозвіл виконати запит.");
        readiness();
      }
      sync();
    },
    error(e){if(pc===owner)disconnect("Зʼєднання закрито: "+human(e));},
  });
  const onOpen=()=>{
    if(pc!==owner)return;
    connection("Пряме зʼєднання встановлено.");
    el.out.value="";el.in.value="";
    if(!host)readiness();
    sync();
  };
  channel.addEventListener("open",onOpen);
  if(channel.readyState==="open")onOpen();
  channel.addEventListener("close",()=>{if(pc===owner)disconnect("Другий ПК відʼєднався.");});
  channel.addEventListener("error",()=>{if(pc===owner)disconnect("Помилка каналу WebRTC.");});
}
function create(host){
  const owner=new RTCPeerConnection({iceServers:el.internet.checked?[{urls:"stun:stun.l.google.com:19302"}]:[]});
  pc=owner;
  owner.addEventListener("connectionstatechange",()=>{
    if(pc!==owner)return;
    if(owner.connectionState==="failed")disconnect("Пряме зʼєднання не вдалося. Спробуй в одній мережі.");
  });
  if(host)bindChannel(owner.createDataChannel("ai-voice-v1"),owner,true);
  else owner.addEventListener("datachannel",ev=>bindChannel(ev.channel,owner,false));
  return owner;
}
async function makeCode(host){
  if(pc || establish)return;
  establish=true;sync();
  try{
    const incoming=host?null:decodeCode(el.in.value,"offer");
    const owner=create(host);
    if(incoming)await owner.setRemoteDescription(incoming);
    await owner.setLocalDescription(host?await owner.createOffer():await owner.createAnswer());
    await gather(owner);
    if(pc!==owner)return;
    el.out.value=encodeCode(owner.localDescription);
    connection(host?"Код запрошення готовий.":"Код відповіді готовий.");
  }catch(e){disconnect(human(e));}
  finally{establish=false;sync();}
}
el.offer.onclick=()=>void makeCode(true);
el.answer.onclick=()=>void makeCode(false);
el.connect.onclick=async()=>{
  if(establish || !pc || pc.signalingState!=="have-local-offer")return;
  establish=true;sync();
  try{
    const answer=decodeCode(el.in.value,"answer");
    connection("Встановлюю пряме зʼєднання…");
    await pc.setRemoteDescription(answer);
  }catch(e){connection(human(e));}
  finally{establish=false;sync();}
};
el.disconnect.onclick=()=>disconnect();
el.copy.onclick=async()=>{
  try{await navigator.clipboard.writeText(el.out.value);connection("Код скопійовано.");}
  catch{el.out.focus();el.out.select();connection("Скопіюй виділений код вручну.");}
};
el.role.onchange=()=>{el.in.value=el.out.value="";work("Очікую на підʼєднання.");sync();};
el.consent.onchange=sync;
el.sample.onchange=()=>{el.consent.checked=false;sync();};

el.load.onclick=async()=>{
  if(isHost() || loading || model)return;
  loading=true;sync();
  work("Перевіряю GPU перед завантаженням моделі…");
  try{
    const adapter=await navigator.gpu?.requestAdapter({powerPreference:"high-performance"});
    const info=adapter?.info;
    if(!adapter || (info?.isFallbackAdapter ?? adapter.isFallbackAdapter)!==false ||
      /swiftshader|lavapipe|llvmpipe|software|warp/i.test([info?.vendor,info?.architecture,info?.description].join(" ")))throw Error("Не вдалося підтвердити апаратний WebGPU. CPU не використовую для синтезу.");
    Vox ??= (await import("./vox.mjs")).default;
    work("Завантажую ваги моделі…");
    const next=await Vox.load(choices[el.model.value],{backend:"webgpu",hardwareOnly:true,quant:"q8",dtype:"bf16",cache:true,onProgress(_p,a,b){if(b)work("Ваги: "+Math.round(a/1e6)+" / "+Math.round(b/1e6)+" МБ");}});
    if(next.info.backend!=="webgpu"){next.dispose();throw Error("Не вдалося активувати WebGPU.");}
    model=next;
    next.gpu?.device?.lost?.then(()=>{
      if(model!==next)return;
      model=null;voiceCache=null;cleanWait();workerRun?.ctrl.abort();
      readiness();sync();work("GPU став недоступний. Завантаж модель знову.");
    });
    work("Модель готова. Чекаю запиту.");
  }catch(e){work(human(e));}
  finally{loading=false;readiness();sync();}
};
el.release.onclick=()=>{
  if(!model || workerRun)return;
  if(waiting)link?.sendControl({kind:"error",id:waiting.h.id});
  cleanWait();voiceCache=null;
  const prev=model;model=null;prev.dispose();readiness();sync();work("GPU звільнено.");
};
el.decline.onclick=()=>{
  if(workerRun){workerRun.ctrl.abort();return;}
  if(waiting)link?.sendControl({kind:"error",id:waiting.h.id});
  cleanWait();readiness();sync();work("Запит відхилено.");
};
el.approve.onclick=async()=>{
  if(!waiting || !model || !open() || workerRun)return;
  const {h,bytes}=waiting,m=model,transport=link,ctrl=new AbortController(),{signal}=ctrl;
  workerRun={id:h.id,ctrl};cleanWait();sync();
  const timer=setTimeout(()=>ctrl.abort(),240000);
  try{
    work("Готую зразок і запускаю GPU…");
    if(!voiceCache || voiceCache.lang!==h.language || voiceCache.transcript!==h.transcript ||
      voiceCache.bytes.length!==bytes.length || bytes.some((x,i)=>x!==voiceCache.bytes[i])){
      const voice=await m.cloneVoice(new Blob([bytes],{type:"audio/wav"}),h.transcript,{language:h.language,maxSeconds:12,xvectorOnly:!h.transcript,signal});
      signal.throwIfAborted();
      voiceCache={lang:h.language,transcript:h.transcript,bytes,voice};
    }
    const {pcm,sampleRate}=await m.synthesize(h.text,{voice:voiceCache.voice,language:h.language,signal});
    signal.throwIfAborted();
    if(!pcm.length)throw Error("Модель не повернула звук.");
    const wav=Vox.wav(pcm,sampleRate);
    if(wav.size>MAX_WAV)throw Error("Результат перевищив ліміт. Спробуй коротший текст.");
    work("Надсилаю WAV напряму підʼєднаному ПК…");
    await transport.send({kind:"wav",id:h.id},wav,signal);
    work("WAV надіслано. GPU більше не рахує цю задачу.");
  }catch(e){transport.sendControl({kind:"error",id:h.id});work(signal.aborted?"Зупинено.":human(e));}
  finally{clearTimeout(timer);workerRun=null;readiness();sync();}
};
async function shortWav(file){
  if(file.size>25*1024*1024)throw Error("Вибери зразок до 25 МіБ.");
  const live=new AudioContext();
  let source;
  try{source=await live.decodeAudioData(await file.arrayBuffer());}
  finally{await live.close();}
  const rate=24000, length=Math.floor(Math.min(12,source.duration)*rate);
  if(length<rate)throw Error("Потрібна щонайменше секунда запису.");
  const offline=new OfflineAudioContext(1,length,rate);
  const s=offline.createBufferSource();s.buffer=source;s.connect(offline.destination);s.start();
  const ready=await offline.startRendering();
  Vox ??= (await import("./vox.mjs")).default;
  const wav=Vox.wav(ready.getChannelData(0),rate);
  if(wav.size>MAX_REF)throw Error("Зразок завеликий.");
  return wav;
}
el.host.onsubmit=async ev=>{
  ev.preventDefault();
  if(!open() || !remoteReady || hostRun || !el.consent.checked || !el.sample.files[0])return;
  const meta={kind:"job",id:crypto.randomUUID(),text:el.text.value.trim(),transcript:el.transcript.value.trim(),language:el.lang.value};
  if(!validJob(meta))return;
  const current={id:meta.id,ctrl:new AbortController(),timer:null},transport=link,file=el.sample.files[0];
  hostRun=current;sync();
  try{
    work("Готую короткий WAV локально…");
    const wav=await shortWav(file);
    if(hostRun!==current || current.ctrl.signal.aborted)return;
    work("Надсилаю запит на інший ПК…");
    await transport.send(meta,wav,current.ctrl.signal);
    if(hostRun!==current)return;
    current.timer=setTimeout(()=>{
      if(hostRun===current){transport.sendControl({kind:"cancel",id:current.id});clearHost();sync();work("Не отримано результату за 5 хвилин.");}
    },300000);
  }catch(e){if(hostRun===current){clearHost();work(human(e));sync();}}
};
el.cancel.onclick=()=>{
  if(!hostRun)return;
  link?.sendControl({kind:"cancel",id:hostRun.id});clearHost();sync();work("Запит скасовано.");
};
window.addEventListener("pagehide",()=>{disconnect();if(model && !workerRun){model.dispose();model=null;}});
sync();
