import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateSync} from 'node:zlib';
import {planets,planetAppearance} from '../../src/planets.ts';
import {paintPlanetPreview} from '../../src/planet-preview.ts';

// Exercise the actual CPU preview renderer, not a drawn mock. Log compact
// quantized RGB contact-sheet data for inspection in CI without WebGL.
test('render real preview of Selene with and without the weather layer',()=>{
  const p=planets[0],appearance=planetAppearance(p),size=128;
  const render=a=>{
    let pixels;
    const canvas={width:0,height:0,getContext:()=>({
      createImageData:(w,h)=>({data:new Uint8ClampedArray(w*h*4)}),
      putImageData:image=>{pixels=image.data;}
    })};
    assert.ok(paintPlanetPreview(a,canvas,size));
    assert.ok(pixels.length===size*size*4);
    const out=Buffer.alloc(size*size*2);
    for(let i=0;i<size*size;i++){
      const a=pixels[4*i+3]/255,r=Math.round(pixels[4*i]*a/255*31),g=Math.round(pixels[4*i+1]*a/255*63),b=Math.round(pixels[4*i+2]*a/255*31);
      out.writeUInt16LE((r<<11)|(g<<5)|b,2*i);
    }
    return out;
  };
  const clear=render({...appearance,atmosphere:{...appearance.atmosphere,layers:[]}});
  const weather=render(appearance);
  assert.notDeepEqual(weather,clear);
  console.log('CLOUD_PREVIEW_RGB565 '+deflateSync(Buffer.concat([clear,weather]),{level:9}).toString('base64'));
});
