// Globally averaged gray-atmosphere radiative balance. These are deliberately
// modest, illustrative infrared opacity coefficients, not line-by-line spectra.
export const stefanBoltzmann = 5.670374419e-8;
export const solarMeanIrradiance = stefanBoltzmann * 278.3 ** 4;

export interface ClimateEnergy {
  absorbedStellarWm2: number;
  internalWm2: number;
  outgoingWm2: number;
  netWm2: number;
  infraredFactor: number;
  relativeResidual: number;
  pressureResidual: number;
  iterations: number;
  converged: boolean;
}

export function radiativeBalance(temperatureK: number, relativeFlux: number, bondAlbedo: number,
  internalTemperatureK: number, greenhouseColumn: number) {
  const absorbedStellarWm2 = solarMeanIrradiance * relativeFlux * (1 - bondAlbedo);
  const internalWm2 = stefanBoltzmann * internalTemperatureK ** 4;
  const infraredFactor = 1 + .75 * Math.log1p(Math.max(0, greenhouseColumn));
  const outgoingWm2 = stefanBoltzmann * temperatureK ** 4 / infraredFactor;
  const incoming = absorbedStellarWm2 + internalWm2;
  const netWm2 = incoming - outgoingWm2;
  const relativeResidual = Math.abs(netWm2) / Math.max(1e-12, incoming, outgoingWm2);
  const targetTemperatureK = (incoming * infraredFactor / stefanBoltzmann) ** .25;
  return { absorbedStellarWm2, internalWm2, outgoingWm2, netWm2, infraredFactor, relativeResidual, targetTemperatureK };
}

type State = { pressureBar: number; albedo: number; greenhouse: number };
const tolerance = .0005;

// Joint damped fixed point for temperature and atmospheric pressure. Keep the
// best *evaluated* state, including its residuals, if the finite iteration
// budget cannot resolve a sharp climate transition. Never report convergence
// merely because the temperature step became small.
export function solveClimate<T extends State>(relativeFlux: number, initialTemperatureK: number,
  initialPressureBar: number, internalTemperatureK: number,
  evaluate: (temperatureK: number, pressureHintBar: number) => T) {
  let temperature = Math.max(1, initialTemperatureK), pressureHint = Math.max(1e-14, initialPressureBar);
  let best: { state: T; temperatureK: number; pressureHintBar: number; energy: ClimateEnergy; error: number } | undefined;
  let previous: { temperature: number; pressure: number; residual: number } | undefined;
  let damping = .5, previousSign = 0, iterations = 0;
  for (let i = 0; i < 80; i++) {
    iterations = i + 1;
    const state = evaluate(temperature, pressureHint);
    const { targetTemperatureK, ...balance } = radiativeBalance(temperature, relativeFlux, state.albedo, internalTemperatureK, state.greenhouse);
    const pressureResidual = Math.abs(state.pressureBar - pressureHint) / Math.max(1e-14, state.pressureBar, pressureHint);
    const error = Math.max(balance.relativeResidual, pressureResidual);
    const energy: ClimateEnergy = { ...balance, pressureResidual, iterations, converged: error <= tolerance };
    const candidate = { state, temperatureK: temperature, pressureHintBar: pressureHint, energy, error };
    if (!best || error < best.error) best = candidate;
    if (energy.converged) return candidate;
    const sign = Math.sign(targetTemperatureK - temperature);
    if (sign * previousSign < 0) damping = Math.max(.12, damping * .75);
    else damping = Math.min(.55, damping + .015);
    previousSign = sign;
    // Accelerate slowly contracting coupled temperature/pressure modes
    // with a bounded secant step. Re-evaluate both residuals at the trial
    // point, and retain the best state even if the extrapolation overshoots.
    const residual = targetTemperatureK - temperature;
    const ratio = previous && previous.residual !== 0 ? residual / previous.residual : 0;
    const current = { temperature, pressure: pressureHint, residual };
    if (previous && i > 12 && ratio > .75 && ratio < 1 && pressureResidual < .1) {
      const factor = Math.min(8, ratio / (1-ratio));
      temperature += factor * (temperature - previous.temperature);
      pressureHint += factor * (pressureHint - previous.pressure);
      previous = undefined;
    } else {
      temperature += damping * residual;
      pressureHint += .65 * (state.pressureBar - pressureHint);
      previous = current;
    }
    temperature = Math.max(1,temperature);
    pressureHint = Math.max(1e-14,pressureHint);
  }
  if (!best) throw new Error('Climate solver produced no state');
  best.energy.iterations = iterations;
  return best;
}
