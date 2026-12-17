// Packs the ONNX model files into JSON parts, for hosts that serve data files but not .onnx.
// Usage: node pack-models.mjs   (after fetch-models.sh). Writes packed/*.json, which the worker reads when the .onnx files are absent.
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
const PART=12*1024*1024,out=new URL('./packed/',import.meta.url),index={};
mkdirSync(out,{recursive:true});
for(const name of ['mobile_sam.encoder','mobile_sam.decoder']){
  const buf=readFileSync(new URL('./'+name+'.onnx',import.meta.url)),parts=Math.ceil(buf.length/PART);
  for(let i=0;i<parts;i++)writeFileSync(new URL(name+'.'+(i+1)+'.json',out),JSON.stringify({model:name,part:i+1,of:parts,encoding:'base64',data:buf.subarray(i*PART,(i+1)*PART).toString('base64')}));
  index[name]={parts,bytes:buf.length};
}
writeFileSync(new URL('models.json',out),JSON.stringify(index));
console.log(index);
