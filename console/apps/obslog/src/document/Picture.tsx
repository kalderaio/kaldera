import { usePicture } from "../api/hooks";

export function Img({ id, alt, className, width }: { id: string; alt: string; className?: string; width?: number }) {
  const q = usePicture(id);
  const style = width ? { width: `${width}%` } : undefined;
  return q.data ? <img src={q.data} alt={alt} className={className} style={style} draggable={false} /> : <span role="img" aria-label={alt} className="inline-block h-16 w-16 bg-surface-2" />;
}
