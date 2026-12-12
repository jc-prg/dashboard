import { useState, useEffect, useMemo, useRef } from 'react'

// Recorded power consumption of an item behind a measuring zigbee plug
// (GET api/items/:id/power-history?hours=…, buckets with avg/max W). Inline SVG, no chart library.

export const RANGES = [
  { key: '6h', hours: 6, label: '6 h' },
  { key: '24h', hours: 24, label: '24 h' },
  { key: '3d', hours: 72, label: '3 d' },
  { key: '7d', hours: 168, label: '7 d' },
]

const REFRESH_MS = 60000
const W = 480
const H = 170
const PAD = { top: 10, right: 8, bottom: 20, left: 40 }
const HOUR = 3600 * 1000

function formatWatt(w) {
  if (w == null) return '—'
  if (w >= 1000) return `${Number((w / 1000).toFixed(w >= 10000 ? 1 : 2))} kW`
  return `${w >= 100 ? Math.round(w) : Number(w.toFixed(1))} W`
}

function formatKwh(kwh) {
  if (kwh == null) return '—'
  return kwh < 1 ? `${Math.round(kwh * 1000)} Wh` : `${kwh.toFixed(kwh >= 100 ? 0 : 2)} kWh`
}

// 0 … nice maximum with ≤ 4 steps of 1/2/5 × 10^n
export function yScale(maxValue) {
  const max = Math.max(maxValue, 1)
  const raw = max / 4
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 5, 10].map(m => m * mag).find(s => s >= raw)
  const top = Math.ceil(max / step) * step
  const ticks = []
  for (let v = 0; v <= top + step / 2; v += step) ticks.push(v)
  return { top, ticks }
}

// Time ticks at local hour boundaries (≤ 1 day) or local midnights (longer ranges)
function timeTicks(start, end) {
  const span = end - start
  const ticks = []
  if (span > 30 * HOUR) {
    const d = new Date(start)
    d.setHours(24, 0, 0, 0)
    for (; d.getTime() < end; d.setDate(d.getDate() + 1)) {
      ticks.push({ t: d.getTime(), label: d.toLocaleDateString(undefined, { weekday: 'short' }) })
    }
    return ticks
  }
  const stepH = [1, 2, 3, 6].find(h => span / (h * HOUR) <= 6) ?? 6
  const d = new Date(start)
  d.setMinutes(0, 0, 0)
  d.setHours(d.getHours() + 1)
  while (d.getHours() % stepH !== 0) d.setHours(d.getHours() + 1)
  for (; d.getTime() < end; d.setHours(d.getHours() + stepH)) {
    ticks.push({ t: d.getTime(), label: d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) })
  }
  return ticks
}

// Polyline segments, split where buckets are missing (gateway/plug unavailable)
export function segments(points, bucketMs) {
  const out = []
  let cur = []
  for (const p of points) {
    if (cur.length && p.t - cur[cur.length - 1].t > 2.5 * bucketMs) { out.push(cur); cur = [] }
    cur.push(p)
  }
  if (cur.length) out.push(cur)
  return out
}

