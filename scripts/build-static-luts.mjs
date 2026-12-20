import { mkdir, writeFile } from 'node:fs/promises';
import { createAuroraIntegralData, auroraAssetPath } from '../src/aurora-integral.ts';

const directory = process.argv[2] ?? 'dist';
if (directory !== 'dist' && directory !== 'dist-desktop') throw new Error('Unexpected LUT output directory: ' + directory);
const output = new URL('../' + directory + '/' + auroraAssetPath, import.meta.url);
await mkdir(new URL('./', output), { recursive: true });
await writeFile(output, createAuroraIntegralData());
