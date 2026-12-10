const prefix="av-uamd-voice-public-v1-";
export const slots=Object.freeze(Array.from({length:12},(_,i)=>prefix+(i+1)));
export function shuffled(items){
  const sorted=[...items];
  for(let i=sorted.length-1;i>0;i--){
    const j=Math.floor(crypto.getRandomValues(new Uint32Array(1))[0]/4294967296*(i+1));
    [sorted[i],sorted[j]]=[sorted[j],sorted[i]];
  }
  return sorted;
}
export async function chooseSlot(candidates,probe,outer,batchSize=3){
  for(let i=0;i<candidates.length;i+=batchSize){
    outer?.throwIfAborted();
    const stage=new AbortController(),active=outer?AbortSignal.any([stage.signal,outer]):stage.signal;
    try{
      let first;
      const winner=await Promise.any(candidates.slice(i,i+batchSize).map(async id=>{
        const connected=await probe(id,active);
        if(first || active.aborted){connected.close();throw Error("Інший ПК вже вибрано.");}
        first=connected;return connected;
      }));
      stage.abort();
      if(outer?.aborted){winner.close();outer.throwIfAborted();}
      return winner;
    }catch(e){stage.abort();outer?.throwIfAborted();if(!(e instanceof AggregateError))throw e;}
  }
  return null;
}
