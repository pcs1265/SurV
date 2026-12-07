export type GraphicsQuality = 'low' | 'medium' | 'high';

export const renderScales = [50, 60, 67, 75, 80, 90, 100] as const;

export interface GraphicsQualityOptions {
  renderScale: typeof renderScales[number];
  atmosphere: GraphicsQuality;
  galaxyVolume: GraphicsQuality;
  multisample: boolean;
  bloom: boolean;
  cloudDetail: boolean;
}

export const graphicsPresets = {
  low: { renderScale: 50, atmosphere: 'low', galaxyVolume: 'low', multisample: false, bloom: false, cloudDetail: false },
  medium: { renderScale: 75, atmosphere: 'medium', galaxyVolume: 'medium', multisample: false, bloom: true, cloudDetail: false },
  high: { renderScale: 100, atmosphere: 'high', galaxyVolume: 'high', multisample: true, bloom: true, cloudDetail: true },
} as const satisfies Record<GraphicsQuality, GraphicsQualityOptions>;

export function graphicsQuality(options: GraphicsQualityOptions): GraphicsQuality | 'custom' {
  const levels = Object.keys(graphicsPresets) as GraphicsQuality[];
  const keys = Object.keys(graphicsPresets.medium) as (keyof GraphicsQualityOptions)[];
  return levels.find(level => keys.every(key => options[key] === graphicsPresets[level][key])) ?? 'custom';
}

export interface GraphicsSettings {
  quality: GraphicsQualityOptions;
  exposureMode: 'hdr' | 'auto' | 'manual';
  exposureEV: number;
  performanceOverlay: boolean;
}

export const defaultGraphicsSettings: GraphicsSettings = {
  quality: graphicsPresets.medium, exposureMode: 'auto', exposureEV: 0, performanceOverlay: false,
};

const storageKey = 'space-graphics-settings';

function isGraphicsQuality(value: unknown): value is GraphicsQuality {
  return value === 'low' || value === 'medium' || value === 'high';
}

function readQuality(value: unknown): GraphicsQualityOptions {
  if (isGraphicsQuality(value)) return graphicsPresets[value];
  const fallback = graphicsPresets.medium;
  if (!value || typeof value !== 'object') return fallback;
  const { renderScale, atmosphere, galaxyVolume, multisample, bloom, cloudDetail } = value as Partial<GraphicsQualityOptions>;
  return {
    renderScale: renderScales.find(scale => scale === renderScale) ?? fallback.renderScale,
    atmosphere: isGraphicsQuality(atmosphere) ? atmosphere : fallback.atmosphere,
    galaxyVolume: isGraphicsQuality(galaxyVolume) ? galaxyVolume : fallback.galaxyVolume,
    multisample: typeof multisample === 'boolean' ? multisample : fallback.multisample,
    bloom: typeof bloom === 'boolean' ? bloom : fallback.bloom,
    cloudDetail: typeof cloudDetail === 'boolean' ? cloudDetail : fallback.cloudDetail,
  };
}

export function readGraphicsSettings(): GraphicsSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    if (saved && typeof saved === 'object') {
      const { quality, exposureMode, exposureEV, performanceOverlay } = saved;
      return {
        quality: readQuality(quality),
        exposureMode: exposureMode === 'hdr' || exposureMode === 'manual' ? exposureMode : 'auto',
        exposureEV: typeof exposureEV === 'number' && Number.isFinite(exposureEV) ? Math.max(-24, Math.min(24, exposureEV)) : 0,
        performanceOverlay: performanceOverlay === true,
      };
    }
  } catch { /* Preferences are optional when storage is unavailable. */ }
  return defaultGraphicsSettings;
}

export function saveGraphicsSettings(settings: GraphicsSettings) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(settings));
  } catch { /* The current session can still use these settings. */ }
}
