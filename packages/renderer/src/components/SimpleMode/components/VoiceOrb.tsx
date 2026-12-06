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
const RIBBONS = 7;
const SPARKS = 9;

interface Motion { amp: number; speed: number; glow: number; sweep: number }

/** Target motion for a phase: ring amplitude, spin speed, glow strength, thinking sweep. */
function target(phase: VoicePhase, level: number, t: number): Motion {
  const voice = Math.min(level * 5, 1);
  switch (phase) {
    case 'listening': return { amp: 0.04 + voice * 0.18, speed: 0.6, glow: 0.25 + voice * 0.5, sweep: 0 };
    case 'thinking': return { amp: 0.07, speed: 1.8, glow: 0.35, sweep: 1 };
    case 'speaking': return { amp: 0.06 + 0.08 * (0.5 + 0.5 * Math.sin(t * 5.5)), speed: 0.9, glow: 0.45 + 0.2 * Math.sin(t * 5.5), sweep: 0 };
    case 'starting': return { amp: 0.04, speed: 0.5, glow: 0.2, sweep: 0.4 };
    default: return { amp: 0.025 + 0.015 * Math.sin(t * 0.9), speed: 0.25, glow: 0.12 + 0.05 * Math.sin(t * 0.9), sweep: 0 };
  }
}

/** Eases the current motion toward the target, so phase changes flow instead of jumping. */
function ease(current: Motion, next: Motion, dt: number): Motion {
  const k = 1 - Math.exp(-dt * 6);
  return {
    amp: current.amp + (next.amp - current.amp) * k,
    speed: current.speed + (next.speed - current.speed) * k,
    glow: current.glow + (next.glow - current.glow) * k,
    sweep: current.sweep + (next.sweep - current.sweep) * k,
  };
}

function ringPoint(a: number, i: number, spin: number, amp: number, base: number): [number, number] {
  const wobble =
    Math.sin(a * 2 + spin + i) * 0.5 +
    Math.sin(a * 3 - spin * 0.7 + i * 2) * 0.35 +
    Math.sin(a * 5 + spin * 0.4) * 0.15;
  const r = base * (1 + amp * wobble * (1 + i * 0.1));
  return [SIZE / 2 + Math.cos(a) * r, SIZE / 2 + Math.sin(a) * r];
}

function draw(ctx: CanvasRenderingContext2D, m: Motion, phase: number, t: number, colour: string) {
  ctx.clearRect(0, 0, SIZE, SIZE);
  const base = SIZE * 0.3;
  const c = SIZE / 2;

  // Soft inner light that breathes with the voice.
  const halo = ctx.createRadialGradient(c, c, base * 0.2, c, c, base * 1.35);
  halo.addColorStop(0, colour);
  halo.addColorStop(1, 'transparent');
  ctx.globalAlpha = 0.05 + m.glow * 0.12;
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, SIZE, SIZE);

  ctx.globalCompositeOperation = 'lighter';
  ctx.strokeStyle = colour;
  ctx.shadowColor = colour;
  ctx.shadowBlur = 8 + m.glow * 14;
  for (let i = 0; i < RIBBONS; i++) {
    ctx.globalAlpha = 0.1 + (i % 3) * 0.06 + m.glow * 0.08;
    ctx.lineWidth = 1.2 + (i % 3) * 0.9;
    const spin = phase * (i % 2 ? 1 : -0.7) + i * 1.3;
    ctx.beginPath();
    for (let s = 0; s <= 120; s++) {
      const [x, y] = ringPoint((s / 120) * Math.PI * 2, i, spin, m.amp, base);
      if (s === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.stroke();
  }

  // Sparks riding the rings.
  ctx.shadowBlur = 10;
  ctx.fillStyle = colour;
  for (let k = 0; k < SPARKS; k++) {
    const i = k % RIBBONS;
    const spin = phase * (i % 2 ? 1 : -0.7) + i * 1.3;
    const a = (k / SPARKS) * Math.PI * 2 + phase * (0.35 + (k % 3) * 0.15);
    const [x, y] = ringPoint(a, i, spin, m.amp, base);
    ctx.globalAlpha = (0.25 + 0.35 * (0.5 + 0.5 * Math.sin(t * 2.3 + k * 1.7))) * (0.5 + m.glow);
    ctx.beginPath();
    ctx.arc(x, y, 1.2 + (k % 3) * 0.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Thinking: a bright arc sweeps around the ring.
  if (m.sweep > 0.02) {
    const head = t * 3.2;
    ctx.lineWidth = 3;
    ctx.shadowBlur = 18;
    for (let seg = 0; seg < 14; seg++) {
      const a0 = head - seg * 0.09;
      ctx.globalAlpha = m.sweep * 0.55 * (1 - seg / 14);
      ctx.beginPath();
      ctx.arc(c, c, base * 1.18, a0 - 0.09, a0);
      ctx.stroke();
    }
  }

  ctx.globalCompositeOperation = 'source-over';
  ctx.shadowBlur = 0;
  ctx.globalAlpha = 1;
}

export function VoiceOrb({ phase, level, onClick, label }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef({ phase, level });
  live.current = { phase, level };
  /** Draws one frame; used to redraw on phase changes when motion is reduced. */
  const redraw = useRef<(() => void) | null>(null);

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
    let last = start;
    let spin = 0;
    let smoothLevel = 0;
    let motionNow: Motion = target(live.current.phase, 0, 0);

    const render = () => {
      const now = performance.now();
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const t = (now - start) / 1000;
      const { phase: p, level: l } = live.current;
      // The microphone level jumps; follow it quickly up and slowly down.
      smoothLevel += (l - smoothLevel) * (l > smoothLevel ? 0.5 : 0.12);
      motionNow = reduced ? target(p, smoothLevel, t) : ease(motionNow, target(p, smoothLevel, t), dt);
      spin += motionNow.speed * dt;
      draw(ctx, motionNow, reduced ? 0 : spin, t, colour);
    };
    const loop = () => {
      if (!document.hidden) render();
      frame = requestAnimationFrame(loop);
    };

    const observer = new MutationObserver(() => { colour = readColour(); if (reduced) render(); });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    redraw.current = reduced ? render : null;
    if (reduced) render();
    else frame = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); redraw.current = null; };
    // One loop for the component's life: it reads phase and level live, so
    // phase changes ease smoothly instead of restarting the animation.
  }, []);

  useEffect(() => { redraw.current?.(); }, [phase]);

  return (
    <button type="button" className="voice-orb" onClick={onClick} aria-label={label}>
      <canvas ref={canvas} style={{ width: SIZE, height: SIZE, display: 'block' }} aria-hidden />
    </button>
  );
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
