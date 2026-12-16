import { useEffect, useMemo, useRef, useState } from "react";
import { getParticleChartData } from "@/utils/particleChartData.js";

const PARTICLE_COLORS = ["#d4d4d8", "#a1a1aa", "#71717a", "#52525b"];

function roundedTopPath(context, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height);
  context.beginPath();
  context.moveTo(x, y + r);
  context.quadraticCurveTo(x, y, x + r, y);
  context.lineTo(x + width - r, y);
  context.quadraticCurveTo(x + width, y, x + width, y + r);
  context.lineTo(x + width, y + height);
  context.lineTo(x, y + height);
  context.closePath();
}

export default function ParticleChart({ analytics }) {
  const [mode, setMode] = useState("categories");
  const hostRef = useRef(null);
  const canvasRef = useRef(null);
  const pointerRef = useRef(null);
  const data = useMemo(() => getParticleChartData(analytics, mode), [analytics, mode]);
  const dataRef = useRef(data);
  dataRef.current = data;

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!host || !canvas || !context) return undefined;

    let frameId;
    let width = 0;
    let height = 0;
    let escapedParticles = [];
    const fillHeights = new Map();

    function resize() {
      const bounds = host.getBoundingClientRect();
      width = bounds.width;
      height = bounds.height;
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    const observer = new ResizeObserver(resize);
    observer.observe(host);
    window.addEventListener("resize", resize);
    resize();

    function animate(timestamp) {
      const theme = getComputedStyle(host.closest(".app-shell") || host);
      const foreground = theme.getPropertyValue("--chart-particle-label").trim() || "#f4f4f5";
      const muted = theme.getPropertyValue("--chart-particle-muted").trim() || "#a1a1aa";
      const dotColor = theme.getPropertyValue("--chart-particle-dots").trim() || "rgba(255,255,255,0.05)";
      const groups = dataRef.current.groups;
      if (!width || !height || !groups.length) {
        frameId = requestAnimationFrame(animate);
        return;
      }

      const time = timestamp / 1000;
      const top = 18;
      const bottom = height - 38;
      const trackHeight = Math.max(1, bottom - top);
      const trackWidth = Math.min(76, (width - 48) / (groups.length * 1.45));
      const gap = (width - trackWidth * groups.length) / (groups.length + 1);
      const maxValue = Math.max(1, ...groups.map(group => group.value));
      context.clearRect(0, 0, width, height);

      const tracks = groups.map((group, index) => {
        const x = gap + index * (trackWidth + gap);
        const centerX = x + trackWidth / 2;
        const targetHeight = group.value > 0
          ? (group.value / maxValue) * (trackHeight - 14)
          : 0;
        const previousHeight = fillHeights.get(group.label) ?? 0;
        const fillHeight = previousHeight + (targetHeight - previousHeight) * 0.075;
        fillHeights.set(group.label, fillHeight);
        return { ...group, index, x, centerX, fillHeight, surfaceY: bottom - fillHeight };
      });

      const pointer = pointerRef.current;
      let hoveredTrack = null;
      if (pointer) {
        const closest = tracks.reduce((best, track) => {
          const distance = Math.abs(pointer.x - track.centerX);
          return distance < best.distance ? { track, distance } : best;
        }, { track: null, distance: Infinity }).track;
        if (
          closest &&
          Math.abs(pointer.x - closest.centerX) <= trackWidth / 2 + 24 &&
          pointer.y >= top - 18 &&
          pointer.y <= bottom + 8
        ) {
          hoveredTrack = closest;
        }
      }

      tracks.forEach(track => {
        context.save();
        roundedTopPath(context, track.x, top, trackWidth, trackHeight, 10);
        context.clip();

        // Layer one: a subtle, static-looking dotted matrix over the full track.
        context.fillStyle = dotColor;
        for (let x = track.x + 2; x < track.x + trackWidth; x += 4) {
          for (let y = top + 2; y < bottom; y += 4) {
            context.beginPath();
            context.arc(x, y, 1.2, 0, Math.PI * 2);
            context.fill();
          }
        }

        // Layer two: dithered particles form the bar with a softly domed edge.
        let dot = 0;
        for (let x = track.x + 3; x < track.x + trackWidth - 2; x += 5) {
          const normalizedX = (x - track.centerX) / Math.max(1, trackWidth / 2);
          const dome = normalizedX * normalizedX * 6;
          const shimmer = Math.sin(time * 3.2 + x * 0.17) * 1.1;
          const surface = track.surfaceY + dome + shimmer;
          for (let y = bottom - 3; y >= surface; y -= 5) {
            const hue = Math.abs(Math.sin((dot + track.index * 43) * 12.9898));
            const color = PARTICLE_COLORS[Math.floor(hue * PARTICLE_COLORS.length)];
            context.globalAlpha = hoveredTrack?.label === track.label ? 0.98 : 0.78;
            context.fillStyle = color;
            context.beginPath();
            context.arc(x, y, 1.45 + hue * 0.45, 0, Math.PI * 2);
            context.fill();
            dot += 1;
          }
        }
        context.restore();
        context.globalAlpha = 1;

        context.fillStyle = foreground;
        context.font = "600 12px Geist, Inter, sans-serif";
        context.textAlign = "center";
        context.textBaseline = "bottom";
        context.fillText(String(track.value), track.centerX, track.surfaceY - 7);
        context.fillStyle = muted;
        context.font = "12px Geist, Inter, sans-serif";
        context.textBaseline = "top";
        context.fillText(track.label, track.centerX, bottom + 14);

        const emit = Math.random() < (hoveredTrack?.label === track.label ? 0.16 : 0.025);
        if (emit) {
          const color = PARTICLE_COLORS[Math.floor(Math.random() * PARTICLE_COLORS.length)];
          escapedParticles.push({
            x: track.centerX + (Math.random() - 0.5) * trackWidth * 0.72,
            y: track.surfaceY - Math.random() * 2,
            vx: (Math.random() - 0.5) * 0.5,
            vy: -0.5 - Math.random() * 0.9,
            size: 1.1 + Math.random() * 1.2,
            age: 0,
            life: 78 + Math.random() * 78,
            color,
            seed: Math.random()
          });
        }
      });

      escapedParticles = escapedParticles
        .filter(particle => particle.age < particle.life)
        .slice(-600);
      escapedParticles.forEach(particle => {
        const curl = Math.sin(particle.y * 0.03 + time + particle.seed * 5) * 0.6;
        particle.vx += (curl - particle.vx) * 0.025;
        particle.x += particle.vx;
        particle.y += particle.vy;
        particle.age += 1;

        if (pointer) {
          const dx = particle.x - pointer.x;
          const dy = particle.y - pointer.y;
          const distance = Math.hypot(dx, dy);
          if (distance > 1 && distance < 64) {
            const force = ((64 - distance) / 64) * 0.16;
            particle.vx += (-dy / distance) * force;
            particle.vy += (dx / distance) * force;
          }
        }

        const progress = particle.age / particle.life;
        context.globalAlpha = 0.9 * (1 - progress);
        context.fillStyle = particle.color;
        context.beginPath();
        context.arc(
          particle.x,
          particle.y,
          particle.size * (1 - progress * 0.7),
          0,
          Math.PI * 2
        );
        context.fill();
      });
      context.globalAlpha = 1;
      frameId = requestAnimationFrame(animate);
    }

    frameId = requestAnimationFrame(animate);
    return () => {
      cancelAnimationFrame(frameId);
      observer.disconnect();
      window.removeEventListener("resize", resize);
    };
  }, []);

  function handlePointerMove(event) {
    const bounds = canvasRef.current?.getBoundingClientRect();
    if (bounds) pointerRef.current = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
  }

  return (
    <section className="particle-chart" aria-label="Task analytics particle chart">
      <div className="particle-chart-toolbar">
        <div className="particle-chart-stat">
          <strong>{data.total.toLocaleString()}</strong>
          <span>Tasks analyzed by Random Forest</span>
        </div>
        <div className="particle-chart-switcher" role="tablist" aria-label="Particle chart data">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "categories"}
            className={mode === "categories" ? "active" : ""}
            onClick={() => setMode("categories")}
          >
            Categories
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "priorities"}
            className={mode === "priorities" ? "active" : ""}
            onClick={() => setMode("priorities")}
          >
            Priorities
          </button>
        </div>
      </div>
      <div className="particle-chart-canvas" ref={hostRef}>
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={`${mode === "categories" ? "Category" : "Predicted priority"} task counts shown as animated particles`}
          onPointerMove={handlePointerMove}
          onPointerLeave={() => { pointerRef.current = null; }}
        />
      </div>
    </section>
  );
}
