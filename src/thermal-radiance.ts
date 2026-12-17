import { rgbWavelengths, type Vec3 } from './space-scene';
import type { PhysicalSurface } from './planet-formation';

// Express the leading angular term of T^4 in K⁴.
// A texel keeps its relief channel. The analytic thermal field therefore
// excludes small-scale topographic and weather anomalies.
export function thermalField(model?: PhysicalSurface) {
  if (!model || model.body.buried) return [0,0,0,0] as const;
  const sun = model.climate.substellar ?? [0,0,0];
  const fraction = model.climate.substellar ? model.climate.directFraction : 0;
  const mean = model.meanTemperatureK ** 4;
  const local = (mean - Math.min(mean,model.body.internalK**4))*fraction;
  return [4*local*sun[0],4*local*sun[1],4*local*sun[2],mean-local] as const;
}

// Planck radiance relative to a white Lambertian surface at 1 au from
// the Sun. A gray emissivity of 0.9 approximates exposed rock.
const exponent = rgbWavelengths.map(nm=>1.438776877e7/nm);
const reference = exponent.map(x=>.9*(149597870.7/695700)**2*Math.expm1(x/5772));

export function thermalRadiance(field: ReturnType<typeof thermalField>, direction: Vec3) {
  const power = field[3]+Math.max(0,field[0]*direction[0]+field[1]*direction[1]+field[2]*direction[2]);
  return exponent.map((x,i)=>reference[i]/Math.expm1(x/power**.25));
}

export const thermalShader = /* glsl */ `
  uniform vec4 thermalPower;
  vec3 thermalRadiance(vec3 geographic) {
    float power = thermalPower.w + max(0.0,dot(thermalPower.xyz,geographic));
    // Below 350 K visible emission is below the sky background.
    if (power < 1.500625e10) return vec3(0.0);
    vec3 exponent = vec3(${exponent.join(',')}) / sqrt(sqrt(power));
    return vec3(${reference.join(',')}) / (exp(exponent)-1.0);
  }
`;
