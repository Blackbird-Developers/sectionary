import { useEffect, useRef, useState } from "react";

/**
 * An element's width in CSS pixels, kept up to date as it is laid out and resized; 0 until it has
 * been measured. For telling the browser how wide an image is drawn (`sizes`), so it fetches a
 * file with enough pixels for that width on this screen and no more.
 */
export function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const seen = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  return [ref, width];
}
