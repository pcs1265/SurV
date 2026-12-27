// Hydrostatic adjustment on the replay grid. Each circulation transports
// equal mass around four cells: up the warmer column, across the top,
// down the cooler column and back along the bottom. The dry convective
// exchange within an unstable column also has zero net mass flux.
export interface AirDynamics {
  radiusM:number;
  gravity:number;
  omega:number;
  cv:number;
  gasConstants:number[];
}

const dragTime=21600;
const maxFraction=.09; // At most eight adjacent loops and two vertical exchanges per cell.

export function overturn(air:AirDynamics,fields:Float32Array[],w:number,h:number,radii:Float32Array,seconds:number){
  if(!Number.isFinite(seconds)||seconds<0)throw new RangeError('Invalid overturning interval');
  if(!seconds)return;
  const {radiusM,gravity,omega,gasConstants,cv}=air;
  const n=w*h,count=n*radii.length;
  const energy=fields[gasConstants.length],capacity=fields[gasConstants.length+1];
  if(!(w>=3&&h>=3&&radii.length>=2&&radiusM>0&&gravity>0&&cv>0)||
    !capacity||fields.some(f=>f.length!==count))throw new RangeError('Invalid overturning grid');
  // Volume weights match the spherical quadrature of particleColumns.
  // Common factors R³ dLatitude dLongitude cancel. The duplicated pole
  // endpoints have zero quadrature weight.
  const volume=new Float64Array(count),mass=new Float64Array(count);
  const latitudeStep=Math.PI/(h-1),longitudeStep=2*Math.PI/w;
  for(let k=0;k<radii.length;k++){
    if(k&&!(radii[k]>radii[k-1]))throw new RangeError('Invalid radial spacing');
    const dz=.5*(radii[Math.min(k+1,radii.length-1)]-radii[Math.max(0,k-1)]);
    for(let j=1;j<h-1;j++){
      const weight=dz*(1+radii[k])**2*Math.sin(j*latitudeStep);
      for(let i=(k*h+j)*w;i<(k*h+j+1)*w;i++){
        volume[i]=weight;
        mass[i]=weight*capacity[i]/cv;
      }
    }
  }
  // Limit the response to one drag memory for deterministic long seeks.
  // Re-evaluate pressure and stability after the first transport pass.
  const dt=-.5*dragTime*Math.expm1(-seconds/dragTime);
  const pressure=new Float64Array(count),thermal=new Float64Array(count);
  const thickness=new Float64Array(count);
  const scratch=fields.map(()=>new Float64Array(count));

  function transfer(from:number,to:number,amount:number){
    const fraction=amount/mass[from],gain=fraction*volume[from]/volume[to];
    for(let q=0;q<fields.length;q++){
      const density=fields[q][from];
      scratch[q][from]-=fraction*density;
      scratch[q][to]+=gain*density;
    }
  }

  function loop(a:number,b:number,response:number){
    const topA=a+n,topB=b+n;
    const available=Math.min(mass[a],mass[b],mass[topA],mass[topB]);
    if(!(available>0))return;
    const contrast=thickness[a]-thickness[b];
    if(!contrast)return;
    const amount=available*maxFraction*Math.tanh(Math.abs(contrast)*response/maxFraction);
    const warm=contrast>0?a:b,cold=contrast>0?b:a;
    transfer(warm,warm+n,amount);
    transfer(warm+n,cold+n,amount);
    transfer(cold+n,cold,amount);
    transfer(cold,warm,amount);
  }

  for(let pass=0;pass<2;pass++){
    for(let q=0;q<fields.length;q++)scratch[q].set(fields[q]);
    for(let i=0;i<count;i++){
      if(!(mass[i]>0))continue;
      let gas=0;
      for(let g=0;g<gasConstants.length;g++)gas+=gasConstants[g]*fields[g][i];
      const temperature=energy[i]/capacity[i];
      pressure[i]=gas*temperature;
      thermal[i]=gas*cv/capacity[i]; // specific gas constant including particle loading
    }
    for(let k=0;k<radii.length-1;k++){
      const r=1+radii[k],s=1+radii[k+1],distance=.5*(r+s)*radiusM;
      const potential=gravity*radiusM*(s-r)/(r*s);
      for(let i=k*n+w;i<(k+1)*n-w;i++){
        const t=i+n;
        if(!(mass[i]>0&&mass[t]>0&&pressure[i]>0&&pressure[t]>0))continue;
        const lower=energy[i]/capacity[i],upper=energy[t]/capacity[t];
        // Hypsometric thickness in geopotential units. A common vertical
        // pressure profile gives no horizontal acceleration at rest.
        const logRatio=Math.max(0,Math.log(pressure[i]/pressure[t]));
        thickness[i]=.5*(thermal[i]*lower+thermal[t]*upper)*logRatio;
        const cp=cv+.5*(thermal[i]+thermal[t]);
        const excess=lower-upper-potential/cp;
        if(excess>0){
          const velocity=Math.sqrt(2*potential*excess/lower);
          const fraction=maxFraction*Math.tanh(velocity*dt/(radiusM*(s-r)*maxFraction));
          const amount=fraction*Math.min(mass[i],mass[t]);
          transfer(i,t,amount);
          transfer(t,i,amount);
        }
      }
      for(let j=1;j<h-1;j++){
        // Cross-isobaric component of the linear drag/Coriolis balance.
        const response=(lat:number,length:number)=>{
          const f=2*omega*Math.cos(lat)*dragTime;
          return dt*dragTime/((1+f*f)*length*length);
        };
        const zonal=response(j*latitudeStep,distance*longitudeStep*Math.sin(j*latitudeStep));
        const meridional=response((j+.5)*latitudeStep,distance*latitudeStep);
        const row=(k*h+j)*w;
        for(let x=0;x<w;x++){
          loop(row+x,row+(x+1)%w,zonal);
          if(j<h-2)loop(row+x,row+x+w,meridional);
        }
      }
    }
    for(let q=0;q<fields.length;q++)fields[q].set(scratch[q]);
  }
}
