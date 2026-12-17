/* Gander precision cutout. Runs MobileSAM (a small Segment Anything model) on the device, off the main thread.
   The page sends a 1024x682 window of the photo and the car's box; this returns the mask logits for the object in that box.
   Nothing leaves the device. Model files sit next to this script; see README.md in this folder. */
import * as ort from './ort.wasm.min.mjs';
ort.env.wasm.numThreads=1;
let ready=null;
/* A model comes either as its .onnx file, or as base64 JSON parts in packed/ where the host only serves data files. */
async function model(name){
  const here=f=>new URL(f,import.meta.url).href;
  try{const r=await fetch(here('./'+name+'.onnx'));if(r.ok&&!/text\/html/.test(r.headers.get('content-type')||''))return new Uint8Array(await r.arrayBuffer())}catch(e){}
  const index=await (await fetch(here('./packed/models.json'))).json(),info=index[name],bytes=new Uint8Array(info.bytes);
  let off=0;
  for(let i=1;i<=info.parts;i++){
    const part=await (await fetch(here('./packed/'+name+'.'+i+'.json'))).json(),s=part.data,step=1<<20;
    for(let k=0;k<s.length;k+=step){const bin=atob(s.slice(k,k+step));for(let j=0;j<bin.length;j++)bytes[off++]=bin.charCodeAt(j)}
  }
  if(off!==info.bytes)throw new Error('model size');
  return bytes;
}
function load(){
  if(!ready)ready=(async()=>{
    const o={executionProviders:['wasm']};
    const enc=await ort.InferenceSession.create(await model('mobile_sam.encoder'),o);
    const dec=await ort.InferenceSession.create(await model('mobile_sam.decoder'),o);
    return {enc,dec};
  })().catch(e=>{ready=null;throw e});
  return ready;
}
self.onmessage=async e=>{
  const m=e.data;
  try{
    const {enc,dec}=await load();
    if(m.type==='warm'){self.postMessage({type:'warm',ok:true});return}
    const w=m.w,h=m.h,px=new Uint8ClampedArray(m.rgba),x=new Float32Array(w*h*3);
    for(let i=0,j=0;i<w*h;i++,j+=4){x[i*3]=px[j];x[i*3+1]=px[j+1];x[i*3+2]=px[j+2]}
    const emb=await enc.run({input_image:new ort.Tensor('float32',x,[h,w,3])});
    const k=1024/Math.max(w,h),b=m.box;
    const out=await dec.run({
      image_embeddings:emb.image_embeddings,
      point_coords:new ort.Tensor('float32',[b[0]*k,b[1]*k,b[2]*k,b[3]*k],[1,2,2]),
      point_labels:new ort.Tensor('float32',[2,3],[1,2]),
      mask_input:new ort.Tensor('float32',new Float32Array(256*256),[1,1,256,256]),
      has_mask_input:new ort.Tensor('float32',[0],[1]),
      orig_im_size:new ort.Tensor('float32',[h,w],[2])
    });
    const logits=new Float32Array(out.masks.data);
    if(logits.length!==w*h)throw new Error('mask size');
    self.postMessage({type:'mask',id:m.id,logits:logits.buffer,w,h,score:+out.iou_predictions.data[0]},[logits.buffer]);
  }catch(err){
    self.postMessage({type:m.type==='warm'?'warm':'mask',id:m.id,ok:false,err:String(err&&err.message||err)});
  }
};
