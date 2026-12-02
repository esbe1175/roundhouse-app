import { useEffect, useRef, useState } from "react";
import AmbientGlowFallback from "./AmbientGlowFallback";
import { createGlowRenderer } from "./glow-renderer";
import "./ambient-glow.css";

export default function AmbientGlow({ colors, columns, rows, response, intensity, falloff, frame, width, height }) {
  const canvas = useRef(null);
  const renderer = useRef(null);
  const [fallback, setFallback] = useState(false);
  const [ratio, setRatio] = useState(window.devicePixelRatio || 1);
  const palette = JSON.stringify(colors);
  const paletteRef = useRef(colors);
  const gridRef = useRef({ columns, rows, response });
  const settingsRef = useRef({ intensity, falloff, frame, width, height });
  paletteRef.current = colors;
  gridRef.current = { columns, rows, response };
  settingsRef.current = { intensity, falloff, frame, width, height };

  useEffect(() => {
    if (fallback) return;
    let cancelled = false;
    const element = canvas.current;
    const lost = (event) => {
      event.preventDefault();
      setFallback(true);
    };
    element.addEventListener("webglcontextlost", lost);
    createGlowRenderer(element, () => setFallback(true))
      .then((instance) => {
        if (cancelled) return instance.dispose();
        renderer.current = instance;
        instance.configure(settingsRef.current);
        instance.palette(paletteRef.current, gridRef.current.columns, gridRef.current.rows, gridRef.current.response);
      })
      .catch(() => {
        if (!cancelled) setFallback(true);
      });
    return () => {
      cancelled = true;
      element.removeEventListener("webglcontextlost", lost);
      renderer.current?.dispose();
      renderer.current = null;
    };
  }, [fallback]);

  useEffect(() => renderer.current?.palette(colors, columns, rows, response), [palette, columns, rows]);
  useEffect(
    () => renderer.current?.configure({ intensity, falloff, frame, width, height }),
    [intensity, falloff, frame?.left, frame?.top, frame?.right, frame?.bottom, width, height, ratio],
  );
  useEffect(() => {
    const query = window.matchMedia(`(resolution: ${ratio}dppx)`);
    const update = () => setRatio(window.devicePixelRatio || 1);
    query.addEventListener("change", update);
    window.addEventListener("resize", update);
    return () => {
      query.removeEventListener("change", update);
      window.removeEventListener("resize", update);
    };
  }, [ratio]);

  if (fallback)
    return <AmbientGlowFallback {...{ colors, columns, rows, response, intensity, falloff, frame, width, height }} />;
  return (
    <div className="rh-ambient-output rh-ambient" aria-hidden="true" data-renderer="webgl2">
      <canvas ref={canvas} />
    </div>
  );
}
