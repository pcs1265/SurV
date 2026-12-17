import { gases } from './atmosphere';
export type Gas = keyof typeof gases;
export type GasColumns = Partial<Record<Gas, number>>;
export type ColumnPartition = {
  pressureBar: number;
  composition: { gas: Gas; percent: number }[];
  vapor: GasColumns;
  condensed: GasColumns;
  partialBar: GasColumns;
  meanMolarMass: number;
};

// A vertically well-mixed, constant-gravity column. P = g * sum(m_i), while
// p_i / P = (m_i / M_i) / sum(m_j / M_j). A saturation limit acts on mole
// partial pressure, NOT on a species' weight per area. All masses are kg/m².
// Solve for mean molar mass by bracketing a continuous mixture equation.
export function partitionAtmosphere(available: GasColumns, saturation: GasColumns, gravity: number): ColumnPartition {
  if (!Number.isFinite(gravity) || gravity <= 0) throw new RangeError('Invalid gravity');
  const entries = (Object.keys(gases) as Gas[]).flatMap(gas => {
    const total = available[gas] ?? 0, cap = saturation[gas] ?? Infinity;
    if (!Number.isFinite(total) || total < 0 || Number.isNaN(cap) || cap < 0)
      throw new RangeError('Invalid volatile column');
    return total > 0 ? [{ gas, total, cap, molarMass: gases[gas].molarMass }] : [];
  });
  const vapor: GasColumns = {}, condensed: GasColumns = {}, partialBar: GasColumns = {};
  if (entries.length === 0) return { pressureBar: 0, composition: [], vapor, condensed, partialBar, meanMolarMass: 0 };
  const massAt = (entry: typeof entries[number], mean: number) =>
    Math.min(entry.total, entry.cap * 1e5 / gravity * entry.molarMass / mean);
  const availableMass = entries.reduce((sum, e) => sum + e.total, 0);
  const availableMoles = entries.reduce((sum, e) => sum + e.total / e.molarMass, 0);
  const fullMean = availableMass / availableMoles;
  const fullyVapor = entries.every(e => massAt(e, fullMean) >= e.total);
  let lower = fullyVapor ? fullMean : Math.min(...entries.map(e => e.molarMass));
  let upper = fullyVapor ? fullMean : Math.max(...entries.map(e => e.molarMass));
  const balance = (mean: number) => entries.reduce((sum, entry) =>
    sum + massAt(entry, mean) * (1 - mean / entry.molarMass), 0);
  for (let i = 0; i < 48 && upper - lower > 1e-11; i++) {
    const mid = (lower + upper) * .5;
    if (balance(mid) > 0) lower = mid; else upper = mid;
  }
  const mean = (lower + upper) * .5;
  let mass = 0, moles = 0;
  for (const entry of entries) {
    const column = massAt(entry, mean);
    vapor[entry.gas] = column;
    condensed[entry.gas] = Math.max(0, entry.total - column);
    mass += column;
    moles += column / entry.molarMass;
  }
  const pressureBar = gravity * mass / 1e5;
  const composition = entries.flatMap(({ gas, molarMass }) => {
    const column = vapor[gas] ?? 0;
    const fraction = moles > 0 ? column / molarMass / moles : 0;
    partialBar[gas] = pressureBar * fraction;
    return fraction > 0 ? [{ gas, percent: 100 * fraction }] : [];
  });
  return { pressureBar, composition, vapor, condensed, partialBar, meanMolarMass: moles > 0 ? mass / moles : 0 };
}
