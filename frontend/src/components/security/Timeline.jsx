import { SEVERITIES, FILL } from './format'

// Stacked bar chart events per bucket and severity, inline SVG (no chart library).
export default function Timeline({ buckets, bucket = '1h' }) {
  if (!buckets?.length) return null
  const W = 720
  const H = 120
  const max = Math.max(1, ...buckets.map(b => SEVERITIES.reduce((s, k) => s + b[k], 0)))
  const bw = W / buckets.length
  const total = buckets.reduce((s, b) => s + SEVERITIES.reduce((x, k) => x + b[k], 0), 0)
  const label = t => new Date(t).toLocaleString(undefined, bucket === '1d'
    ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', hour: '2-digit' })
  return (
    <figure className="w-full">
      <svg viewBox={`0 0 ${W} ${H + 16}`} className="w-full h-32" role="img"
        aria-label={`Events per ${bucket === '1d' ? 'day' : 'hour'}: ${total} in total, maximum ${max} per bucket`}>
        <line x1="0" y1={H} x2={W} y2={H} className="stroke-gray-200 dark:stroke-gray-700" />
        {buckets.map((b, i) => {
          let y = H
          return (
            <g key={b.t}>
              <title>{`${label(b.t)}: ${SEVERITIES.filter(k => b[k]).map(k => `${b[k]} ${k}`).join(', ') || 'no events'}`}</title>
              <rect x={i * bw} y="0" width={bw} height={H} fill="transparent" />
              {SEVERITIES.map(k => {
                if (!b[k]) return null
                const h = Math.max(1, (b[k] / max) * (H - 4))
                y -= h
                return <rect key={k} x={i * bw + bw * 0.1} y={y} width={Math.max(1, bw * 0.8)} height={h} fill={FILL[k]} />
              })}
            </g>
          )
        })}
        <text x="0" y={H + 13} className="fill-gray-400 text-[10px]">{label(buckets[0].t)}</text>
        <text x={W} y={H + 13} textAnchor="end" className="fill-gray-400 text-[10px]">{label(buckets[buckets.length - 1].t)}</text>
        <text x={W} y="10" textAnchor="end" className="fill-gray-400 text-[10px]">max {max}</text>
      </svg>
      <figcaption className="mt-3 flex flex-wrap justify-center gap-3 text-[11px] text-gray-500 dark:text-gray-400">
        {SEVERITIES.map(k => (
          <span key={k} className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: FILL[k] }} />{k}</span>
        ))}
      </figcaption>
    </figure>
  )
}
