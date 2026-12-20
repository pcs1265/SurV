import { createAtmosphereColumnData } from './atmosphere-column';
import { prepareOptionalWasm } from './surface-wasm';
import type { OpticalRange } from './optical-partitions';

type Request=OpticalRange & {key:string};
const ready=prepareOptionalWasm();
self.addEventListener('message',async({data}:MessageEvent<Request>)=>{
  try{
    await ready;
    const part=createAtmosphereColumnData(data.key,data.start,data.end);
    self.postMessage({part},{transfer:[part.buffer as ArrayBuffer]});
  }catch(error){
    self.postMessage({error:error instanceof Error?error.message:String(error)});
  }
});
