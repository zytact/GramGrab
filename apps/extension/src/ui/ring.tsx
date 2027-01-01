import type { ReactNode } from 'react';
import './ring.css';

export function Ring({
  remaining,
  busy = false,
  muted = false,
  children,
}: {
  remaining: number;
  busy?: boolean;
  muted?: boolean;
  children?: ReactNode;
}) {
  return (
    <span
      className={`ring${busy ? ' busy' : ''}${muted ? ' muted' : ''}`}
      style={{ '--remaining': `${Math.min(1, Math.max(0, remaining)) * 100}%` }}
    >
      {children}
    </span>
  );
}
