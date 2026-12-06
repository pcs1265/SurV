import {readdir,readFile} from 'node:fs/promises';
import {join,relative} from 'node:path';
import {gzipSync} from 'node:zlib';
import {pathToFileURL} from 'node:url';

export async function measureBuild(root){
  const entries=await readdir(root,{recursive:true,withFileTypes:true});
  const files=[];
  for(const entry of entries){
    if(!entry.isFile())continue;
    const path=join(entry.parentPath,entry.name);
    const bytes=await readFile(path);
    const gzip=gzipSync(bytes,{level:9}).length;
    files.push({name:relative(root,path).replaceAll('\\','/'),raw:bytes.length,gzip});
  }
  files.sort((a,b)=>a.name.localeCompare(b.name));
  if(!files.some(f=>f.name==='index.html'))throw Error('Not a production build: '+root);
  return {raw:files.reduce((n,f)=>n+f.raw,0),gzip:files.reduce((n,f)=>n+f.gzip,0),
    javascriptGzip:files.filter(f=>/\.(m?js)$/.test(f.name)).reduce((n,f)=>n+f.gzip,0),files};
}
export function compareBuilds(base,head){
  return ['raw','gzip','javascriptGzip'].map(key=>{
    const before=base[key],after=head[key];
    if(!Number.isFinite(before)||before<0||!Number.isFinite(after)||after<0)throw Error('Invalid build measurement: '+key);
    return {key,base:before,head:after,delta:after-before};
  });
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const data=await measureBuild(process.argv[2]??'dist');
  console.log(JSON.stringify(data,null,2));
}
