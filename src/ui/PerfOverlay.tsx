import type { PerfStats } from '../game/snapshot';

export function PerfOverlay({ perf }: { perf: PerfStats }) {
  const rows: [string, string][] = [
    ['FPS', perf.fps.toFixed(0)],
    ['Frame CPU', `${perf.frameMs.toFixed(1)} ms`],
    ['Draw calls', String(perf.calls)],
    ['Triangles', `${(perf.triangles / 1000).toFixed(0)}k`],
    ['Active instances', String(perf.instances)],
    ['GPU geometries', String(perf.geometries)],
    ['GPU textures', String(perf.textures)],
    ['Programs', String(perf.programs)],
    ['Tracked resources', String(perf.tracked)],
    ['Pixel ratio', perf.dpr.toFixed(2)],
  ];
  return (
    <dl className="perf" aria-label="Performance">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}
