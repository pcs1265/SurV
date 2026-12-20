// Sparse, conservative lava transport. Edge ordering matches surface-transport.ts.
use std::cell::RefCell;

thread_local! {
    static BUFFER: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
}

#[no_mangle]
pub extern "C" fn workspace(n: usize, m: usize) -> *mut f64 {
    BUFFER.with(|buffer| {
        let mut b = buffer.borrow_mut();
        b.resize(10 * n + 3 * m, 0.0);
        b.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn erupt(n: usize, m: usize, vent: usize, volume: f64,
    mut kelvin: f64, silica: f64, density: f64, gravity: f64) {
    BUFFER.with(|buffer| {
        let mut b = buffer.borrow_mut();
        assert_eq!(b.len(), 10 * n + 3 * m);
        let (area, tail) = b.split_at_mut(n);
        let (rock, tail) = tail.split_at_mut(n);
        let (soil, tail) = tail.split_at_mut(n);
        let (basalt, tail) = tail.split_at_mut(n);
        let (distance, tail) = tail.split_at_mut(m);
        let (from, tail) = tail.split_at_mut(m);
        let (to, incident) = tail.split_at_mut(m);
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
        for v in wet {
            let buried = soil[v] * (1.0 - (-lava[v] / 2.0).exp());
            rock[v] += lava[v] + buried;
            soil[v] -= buried;
            basalt[v] = 1.0 - (1.0 - basalt[v]) * (-lava[v] / 30.0).exp();
        }
    });
}
