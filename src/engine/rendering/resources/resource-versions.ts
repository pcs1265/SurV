// Logical content versions are independent of WebGL texture object IDs.
// A GPU write is published only after successful command submission.
export class ResourceVersions {
  private serial=0;
  private readonly versions=new Map<string,number>();
  version(key:string){return this.versions.get(key);}
  publish(key:string){const version=++this.serial;this.versions.set(key,version);return version;}
  invalidate(key:string){this.versions.delete(key);}
  clear(){this.versions.clear();}
}
