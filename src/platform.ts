export function shouldRegisterServiceWorker(production: boolean, mode: string, available: boolean) {
  return production && mode !== 'desktop' && available;
}

export interface NativeWindow {
  isFullscreen(): Promise<boolean>;
  setFullscreen(active: boolean): Promise<void>;
}

export function desktopWindow(host: Window, mode: string): NativeWindow | undefined {
  if (mode !== 'desktop') return undefined;
  return (host as Window & {
    __TAURI__?: { window?: { getCurrentWindow(): NativeWindow } };
  }).__TAURI__?.window?.getCurrentWindow();
}

export function fullscreenController(doc: Document, host: Window, native?: NativeWindow) {
  return {
    supported: Boolean(native || doc.fullscreenEnabled),
    isActive: () => native ? native.isFullscreen() : Boolean(doc.fullscreenElement),
    async toggle() {
      if (native) await native.setFullscreen(!(await native.isFullscreen()));
      else if (doc.fullscreenElement) await doc.exitFullscreen();
      else await doc.documentElement.requestFullscreen();
    },
    subscribe(update: () => void) {
      doc.addEventListener('fullscreenchange', update);
      if (native) {
        host.addEventListener('resize', update);
        host.addEventListener('focus', update);
      }
      return () => {
        doc.removeEventListener('fullscreenchange', update);
        if (native) {
          host.removeEventListener('resize', update);
          host.removeEventListener('focus', update);
        }
      };
    },
  };
}
