import { useEffect, useState } from 'react';
import { loadPlanetPreview } from './planet-preview-source';
import { planetAppearance, type Planet } from './planets';

export function PlanetPreview({ planet, className, alt = '' }: { planet: Planet; className?: string; alt?: string }) {
  const [preview, setPreview] = useState<{ planet: Planet; image: string }>();
  const source = preview?.planet === planet ? preview.image : undefined;

  useEffect(() => {
    let active = true;
    void loadPlanetPreview(planetAppearance(planet)).then(generated => {
      if (active && generated) setPreview({ planet, image: generated });
    });
    return () => { active = false; };
  }, [planet]);

  return source ? <img className={className} src={source} alt={alt} width="124" height="124" />
    : <span className={`generated-preview generated-preview--${planet.appearance.terrain}${className ? ` ${className}` : ''}`}
      role={alt ? 'img' : undefined} aria-label={alt || undefined} aria-hidden={alt ? undefined : true} />;
}
