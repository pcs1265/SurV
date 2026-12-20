import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

function git(...args) {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

export default defineConfig(({ command, mode }) => {
  const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
  const revision = git('rev-parse', 'HEAD');
  const status = revision ? git('status', '--porcelain', '--untracked-files=normal') : null;
  const buildInfo = {
    version,
    revision,
    dirty: status === null ? null : status.length > 0,
    mode: command === 'serve' ? 'dev' : 'build',
    generatedAt: new Date().toISOString(),
  };
  return {
    plugins: [react(), {
      name: 'surv-desktop-html',
      transformIndexHtml: html => mode === 'desktop' ? html.replace(/<link rel="manifest"[^>]*>\s*/, '') : html,
    }],
    resolve: { dedupe: ['react', 'react-dom'] },
    define: { __BUILD_INFO__: JSON.stringify(buildInfo) },
  };
});
