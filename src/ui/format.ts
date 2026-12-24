export const money = (n: number): string => Math.round(n).toLocaleString('en-US');
export const pct = (n: number): string => `${Math.round(n)}%`;
export const clock = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
export const sectClass = (f: 0 | 1): string => (f === 0 ? 'righteous' : 'demon');
