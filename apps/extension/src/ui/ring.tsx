import type { ReactNode } from 'react';
import './ring.css';

const URGENT_BELOW = 0.25;

export const isUrgent = (remaining: number) => remaining > 0 && remaining < URGENT_BELOW;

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
      className={`ring${busy ? ' busy' : ''}${muted ? ' muted' : ''}${isUrgent(remaining) ? ' urgent' : ''}`}
      style={{ '--remaining': `${Math.min(1, Math.max(0, remaining)) * 100}%` }}
    >
      {children}
    </span>
  );
}
