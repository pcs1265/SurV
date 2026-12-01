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

  return source ? <img className={className} src={source} alt={alt} width="124" height="124" />
    : <span className={`generated-preview generated-preview--${planet.appearance.terrain}${className ? ` ${className}` : ''}`}
      role={alt ? 'img' : undefined} aria-label={alt || undefined} aria-hidden={alt ? undefined : true} />;
}
