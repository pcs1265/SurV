export const renderScales = [100, 90, 80, 75, 67, 60, 50] as const;

export const atmosphereDetails = { low: .55, medium: .82, high: 1 } as const;

export interface GraphicsSettings {
  renderScale: typeof renderScales[number];
  atmosphere: 'auto' | keyof typeof atmosphereDetails;
  galaxyVolume: 'auto' | 'full' | 'fast';
  antialias: 'auto' | 'on' | 'off';
  exposureMode: 'hdr' | 'auto' | 'manual';
  exposureEV: number;
  bloom: boolean;
  cloudDetail: boolean;
  performanceOverlay: boolean;
}

export const defaultGraphicsSettings: GraphicsSettings = {
  renderScale: 100, atmosphere: 'auto', galaxyVolume: 'auto', antialias: 'auto', exposureMode: 'auto', exposureEV: 0, bloom: true, cloudDetail: true, performanceOverlay: false,
};

// Resolution, exposure and diagnostic overlays are independent of quality.
// Derive the selected preset from actual values, so old stored preferences
// and custom edits never get silently overwritten by a stale preset name.
type QualityOptions = Pick<GraphicsSettings, 'atmosphere' | 'galaxyVolume' | 'antialias' | 'bloom' | 'cloudDetail'>;
export const graphicsQualityPresets = {
  low: { atmosphere: 'low', galaxyVolume: 'fast', antialias: 'off', bloom: false, cloudDetail: false },
  medium: { atmosphere: 'medium', galaxyVolume: 'auto', antialias: 'auto', bloom: true, cloudDetail: false },
  high: { atmosphere: 'high', galaxyVolume: 'full', antialias: 'on', bloom: true, cloudDetail: true },
  auto: { atmosphere: 'auto', galaxyVolume: 'auto', antialias: 'auto', bloom: true, cloudDetail: true },
} as const satisfies Record<string, QualityOptions>;

export type GraphicsQualityPreset = keyof typeof graphicsQualityPresets;
export function graphicsQuality(settings: GraphicsSettings): GraphicsQualityPreset | 'custom' {
  for (const name of Object.keys(graphicsQualityPresets) as GraphicsQualityPreset[]) {
    const preset = graphicsQualityPresets[name];
    if ((Object.keys(preset) as (keyof QualityOptions)[]).every(key => settings[key] === preset[key])) return name;
  }
  return 'custom';
}

export function applyGraphicsQuality(settings: GraphicsSettings, preset: GraphicsQualityPreset): GraphicsSettings {
  return { ...settings, ...graphicsQualityPresets[preset] };
}

const storageKey = 'space-graphics-settings';

export function readGraphicsSettings(): GraphicsSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    if (saved && typeof saved === 'object') {
      const { renderScale, atmosphere, galaxyVolume, antialias, exposureMode, exposureEV, bloom, cloudDetail, performanceOverlay } = saved;
      return {
        renderScale: renderScales.find(scale => scale === renderScale) ?? defaultGraphicsSettings.renderScale,
        atmosphere: atmosphere === 'low' || atmosphere === 'medium' || atmosphere === 'high' ? atmosphere : 'auto',
        galaxyVolume: galaxyVolume === 'full' || galaxyVolume === 'fast' ? galaxyVolume : 'auto',
        antialias: antialias === 'on' || antialias === 'off' ? antialias : 'auto',
        exposureMode: exposureMode === 'hdr' || exposureMode === 'manual' ? exposureMode : 'auto',
        exposureEV: typeof exposureEV === 'number' && Number.isFinite(exposureEV) ? Math.max(-24, Math.min(24, exposureEV)) : 0,
        bloom: typeof bloom === 'boolean' ? bloom : defaultGraphicsSettings.bloom,
        cloudDetail: typeof cloudDetail === 'boolean' ? cloudDetail : defaultGraphicsSettings.cloudDetail,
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
