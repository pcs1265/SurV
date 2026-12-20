//! Radial optical-column atlas. Same integration, atlas coordinates, and
//! split half-float storage as the TypeScript reference.
use std::cell::RefCell;
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
use std::arch::wasm32::*;
const BRANCH: usize = 192;
const DEPTH: usize = 128;
const WIDTH: usize = 3 * BRANCH;
const PLANE: usize = 3 * DEPTH;

thread_local! {
    static COLUMN: RefCell<Vec<u16>> = const { RefCell::new(Vec::new()) };
}

// Three.js DataUtils clamps to finite binary16, then truncates the
// binary32 mantissa. Keep exactly that representation (not round-to-nearest).
fn half(value: f64) -> u16 {
    let bits = (value.clamp(-65504.0, 65504.0) as f32).to_bits();
    let sign = ((bits >> 16) & 0x8000) as u16;
    let exp = ((bits >> 23) & 255) as i32 - 127;
    let mantissa = bits & 0x7fffff;
    if exp < -24 { return sign; }
    if exp < -14 {
        return sign | (((mantissa | 0x800000) >> (-exp - 1)) as u16);
    }
    sign | (((exp + 15) as u16) << 10) | ((mantissa >> 13) as u16)
}

fn unhalf(value: u16) -> f64 {
    let sign = if value & 0x8000 == 0 { 1.0 } else { -1.0 };
    let exp = ((value >> 10) & 31) as i32;
    let mantissa = (value & 1023) as f64;
    if exp == 0 { sign * mantissa * 2.0_f64.powi(-24) }
    else { sign * (1.0 + mantissa / 1024.0) * 2.0_f64.powi(exp - 15) }
}

struct Profile {
    hx: f64, hy: f64, hz: f64, glow: f64, hw: f64,
    inner: f64, giant: bool,
}

impl Profile {
    #[inline]
    fn accumulate(&self, b2: f64, z: f64, weight: f64, out: &mut [f64; 5]) {
        self.accumulate_radius((b2 + z*z).max(0.0).sqrt(),weight,out);
    }
    #[inline]
    fn accumulate_radius(&self,r:f64,weight:f64,out:&mut [f64;5]) {
        if r < if self.giant { self.inner } else { 1.0 } { return; }
        let h = (r - 1.0).max(0.0);
        let x = weight * (-h/self.hx).exp() / self.hx;
        let y = if self.hy == self.hx { x } else { weight * (-h/self.hy).exp() / self.hy };
        let z = if self.hz == self.hx { x } else if self.hz == self.hy { y }
            else { weight * (-h/self.hz).exp() / self.hz };
        out[0] += x; out[1] += y; out[2] += z;
        if self.giant { out[3] += weight * ((1.0-r)/self.hx).clamp(-20.0,5.0).exp() / self.hx; }
        let altitude = (r-1.0-self.glow)/self.hw;
        out[4] += weight * (-altitude*altitude).exp()/self.hw;
    }
    #[inline]
    fn pair(&self,b2:f64,z0:f64,z1:f64,weight:f64,out:&mut [f64;5]) {
        #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
        {
            let z=f64x2(z0,z1);
            let r=f64x2_sqrt(f64x2_max(f64x2_splat(0.0),f64x2_add(f64x2_splat(b2),f64x2_mul(z,z))));
            self.accumulate_radius(f64x2_extract_lane::<0>(r),weight,out);
            self.accumulate_radius(f64x2_extract_lane::<1>(r),weight,out);
        }
        #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
        {
            self.accumulate(b2,z0,weight,out);
            self.accumulate(b2,z1,weight,out);
        }
    }
}

#[no_mangle]
pub extern "C" fn optical_column(radius: f64, hx: f64, hy: f64, hz: f64, glow: f64, hw: f64, giant: u32, start: usize, end: usize) -> *const u16 {
    assert!(start < end && end <= WIDTH);
    let stride=end-start;
    let hx = hx.max(1e-6);
    let p = Profile {hx,hy:hy.max(1e-6),hz:hz.max(1e-6),glow,hw:hw.max(1e-6),
        inner:(1.0-5.0*hx).max(0.5),giant:giant!=0};
    let outer2 = radius*radius;
    let inner2 = p.inner*p.inner;
    let cuts = [0.0,inner2,1.0,outer2];
    COLUMN.with(|buffer| {
        let mut data=buffer.borrow_mut();
        data.resize(stride*PLANE*8,0);
        // A column is independent. Keep all intermediate state in registers
        // and write the original row-major RGBA16F layout.
        for x in start..end {
            let branch=x/BRANCH;
            let t=(x%BRANCH) as f64/(BRANCH-1) as f64;
            let u=if branch==2 {t*t} else {1.0-(1.0-t)*(1.0-t)};
            let b2=cuts[branch]+(cuts[branch+1]-cuts[branch])*u;
            let bounds=[0.0,(inner2-b2).max(0.0).sqrt(),(1.0-b2).max(0.0).sqrt(),(outer2-b2).max(0.0).sqrt()];
            let outer=bounds[3];
            let mut previous=outer;
            let mut cumulative=[0.0;5];
            for y in (0..PLANE).rev() {
                let interval=y/DEPTH;
                let f=(y%DEPTH) as f64/(DEPTH-1) as f64;
                let u=if interval==2 {f*f} else {f};
                let z=bounds[interval]+(bounds[interval+1]-bounds[interval])*u;
                let span=(previous-z).max(0.0);
                if span>0.0 {
                    let midpoint=(previous+z)*0.5;
                    let offset=span*0.2886751345948129;
                    p.pair(b2,midpoint-offset,midpoint+offset,span*0.5,&mut cumulative);
                }
                previous=z;
                let mut normalized=[0.0;5];
                if outer>1e-10 {
                    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
                    {
                        let divisor=f64x2_splat(outer);
                        for k in [0,2] {
                            let v=f64x2_div(f64x2(cumulative[k],cumulative[k+1]),divisor);
                            normalized[k]=f64x2_extract_lane::<0>(v);
                            normalized[k+1]=f64x2_extract_lane::<1>(v);
                        }
                        normalized[4]=cumulative[4]/outer;
                    }
                    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
                    for k in 0..5 {normalized[k]=cumulative[k]/outer;}
                } else {
                    p.accumulate(b2,0.0,1.0-if interval==2 {u} else {0.0},&mut normalized);
                }
                normalized[3]*=1.0/64.0;
                let a=(y*stride+x-start)*4;
                let b=((y+PLANE)*stride+x-start)*4;
                for k in 0..4 {data[a+k]=half(normalized[k]);}
                data[b]=half(normalized[0]-unhalf(data[a]));
                data[b+1]=half(normalized[3]-unhalf(data[a+3]));
                data[b+2]=half(normalized[4]);
                data[b+3]=half(normalized[4]-unhalf(data[b+2]));
            }
        }
        data.as_ptr()
    })
}
