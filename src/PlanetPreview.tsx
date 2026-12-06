import { useEffect, useState } from 'react';
import { loadPlanetPreview, planetPreviewSize } from './planet-preview-source';
import { planetAppearance, type Planet } from './planets';

export function PlanetPreview({ planet, className, alt = '', size = planetPreviewSize }: {
  planet: Planet; className?: string; alt?: string; size?: number;
}) {
  const [preview, setPreview] = useState<{ planet: Planet; size: number; image: string }>();
  const source = preview?.planet === planet && preview.size === size ? preview.image : undefined;

  useEffect(() => {
    let active = true;
    void loadPlanetPreview(planetAppearance(planet), size).then(generated => {
      if (active && generated) setPreview({ planet, size, image: generated });
    });
    return () => { active = false; };
  }, [planet, size]);

  const [decoded, setDecoded] = useState<string>();
  const ready = Boolean(source && decoded === source);
  return <span className={`planet-preview${className ? ` ${className}` : ''}`}
    role={alt ? 'img' : undefined} aria-label={alt || undefined} aria-hidden={alt ? undefined : true}
    data-resolved={ready}>
    <span className={`generated-preview generated-preview--${planet.appearance.terrain}`} aria-hidden="true" />
    {source && <img key={source} src={source} alt="" width="124" height="124" decoding="async"
      onLoad={() => setDecoded(source)} />}
  </span>;
}
