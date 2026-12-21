export interface GpuCacheEntry {
  key: string;
  bytes: number;
  active: boolean;
  lastUsed: number;
  dispose: () => void;
}

// Estimated storage, not measured VRAM. Never evict active resources to
// meet a soft cache limit; only reclaim idle entries in LRU order.
export function selectIdleGpuEvictions(entries: readonly GpuCacheEntry[], budget: number) {
  let bytes=entries.reduce((sum,entry)=>sum+entry.bytes,0);
  const victims: GpuCacheEntry[]=[];
  for(const entry of entries.filter(entry=>!entry.active).sort((a,b)=>a.lastUsed-b.lastUsed)) {
    if(bytes<=budget)break;
    victims.push(entry);bytes-=entry.bytes;
  }
  return victims;
}
