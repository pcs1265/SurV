interface BuildInfo {
  version: string;
  revision: string | null;
  dirty: boolean | null;
  mode: 'dev' | 'build';
  generatedAt: string;
}

declare const __BUILD_INFO__: BuildInfo;

export const buildInfo = __BUILD_INFO__;
export const buildLabel = `v${buildInfo.version} · ${buildInfo.revision?.slice(0, 10) ?? 'unknown'}${buildInfo.dirty ? '*' : ''} · ${buildInfo.mode}`;
export const buildTime = new Intl.DateTimeFormat('ko-KR', {
  dateStyle: 'short', timeStyle: 'medium',
}).format(new Date(buildInfo.generatedAt));
