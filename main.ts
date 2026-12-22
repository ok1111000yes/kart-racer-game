// Turbo Tumble GP — make.fun entry builder.
//
// Copies the static game (game/) and its screenshots (screenshots/) into the
// output directory, then writes dossier.json describing exactly what was
// handed in, using the kit's vendored dossier builder.
//
// Run with Node 22+ (type stripping):  node main.ts
// Output directory: $MAKEFUN_OUTPUT_DIR, defaulting to /output.

import { cpSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildDossier } from './vendor/makefun-game.ts';

const CAPS = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
} as const;

function fail(message: string): never {
  console.error(`main.ts: ${message}`);
  process.exit(1);
}

/** Count files and total bytes under a directory, for the build summary. */
function summarise(dir: string): { files: number; bytes: number } {
  let files = 0;
  let bytes = 0;
  for (const entry of readdirSync(dir, { recursive: true })) {
    const path = join(dir, entry.toString());
    const stat = statSync(path);
    if (stat.isFile()) {
      files++;
      bytes += stat.size;
    }
  }
  return { files, bytes };
}

function main(): void {
  const here = import.meta.dirname;
  const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

  for (const name of ['game', 'screenshots'] as const) {
    const src = join(here, name);
    if (!existsSync(src)) fail(`missing ${name}/ next to main.ts (looked in ${src})`);
  }

  const shots = readdirSync(join(here, 'screenshots')).filter((n) => /\.(png|jpe?g)$/i.test(n));
  if (shots.length < 3 || shots.length > CAPS.screenshots.max) {
    fail(`screenshots/ must hold 3-${CAPS.screenshots.max} images, found ${shots.length}`);
  }

  try {
    mkdirSync(outDir, { recursive: true });
    cpSync(join(here, 'game'), join(outDir, 'game'), { recursive: true });
    cpSync(join(here, 'screenshots'), join(outDir, 'screenshots'), { recursive: true });
  } catch (err) {
    fail(`could not copy entry files into ${outDir}: ${(err as Error).message}`);
  }

  let dossier: Uint8Array;
  try {
    dossier = buildDossier(outDir, { ...CAPS, screenshots: { ...CAPS.screenshots } });
  } catch (err) {
    fail(`buildDossier refused the entry: ${(err as Error).message}`);
  }

  try {
    writeFileSync(join(outDir, 'dossier.json'), dossier);
  } catch (err) {
    fail(`could not write dossier.json into ${outDir}: ${(err as Error).message}`);
  }

  const game = summarise(join(outDir, 'game'));
  const pics = summarise(join(outDir, 'screenshots'));
  console.log(
    `Turbo Tumble GP entry written to ${outDir}: ` +
      `game ${game.files} files/${game.bytes} bytes, ` +
      `screenshots ${pics.files} files/${pics.bytes} bytes, ` +
      `dossier.json ${dossier.byteLength} bytes`,
  );
}

main();
