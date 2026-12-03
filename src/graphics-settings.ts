export const atmosphereDetails = { low: .55, medium: .82, high: 1 } as const;

export interface GraphicsSettings {
  atmosphere: 'auto' | keyof typeof atmosphereDetails;
  antialias: 'auto' | 'on' | 'off';
  bloom: boolean;
  cloudDetail: boolean;
  performanceOverlay: boolean;
}

export const defaultGraphicsSettings: GraphicsSettings = {
  atmosphere: 'auto', antialias: 'auto', bloom: true, cloudDetail: true, performanceOverlay: false,
};

const storageKey = 'space-graphics-settings';

export function readGraphicsSettings(): GraphicsSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    if (saved && typeof saved === 'object') {
      const { atmosphere, antialias, bloom, cloudDetail, performanceOverlay } = saved;
      return {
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
