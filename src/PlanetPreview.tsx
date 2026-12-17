import type { Moon } from './satellites';
import { useEffect, useState } from 'react';
import eira from '../assets/eira.png';
import nereid from '../assets/nereid.png';
import selene from '../assets/selene.png';
import vesper from '../assets/vesper.png';
import { loadPlanetPreview, planetPreviewSize } from './planet-preview-source';
import { planetAppearance, type Planet } from './planets';

const referencePreviews: Readonly<Partial<Record<string, string>>> = { eira, nereid, selene, vesper };

export function PlanetPreview({ planet, className, alt = '', size = planetPreviewSize }: {
  planet: Planet | Moon; className?: string; alt?: string; size?: number;
}) {
  const reference = planet.appearance.physical ? undefined : referencePreviews[planet.id];
  const [preview, setPreview] = useState<{ planet: Planet | Moon; size: number; image: string }>();
  const source = preview?.planet === planet && preview.size === size ? preview.image : undefined;

  useEffect(() => {
    let active = true;
    void loadPlanetPreview('parent' in planet ? planet.appearance : planetAppearance(planet), size).then(generated => {
      if (active && generated) setPreview({ planet, size, image: generated });
    });
    return () => { active = false; };
  }, [planet, size]);

  const [decoded, setDecoded] = useState<string>();
  const ready = Boolean(source && decoded === source);
  return <span className={`planet-preview${className ? ` ${className}` : ''}`}
    role={alt ? 'img' : undefined} aria-label={alt || undefined} aria-hidden={alt ? undefined : true}
    data-resolved={ready}>
    {reference
      ? <img className="preview-fallback" src={reference} alt="" width="86" height="86" />
      : <span className={`generated-preview generated-preview--${planet.appearance.terrain}`} aria-hidden="true" />}
    {source && <img key={source} src={source} alt="" width={size} height={size} decoding="async"
      onLoad={() => setDecoded(source)} />}
  </span>;
}
