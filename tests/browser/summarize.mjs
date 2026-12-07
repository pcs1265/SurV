import {readFileSync} from 'node:fs';
const report=JSON.parse(readFileSync(process.argv[2],'utf8'));
const safe=x=>String(x??'—').replace(/[|\r\n]/g,' ');
console.log('### Production browser regression / '+safe(report.mode));
if(report.startupMs!==undefined)console.log('Cold application startup (software renderer): '+Math.round(report.startupMs)+' ms');
if(report.failure)console.log('\n**Failed stage:** '+safe(report.failure.stage));
console.log('\n| Scene | Buffer | Scene / HDR draws | Textures / geometry | CPU scene / HDR | GPU scene / HDR | Peak RGB |');
console.log('|---|---|---|---|---|---|---|');
for(const {name,canvas,rows,pixels} of report.scenes){
  console.log('| '+[name,canvas.width+'×'+canvas.height,rows['드로 콜 장면 / HDR'],rows['텍스처 / 지오메트리'],rows['CPU 장면 / HDR'],rows['GPU 장면 / HDR'],pixels.peak].map(safe).join(' | ')+' |');
}
console.log('\nChecks completed: '+report.checks.length+'; screenshot checkpoints: '+report.scenes.length+'.');
console.log('CPU/GPU timings are diagnostics from the software renderer, not physical-device FPS guarantees.');
