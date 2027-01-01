export function sharedAgo(sharedAt: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(sharedAt)) / 60_000));
  if (minutes < 1) return 'just now';
  return minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ago`;
}
