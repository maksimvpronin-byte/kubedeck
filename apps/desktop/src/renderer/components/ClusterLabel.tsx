import { useLayoutEffect, useRef } from "react";

// Four wide glyphs (WWWW, ЩЩЩЩ) can exceed even the compact font size.
export function ClusterLabel({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const label = ref.current!;
    const host = label.parentElement!;
    const fit = () => {
      const available = host.clientWidth - 4;
      const width = label.offsetWidth;
      label.style.transform = available > 0 && width > available ? `scaleX(${available / width})` : "";
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(host);
    observer.observe(label);
    return () => observer.disconnect();
  }, [text]);
  return (
    <span aria-hidden="true" ref={ref} className="cluster-short-label" data-length={[...text].length}>
      {text}
    </span>
  );
}
