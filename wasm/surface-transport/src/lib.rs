// Sparse, conservative lava transport. Edge ordering matches surface-transport.ts.
use std::cell::RefCell;
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
use std::arch::wasm32::*;

#[no_mangle]
pub extern "C" fn simd_enabled() -> u32 {
    cfg!(all(target_arch = "wasm32", target_feature = "simd128")) as u32
}

thread_local! {
    static BUFFER: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
}

#[no_mangle]
pub extern "C" fn workspace(n: usize, m: usize) -> *mut f64 {
    BUFFER.with(|buffer| {
        let mut b = buffer.borrow_mut();
        b.resize(11 * n + 3 * m, 0.0);
        b.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn erupt(n: usize, m: usize, vent: usize, volume: f64,
    mut kelvin: f64, silica: f64, density: f64, gravity: f64) -> usize {
    BUFFER.with(|buffer| {
        let mut b = buffer.borrow_mut();
        assert_eq!(b.len(), 11 * n + 3 * m);
        let (area, tail) = b.split_at_mut(n);
        let (rock, tail) = tail.split_at_mut(n);
        let (soil, tail) = tail.split_at_mut(n);
        let (basalt, tail) = tail.split_at_mut(n);
        let (distance, tail) = tail.split_at_mut(m);
        let (from, tail) = tail.split_at_mut(m);
        let (to, tail) = tail.split_at_mut(m);
        let (incident, changed) = tail.split_at_mut(6 * n);
        let mut lava = vec![0.0; n];
        let mut outgoing = vec![0.0; n];
        let mut delta = vec![0.0; n];
        let mut marked = vec![false; n];
        lava[vent] = volume / area[vent];
        let mut wet = Vec::new();
        if lava[vent] > 0.0 { wet.push(vent); }
        let mut touched = Vec::new();
        let mut fluxes = Vec::new();
        for _ in 0..24 {
            if kelvin <= 1150.0 || wet.is_empty() { break; }
            let viscosity = 100.0 * (23000.0 * (1.0 / kelvin - 1.0 / 1500.0) + 5.0 * silica).exp();
            let mobility = density * gravity * 86400.0 / (3.0 * viscosity);
            touched.clear();
            fluxes.clear();
            for &v in &wet {
                for k in 6 * v..6 * v + 6 {
                    let edge = incident[k];
                    if edge < 0.0 { break; }
                    let e = edge as usize;
                    let a = from[e] as usize;
                    let b = to[e] as usize;
                    if a != v && lava[a] > 0.0 { continue; }
                    let (mut i, mut j) = (a, b);
                    let mut drop = rock[i] + soil[i] - (rock[j] + soil[j]);
                    drop += lava[i] - lava[j];
                    if drop < 0.0 {
                        std::mem::swap(&mut i, &mut j);
                        drop = -drop;
                    }
                    if lava[i] <= 0.0 { continue; }
                    let d = distance[e];
                    let depth = lava[i].min(20.0);
                    let head = drop.min(mobility * depth.powi(3) / (d * d) * drop);
                    if head <= 0.0 { continue; }
                    let amount = 0.15 * head / (1.0 / area[i] + 1.0 / area[j]);
                    outgoing[i] += amount;
                    fluxes.push((i, j, amount));
                    for v in [i, j] {
                        if !marked[v] { marked[v] = true; touched.push(v); }
                    }
                }
            }
            // Include existing wet vertices even if they did not exchange mass.
            for &v in &wet {
                if !marked[v] { marked[v] = true; touched.push(v); }
            }
            for &v in &touched {
                if outgoing[v] != 0.0 {
                    outgoing[v] = (lava[v] / (outgoing[v] / area[v])).min(1.0);
                }
            }
            for &(i, j, amount) in &fluxes {
                let moved = amount * outgoing[i];
                delta[i] -= moved;
                delta[j] += moved;
            }
            wet.clear();
            for &v in &touched {
                lava[v] = (lava[v] + delta[v] / area[v]).max(0.0);
                if lava[v] > 0.0 { wet.push(v); }
                outgoing[v] = 0.0;
                delta[v] = 0.0;
                marked[v] = false;
            }
            // The reference visits wet vertices in ascending index order.
            wet.sort_unstable();
            kelvin = 300.0 + (kelvin - 300.0) * (-1.0_f64 / 55.0).exp();
        }
        let count = wet.len();
        for (index, v) in wet.into_iter().enumerate() {
            changed[index] = v as f64;
            let buried = soil[v] * (1.0 - (-lava[v] / 2.0).exp());
            rock[v] += lava[v] + buried;
            soil[v] -= buried;
            basalt[v] = 1.0 - (1.0 - basalt[v]) * (-lava[v] / 30.0).exp();
        }
        count
    })
}


// Packed, independent workspace for cubed-sphere advection and diffusion.
// Field-major arrays preserve the original edge accumulation order.
thread_local! {
    static CLOUD: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
}

#[no_mangle]
pub extern "C" fn cloud_workspace(n: usize, m: usize) -> *mut f64 {
    CLOUD.with(|buffer| {
        let mut b = buffer.borrow_mut();
        b.resize(7*n + 7*m, 0.0);
        b.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn cloud_step(n: usize, m: usize, fields: usize) {
    CLOUD.with(|buffer| {
        let mut b = buffer.borrow_mut();
        assert!(fields >= 1 && fields <= 3);
        assert_eq!(b.len(), 7*n + 7*m);
        let (area, tail) = b.split_at_mut(n);
        let (left, tail) = tail.split_at_mut(m);
        let (right, tail) = tail.split_at_mut(m);
        let (mix_left, tail) = tail.split_at_mut(m);
        let (mix_right, tail) = tail.split_at_mut(m);
        let (donor, tail) = tail.split_at_mut(m);
        let (receiver, tail) = tail.split_at_mut(m);
        let (fraction, tail) = tail.split_at_mut(m);
        let (input, output) = tail.split_at_mut(3*n);
        // First pass: transport from the frozen previous field.
        output[..fields*n].copy_from_slice(&input[..fields*n]);
        for e in 0..m {
            let i = donor[e] as usize;
            let j = receiver[e] as usize;
            let f = fraction[e];
            let ratio = area[i] / area[j];
            let mut first = 0;
            #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
            if fields >= 2 {
                let v = f64x2_mul(f64x2(input[i],input[n+i]), f64x2_splat(f));
                let src = f64x2_sub(f64x2(output[i],output[n+i]), v);
                let dst = f64x2_add(f64x2(output[j],output[n+j]), f64x2_mul(v,f64x2_splat(ratio)));
                output[i]=f64x2_extract_lane::<0>(src); output[n+i]=f64x2_extract_lane::<1>(src);
                output[j]=f64x2_extract_lane::<0>(dst); output[n+j]=f64x2_extract_lane::<1>(dst);
                first = 2;
            }
            for k in first..fields {
                let a = k*n+i;
                let b = k*n+j;
                let v = input[a] * f;
                output[a] -= v;
                output[b] += v * ratio;
            }
        }
        // Second pass: diffuse from the frozen advected field. Reuse input.
        input[..fields*n].copy_from_slice(&output[..fields*n]);
        for e in 0..m {
            let i = left[e] as usize;
            let j = right[e] as usize;
            let a = mix_left[e];
            let b = mix_right[e];
            let mut first = 0;
            #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
            if fields >= 2 {
                let d=f64x2_sub(f64x2(output[j],output[n+j]),f64x2(output[i],output[n+i]));
                let src=f64x2_add(f64x2(input[i],input[n+i]),f64x2_mul(f64x2_splat(a),d));
                let dst=f64x2_sub(f64x2(input[j],input[n+j]),f64x2_mul(f64x2_splat(b),d));
                input[i]=f64x2_extract_lane::<0>(src); input[n+i]=f64x2_extract_lane::<1>(src);
                input[j]=f64x2_extract_lane::<0>(dst); input[n+j]=f64x2_extract_lane::<1>(dst);
                first=2;
            }
            for k in first..fields {
                let u = k*n+i;
                let v = k*n+j;
                let d = output[v] - output[u];
                input[u] += a*d;
                input[v] -= b*d;
            }
        }
    });
}


mod optical;
