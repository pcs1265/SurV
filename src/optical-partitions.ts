// Column integration is independent along x. Keep the atlas format and
// exact per-column accumulation order, with no cross-thread reductions.
export const opticalWidth=576, opticalHeight=768, opticalChannels=4;
export type OpticalRange={start:number;end:number};
export function opticalRanges(count:number):OpticalRange[]{
  if(!Number.isInteger(count)||count<1||count>opticalWidth)throw new RangeError('Invalid optical partition count');
  return Array.from({length:count},(_,i)=>({start:Math.floor(i*opticalWidth/count),end:Math.floor((i+1)*opticalWidth/count)}));
}
export function mergeOpticalRanges(ranges:OpticalRange[],parts:Uint16Array[]){
  const atlas=new Uint16Array(opticalWidth*opticalHeight*opticalChannels);
  let next=0;
  if(ranges.length!==parts.length)throw new Error('Missing optical partition');
  for(let i=0;i<ranges.length;i++){
    const {start,end}=ranges[i],part=parts[i],row=(end-start)*opticalChannels;
    if(start!==next||end<=start||end>opticalWidth||part.length!==row*opticalHeight)throw new Error('Invalid optical partition');
    for(let y=0;y<opticalHeight;y++)atlas.set(part.subarray(y*row,(y+1)*row),(y*opticalWidth+start)*opticalChannels);
    next=end;
  }
  if(next!==opticalWidth)throw new Error('Incomplete optical atlas');
  return atlas;
}
