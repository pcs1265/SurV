const preview = new URL('../assets/noctis-preview.webp', import.meta.url).href;

export function BlackHolePreview({ className, alt = '' }: { className: string; alt?: string }) {
  return <img className={className} src={preview} alt={alt} width={760} height={430} decoding="async" />;
}
