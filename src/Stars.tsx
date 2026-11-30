import { useEffect, useRef } from 'react';

export function Stars() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current!;
    const context = canvas.getContext('2d');
    if (!context) return;
    const observer = new ResizeObserver(() => {
      const density = Math.min(window.devicePixelRatio || 1, 2);
      const { clientWidth, clientHeight } = canvas;
      canvas.width = Math.max(1, Math.round(clientWidth * density));
      canvas.height = Math.max(1, Math.round(clientHeight * density));
      let seed = 671;
      function random() {
        seed = (seed * 48271) % 2147483647;
        return seed / 2147483647;
      }
      const amount = Math.min(350, Math.max(90, Math.round(clientWidth * clientHeight / 2500)));
      for (let i = 0; i < amount; i++) {
        const x = random() * canvas.width;
        const y = random() * canvas.height;
        const brightness = random();
        context.fillStyle = `rgba(193, 215, 243, ${.18 + brightness * .62})`;
        context.beginPath();
        context.arc(x, y, (.45 + brightness ** 5 * .8) * density, 0, 2 * Math.PI);
        context.fill();
      }
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  return <canvas ref={ref} className="stars" aria-hidden="true" />;
}