function usePowerHistory(itemId, token, hours) {
  const [state, setState] = useState({ loading: true })

  useEffect(() => {
    let cancelled = false
    const load = () => fetch(`api/items/${itemId}/power-history?hours=${hours}`, { headers: { Authorization: `Basic ${token}` } })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`)
        if (!cancelled) setState({ data: body })
      })
      .catch((err) => { if (!cancelled) setState({ error: err.message }) })
    setState(s => ({ ...s, loading: true }))
    load()
    const timer = setInterval(load, REFRESH_MS)
    return () => { cancelled = true; clearInterval(timer) }
  }, [itemId, token, hours])

  return state
}

function Stat({ label, value }) {
  return (
    <div className="flex flex-col min-w-0">
      <span className="text-[11px] text-gray-500 dark:text-gray-400">{label}</span>
      <span className="text-sm font-semibold tabular-nums text-gray-900 dark:text-white">{value}</span>
    </div>
  )
}

function Chart({ data }) {
  const svgRef = useRef(null)
  const [hover, setHover] = useState(null)
  const { points, start, end, bucketSeconds } = data
  const bucketMs = bucketSeconds * 1000
  const showMax = bucketSeconds > 60

  const geo = useMemo(() => {
    const { top, ticks } = yScale(Math.max(...points.map(p => (showMax ? p.max : p.avg))))
    const x = t => PAD.left + ((t - start) / (end - start)) * (W - PAD.left - PAD.right)
    const y = v => PAD.top + (1 - v / top) * (H - PAD.top - PAD.bottom)
    // a bucket is drawn at its middle
    const mid = p => p.t + bucketMs / 2
    const segs = segments(points, bucketMs)
    const line = (seg, key) => seg.map((p, i) => `${i ? 'L' : 'M'}${x(mid(p)).toFixed(1)},${y(p[key]).toFixed(1)}`).join('')
    const area = seg => `${line(seg, 'avg')}L${x(mid(seg[seg.length - 1])).toFixed(1)},${y(0)}L${x(mid(seg[0])).toFixed(1)},${y(0)}Z`
    return { ticks, x, y, mid, segs, line, area, xTicks: timeTicks(start, end) }
  }, [points, start, end, bucketMs, showMax])

  function onMove(e) {
    const rect = svgRef.current.getBoundingClientRect()
    const vx = ((e.clientX - rect.left) / rect.width) * W
    let best = null
    for (const p of points) {
      const d = Math.abs(geo.x(geo.mid(p)) - vx)
      if (!best || d < best.d) best = { d, p }
    }
    setHover(best && best.d < 20 ? best.p : null)
  }

  const fmtTime = t => new Date(t).toLocaleString(undefined, {
    weekday: data.hours > 24 ? 'short' : undefined, hour: '2-digit', minute: '2-digit',
  })

  return (
    <div className="relative rounded-lg bg-gray-50 dark:bg-gray-900/50 border border-gray-100 dark:border-gray-700/60 px-2 pt-2 pb-1">
      <svg
        ref={svgRef}
        id="item-details-power-chart"
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-auto select-none text-blue-500 dark:text-blue-400"
        role="img"
        aria-label={`Power consumption, last ${data.hours} hours`}
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
      >
        {geo.ticks.map(v => (
          <g key={v}>
            <line x1={PAD.left} x2={W - PAD.right} y1={geo.y(v)} y2={geo.y(v)} className="stroke-gray-200 dark:stroke-gray-700" strokeWidth="1" />
            <text x={PAD.left - 6} y={geo.y(v)} dy="0.32em" textAnchor="end" className="fill-gray-500 dark:fill-gray-400" fontSize="10">
              {formatWatt(v)}
            </text>
          </g>
        ))}
        {geo.xTicks.map(({ t, label }) => (
          <text key={t} x={geo.x(t)} y={H - 6} textAnchor="middle" className="fill-gray-500 dark:fill-gray-400" fontSize="10">{label}</text>
        ))}
        {geo.segs.map((seg, i) => (
          <g key={i}>
            <path d={geo.area(seg)} fill="currentColor" fillOpacity="0.15" />
            {showMax && <path d={geo.line(seg, 'max')} fill="none" className="stroke-gray-400 dark:stroke-gray-500" strokeWidth="1" strokeDasharray="3 3" />}
            <path d={geo.line(seg, 'avg')} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
            {seg.length === 1 && <circle cx={geo.x(geo.mid(seg[0]))} cy={geo.y(seg[0].avg)} r="3" fill="currentColor" />}
          </g>
        ))}
        {hover && (
          <g pointerEvents="none">
            <line x1={geo.x(geo.mid(hover))} x2={geo.x(geo.mid(hover))} y1={PAD.top} y2={H - PAD.bottom} className="stroke-gray-400 dark:stroke-gray-500" strokeWidth="1" />
            <circle cx={geo.x(geo.mid(hover))} cy={geo.y(hover.avg)} r="4" fill="currentColor" className="stroke-gray-50 dark:stroke-gray-900" strokeWidth="2" />
          </g>
        )}
      </svg>
      {hover && (
        <div
          role="tooltip"
          className="absolute top-0 pointer-events-none z-10 rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 shadow px-2 py-1 text-[11px] whitespace-nowrap"
          style={geo.x(geo.mid(hover)) > W / 2
            ? { right: `${100 - (geo.x(geo.mid(hover)) / W) * 100 + 2}%` }
            : { left: `${(geo.x(geo.mid(hover)) / W) * 100 + 2}%` }}
        >
          <div className="text-gray-500 dark:text-gray-400">{fmtTime(hover.t)}</div>
          <div className="text-gray-900 dark:text-white tabular-nums">{showMax ? 'Ø ' : ''}{formatWatt(hover.avg)}</div>
          {showMax && <div className="text-gray-500 dark:text-gray-400 tabular-nums">max {formatWatt(hover.max)}</div>}
        </div>
      )}
      {showMax && (
        <div className="flex items-center gap-3 text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">
          <span className="flex items-center gap-1"><span className="inline-block w-3 h-0.5 bg-blue-500 dark:bg-blue-400" />average</span>
          <span className="flex items-center gap-1"><span className="inline-block w-3 border-t border-dashed border-gray-400 dark:border-gray-500" />maximum</span>
        </div>
      )}
    </div>
  )
}

export default function PowerChart({ itemId, token }) {
  const [range, setRange] = useState('24h')
  const hours = RANGES.find(r => r.key === range).hours
  const { data, error, loading } = usePowerHistory(itemId, token, hours)

  return (
    <div id="item-details-power" className="py-2 border-b border-gray-100 dark:border-gray-700 flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-gray-500 dark:text-gray-400">Power consumption</span>
        <div id="item-details-power-range" className="flex rounded border border-gray-200 dark:border-gray-700 overflow-hidden">
          {RANGES.map(r => (
            <button
              key={r.key}
              id={`item-details-power-range-${r.key}-btn`}
              onClick={() => setRange(r.key)}
              aria-pressed={range === r.key}
              className={`text-[11px] px-2 py-0.5 transition-colors ${range === r.key
                ? 'bg-gray-100 dark:bg-gray-700 text-gray-900 dark:text-white font-medium'
                : 'text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'}`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
      {!error && !data && loading && <p className="text-xs text-gray-400 dark:text-gray-500">Loading…</p>}
      {!error && data && !data.available && (
        <p className="text-xs text-gray-400 dark:text-gray-500">No measurements in this period yet</p>
      )}
      {!error && data?.available && (
        <>
          <div className="grid grid-cols-4 gap-2">
            <Stat label="Current" value={formatWatt(data.stats.current)} />
            <Stat label="Average" value={formatWatt(data.stats.avg)} />
            <Stat label="Maximum" value={formatWatt(data.stats.max)} />
            <Stat label="Energy" value={formatKwh(data.stats.kwh)} />
          </div>
          <Chart data={data} />
          {data.since > data.start && (
            <p className="text-[11px] text-gray-400 dark:text-gray-500">
              Recorded since {new Date(data.since).toLocaleString(undefined, { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
            </p>
          )}
        </>
      )}
    </div>
  )
}
