import { useEffect, useRef } from 'react';

interface StaticOverlayProps {
  visible: boolean;
}

export function StaticOverlay({ visible }: StaticOverlayProps) {
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const overlay = overlayRef.current;
    const canvas = canvasRef.current;
    if (!overlay || !canvas || !visible) return;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    const resize = () => {
      const rect = overlay.getBoundingClientRect();
      const scale = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.max(1, Math.floor(rect.width * scale));
      canvas.height = Math.max(1, Math.floor(rect.height * scale));
    };

    resize();
    window.addEventListener('resize', resize);

    let rafId = 0;
    let lastFrame = 0;
    const draw = (timestamp: number) => {
      if (timestamp - lastFrame > 65) {
        lastFrame = timestamp;
        const w = canvas.width;
        const h = canvas.height;
        if (w && h) {
          const frame = ctx.createImageData(w, h);
          const d = frame.data;
          for (let i = 0; i < d.length; i += 4) {
            const value =
              Math.random() < 0.5
                ? Math.floor(Math.random() * 105)
                : 150 + Math.floor(Math.random() * 106);
            d[i] = value;
            d[i + 1] = value;
            d[i + 2] = value;
            d[i + 3] = 255;
          }
          ctx.putImageData(frame, 0, 0);
          const bandY = Math.floor((timestamp / 11) % h);
          ctx.fillStyle = 'rgba(255,255,255,.13)';
          ctx.fillRect(0, bandY, w, Math.max(2, Math.floor(h * 0.025)));
        }
      }
      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, [visible]);

  return (
    <div
      id="staticOverlay"
      ref={overlayRef}
      className={visible ? '' : 'hidden'}
      aria-hidden="true"
    >
      <canvas id="staticCanvas" ref={canvasRef} />
      <div className="static-label">NO SIGNAL</div>
    </div>
  );
}
