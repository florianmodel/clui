import { useEffect, useRef } from 'react';
import './VoiceOrb.css';
import type { VoicePhase } from '../../../voice/useVoiceConversation.js';

interface Props {
  phase: VoicePhase;
  /** Microphone level, 0 to 1. */
  level: number;
  onClick: () => void;
  label: string;
}

const SIZE = 220;
const RIBBONS = 5;

/** Amplitude (fraction of radius) and spin speed for a phase. */
function motion(phase: VoicePhase, level: number, t: number): { amp: number; speed: number } {
  switch (phase) {
    case 'listening': return { amp: 0.04 + Math.min(level * 5, 1) * 0.16, speed: 0.6 };
    case 'thinking': return { amp: 0.09, speed: 2.2 };
    case 'speaking': return { amp: 0.06 + 0.07 * (0.5 + 0.5 * Math.sin(t * 5.5)), speed: 0.9 };
    case 'starting': return { amp: 0.04, speed: 0.5 };
    default: return { amp: 0.025 + 0.015 * Math.sin(t * 0.9), speed: 0.25 };
  }
}

function draw(ctx: CanvasRenderingContext2D, phase: VoicePhase, level: number, t: number, colour: string) {
  ctx.clearRect(0, 0, SIZE, SIZE);
  const { amp, speed } = motion(phase, level, t);
  const base = SIZE * 0.3;
  ctx.lineWidth = 3;
  ctx.strokeStyle = colour;
  ctx.shadowColor = colour;
  ctx.shadowBlur = 10;
  for (let i = 0; i < RIBBONS; i++) {
    ctx.globalAlpha = 0.15 + (i % 3) * 0.08;
    ctx.beginPath();
    const spin = t * speed * (i % 2 ? 1 : -0.7) + i * 1.3;
    for (let s = 0; s <= 120; s++) {
      const a = (s / 120) * Math.PI * 2;
      const wobble =
        Math.sin(a * 2 + spin + i) * 0.5 +
        Math.sin(a * 3 - spin * 0.7 + i * 2) * 0.35 +
        Math.sin(a * 5 + spin * 0.4) * 0.15;
      const r = base * (1 + amp * wobble * (1 + i * 0.12));
      const x = SIZE / 2 + Math.cos(a) * r;
      const y = SIZE / 2 + Math.sin(a) * r;
      if (s === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

export function VoiceOrb({ phase, level, onClick, label }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef({ phase, level });
  live.current = { phase, level };

  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext('2d');
    if (!el || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    el.width = SIZE * dpr;
    el.height = SIZE * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Read the theme colour once, and again only when the theme attribute changes (not every frame).
    const readColour = () => getComputedStyle(document.documentElement).getPropertyValue('--text').trim() || '#888';
    let colour = readColour();
    const reduced = prefersReducedMotion();
    let frame = 0;
    const start = performance.now();

    const render = () => {
      const { phase: p, level: l } = live.current;
      draw(ctx, p, l, (performance.now() - start) / 1000, colour);
    };
    const loop = () => {
      if (!document.hidden) render();
      frame = requestAnimationFrame(loop);
    };

    const observer = new MutationObserver(() => { colour = readColour(); if (reduced) render(); });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    if (reduced) render();
    else frame = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
    // Reduced motion redraws once per phase change; otherwise the loop reads live values.
  }, [phase]);

  return (
    <button type="button" className="voice-orb" onClick={onClick} aria-label={label}>
      <canvas ref={canvas} style={{ width: SIZE, height: SIZE, display: 'block' }} aria-hidden />
    </button>
  );
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
