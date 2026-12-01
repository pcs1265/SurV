import { useEffect, useState } from 'react';
import { planetAppearance, type Planet } from './planets';

export function PlanetPreview({ planet, className, alt = '' }: { planet: Planet; className?: string; alt?: string }) {
  const [preview, setPreview] = useState<{ planet: Planet; image: string }>();
  const source = preview?.planet === planet ? preview.image : undefined;

  useEffect(() => {
    let active = true;
    void import('./planet-preview').then(({ generatedPlanetPreview }) => {
      if (!active) return;
      const generated = generatedPlanetPreview(planetAppearance(planet));
      if (generated) setPreview({ planet, image: generated });
    }).catch(error => {
      if (active) console.warn('Planet preview is unavailable', error);
    });
    return () => { active = false; };
  }, [planet]);

  return source ? <img className={className} src={source} alt={alt} width="124" height="124" />
    : <span className={`generated-preview generated-preview--${planet.appearance.terrain}${className ? ` ${className}` : ''}`}
      role={alt ? 'img' : undefined} aria-label={alt || undefined} aria-hidden={alt ? undefined : true} />;
}
