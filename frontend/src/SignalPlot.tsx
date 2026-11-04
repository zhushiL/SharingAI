type SignalRow = { frame_index: number; action?: number[]; 'observation.state'?: number[] };

export function SignalPlot({
  data,
  dim,
  length,
  frame,
}: {
  data: SignalRow[];
  dim: number;
  length: number;
  frame: number;
}) {
  const arrays = ['action', 'observation.state'].map((k) =>
    data.map((r) => ({
      x: (r.frame_index / Math.max(1, length - 1)) * 800,
      y: Number(r[k as 'action' | 'observation.state']?.[dim] ?? 0),
    })),
  );
  const vals = arrays.flatMap((a) => a.map((p) => p.y)).filter(Number.isFinite);
  const min = vals.length ? Math.min(...vals) : 0,
    max = vals.length ? Math.max(...vals) : 0,
    range = max - min || 1;
  return (
    <svg viewBox="0 0 800 125" role="img" aria-label={`第 ${dim} 维 action 和 state 曲线`}>
      <line x1="0" x2="800" y1="60" y2="60" stroke="#e8e8e1" />
      {arrays.map((a, i) => (
        <polyline
          key={i}
          points={a.map((p) => `${p.x},${110 - ((p.y - min) / range) * 95}`).join(' ')}
          fill="none"
          stroke={i ? '#9a9bc5' : '#5a8266'}
          strokeWidth="1.5"
        />
      ))}
      <line
        x1={(frame / Math.max(1, length - 1)) * 800}
        x2={(frame / Math.max(1, length - 1)) * 800}
        y1="0"
        y2="125"
        stroke="#242922"
        strokeDasharray="3 3"
      />
      <text x="5" y="12" fill="#7b7e74" fontSize="10">
        {max.toFixed(3)}
      </text>
      <text x="5" y="121" fill="#7b7e74" fontSize="10">
        {min.toFixed(3)}
      </text>
    </svg>
  );
}
