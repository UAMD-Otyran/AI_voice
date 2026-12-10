export const MAX_REF=2*1024*1024, MAX_WAV=12*1024*1024, HOP=16384;
const headerKinds=new Set(["job","wav"]), controls=new Set(["ready","busy","status","error","cancel"]);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
export function encodeCode(desc){
  return "AV1."+btoa(JSON.stringify({type:desc.type,sdp:desc.sdp}));
}
export function decodeCode(value,type){
  const val=value.trim();
  if(val.length>48000 || !val.startsWith("AV1.")) throw Error("Неправильний код пари.");
  let d;
  try{d=JSON.parse(atob(val.slice(4)));}catch{throw Error("Неправильний код пари.");}
  if(!d || d.type!==type || typeof d.sdp!=="string" || !d.sdp.startsWith("v=0") || !d.sdp.includes("m=application")) throw Error("Це не код потрібної сторони.");
  // This app never negotiates camera, microphone or video tracks.
  if(d.sdp.split(/\r?\n/).filter(l=>l.startsWith("m=")).length!==1) throw Error("Неприпустимий тип WebRTC-з’єднання.");
  return {type:d.type,sdp:d.sdp};
}
export async function gather(pc,timeout=6500){
  if(pc.iceGatheringState==="complete") return;
  await new Promise(resolve=>{
    const done=()=>{clearTimeout(t);pc.removeEventListener("icegatheringstatechange",change);resolve();};
    const change=()=>{if(pc.iceGatheringState==="complete")done();};
    const t=setTimeout(done,timeout);
    pc.addEventListener("icegatheringstatechange",change);
    change();
  });
}
export function framed(channel,{frame,control,error,allow=()=>true}) {
  let input=null,busy=false,terminated=false;
  channel.binaryType="arraybuffer";
  const sendControl=obj=>{
    if(channel.readyState==="open" && !terminated) channel.send(JSON.stringify(obj));
  };
  function reset(){if(input)clearTimeout(input.timer);input=null;}
  const fail=e=>{terminated=true;reset();channel.close();error(e);};
  channel.addEventListener("message",ev=>{
    if(terminated)return;
    try{
      const m=ev.data;
      if(typeof m==="string"){
        if(m.length>8192) throw Error("Завелике службове повідомлення.");
        const h=JSON.parse(m);
        if(!h || typeof h!=="object") throw Error("Некоректне повідомлення.");
        if(controls.has(h.kind)){control(h);return;}
        const cap=h.kind==="job"?MAX_REF:MAX_WAV;
        if(input || !headerKinds.has(h.kind) || !Number.isSafeInteger(h.size) || h.size<44 || h.size>cap || !allow(h)) throw Error("Неочікувана або завелика передача.");
        const incoming={h,bytes:new Uint8Array(h.size),offset:0};
        input=incoming;
        input.timer=setTimeout(()=>{if(input===incoming)fail(Error("Передача даних перервалася."));},30000);
        return;
      }
      if(!(m instanceof ArrayBuffer) || !input || !m.byteLength || m.byteLength>HOP || input.offset+m.byteLength>input.h.size) throw Error("Некоректний блок даних.");
      input.bytes.set(new Uint8Array(m),input.offset);
      input.offset+=m.byteLength;
      if(input.offset===input.h.size){const item=input;reset();frame(item.h,item.bytes);}
    }catch(e){fail(e);}
  });
  channel.addEventListener("close",()=>{terminated=true;reset();});
  return {
    sendControl,
    async send(meta,blob,signal){
      if(busy) throw Error("Інша передача ще не завершилась.");
      const cap=meta.kind==="job"?MAX_REF:MAX_WAV;
      if(!headerKinds.has(meta.kind) || blob.size<44 || blob.size>cap) throw Error("Аудіофайл завеликий або порожній.");
      busy=true;
      try{
        signal?.throwIfAborted();
        const bytes=await blob.arrayBuffer();
        signal?.throwIfAborted();
        if(terminated || channel.readyState!=="open") throw Error("З’єднання закрилося.");
        channel.send(JSON.stringify({...meta,size:bytes.byteLength}));
        for(let i=0;i<bytes.byteLength;i+=HOP){
          const until=performance.now()+12000;
          while(channel.bufferedAmount>256*1024 && channel.readyState==="open"){
            signal?.throwIfAborted();
            if(performance.now()>until) throw Error("Надсилання зависло.");
            await sleep(20);
          }
          signal?.throwIfAborted();
          if(terminated || channel.readyState!=="open") throw Error("З’єднання закрилося.");
          channel.send(bytes.slice(i,i+HOP));
        }
      }catch(e){if(!terminated)fail(e);throw e;}
      finally{busy=false;}
    }
  };
}
export function validJob(meta) {
  return typeof meta.id==="string" && /^[a-f\d-]{36}$/i.test(meta.id) &&
    typeof meta.text==="string" && meta.text.trim().length>0 && meta.text.length<=400 &&
    typeof meta.transcript==="string" && meta.transcript.length<=800 &&
    ["russian","english","auto"].includes(meta.language);
}
