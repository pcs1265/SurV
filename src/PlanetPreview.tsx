import { useEffect, useState } from 'react';
import type { Planet } from './planets';
import { thumbnails } from './thumbnails';

export function PlanetPreview({ planet, className, alt = '' }: { planet: Planet; className?: string; alt?: string }) {
  const image = thumbnails[planet.id];
  const [preview, setPreview] = useState<{ planet: Planet; image: string }>();
  const source = image ?? (preview?.planet === planet ? preview.image : undefined);

  useEffect(() => {
    if (image) return;
    let active = true;
    void import('./planet-preview').then(({ generatedPlanetPreview }) => {
      if (!active) return;
      const generated = generatedPlanetPreview(planet.appearance);
      if (generated) setPreview({ planet, image: generated });
    });
    return () => { active = false; };
  }, [image, planet]);

  return source ? <img className={className} src={source} alt={alt} width="124" height="124" />
    : <span className={`generated-preview generated-preview--${planet.appearance.terrain}${className ? ` ${className}` : ''}`}
      role={alt ? 'img' : undefined} aria-label={alt || undefined} aria-hidden={alt ? undefined : true} />;
}
