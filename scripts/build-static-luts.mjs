import { mkdir, writeFile } from 'node:fs/promises';
import { createAuroraIntegralData, auroraAssetPath } from '../src/aurora-integral.ts';

const output = new URL('../dist/' + auroraAssetPath, import.meta.url);
await mkdir(new URL('./', output), { recursive: true });
await writeFile(output, createAuroraIntegralData());
