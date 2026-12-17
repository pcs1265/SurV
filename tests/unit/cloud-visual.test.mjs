import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateSync} from 'node:zlib';
import {planets,planetAppearance} from '../../src/planets.ts';
import {paintPlanetPreview} from '../../src/planet-preview.ts';
function png(width,height,pixels){
  const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n>>>0);return b;};
  function chunk(name,data){
    const body=Buffer.concat([Buffer.from(name),data]);let crc=0xffffffff;
    for(const v of body){crc^=v;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}
    return Buffer.concat([u32(data.length),body,u32(crc^0xffffffff)]);
  }
  const scan=Buffer.alloc(height*(width*3+1));
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const src=4*(y*width+x),dst=y*(width*3+1)+1+x*3;
    for(let c=0;c<3;c++)scan[dst+c]=Math.round(pixels[src+c]*pixels[src+3]/255);
  }
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',Buffer.concat([u32(width),u32(height),Buffer.from([8,2,0,0,0])])),chunk('IDAT',deflateSync(scan,{level:9})),chunk('IEND',Buffer.alloc(0))]);
}
test('render real preview of Selene with and without the weather layer',()=>{
  const p=planets[0],appearance=planetAppearance(p),size=128;
  const render=a=>{
    let pixels;
    const canvas={width:0,height:0,getContext:()=>({
      createImageData:(w,h)=>({data:new Uint8ClampedArray(w*h*4)}),
      putImageData:image=>{pixels=image.data;}
    })};
    assert.ok(paintPlanetPreview(a,canvas,size));
    assert.ok(pixels.length===size*size*4);return pixels;
  };
  const clear=render({...appearance,atmosphere:{...appearance.atmosphere,layers:[]}});
  const weather=render(appearance);
  assert.notDeepEqual(weather,clear);
  const combined=new Uint8Array(size*size*8);
  for(let y=0;y<size;y++){
    combined.set(clear.subarray(y*size*4,(y+1)*size*4),y*size*8);
    combined.set(weather.subarray(y*size*4,(y+1)*size*4),y*size*8+size*4);
  }
  const encoded=png(size*2,size,combined).toString('base64');
  for(let i=0;i<encoded.length;i+=4000)console.log('CLOUD_PREVIEW_PART '+String(i/4000).padStart(3,'0')+' '+encoded.slice(i,i+4000));
});
