// Explicit initial budgets. Change only with a reviewed justification.
export const imageBudget = { mae: 3, changedFraction: .10 };
export const sizeBudgets = {
  raw: { fraction: .05, allowance: 256 * 1024 },
  gzip: { fraction: .05, allowance: 64 * 1024 },
  javascriptGzip: { fraction: .05, allowance: 32 * 1024 },
};
export const counterBudgets = {
  sceneDraws:{fraction:.25,allowance:3},
  postDraws:{fraction:.25,allowance:2},
  triangles:{fraction:.25,allowance:1000},
  points:{fraction:.20,allowance:512},
  textures:{fraction:.30,allowance:8},
  geometries:{fraction:.30,allowance:4},
};
export function limit(base,budget){
  if(!Number.isFinite(base)||base<0)throw Error('Invalid baseline '+base);
  return base+Math.max(budget.allowance,base*budget.fraction);
}
export function parsePair(value){
  // The production overlay formats counters with ko-KR grouping.
  const match=/^([\d,]+)\s*\/\s*([\d,]+)$/.exec(value??'');
  if(!match)return null;
  const pair=match.slice(1).map(v=>Number(v.replaceAll(',','')));
  return pair.every(Number.isSafeInteger)?pair:null;
}
export function counters(rows){
  const draws=parsePair(rows['드로 콜 장면 / HDR']);
  const geometry=parsePair(rows['삼각형 / 점']);
  const resources=parsePair(rows['텍스처 / 지오메트리']);
  if(!draws||!geometry||!resources)throw Error('Missing or invalid structural telemetry');
  return {sceneDraws:draws[0],postDraws:draws[1],triangles:geometry[0],points:geometry[1],textures:resources[0],geometries:resources[1]};
}
export function compareCounters(base,head,stableScene=false){
  const a=counters(base),b=counters(head);
  // An idle HDR cache hit is not comparable to a fresh scene submission.
  // Post and resource counts are still reported; only matched fresh scene
  // submissions enforce scene geometry/draw budgets.
  // Local observations also include variable resource-bake passes; only
  // the settled galaxy checkpoints have a fixed submission workload here.
  const fresh=stableScene&&base['HDR 장면 캐시']==='새 캡처'&&head['HDR 장면 캐시']==='새 캡처';
  return Object.keys(counterBudgets).map(key=>{
    const comparable=fresh||!['sceneDraws','triangles','points'].includes(key);
    const maximum=limit(a[key],counterBudgets[key]);
    return {key,base:a[key],head:b[key],maximum,comparable,passed:!comparable||b[key]<=maximum};
  });
}
export function imagePass(stats){
  return Number.isFinite(stats.mae)&&Number.isFinite(stats.changedFraction)&&stats.mae<=imageBudget.mae&&stats.changedFraction<=imageBudget.changedFraction;
}
