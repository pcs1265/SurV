import { useLayoutEffect, useRef } from 'react';
import type { StarSystem } from './galaxy';
import { galaxyFocalLength, galaxyProjection } from './galaxy-camera';
import { initialOrbitMapView, observationFov, orbitMapDirection, orbitMapDistance, orbitSystemRadius } from './orbit-map-camera';
import type { Vec3 } from './space-scene';
import { orbitPath, planetPosition } from './stellar-system';

export function OrbitMapPreview({ system }: { system: StarSystem }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useLayoutEffect(() => {
    const canvas = ref.current!;
    const viewer = canvas.closest<HTMLElement>('.viewer');
    const context = canvas.getContext('2d');
    if (!context || !viewer || !system.star) return;
    const { star } = system;
    const { longitude, latitude } = initialOrbitMapView(system);
    const { radial, up } = orbitMapDirection(longitude, latitude);
    const radius = orbitSystemRadius(system);
    const paths = system.planets.map(({ orbit }) => orbitPath(orbit, 160));
    const positions = system.planets.map(({ orbit }) => planetPosition(orbit, 0, star.massSolar));
    const forward: Vec3 = [-radial[0], -radial[1], -radial[2]];

    const draw = () => {
      const { width, height } = canvas.getBoundingClientRect();
      if (!width || !height) return;
      const focalLength = galaxyFocalLength(viewer.getBoundingClientRect().height, observationFov);
      const distance = orbitMapDistance(radius, width, height, focalLength);
      const project = galaxyProjection({
        width, height, up, forward,
        position: [radial[0] * distance, radial[1] * distance, radial[2] * distance],
        verticalFov: 2 * Math.atan(height / (2 * focalLength)) * 180 / Math.PI,
      });
      const density = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.max(1, Math.round(width * density));
      canvas.height = Math.max(1, Math.round(height * density));
      context.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
      for (const [index, orbit] of paths.entries()) {
        context.beginPath();
        for (const position of orbit) {
          const point = project(position);
          if (point) context.lineTo(point.x, point.y);
        }
        context.closePath();
        context.strokeStyle = index === 0 ? '#cafa89bf' : '#a3baf18c';
        context.stroke();
      }
      const light = context.createRadialGradient(width / 2, height / 2, 0, width / 2, height / 2, 15);
      light.addColorStop(0, '#fff3cf');
      light.addColorStop(.18, '#ffd7a0c0');
      light.addColorStop(1, '#ffba7200');
      context.fillStyle = light;
      context.fillRect(width / 2 - 15, height / 2 - 15, 30, 30);
      context.fillStyle = '#c2d0ee';
      for (const position of positions) {
        const point = project(position);
        if (point) {
          context.beginPath();
          context.arc(point.x, point.y, 1.5, 0, Math.PI * 2);
          context.fill();
        }
      }
    };

    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    observer.observe(viewer);
    return () => observer.disconnect();
  }, [system]);

  return <canvas ref={ref} className="orbit-map-preview" aria-hidden="true" />;
}
