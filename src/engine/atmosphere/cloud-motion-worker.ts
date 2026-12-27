import { createCloudMotion,type CloudMotion } from './cloud-motion';
import type { PhysicalSurface } from '../../planet-formation';

type Request={seconds:number;init?:{source:CloudMotion;model:PhysicalSurface;seed:number}};
let sample:ReturnType<typeof createCloudMotion>|undefined;
self.addEventListener('message',({data:{seconds,init}}:MessageEvent<Request>)=>{
  if(init)sample=createCloudMotion(init.source,init.model,init.seed);
  if(!sample)throw new Error('Missing cloud motion state');
  const frame=sample(seconds);
  self.postMessage(frame,{transfer:[...(frame.boundary?[frame.boundary.data.buffer]:[]),frame.data.buffer,...(frame.layers?[frame.layers.scatter.buffer]:[]),
    ...(frame.layers?.molecular?[frame.layers.molecular.scattering.buffer,frame.layers.molecular.extinction.buffer]:[]),
    ...(frame.layers?.trace?[frame.layers.trace.buffer]:[])]});
});
