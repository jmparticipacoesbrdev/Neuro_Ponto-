// Ícones e telas de abertura a partir da marca do site (IconBrandBrain em src/components/icons.tsx).
// Rodar só quando a marca mudar: node resources/generate-icons.mjs (usa o sharp do projeto raiz).
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const sharp = createRequire(new URL('../../package.json', import.meta.url))('sharp');
const res = (p) => fileURLToPath(new URL(`../android/app/src/main/res/${p}`, import.meta.url));
const ios = (p) => fileURLToPath(new URL(`../ios/App/App/Assets.xcassets/${p}`, import.meta.url));

const PATHS = [
  'M12 4.5A3 3 0 0 0 6.5 5.6 3 3 0 0 0 4 9.4a3.2 3.2 0 0 0 .6 5.4A3 3 0 0 0 7.5 19a3 3 0 0 0 4.5 1.3Z',
  'M12 4.5a3 3 0 0 1 5.5 1.1A3 3 0 0 1 20 9.4a3.2 3.2 0 0 1-.6 5.4 3 3 0 0 1-2.9 4.2 3 3 0 0 1-4.5 1.3Z',
  'M12 4.5v15.8M8.5 9.5a2.5 2.5 0 0 1 3.5 0M15.5 9.5a2.5 2.5 0 0 0-3.5 0M8 14.5a2.5 2.5 0 0 0 4 0M16 14.5a2.5 2.5 0 0 1-4 0',
];

// mark = lado do desenho; shape = fundo ('none', 'square', 'rounded' ou 'circle').
function svg({ w, h = w, mark, color, bg, shape = 'square' }) {
  const s = mark / 24;
  const radius = shape === 'circle' ? w / 2 : shape === 'rounded' ? w * 0.2 : 0;
  const back = shape === 'none' ? '' : `<rect width="${w}" height="${h}" rx="${radius}" fill="${bg}"/>`;
  const d = PATHS.map((p) => `<path d="${p}"/>`).join('');
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${back}` +
      `<g transform="translate(${(w - mark) / 2} ${(h - mark) / 2 - 0.4 * s}) scale(${s})" fill="none" ` +
      `stroke="${color}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${d}</g></svg>`,
  );
}
const BLUE = '#2563eb';
const BG = '#f2f5fb';

for (const [dpi, k] of Object.entries({ mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 })) {
  const icon = { w: 48 * k, mark: 32 * k, color: '#fff', bg: BLUE };
  await sharp(svg({ ...icon, shape: 'rounded' })).png().toFile(res(`mipmap-${dpi}/ic_launcher.png`));
  await sharp(svg({ ...icon, shape: 'circle' })).png().toFile(res(`mipmap-${dpi}/ic_launcher_round.png`));
  await sharp(svg({ w: 108 * k, mark: 50 * k, color: '#fff', shape: 'none' })).png()
    .toFile(res(`mipmap-${dpi}/ic_launcher_foreground.png`));
}

const splashes = [
  ...['', '-land-mdpi', '-land-hdpi', '-land-xhdpi', '-land-xxhdpi', '-land-xxxhdpi',
    '-port-mdpi', '-port-hdpi', '-port-xhdpi', '-port-xxhdpi', '-port-xxxhdpi'].map((d) => res(`drawable${d}/splash.png`)),
  ...['', '-1', '-2'].map((n) => ios(`Splash.imageset/splash-2732x2732${n}.png`)),
].filter((f) => existsSync(f));
for (const file of splashes) {
  const { width: w, height: h } = await sharp(file).metadata();
  const image = await sharp(svg({ w, h, mark: Math.min(w, h) * 0.22, color: BLUE, bg: BG })).png().toBuffer();
  await sharp(image).toFile(file);
}

// A App Store recusa ícone com transparência.
await sharp(svg({ w: 1024, mark: 660, color: '#fff', bg: BLUE })).flatten({ background: BLUE }).removeAlpha().png()
  .toFile(ios('AppIcon.appiconset/AppIcon-512@2x.png'));
