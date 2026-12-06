// Node 22 strips TypeScript syntax; resolve the extensionless imports used
// by the production Vite modules. Restrict the hook to relative src imports.
import { register } from 'node:module';
register('./typescript-resolution.mjs', import.meta.url);
