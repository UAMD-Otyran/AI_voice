import Vox from "./vox.mjs";
const configs = {
  large: { name:"1.7B", bytes:"4,5", ref:"hf:Qwen/Qwen3-TTS-12Hz-1.7B-Base@fd4b254389122332181a7c3db7f27e918eec64e3" },
  small: { name:"0.6B", bytes:"2,5", ref:"hf:Qwen/Qwen3-TTS-12Hz-0.6B-Base@5d83992436eae1d760afd27aff78a71d676296fc" },
};
const ids = "variant traffic gpu load release progress weightStatus form reference consent transcript text language speak stop status audio download";
const el = Object.fromEntries(ids.split(" ").map(id=>[id, document.getElementById(id)]));
let gpuOK=false, loading=false, model, cachedVoice, run, player, playing=false, audioContext, outputUrl;
const current = () => configs[el.variant.value];
const msg = s => { el.status.textContent=s; };
const detail = e => e?.message || String(e);
const seconds = ms => (ms/1000).toFixed(2).replace(".",",");
function sync() {
  el.variant.disabled=loading || !!run || !!model;
  el.load.disabled=!gpuOK || loading || !!model;
  el.release.disabled=loading || !!run || !model;
  el.speak.disabled=!model || !!run || !el.consent.checked;
  el.stop.disabled=!run && !playing;
}
function traffic() {
  el.traffic.textContent="Перше завантаження: до приблизно "+current().bytes+" ГБ. Якщо браузер збереже ваги, повторний запуск використає кеш.";
}
function stopPlayback(){
  player?.stop();
  playing=false;
  sync();
}
function clearOutput(){
  el.audio.pause(); el.audio.removeAttribute("src"); el.audio.load(); el.audio.hidden=true;
  el.download.removeAttribute("href"); el.download.hidden=true;
  if(outputUrl) URL.revokeObjectURL(outputUrl);
  outputUrl=null;
}
function free() {
  if(loading || run || !model) return;
  stopPlayback();
  cachedVoice=null;
  const old=model;
  model=null;
  try {old.dispose();} catch {}
  el.weightStatus.textContent="";
  sync();
  msg("Модель вивантажено з пам’яті відеокарти. Збережені ваги лишаються в кеші.");
}
function hardware(info) {
  return info && typeof info.isFallbackAdapter==="boolean" && !info.isFallbackAdapter &&
    !/swiftshader|lavapipe|llvmpipe|software|warp/i.test([info.vendor,info.architecture,info.description,info.device].join(" "));
}
async function checkGPU() {
  if(!globalThis.isSecureContext || !navigator.gpu) throw new Error("Потрібен браузер з WebGPU та HTTPS або localhost.");
  const a=await navigator.gpu.requestAdapter({powerPreference:"high-performance"});
  if(!a || !hardware(a.info ?? {isFallbackAdapter:a.isFallbackAdapter})) throw new Error("Не вдалося підтвердити апаратний WebGPU. Увімкни апаратне прискорення та спробуй у Chrome або Edge. На CPU не перемикаюся.");
  return a.info || {};
}
el.variant.addEventListener("change",traffic);
el.consent.addEventListener("change",sync);
el.reference.addEventListener("change",()=>{if(el.consent.checked){el.consent.checked=false;sync();}cachedVoice=null;});
el.release.addEventListener("click",free);
el.load.addEventListener("click",async()=>{
  if(!gpuOK || model || loading) return;
  const config=current(), start=performance.now();
  loading=true; sync(); el.progress.hidden=false; el.progress.removeAttribute("value");
  el.weightStatus.textContent="Запитую ваги "+config.name+"…";
  msg("Готую модель. Запис і текст ще не обробляються.");
  let estimate=0;
  const hint=setTimeout(()=>{
    if(loading && estimate<0.02) msg("Ваги ще не почали надходити або готуються. Якщо це триває довго, перевір доступ до Hugging Face.");
  },30000);
  try {
    const next=await Vox.load(config.ref,{
      backend:"webgpu", hardwareOnly:true, dtype:"bf16", quant:"q8", cache:true,
      onProgress(p,bytes,total){
        if(Number.isFinite(p)){estimate=Math.max(estimate,Math.min(1,p));el.progress.value=estimate;}
        if(total) el.weightStatus.textContent="Ваги моделі: "+Math.round(bytes/1e6)+" / "+Math.round(total/1e6)+" МБ";
      },
    });
    if(next.info.backend!=="webgpu"){next.dispose();throw new Error("WebGPU не активовано.");}
    model=next;
    el.weightStatus.textContent=config.name+" готова за "+seconds(performance.now()-start)+" с.";
    next.gpu?.device?.lost?.then(()=>{
      if(model!==next) return;
      run?.abort(); stopPlayback(); model=null; cachedVoice=null; sync();
      msg("Відеопристрій став недоступний. Спробуй завантажити модель ще раз або обери легший варіант.");
    });
    msg("Модель готова. Вибери зразок та текст.");
  }catch(e){
    el.weightStatus.textContent="";
    msg("Не вдалося підготувати модель: "+detail(e));
  }finally{clearTimeout(hint);loading=false;el.progress.hidden=true;sync();}
});
el.stop.addEventListener("click",()=>{run?.abort();stopPlayback();msg("Зупинено.");});
el.form.addEventListener("submit",async e=>{
  e.preventDefault();
  const activeModel=model, file=el.reference.files[0], text=el.text.value.trim();
  if(!activeModel || run || !file || !text || !el.consent.checked) return;
  if(file.size>50*1024*1024){msg("Вибери зразок до 50 МіБ.");return;}
  const started=performance.now(), controller=new AbortController(), {signal}=controller;
  run=controller; stopPlayback(); clearOutput(); sync();
  const transcript=el.transcript.value.trim(), language=el.language.value;
  try{
    const Context=globalThis.AudioContext || globalThis.webkitAudioContext;
    if(!Context) throw new Error("Браузер не підтримує відтворення звуку.");
    audioContext ??= new Context();
    await audioContext.resume(); signal.throwIfAborted();
    const stream=new Vox.StreamPlayer(activeModel.sampleRate,audioContext);
    player=stream;
    if(cachedVoice?.file!==file || cachedVoice?.transcript!==transcript || cachedVoice?.language!==language){
      msg("Готую зразок голосу…");
      const voice=await activeModel.cloneVoice(file,transcript,{language,xvectorOnly:!transcript,maxSeconds:12,signal});
      signal.throwIfAborted();
      cachedVoice={file,transcript,language,voice};
    }
    let first;
    msg("Озвучую через WebGPU…");
    const {pcm,sampleRate}=await activeModel.synthesize(text,{voice:cachedVoice.voice,language,signal,onChunk(samples){
      if(signal.aborted || !samples.length) return;
      if(first===undefined){first=performance.now()-started;msg("Перший блок звуку за "+seconds(first)+" с від натискання.");}
      playing=true; stream.push(samples);
    }});
    signal.throwIfAborted();
    if(!pcm.length) throw new Error("Модель не повернула звук.");
    if(first===undefined){first=performance.now()-started;playing=true;stream.push(pcm);}
    outputUrl=URL.createObjectURL(Vox.wav(pcm,sampleRate));
    el.audio.src=outputUrl; el.audio.hidden=false;
    el.download.href=outputUrl; el.download.hidden=false;
    msg("Готово. Перший блок: "+seconds(first)+" с · весь WAV: "+seconds(performance.now()-started)+" с.");
    void stream.ended.then(()=>{if(player===stream){playing=false;sync();}});
  }catch(e){
    stopPlayback();
    if(model===activeModel) msg(signal.aborted?"Зупинено.":"Не вдалося озвучити: "+detail(e));
  }finally{run=null;sync();}
});
el.audio.addEventListener("play",stopPlayback);
window.addEventListener("pagehide",()=>{run?.abort();stopPlayback();if(!run)free();});
traffic();
try{const i=await checkGPU();gpuOK=true;el.gpu.textContent="Апаратний WebGPU доступний"+(i.description?": "+i.description:".");}
catch(e){el.gpu.textContent=detail(e);}
sync();
