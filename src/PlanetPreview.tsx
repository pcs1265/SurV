import type { Planet } from './planets';
import { thumbnails } from './thumbnails';

export function PlanetPreview({ planet, className, alt = '' }: { planet: Planet; className?: string; alt?: string }) {
  const image = thumbnails[planet.id];
  return image ? <img className={className} src={image} alt={alt} width="86" height="86" />
    : <span className={`generated-preview generated-preview--${planet.appearance.terrain}${className ? ` ${className}` : ''}`}
      role={alt ? 'img' : undefined} aria-label={alt || undefined} aria-hidden={alt ? undefined : true} />;
}
