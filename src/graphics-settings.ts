export const renderScales = [100, 90, 80, 75, 67, 60, 50] as const;

export const atmosphereDetails = { low: .55, medium: .82, high: 1 } as const;

export interface GraphicsSettings {
  renderScale: typeof renderScales[number];
  atmosphere: 'auto' | keyof typeof atmosphereDetails;
  antialias: 'auto' | 'on' | 'off';
  bloom: boolean;
  cloudDetail: boolean;
  performanceOverlay: boolean;
}

export const defaultGraphicsSettings: GraphicsSettings = {
  renderScale: 100, atmosphere: 'auto', antialias: 'auto', bloom: true, cloudDetail: true, performanceOverlay: false,
};

const storageKey = 'space-graphics-settings';

export function readGraphicsSettings(): GraphicsSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    if (saved && typeof saved === 'object') {
      const { renderScale, atmosphere, antialias, bloom, cloudDetail, performanceOverlay } = saved;
      return {
        renderScale: renderScales.find(scale => scale === renderScale) ?? defaultGraphicsSettings.renderScale,
        atmosphere: atmosphere === 'low' || atmosphere === 'medium' || atmosphere === 'high' ? atmosphere : 'auto',
        antialias: antialias === 'on' || antialias === 'off' ? antialias : 'auto',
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
