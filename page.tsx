'use client'

import { useState, useEffect, useRef } from 'react'
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine } from 'recharts'
import { fetchHealth, fetchStatus, fetchMetrics, fetchObservations, fetchHistory, subscribeEvents, fetchScraperIntercept, fetchScraperStatus, fetchRecentSignals } from '@/lib/api'
import type { BotHealth, BotStatus, BotCity, BotMetrics, BotEvent, CityObservations, DailyRecord, ScraperInterceptData, ScraperStatusData } from '@/lib/api'

// ─── Types ────────────────────────────────────────────────────────────────────

interface TemperatureHistory {
  time: string
  temp: number
  high: number
  low: number
}

interface SignalRecord {
  id: string
  timestamp: string
  city: string
  action: 'BUY' | 'SELL'
  bin: string | null
  edge: number | null
  confidence: number | null
  size_usd: number
}

interface EventItem {
  id: string
  type: 'signal' | 'order' | 'alert' | 'stale_obs' | 'heartbeat'
  message: string
  timestamp: string
}

function botEventToItem(e: BotEvent): EventItem {
  let type: EventItem['type'] = 'signal'
  if (e.action === 'NO_TRADE') type = 'heartbeat'
  else if (!['BUY', 'SELL'].includes(e.action)) type = 'alert'
  const parts: string[] = []
  if (e.city) parts.push(e.city.toUpperCase())
  parts.push(e.action)
  if (e.bin) parts.push(`bin ${e.bin}`)
  if (e.edge != null) parts.push(`edge ${(e.edge * 100).toFixed(1)}%`)
  return {
    id: `${e.timestamp}-${Math.random()}`,
    type,
    message: parts.join(' · '),
    timestamp: e.timestamp,
  }
}

// ─── Theme definitions ────────────────────────────────────────────────────────

const themes = {
  midnight: {
    name: 'Midnight',
    bg: '#09090b',
    card: '#18181b',
    border: '#27272a',
    text: '#fafafa',
    muted: '#71717a',
    accent: '#3b82f6',
    success: '#22c55e',
    danger: '#ef4444',
    warning: '#f59e0b',
  },
  ocean: {
    name: 'Ocean',
    bg: '#0c1929',
    card: '#0f2744',
    border: '#1e3a5f',
    text: '#e0f2fe',
    muted: '#7dd3fc',
    accent: '#06b6d4',
    success: '#10b981',
    danger: '#f43f5e',
    warning: '#fbbf24',
  },
  forest: {
    name: 'Forest',
    bg: '#0a1410',
    card: '#132a1f',
    border: '#1f4a35',
    text: '#ecfdf5',
    muted: '#6ee7b7',
    accent: '#34d399',
    success: '#4ade80',
    danger: '#fb7185',
    warning: '#fcd34d',
  },
  sunset: {
    name: 'Sunset',
    bg: '#1a0f0a',
    card: '#2d1810',
    border: '#4a2a1a',
    text: '#fef3c7',
    muted: '#fcd34d',
    accent: '#f97316',
    success: '#a3e635',
    danger: '#ef4444',
    warning: '#fbbf24',
  },
  terminal: {
    name: 'Terminal',
    bg: '#000000',
    card: '#0a0a0a',
    border: '#1a1a1a',
    text: '#00ff00',
    muted: '#00aa00',
    accent: '#00ff00',
    success: '#00ff00',
    danger: '#ff0000',
    warning: '#ffff00',
  },
  arctic: {
    name: 'Arctic',
    bg: '#f8fafc',
    card: '#ffffff',
    border: '#e2e8f0',
    text: '#0f172a',
    muted: '#64748b',
    accent: '#0ea5e9',
    success: '#22c55e',
    danger: '#ef4444',
    warning: '#f59e0b',
  },
}

type ThemeKey = keyof typeof themes

// ─── Utility functions ────────────────────────────────────────────────────────

function polymarketUrl(city: string): string {
  const slugMap: Record<string, string> = { nyc: 'nyc', los_angeles: 'los-angeles' }
  const slug = slugMap[city] ?? city.replace(/_/g, '-')
  const now = new Date()
  const month = now.toLocaleString('en-US', { month: 'long' }).toLowerCase()
  const day = now.getDate()
  const year = now.getFullYear()
  return `https://polymarket.com/event/highest-temperature-in-${slug}-on-${month}-${day}-${year}`
}

const formatCurrency = (value: number): string => {
  const sign = value >= 0 ? '+' : ''
  return `${sign}$${Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

const formatPercent = (value: number): string => `${(value * 100).toFixed(1)}%`

const formatTime = (iso: string): string =>
  new Date(iso).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' })

function formatUptime(s: number): string {
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return h > 0 ? `${h}h ${m}m` : `${m}m`
}

// ─── Build chart data from real observations ──────────────────────────────────

function obsToChartData(obs: { ts: string; temp_f: number }[]): TemperatureHistory[] {
  if (!obs.length) return []
  // Bucket by 15-minute intervals, take max within each bucket
  const buckets = new Map<string, number>()
  for (const { ts, temp_f } of obs) {
    const d = new Date(ts)
    const h = d.getHours()
    const m = Math.floor(d.getMinutes() / 1) * 1
    const key = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
    buckets.set(key, Math.max(buckets.get(key) ?? -Infinity, temp_f))
  }
  return Array.from(buckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([time, temp]) => ({ time, temp, high: temp, low: temp }))
}

function dailyToChartData(rows: DailyRecord[]): TemperatureHistory[] {
  return rows.map(r => {
    const d = new Date(r.date + 'T12:00:00')
    const label = d.toLocaleDateString('es-ES', { day: '2-digit', month: 'short' })
    return { time: label, temp: r.max_f, high: r.max_f, low: r.max_f }
  })
}

// ─── Chart components ─────────────────────────────────────────────────────────

function TemperatureChart({ data, loading }: { data: TemperatureHistory[]; loading?: boolean }) {
  if (!data.length) {
    return (
      <div className="h-[360px] flex flex-col items-center justify-center gap-3 text-[var(--muted)] text-sm">
        {loading ? (
          <>
            <div className="w-6 h-6 border-2 border-[var(--muted)] border-t-[var(--accent)] rounded-full animate-spin" />
            <span>Cargando datos...</span>
          </>
        ) : (
          <>
            <ClockIcon className="w-8 h-8 opacity-40" />
            <span>Sin datos disponibles para este período.</span>
            <span className="text-xs opacity-60">
              Las lecturas se acumulan en tiempo real cada ~50s.
              Si el scraper acaba de arrancar, espera 1-2 minutos.
            </span>
          </>
        )}
      </div>
    )
  }

  const peakIdx = data.reduce((best, d, i) => d.temp > data[best].temp ? i : best, 0)
  const peakTime = data[peakIdx]?.time
  const peakTemp = data[peakIdx]?.temp

  return (
    <div className="h-[360px]">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 20, right: 16, left: -20, bottom: 0 }}>
          <defs>
            <linearGradient id="tempGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor="var(--accent)" stopOpacity={0.25} />
              <stop offset="95%" stopColor="var(--accent)" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" opacity={0.4} vertical={false} />
          <XAxis
            dataKey="time"
            tick={{ fill: 'var(--muted)', fontSize: 10 }}
            tickLine={false}
            axisLine={false}
            interval="preserveStartEnd"
          />
          <YAxis
            tick={{ fill: 'var(--muted)', fontSize: 11 }}
            tickLine={false}
            axisLine={false}
            tickFormatter={v => `${v}°`}
            domain={['auto', 'auto']}
          />
          <Tooltip
            contentStyle={{ backgroundColor: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12 }}
            labelStyle={{ color: 'var(--text)', fontWeight: 600, marginBottom: 4 }}
            formatter={(v: number) => [`${v.toFixed(1)}°F`]}
          />
          {peakTime && (
            <ReferenceLine
              x={peakTime}
              stroke="var(--danger)"
              strokeDasharray="4 4"
              label={{ value: `Peak ${peakTemp?.toFixed(1)}°F`, fill: 'var(--danger)', fontSize: 11, position: 'insideTopRight' }}
            />
          )}
          <Area
            type="monotone"
            dataKey="temp"
            stroke="var(--accent)"
            strokeWidth={2.5}
            fill="url(#tempGrad)"
            dot={false}
            activeDot={{ r: 5, fill: 'var(--accent)', strokeWidth: 0 }}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
}

// ─── Signals table ────────────────────────────────────────────────────────────

function SignalsTable({ signals }: { signals: SignalRecord[] }) {
  if (signals.length === 0) {
    return (
      <div className="py-10 text-center text-[var(--muted)] text-sm">
        No signals yet — bot generates BUY/SELL during peak window (13:30–16:30 EDT)
      </div>
    )
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full font-mono text-sm">
        <thead>
          <tr className="text-left text-xs text-[var(--muted)] uppercase tracking-wider border-b border-[var(--border)]">
            <th className="pb-3 font-medium">Time</th>
            <th className="pb-3 font-medium">City</th>
            <th className="pb-3 font-medium">Side</th>
            <th className="pb-3 font-medium">Bin</th>
            <th className="pb-3 font-medium text-right">Edge</th>
            <th className="pb-3 font-medium text-right">Confidence</th>
            <th className="pb-3 font-medium text-right">Size</th>
          </tr>
        </thead>
        <tbody>
          {signals.map(s => (
            <tr key={s.id} className="border-b border-[var(--border)]/50 hover:bg-[var(--muted)]/10 transition-colors">
              <td className="py-3 text-[var(--muted)]">{formatTime(s.timestamp)}</td>
              <td className="py-3 font-medium">{s.city.toUpperCase()}</td>
              <td className={`py-3 font-bold ${s.action === 'BUY' ? 'text-[var(--success)]' : 'text-[var(--danger)]'}`}>{s.action}</td>
              <td className="py-3 text-[var(--muted)]">{s.bin ?? '—'}</td>
              <td className="py-3 text-right text-[var(--accent)]">{s.edge != null ? `${(s.edge * 100).toFixed(1)}%` : '—'}</td>
              <td className="py-3 text-right">{s.confidence != null ? `${(s.confidence * 100).toFixed(0)}%` : '—'}</td>
              <td className="py-3 text-right">{s.size_usd > 0 ? `$${s.size_usd}` : 'DRY'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ─── Icons ────────────────────────────────────────────────────────────────────

function CloudIcon({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 15a4.5 4.5 0 004.5 4.5H18a3.75 3.75 0 001.332-7.257 3 3 0 00-3.758-3.848 5.25 5.25 0 00-10.233 2.33A4.502 4.502 0 002.25 15z" />
    </svg>
  )
}

function BoltIcon({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 13.5l10.5-11.25L12 10.5h8.25L9.75 21.75 12 13.5H3.75z" />
    </svg>
  )
}

function CheckCircleIcon({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  )
}

function ExclamationIcon({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
    </svg>
  )
}

function ClockIcon({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  )
}

function HeartIcon({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M21 8.25c0-2.485-2.099-4.5-4.688-4.5-1.935 0-3.597 1.126-4.312 2.733-.715-1.607-2.377-2.733-4.313-2.733C5.1 3.75 3 5.765 3 8.25c0 7.22 9 12 9 12s9-4.78 9-12z" />
    </svg>
  )
}

function ArrowTrendingUpIcon({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 18L9 11.25l4.306 4.307a11.95 11.95 0 015.814-5.519l2.74-1.22m0 0l-5.94-2.28m5.94 2.28l-2.28 5.941" />
    </svg>
  )
}

function ArrowTrendingDownIcon({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 6L9 12.75l4.286-4.286a11.948 11.948 0 014.306 6.43l.776 2.898m0 0l3.182-5.511m-3.182 5.51l-5.511-3.181" />
    </svg>
  )
}

function ChartIcon({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M3 13.125C3 12.504 3.504 12 4.125 12h2.25c.621 0 1.125.504 1.125 1.125v6.75C7.5 20.496 6.996 21 6.375 21h-2.25A1.125 1.125 0 013 19.875v-6.75zM9.75 8.625c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V8.625zM16.5 4.125c0-.621.504-1.125 1.125-1.125h2.25C20.496 3 21 3.504 21 4.125v15.75c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 01-1.125-1.125V4.125z" />
    </svg>
  )
}

function MapIcon({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 6.75V15m6-6v8.25m.503 3.498l4.875-2.437c.381-.19.622-.58.622-1.006V4.82c0-.836-.88-1.38-1.628-1.006l-3.869 1.934c-.317.159-.69.159-1.006 0L9.503 3.252a1.125 1.125 0 00-1.006 0L3.622 5.689C3.24 5.88 3 6.27 3 6.695V19.18c0 .836.88 1.38 1.628 1.006l3.869-1.934c.317-.159.69-.159 1.006 0l4.994 2.497c.317.158.69.158 1.006 0z" />
    </svg>
  )
}

function PaletteIcon({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M4.098 19.902a3.75 3.75 0 005.304 0l6.401-6.402M6.75 21A3.75 3.75 0 013 17.25V4.125C3 3.504 3.504 3 4.125 3h5.25c.621 0 1.125.504 1.125 1.125v4.072M6.75 21a3.75 3.75 0 003.75-3.75V8.197M6.75 21h13.125c.621 0 1.125-.504 1.125-1.125v-5.25c0-.621-.504-1.125-1.125-1.125h-4.072M10.5 8.197l2.88-2.88c.438-.439 1.15-.439 1.59 0l3.712 3.713c.44.44.44 1.152 0 1.59l-2.879 2.88M6.75 17.25h.008v.008H6.75v-.008z" />
    </svg>
  )
}

function ChevronDownIcon({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
    </svg>
  )
}

function LinkIcon({ className }: { className?: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 6H5.25A2.25 2.25 0 003 8.25v10.5A2.25 2.25 0 005.25 21h10.5A2.25 2.25 0 0018 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25" />
    </svg>
  )
}

// ─── Components ───────────────────────────────────────────────────────────────

function StatusIndicator({ active, label }: { active: boolean; label: string }) {
  return (
    <div className="flex items-center gap-2">
      <div className={`w-2 h-2 rounded-full transition-colors ${active ? 'bg-[var(--success)] animate-pulse' : 'bg-[var(--danger)]'}`} />
      <span className="text-xs text-[var(--muted)] font-mono uppercase tracking-wide">{label}</span>
    </div>
  )
}

function MetricCard({
  label,
  value,
  subvalue,
  trend,
}: {
  label: string
  value: string
  subvalue?: string
  trend?: 'up' | 'down' | 'neutral'
}) {
  return (
    <div className="group relative p-5 rounded-2xl bg-[var(--card)] border border-[var(--border)] hover:border-[var(--muted)]/30 transition-all duration-300 overflow-hidden">
      <div className="absolute inset-0 bg-gradient-to-br from-transparent to-[var(--muted)]/5 opacity-0 group-hover:opacity-100 transition-opacity" />
      <div className="relative">
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs text-[var(--muted)] font-medium uppercase tracking-wider">{label}</span>
        </div>
        <div className={`text-3xl font-bold tracking-tight ${
          trend === 'up' ? 'text-[var(--success)]' : trend === 'down' ? 'text-[var(--danger)]' : 'text-[var(--text)]'
        }`}>
          {value}
        </div>
        {subvalue && (
          <div className="flex items-center gap-1.5 mt-2 text-xs text-[var(--muted)]">
            {trend === 'up' && <ArrowTrendingUpIcon className="w-3 h-3 text-[var(--success)]" />}
            {trend === 'down' && <ArrowTrendingDownIcon className="w-3 h-3 text-[var(--danger)]" />}
            {subvalue}
          </div>
        )}
      </div>
    </div>
  )
}

function EventFeed({ events }: { events: EventItem[] }) {
  const getEventIcon = (type: EventItem['type']) => {
    const iconClass = 'w-4 h-4'
    switch (type) {
      case 'signal': return <BoltIcon className={`${iconClass} text-[var(--accent)]`} />
      case 'order': return <CheckCircleIcon className={`${iconClass} text-[var(--success)]`} />
      case 'alert': return <ExclamationIcon className={`${iconClass} text-[var(--warning)]`} />
      case 'stale_obs': return <ClockIcon className={`${iconClass} text-[var(--danger)]`} />
      default: return <HeartIcon className={`${iconClass} text-[var(--muted)]`} />
    }
  }

  return (
    <div className="space-y-2">
      {events.length === 0 ? (
        <div className="text-center py-8 text-[var(--muted)] text-sm">
          Waiting for events...
        </div>
      ) : (
        events.map((event) => (
          <div
            key={event.id}
            className="flex items-start gap-3 p-3 rounded-xl bg-[var(--muted)]/10 hover:bg-[var(--muted)]/20 transition-all duration-200"
          >
            <div className="p-2 rounded-lg bg-[var(--card)]">
              {getEventIcon(event.type)}
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-sm text-[var(--text)] leading-relaxed">{event.message}</div>
              <div className="text-xs text-[var(--muted)] font-mono mt-1">{formatTime(event.timestamp)}</div>
            </div>
          </div>
        ))
      )}
    </div>
  )
}

function CitySelector({
  cities,
  selected,
  onSelect,
}: {
  cities: BotCity[]
  selected: string
  onSelect: (city: string) => void
}) {
  const [isOpen, setIsOpen] = useState(false)
  const current = cities.find(c => c.city === selected)

  return (
    <div className="relative">
      <span className="text-xs text-[var(--muted)] mb-1 block">Select city to view</span>
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[var(--muted)]/10 hover:bg-[var(--muted)]/20 transition-colors min-w-[180px]"
      >
        <MapIcon className="w-4 h-4 text-[var(--muted)]" />
        <span className="font-medium flex-1 text-left">{current?.city?.toUpperCase() ?? 'Select City'}</span>
        <ChevronDownIcon className={`w-4 h-4 text-[var(--muted)] transition-transform ${isOpen ? 'rotate-180' : ''}`} />
      </button>
      {isOpen && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setIsOpen(false)} />
          <div className="absolute left-0 top-full mt-2 w-full min-w-[200px] p-2 rounded-xl bg-[var(--card)] border border-[var(--border)] shadow-2xl z-50">
            {cities.map(city => (
              <button
                key={city.city}
                onClick={() => { onSelect(city.city); setIsOpen(false) }}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-left transition-colors ${
                  selected === city.city ? 'bg-[var(--accent)]/20' : 'hover:bg-[var(--muted)]/10'
                }`}
              >
                <span className="text-sm font-medium">{city.city.toUpperCase()}</span>
                {selected === city.city && (
                  <CheckCircleIcon className="w-4 h-4 text-[var(--success)] ml-auto" />
                )}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

function SignalHero({
  botCity,
  lastSignal,
}: {
  botCity: BotCity | null
  lastSignal: { action: string; bin: string | null; edge: number | null } | null
}) {
  const signalText = lastSignal?.action ?? 'IDLE'
  const edgePct = lastSignal?.edge != null ? lastSignal.edge * 100 : null
  const tempF = botCity?.current_max_f ?? null
  const confidence = botCity?.confidence ?? null

  return (
    <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-[var(--card)] via-[var(--card)] to-[var(--muted)]/10 border border-[var(--border)]">
      <div className="absolute inset-0 opacity-[0.03]">
        <div className="absolute inset-0" style={{
          backgroundImage: `radial-gradient(circle at 1px 1px, currentColor 1px, transparent 0)`,
          backgroundSize: '24px 24px',
        }} />
      </div>
      <div className="absolute -top-24 -right-24 w-96 h-96 bg-[var(--accent)]/10 rounded-full blur-3xl" />
      <div className="absolute -bottom-24 -left-24 w-96 h-96 bg-[var(--success)]/5 rounded-full blur-3xl" />

      <div className="relative p-8 lg:p-10">
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <MapIcon className="w-5 h-5 text-[var(--accent)]" />
            <span className="text-lg font-semibold">{botCity?.city?.toUpperCase() ?? '—'}</span>
            {botCity?.in_peak_window && (
              <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-[var(--warning)]/20 text-[var(--warning)]">
                PEAK WINDOW
              </span>
            )}
          </div>
          <a
            href={botCity ? polymarketUrl(botCity.city) : 'https://polymarket.com'}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-[var(--accent)]/20 hover:bg-[var(--accent)]/30 text-[var(--accent)] text-sm font-medium transition-colors"
          >
            <LinkIcon className="w-4 h-4" />
            Polymarket
          </a>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-8 lg:gap-12">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-[var(--muted)]">
              <CloudIcon className="w-4 h-4" />
              <span className="text-xs font-medium uppercase tracking-wider">Today Max</span>
            </div>
            <div className="flex items-baseline gap-1">
              <span className="text-5xl lg:text-6xl font-bold tracking-tighter text-[var(--text)]">
                {tempF != null ? tempF.toFixed(0) : '—'}
              </span>
              {tempF != null && <span className="text-2xl text-[var(--muted)] font-light">°F</span>}
            </div>
            {/* Fuente primaria */}
            <div className="flex items-center gap-1.5">
              <span className={`text-xs font-bold px-1.5 py-0.5 rounded ${
                botCity?.temp_source === 'wu'
                  ? 'bg-[var(--success)]/20 text-[var(--success)]'
                  : 'bg-[var(--warning)]/20 text-[var(--warning)]'
              }`}>
                {botCity?.temp_source === 'wu' ? 'WU' : botCity?.temp_source === 'noaa' ? 'NOAA' : '—'}
              </span>
              <span className="text-xs text-[var(--muted)]">
                {botCity?.temp_source === 'wu' ? 'Wunderground (fuente Polymarket)' : 'NOAA baseline'}
              </span>
            </div>
            {/* Ambas fuentes si hay datos de las dos */}
            {botCity?.scraper_max_f != null && botCity?.noaa_max_f != null && (
              <div className="text-xs text-[var(--muted)] font-mono space-y-0.5">
                <div>WU&nbsp;&nbsp; {botCity.scraper_max_f.toFixed(1)}°F</div>
                <div>NOAA {botCity.noaa_max_f.toFixed(1)}°F</div>
              </div>
            )}
            <div className="text-xs text-[var(--muted)]">
              {botCity?.obs_count != null ? `${botCity.obs_count} observations` : ''}
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center gap-2 text-[var(--muted)]">
              <BoltIcon className="w-4 h-4" />
              <span className="text-xs font-medium uppercase tracking-wider">Signal</span>
            </div>
            <div className={`text-4xl lg:text-5xl font-bold tracking-tight ${
              signalText === 'BUY' ? 'text-[var(--success)]' :
              signalText === 'SELL' ? 'text-[var(--danger)]' :
              'text-[var(--muted)]'
            }`}>
              {signalText}
            </div>
            {lastSignal?.bin && (
              <div className="text-xs text-[var(--muted)]">bin {lastSignal.bin}</div>
            )}
          </div>

          <div className="space-y-2">
            <div className="text-xs font-medium uppercase tracking-wider text-[var(--muted)]">Edge</div>
            <div className="flex items-baseline gap-1">
              <span className="text-5xl lg:text-6xl font-bold tracking-tighter text-[var(--accent)]">
                {edgePct != null ? edgePct.toFixed(1) : '—'}
              </span>
              {edgePct != null && <span className="text-2xl text-[var(--muted)] font-light">%</span>}
            </div>
          </div>

          <div className="space-y-3">
            <div className="text-xs font-medium uppercase tracking-wider text-[var(--muted)]">Confidence</div>
            <div className="text-5xl lg:text-6xl font-bold tracking-tighter text-[var(--text)]">
              {confidence != null ? formatPercent(confidence) : '—'}
            </div>
            {confidence != null && (
              <div className="h-2 bg-[var(--muted)]/20 rounded-full overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-[var(--accent)] to-[var(--success)] rounded-full transition-all duration-700 ease-out"
                  style={{ width: `${confidence * 100}%` }}
                />
              </div>
            )}
          </div>
        </div>

        {/* Forecast multi-source */}
        <div className="mt-8 pt-6 border-t border-[var(--border)]">
          <h4 className="text-sm font-semibold mb-4 flex items-center gap-2">
            <ChartIcon className="w-4 h-4 text-[var(--accent)]" />
            Pronóstico del día
          </h4>
          <div className="flex flex-wrap items-start gap-3">

            {/* WU en vivo — fuente Polymarket */}
            {botCity?.scraper_max_f != null && (
              <div className="p-3 rounded-xl bg-[var(--success)]/10 border border-[var(--success)]/20">
                <p className="text-xs font-bold text-[var(--success)] mb-1">WU en vivo</p>
                <p className="text-lg font-bold text-[var(--text)]">{botCity.scraper_max_f.toFixed(1)}°F</p>
                <p className="text-[10px] text-[var(--muted)]">Fuente Polymarket</p>
              </div>
            )}

            {/* NWS */}
            {botCity?.forecast_nws_f != null && (
              <div className="p-3 rounded-xl bg-[var(--muted)]/10">
                <p className="text-xs text-[var(--muted)] mb-1">NWS</p>
                <p className="text-lg font-bold text-[var(--text)]">{botCity.forecast_nws_f.toFixed(1)}°F</p>
                <p className="text-[10px] text-[var(--muted)]">conf 85%</p>
              </div>
            )}

            {/* Open-Meteo */}
            {botCity?.forecast_open_meteo_f != null && (
              <div className="p-3 rounded-xl bg-[var(--muted)]/10">
                <p className="text-xs text-[var(--muted)] mb-1">Open-Meteo</p>
                <p className="text-lg font-bold text-[var(--text)]">{botCity.forecast_open_meteo_f.toFixed(1)}°F</p>
                <p className="text-[10px] text-[var(--muted)]">conf 70%</p>
              </div>
            )}

            {/* OWM — solo si activo */}
            {botCity?.forecast_owm_f != null && (
              <div className="p-3 rounded-xl bg-[var(--muted)]/10">
                <p className="text-xs text-[var(--muted)] mb-1">OWM</p>
                <p className="text-lg font-bold text-[var(--text)]">{botCity.forecast_owm_f.toFixed(1)}°F</p>
                <p className="text-[10px] text-[var(--muted)]">conf 78%</p>
              </div>
            )}

            {/* NOAA baseline */}
            {botCity?.noaa_max_f != null && (
              <div className="p-3 rounded-xl bg-[var(--muted)]/10">
                <p className="text-xs text-[var(--muted)] mb-1">NOAA baseline</p>
                <p className="text-lg font-bold text-[var(--text)]">{botCity.noaa_max_f.toFixed(1)}°F</p>
                <p className="text-[10px] text-[var(--muted)]">histórico hoy</p>
              </div>
            )}

            {/* Combinado ponderado — al final / derecha */}
            {botCity?.forecast_f != null && (
              <div className="ml-auto p-3 rounded-xl bg-[var(--accent)]/10 border border-[var(--accent)]/20">
                <p className="text-xs font-bold text-[var(--accent)] mb-1">Combinado</p>
                <p className="text-lg font-bold text-[var(--accent)]">{botCity.forecast_f.toFixed(1)}°F</p>
                <p className="text-[10px] text-[var(--muted)]">
                  {botCity.forecast_conf != null ? `conf ${(botCity.forecast_conf * 100).toFixed(0)}%` : ''}
                </p>
              </div>
            )}

          </div>
        </div>
      </div>
    </div>
  )
}

function CityCard({ botCity }: { botCity: BotCity }) {
  return (
    <div className="p-5 rounded-2xl bg-[var(--card)] border border-[var(--border)] hover:border-[var(--muted)]/30 transition-all duration-300">
      <div className="flex items-start justify-between mb-4">
        <div>
          <h3 className="font-semibold text-lg text-[var(--text)]">{botCity.city.toUpperCase()}</h3>
          <p className="text-xs text-[var(--muted)] mt-0.5">
            {botCity.in_peak_window ? 'In peak window' : 'Off peak'}
          </p>
        </div>
        <div className={`w-2.5 h-2.5 rounded-full mt-1 ${
          botCity.is_stale ? 'bg-[var(--danger)]' : 'bg-[var(--success)] animate-pulse'
        }`} />
      </div>

      <div className="mb-4">
        <div className="text-4xl font-bold text-[var(--text)]">
          {botCity.current_max_f != null ? `${botCity.current_max_f.toFixed(1)}°F` : '—'}
        </div>
        <div className="flex items-center gap-1.5 mt-1">
          <span className={`text-xs font-bold px-1.5 py-0.5 rounded ${
            botCity.temp_source === 'wu'
              ? 'bg-[var(--success)]/20 text-[var(--success)]'
              : 'bg-[var(--warning)]/20 text-[var(--warning)]'
          }`}>
            {botCity.temp_source === 'wu' ? 'WU' : botCity.temp_source === 'noaa' ? 'NOAA' : '—'}
          </span>
          <p className="text-xs text-[var(--muted)]">Today's Max</p>
        </div>
        {botCity.scraper_max_f != null && botCity.noaa_max_f != null && (
          <div className="text-xs text-[var(--muted)] font-mono mt-1 space-y-0.5">
            <div>WU&nbsp;&nbsp; {botCity.scraper_max_f.toFixed(1)}°F</div>
            <div>NOAA {botCity.noaa_max_f.toFixed(1)}°F</div>
          </div>
        )}
      </div>

      <div className="space-y-2 text-sm border-t border-[var(--border)] pt-3">
        <div className="flex justify-between">
          <span className="text-[var(--muted)]">Confidence</span>
          <span className="font-mono font-medium">
            {botCity.confidence != null ? formatPercent(botCity.confidence) : '—'}
          </span>
        </div>
        <div className="flex justify-between">
          <span className="text-[var(--muted)]">Observations</span>
          <span className="font-mono">{botCity.obs_count}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-[var(--muted)]">Peak window</span>
          <span className="font-mono text-xs">
            {botCity.peak_window_start && botCity.peak_window_end
              ? `${botCity.peak_window_start}–${botCity.peak_window_end}`
              : '—'}
          </span>
        </div>
        <div className="flex justify-between">
          <span className="text-[var(--muted)]">Last update</span>
          <span className={`font-mono text-xs ${botCity.is_stale ? 'text-[var(--danger)]' : 'text-[var(--success)]'}`}>
            {botCity.last_update_secs != null ? `${botCity.last_update_secs}s ago` : '—'}
          </span>
        </div>
      </div>

      <div className="mt-4 pt-3 border-t border-[var(--border)]">
        <p className="text-xs text-[var(--muted)] mb-1 flex items-center gap-1">
          Pronóstico
          {botCity.forecast_sources?.length > 0 && (
            <span className="text-[10px] opacity-60">
              ({botCity.forecast_sources.map(s =>
                s === 'nws' ? 'NWS' : s === 'open_meteo' ? 'OMeteo' : s.toUpperCase()
              ).join('+')} )
            </span>
          )}
        </p>
        <p className="text-xl font-bold text-[var(--accent)]">
          {botCity.forecast_f != null ? `${botCity.forecast_f.toFixed(1)}°F` : '—'}
        </p>
        {botCity.forecast_conf != null && (
          <p className="text-xs text-[var(--muted)]">conf {(botCity.forecast_conf * 100).toFixed(0)}%</p>
        )}
      </div>

      <a
        href={polymarketUrl(botCity.city)}
        target="_blank"
        rel="noopener noreferrer"
        className="mt-4 flex items-center gap-2 text-xs text-[var(--accent)] hover:underline"
      >
        <LinkIcon className="w-3 h-3" />
        View on Polymarket
      </a>
    </div>
  )
}

// ─── Main component ───────────────────────────────────────────────────────────

export default function TradingDashboard() {
  const [theme, setTheme] = useState<ThemeKey>('midnight')
  const [activeTab, setActiveTab] = useState<'dashboard' | 'cities' | 'history'>('dashboard')
  const [historyCity, setHistoryCity] = useState<string>('miami')
  const [historyRange, setHistoryRange] = useState<'day' | '7d' | '30d' | '365d'>('day')
  const [historyDailyData, setHistoryDailyData] = useState<DailyRecord[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [observations, setObservations] = useState<CityObservations>({})
  const [intercept, setIntercept] = useState<ScraperInterceptData>({})
  const [scraperStatus, setScraperStatus] = useState<ScraperStatusData>({})
  const [selectedCity, setSelectedCity] = useState<string>('miami')
  const [signals, setSignals] = useState<SignalRecord[]>([])
  const [health, setHealth] = useState<BotHealth | null>(null)
  const [status, setStatus] = useState<BotStatus | null>(null)
  const [metrics, setMetrics] = useState<BotMetrics | null>(null)
  const [events, setEvents] = useState<EventItem[]>([])
  const [lastSignals, setLastSignals] = useState<
    Record<string, { action: string; bin: string | null; edge: number | null }>
  >({})
  const [utcTime, setUtcTime] = useState('')
  const [showThemeMenu, setShowThemeMenu] = useState(false)
  const lastNoTradeTs = useRef<number>(0)

  // Theme persistence
  useEffect(() => {
    const saved = localStorage.getItem('dashboard-theme') as ThemeKey | null
    if (saved && themes[saved]) setTheme(saved)
  }, [])
  useEffect(() => { localStorage.setItem('dashboard-theme', theme) }, [theme])

  // Local clock
  useEffect(() => {
    const update = () => setUtcTime(new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', second: '2-digit' }))
    update()
    const id = setInterval(update, 1000)
    return () => clearInterval(id)
  }, [])

  // Fetch /healthz every 10s
  useEffect(() => {
    const load = () => fetchHealth().then(setHealth).catch(() => {})
    load()
    const id = setInterval(load, 10_000)
    return () => clearInterval(id)
  }, [])

  // Fetch /status every 3s
  useEffect(() => {
    const load = () => fetchStatus().then(setStatus).catch(() => {})
    load()
    const id = setInterval(load, 3_000)
    return () => clearInterval(id)
  }, [])

  // Fetch /metrics every 5s
  useEffect(() => {
    const load = () => fetchMetrics().then(setMetrics).catch(() => {})
    load()
    const id = setInterval(load, 5_000)
    return () => clearInterval(id)
  }, [])

  // Fetch /observations every 30s (reducido de 60s para mayor frescura)
  useEffect(() => {
    const load = () => fetchObservations().then(setObservations).catch(() => {})
    load()
    const id = setInterval(load, 30_000)
    return () => clearInterval(id)
  }, [])

  // Fetch /scraper/intercept every 15s
  useEffect(() => {
    const load = () => fetchScraperIntercept().then(setIntercept).catch(() => {})
    load()
    const id = setInterval(load, 15_000)
    return () => clearInterval(id)
  }, [])

  // Fetch /scraper/status every 15s (watchdog + health info)
  useEffect(() => {
    const load = () => fetchScraperStatus().then(setScraperStatus).catch(() => {})
    load()
    const id = setInterval(load, 15_000)
    return () => clearInterval(id)
  }, [])

  // Fetch /history when range or city changes (multi-day views)
  useEffect(() => {
    if (historyRange === 'day') return
    const days = historyRange === '7d' ? 7 : historyRange === '30d' ? 30 : 365
    setHistoryLoading(true)
    setHistoryDailyData([])
    fetchHistory(historyCity, days)
      .then(setHistoryDailyData)
      .catch(() => setHistoryDailyData([]))
      .finally(() => setHistoryLoading(false))
  }, [historyRange, historyCity])

  // Load historical signals from DB on mount so the table is not empty
  useEffect(() => {
    fetchRecentSignals(50).then(events => {
      const records = events
        .filter(e => e.city && ['BUY', 'SELL'].includes(e.action))
        .map(e => ({
          id: `${e.timestamp}-hist-${Math.random()}`,
          timestamp: e.timestamp,
          city: e.city!,
          action: e.action as 'BUY' | 'SELL',
          bin: e.bin ?? null,
          edge: e.edge ?? null,
          confidence: e.confidence ?? null,
          size_usd: e.size_usd,
        }))
      setSignals(records)
    }).catch(() => {})
  }, [])

  // SSE subscription — no mock fallback
  useEffect(() => {
    const unsub = subscribeEvents((e: BotEvent) => {
      if (e.city && ['BUY', 'SELL'].includes(e.action)) {
        setLastSignals(prev => ({
          ...prev,
          [e.city!]: { action: e.action, bin: e.bin ?? null, edge: e.edge ?? null },
        }))
        setSignals(prev => [{
          id: `${e.timestamp}-${Math.random()}`,
          timestamp: e.timestamp,
          city: e.city!,
          action: e.action as 'BUY' | 'SELL',
          bin: e.bin ?? null,
          edge: e.edge ?? null,
          confidence: e.confidence ?? null,
          size_usd: e.size_usd,
        }, ...prev].slice(0, 50))
      }
      // Throttle NO_TRADE to max 1 event per 8 seconds to avoid flooding the feed
      if (e.action === 'NO_TRADE') {
        const now = Date.now()
        if (now - lastNoTradeTs.current > 8_000) {
          lastNoTradeTs.current = now
          setEvents(prev => [botEventToItem(e), ...prev].slice(0, 12))
        }
      } else {
        setEvents(prev => [botEventToItem(e), ...prev].slice(0, 12))
      }
    })
    return unsub
  }, [])

  const cities = status?.cities?.filter(c => c.enabled) ?? []
  const selectedBotCity = cities.find(c => c.city === selectedCity) ?? cities[0] ?? null
  const isHalted = health?.halted ?? status?.risk?.halted ?? false
  const mode = health?.mode ?? null

  const currentTheme = themes[theme]

  return (
    <div
      className="min-h-screen transition-colors duration-300"
      style={{
        '--bg': currentTheme.bg,
        '--card': currentTheme.card,
        '--border': currentTheme.border,
        '--text': currentTheme.text,
        '--muted': currentTheme.muted,
        '--accent': currentTheme.accent,
        '--success': currentTheme.success,
        '--danger': currentTheme.danger,
        '--warning': currentTheme.warning,
        backgroundColor: 'var(--bg)',
        color: 'var(--text)',
      } as React.CSSProperties}
    >
      {/* Risk Halted Banner */}
      {isHalted && (
        <div className="bg-[var(--danger)]/20 border-b border-[var(--danger)]/30">
          <div className="max-w-7xl mx-auto px-4 py-3 flex items-center justify-center gap-3">
            <ExclamationIcon className="w-5 h-5 text-[var(--danger)]" />
            <span className="text-sm font-semibold text-[var(--danger)]">Risk Halted — All Trading Paused</span>
          </div>
        </div>
      )}

      {/* Header */}
      <header className="border-b border-[var(--border)] sticky top-0 z-50 bg-[var(--bg)]/80 backdrop-blur-xl">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-16">

            {/* Logo & Mode */}
            <div className="flex items-center gap-4">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-xl bg-[var(--accent)]/20">
                  <CloudIcon className="w-5 h-5 text-[var(--accent)]" />
                </div>
                <div>
                  <h1 className="font-bold text-lg tracking-tight">WeatherBot</h1>
                  <p className="text-xs text-[var(--muted)] -mt-0.5">Trading Terminal</p>
                </div>
              </div>
              {mode && (
                <span className={`px-3 py-1 rounded-full text-xs font-bold tracking-wide ${
                  mode === 'DRY_RUN'
                    ? 'bg-[var(--warning)]/20 text-[var(--warning)]'
                    : 'bg-[var(--success)]/20 text-[var(--success)]'
                }`}>
                  {mode.replace('_', ' ')}
                </span>
              )}
            </div>

            {/* Navigation Tabs */}
            <div className="hidden md:flex items-center gap-1 p-1 rounded-xl bg-[var(--muted)]/10">
              <button
                onClick={() => setActiveTab('dashboard')}
                className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                  activeTab === 'dashboard'
                    ? 'bg-[var(--accent)] text-white'
                    : 'text-[var(--muted)] hover:text-[var(--text)]'
                }`}
              >
                Dashboard
              </button>
              <button
                onClick={() => setActiveTab('cities')}
                className={`px-4 py-2 rounded-lg text-sm font-medium transition-all flex items-center gap-2 ${
                  activeTab === 'cities'
                    ? 'bg-[var(--accent)] text-white'
                    : 'text-[var(--muted)] hover:text-[var(--text)]'
                }`}
              >
                <MapIcon className="w-4 h-4" />
                Cities
              </button>
              <button
                onClick={() => setActiveTab('history')}
                className={`px-4 py-2 rounded-lg text-sm font-medium transition-all flex items-center gap-2 ${
                  activeTab === 'history'
                    ? 'bg-[var(--accent)] text-white'
                    : 'text-[var(--muted)] hover:text-[var(--text)]'
                }`}
              >
                <ChartIcon className="w-4 h-4" />
                History
              </button>
            </div>

            {/* Right side */}
            <div className="flex items-center gap-4">

              {/* Theme Selector */}
              <div className="relative">
                <button
                  onClick={() => setShowThemeMenu(!showThemeMenu)}
                  className="flex items-center gap-2 px-3 py-2 rounded-lg bg-[var(--muted)]/10 hover:bg-[var(--muted)]/20 transition-colors"
                >
                  <PaletteIcon className="w-4 h-4 text-[var(--muted)]" />
                  <span className="text-sm font-medium hidden sm:inline">{currentTheme.name}</span>
                </button>
                {showThemeMenu && (
                  <>
                    <div className="fixed inset-0 z-40" onClick={() => setShowThemeMenu(false)} />
                    <div className="absolute right-0 top-full mt-2 w-48 p-2 rounded-xl bg-[var(--card)] border border-[var(--border)] shadow-2xl z-50">
                      {Object.entries(themes).map(([key, t]) => (
                        <button
                          key={key}
                          onClick={() => { setTheme(key as ThemeKey); setShowThemeMenu(false) }}
                          className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-left transition-colors ${
                            theme === key ? 'bg-[var(--accent)]/20' : 'hover:bg-[var(--muted)]/10'
                          }`}
                        >
                          <div
                            className="w-4 h-4 rounded-full border-2 border-white/20"
                            style={{ backgroundColor: t.accent }}
                          />
                          <span className="text-sm font-medium">{t.name}</span>
                          {theme === key && (
                            <CheckCircleIcon className="w-4 h-4 text-[var(--success)] ml-auto" />
                          )}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>

              {/* Health indicators — wired to /healthz */}
              <div className="hidden lg:flex items-center gap-4">
                <StatusIndicator active={health?.db === 'ok'} label="DB" />
                <StatusIndicator active={health?.weather_api === 'ok'} label="API" />
                <StatusIndicator active={health?.polymarket === 'ok'} label="POLY" />
              </div>

              {/* UTC Clock */}
              <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[var(--muted)]/10">
                <ClockIcon className="w-4 h-4 text-[var(--muted)]" />
                <span className="font-mono text-sm font-medium">{utcTime}</span>
                <span className="text-xs text-[var(--muted)]">CEST</span>
              </div>
            </div>
          </div>

          {/* Mobile Navigation */}
          <div className="md:hidden flex items-center gap-1 p-1 pb-3 overflow-x-auto">
            <button
              onClick={() => setActiveTab('dashboard')}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition-all whitespace-nowrap ${
                activeTab === 'dashboard' ? 'bg-[var(--accent)] text-white' : 'text-[var(--muted)]'
              }`}
            >
              Dashboard
            </button>
            <button
              onClick={() => setActiveTab('cities')}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition-all whitespace-nowrap ${
                activeTab === 'cities' ? 'bg-[var(--accent)] text-white' : 'text-[var(--muted)]'
              }`}
            >
              Cities
            </button>
            <button
              onClick={() => setActiveTab('history')}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition-all whitespace-nowrap ${
                activeTab === 'history' ? 'bg-[var(--accent)] text-white' : 'text-[var(--muted)]'
              }`}
            >
              History
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">

        {/* Dashboard Tab */}
        {activeTab === 'dashboard' && (
          <>
            <div className="flex items-center justify-between">
              <CitySelector cities={cities} selected={selectedCity} onSelect={setSelectedCity} />
            </div>

            <SignalHero
              botCity={selectedBotCity}
              lastSignal={selectedBotCity ? (lastSignals[selectedBotCity.city] ?? null) : null}
            />

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <MetricCard
                label="Today's PnL"
                value={metrics?.risk?.daily_pnl != null
                  ? `${metrics.risk.daily_pnl >= 0 ? '+' : ''}${metrics.risk.daily_pnl.toFixed(2)}%`
                  : '—'}
                subvalue={metrics?.risk?.daily_pnl != null
                  ? (metrics.risk.daily_pnl >= 0 ? 'Profitable day' : 'In the red')
                  : undefined}
                trend={metrics?.risk?.daily_pnl != null ? (metrics.risk.daily_pnl >= 0 ? 'up' : 'down') : undefined}
              />
              <MetricCard
                label="Open Positions"
                value={metrics?.risk?.open_positions != null ? String(metrics.risk.open_positions) : '—'}
                subvalue={metrics?.risk?.bankroll_cap != null ? `cap $${metrics.risk.bankroll_cap.toFixed(0)}` : undefined}
              />
              <MetricCard
                label="Signal Count"
                value={metrics?.signals != null
                  ? String((metrics.signals.buy ?? 0) + (metrics.signals.sell ?? 0) + (metrics.signals.no_trade ?? 0))
                  : '—'}
                subvalue={metrics?.signals != null
                  ? `${metrics.signals.buy ?? 0}B · ${metrics.signals.sell ?? 0}S · ${metrics.signals.no_trade ?? 0}NT`
                  : undefined}
              />
              <MetricCard
                label="Capital Deployed"
                value={metrics?.risk?.day_deployed != null ? formatCurrency(metrics.risk.day_deployed) : '—'}
                subvalue={metrics?.risk?.bankroll_cap != null ? `of $${metrics.risk.bankroll_cap.toFixed(0)} cap` : undefined}
              />
            </div>

            <div className="grid lg:grid-cols-3 gap-6">
              <div className="lg:col-span-1 rounded-2xl bg-[var(--card)] border border-[var(--border)] overflow-hidden">
                <div className="flex items-center justify-between p-5 border-b border-[var(--border)]">
                  <div>
                    <h2 className="font-semibold">Live Events</h2>
                    <p className="text-xs text-[var(--muted)] mt-0.5">Real-time activity feed</p>
                  </div>
                  <div className="flex items-center gap-2 px-2.5 py-1 rounded-full bg-[var(--success)]/20">
                    <span className="w-2 h-2 rounded-full bg-[var(--success)] animate-pulse" />
                    <span className="text-xs font-medium text-[var(--success)]">Live</span>
                  </div>
                </div>
                <div className="p-4 h-[400px] overflow-y-auto">
                  <EventFeed events={events} />
                </div>
              </div>

              <div className="lg:col-span-2 rounded-2xl bg-[var(--card)] border border-[var(--border)] overflow-hidden">
                <div className="flex items-center justify-between p-5 border-b border-[var(--border)]">
                  <div>
                    <h2 className="font-semibold">Signals</h2>
                    <p className="text-xs text-[var(--muted)] mt-0.5">BUY / SELL desde Polymarket</p>
                  </div>
                  <span className={`px-2.5 py-1 rounded-full text-xs font-medium ${
                    mode === 'DRY_RUN'
                      ? 'bg-[var(--warning)]/20 text-[var(--warning)]'
                      : 'bg-[var(--success)]/20 text-[var(--success)]'
                  }`}>
                    {mode === 'DRY_RUN' ? 'DRY RUN' : 'LIVE'}
                  </span>
                </div>
                <div className="p-5 h-[400px] overflow-y-auto">
                  <SignalsTable signals={signals} />
                </div>
              </div>
            </div>
          </>
        )}

        {/* Cities Tab */}
        {activeTab === 'cities' && (
          <>
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-2xl font-bold">City Temperatures</h2>
                <p className="text-[var(--muted)] mt-1">Live data from tracked cities</p>
              </div>
              <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-[var(--success)]/20">
                <span className="w-2 h-2 rounded-full bg-[var(--success)] animate-pulse" />
                <span className="text-sm font-medium text-[var(--success)]">Live Updates</span>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {cities.length > 0
                ? cities.map(c => <CityCard key={c.city} botCity={c} />)
                : (
                  <p className="col-span-2 py-12 text-center text-[var(--muted)]">
                    Waiting for bot data...
                  </p>
                )}
            </div>

            {/* WU Scraper Watchdog Status */}
            <div className="rounded-2xl bg-[var(--card)] border border-[var(--border)] overflow-hidden">
              <div className="flex items-center justify-between p-5 border-b border-[var(--border)]">
                <div>
                  <h2 className="font-semibold flex items-center gap-2">
                    <HeartIcon className="w-4 h-4 text-[var(--success)]" />
                    WU Scraper Health
                  </h2>
                  <p className="text-xs text-[var(--muted)] mt-0.5">
                    Estado del browser Playwright por ciudad — watchdog reinicia si &gt;5min sin datos
                  </p>
                </div>
                <div className="flex items-center gap-2 px-2.5 py-1 rounded-full bg-[var(--success)]/20">
                  <span className="w-2 h-2 rounded-full bg-[var(--success)] animate-pulse" />
                  <span className="text-xs font-medium text-[var(--success)]">Watchdog</span>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full font-mono text-sm">
                  <thead>
                    <tr className="text-left text-xs text-[var(--muted)] uppercase tracking-wider border-b border-[var(--border)]">
                      <th className="px-5 py-3 font-medium">Ciudad</th>
                      <th className="px-5 py-3 font-medium">Estado</th>
                      <th className="px-5 py-3 font-medium">Últ. obs</th>
                      <th className="px-5 py-3 font-medium">Obs hoy</th>
                      <th className="px-5 py-3 font-medium">Browser</th>
                      <th className="px-5 py-3 font-medium text-right">Reinicios</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cities.map(c => {
                      const s = scraperStatus[c.city]
                      const healthy = s?.healthy ?? false
                      const stale = s?.last_obs_secs_ago
                      return (
                        <tr key={c.city} className="border-b border-[var(--border)]/50 hover:bg-[var(--muted)]/10 transition-colors">
                          <td className="px-5 py-3 font-semibold">{c.city.toUpperCase()}</td>
                          <td className="px-5 py-3">
                            <span className={`px-2 py-0.5 rounded text-xs font-bold ${healthy ? 'bg-[var(--success)]/20 text-[var(--success)]' : 'bg-[var(--danger)]/20 text-[var(--danger)]'}`}>
                              {s ? (healthy ? 'OK' : 'STALE') : '—'}
                            </span>
                          </td>
                          <td className="px-5 py-3 text-[var(--muted)] text-xs">
                            {stale != null
                              ? <span className={stale > 180 ? 'text-[var(--danger)]' : stale > 90 ? 'text-[var(--warning)]' : 'text-[var(--success)]'}>
                                  {stale < 60 ? `${stale}s` : `${Math.floor(stale/60)}m ${Math.round(stale%60)}s`}
                                </span>
                              : '—'}
                          </td>
                          <td className="px-5 py-3 text-[var(--muted)]">{s?.obs_count_today ?? '—'}</td>
                          <td className="px-5 py-3">
                            {s != null
                              ? <span className={s.browser_alive ? 'text-[var(--success)]' : 'text-[var(--danger)]'}>
                                  {s.browser_alive ? 'vivo' : 'muerto'}
                                </span>
                              : '—'}
                          </td>
                          <td className="px-5 py-3 text-right">
                            <span className={s && s.browser_restarts > 0 ? 'text-[var(--warning)]' : 'text-[var(--muted)]'}>
                              {s?.browser_restarts ?? '—'}
                            </span>
                          </td>
                        </tr>
                      )
                    })}
                    {cities.length === 0 && (
                      <tr>
                        <td colSpan={6} className="px-5 py-8 text-center text-[var(--muted)]">Esperando datos del bot...</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* WU API Intercept Monitor */}
            <div className="rounded-2xl bg-[var(--card)] border border-[var(--border)] overflow-hidden">
              <div className="flex items-center justify-between p-5 border-b border-[var(--border)]">
                <div>
                  <h2 className="font-semibold flex items-center gap-2">
                    <BoltIcon className="w-4 h-4 text-[var(--accent)]" />
                    WU API Intercept
                  </h2>
                  <p className="text-xs text-[var(--muted)] mt-0.5">
                    Lecturas capturadas directamente de las APIs internas de WU (XHR/fetch) — actualiza cada 15s
                  </p>
                </div>
                <div className="flex items-center gap-2 px-2.5 py-1 rounded-full bg-[var(--accent)]/20">
                  <span className="w-2 h-2 rounded-full bg-[var(--accent)] animate-pulse" />
                  <span className="text-xs font-medium text-[var(--accent)]">Network</span>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full font-mono text-sm">
                  <thead>
                    <tr className="text-left text-xs text-[var(--muted)] uppercase tracking-wider border-b border-[var(--border)]">
                      <th className="px-5 py-3 font-medium">Ciudad</th>
                      <th className="px-5 py-3 font-medium">API Temp</th>
                      <th className="px-5 py-3 font-medium">DOM Max</th>
                      <th className="px-5 py-3 font-medium text-right">Delta</th>
                      <th className="px-5 py-3 font-medium">Último captura</th>
                      <th className="px-5 py-3 font-medium">URL descubierta</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cities.map(c => {
                      const r = intercept[c.city]
                      const hasData = r != null
                      // Verificar si el intercept está obsoleto (>5min)
                      const interceptStale = hasData && r.ts
                        ? (Date.now() - new Date(r.ts).getTime()) > 300_000
                        : false
                      return (
                        <tr key={c.city} className="border-b border-[var(--border)]/50 hover:bg-[var(--muted)]/10 transition-colors">
                          <td className="px-5 py-3 font-semibold">{c.city.toUpperCase()}</td>
                          <td className="px-5 py-3">
                            {hasData
                              ? <span className={`font-bold ${interceptStale ? 'text-[var(--warning)]' : 'text-[var(--success)]'}`}>
                                  {r.temp_f.toFixed(1)}°F{interceptStale ? ' ⚠' : ''}
                                </span>
                              : <span className="text-[var(--muted)]">—</span>}
                          </td>
                          <td className="px-5 py-3 text-[var(--muted)]">
                            {hasData && r.dom_max_f != null ? `${r.dom_max_f.toFixed(1)}°F` : '—'}
                          </td>
                          <td className="px-5 py-3 text-right">
                            {hasData && r.delta_f != null
                              ? <span className={Math.abs(r.delta_f) > 2 ? 'text-[var(--warning)]' : 'text-[var(--success)]'}>
                                  {r.delta_f >= 0 ? '+' : ''}{r.delta_f.toFixed(1)}°F
                                </span>
                              : <span className="text-[var(--muted)]">—</span>}
                          </td>
                          <td className="px-5 py-3 text-[var(--muted)] text-xs">
                            {hasData && r.ts ? formatTime(r.ts) : '—'}
                          </td>
                          <td className="px-5 py-3 text-[var(--muted)] text-xs max-w-[300px] truncate">
                            {hasData && r.url
                              ? <span title={r.url} className="text-[var(--accent)]">{r.url}</span>
                              : <span className="italic">
                                  {scraperStatus[c.city]?.healthy === false
                                    ? 'scraper reiniciando...'
                                    : 'esperando intercept...'}
                                </span>}
                          </td>
                        </tr>
                      )
                    })}
                    {cities.length === 0 && (
                      <tr>
                        <td colSpan={6} className="px-5 py-8 text-center text-[var(--muted)]">
                          Esperando datos del bot...
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="px-5 py-3 border-t border-[var(--border)] text-xs text-[var(--muted)]">
                El navegador Playwright carga la página de WU normalmente — este panel captura las respuestas JSON
                que WU hace a sus APIs internas. La URL aparece cuando WU la llama por primera vez.
              </div>
            </div>
          </>
        )}

        {/* History Tab */}
        {activeTab === 'history' && (() => {
          const hCity = cities.find(c => c.city === historyCity) ?? cities[0] ?? null
          const isDay = historyRange === 'day'
          const rawObs = observations[historyCity] ?? []
          const historyData = isDay ? obsToChartData(rawObs) : dailyToChartData(historyDailyData)
          const avg = historyData.length ? historyData.reduce((s, d) => s + d.temp, 0) / historyData.length : null
          const peakHigh = historyData.length ? Math.max(...historyData.map(d => d.temp)) : null
          const peakLow = historyData.length ? Math.min(...historyData.map(d => d.temp)) : null
          const variance = peakHigh != null && peakLow != null ? peakHigh - peakLow : null
          const peakIdx = historyData.length ? historyData.reduce((best, d, i) => d.temp > historyData[best].temp ? i : best, 0) : -1
          const peakTime = peakIdx >= 0 ? historyData[peakIdx]?.time : null

          const rangeLabels: Record<typeof historyRange, string> = {
            day: 'Hoy', '7d': '7 días', '30d': '30 días', '365d': '1 año',
          }
          const chartTitle = isDay
            ? `Temperatura hoy — ${hCity?.city?.toUpperCase() ?? '—'}`
            : `Máximo diario — ${hCity?.city?.toUpperCase() ?? '—'} · ${rangeLabels[historyRange]}`
          const chartSub = isDay
            ? `${rawObs.length} lecturas · se actualiza cada 60s${peakTime ? ` · pico a las ${peakTime}` : ''}`
            : `${historyDailyData.length} días con datos${peakTime ? ` · máximo histórico ${peakTime}` : ''}`

          return (
            <>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h2 className="text-2xl font-bold">Temperature History</h2>
                  <p className="text-[var(--muted)] mt-1">
                    {isDay ? 'Lecturas reales de hoy — sube y baja con la temperatura' : 'Máximo diario registrado por el bot'}
                  </p>
                </div>
                <div className="flex items-center gap-3 flex-wrap">
                  {/* Range filter */}
                  <div className="flex items-center gap-1 p-1 rounded-xl bg-[var(--muted)]/10">
                    {(['day', '7d', '30d', '365d'] as const).map(r => (
                      <button
                        key={r}
                        onClick={() => setHistoryRange(r)}
                        className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-all ${
                          historyRange === r
                            ? 'bg-[var(--accent)] text-white'
                            : 'text-[var(--muted)] hover:text-[var(--text)]'
                        }`}
                      >
                        {rangeLabels[r]}
                      </button>
                    ))}
                  </div>
                  {/* City selector */}
                  <div className="relative">
                    <select
                      value={historyCity}
                      onChange={e => setHistoryCity(e.target.value)}
                      className="px-4 py-2.5 rounded-xl bg-[var(--muted)]/10 text-[var(--text)] text-sm font-medium border border-[var(--border)] focus:outline-none"
                    >
                      {cities.map(c => (
                        <option key={c.city} value={c.city} style={{ backgroundColor: 'var(--card)' }}>
                          {c.city.toUpperCase()}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* Main chart */}
              <div className="rounded-2xl bg-[var(--card)] border border-[var(--border)] overflow-hidden">
                <div className="p-5 border-b border-[var(--border)] flex items-center justify-between">
                  <div>
                    <h3 className="font-semibold">{chartTitle}</h3>
                    <p className="text-xs text-[var(--muted)] mt-0.5">{chartSub}</p>
                  </div>
                  {hCity && (
                    <a
                      href={polymarketUrl(hCity.city)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[var(--accent)]/20 hover:bg-[var(--accent)]/30 text-[var(--accent)] text-sm font-medium transition-colors"
                    >
                      <LinkIcon className="w-4 h-4" />
                      Polymarket
                    </a>
                  )}
                </div>
                <div className="p-5">
                  <TemperatureChart data={historyData} loading={historyLoading} />
                </div>
              </div>

              {/* Stats summary */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                {[
                  { label: isDay ? 'Avg Temp Hoy' : 'Avg Max Período', value: avg != null ? `${avg.toFixed(1)}°F` : '—', color: 'text-[var(--text)]' },
                  { label: 'Máximo', value: peakHigh != null ? `${peakHigh.toFixed(1)}°F` : '—', color: 'text-[var(--danger)]' },
                  { label: 'Mínimo', value: peakLow != null ? `${peakLow.toFixed(1)}°F` : '—', color: 'text-[var(--accent)]' },
                  { label: 'Rango', value: variance != null ? `${variance.toFixed(1)}°F` : '—', color: 'text-[var(--text)]' },
                ].map(s => (
                  <div key={s.label} className="p-5 rounded-2xl bg-[var(--card)] border border-[var(--border)]">
                    <p className="text-xs text-[var(--muted)] uppercase tracking-wider mb-2">{s.label}</p>
                    <p className={`text-3xl font-bold ${s.color}`}>{s.value}</p>
                  </div>
                ))}
              </div>
            </>
          )
        })()}

        {/* Footer Stats Bar */}
        <div className="flex flex-wrap items-center justify-between gap-4 py-4 border-t border-[var(--border)]">
          <div className="flex items-center gap-8 text-sm">
            <div className="flex items-center gap-2">
              <span className="text-[var(--muted)]">Latency p95:</span>
              <span className="font-mono font-medium text-[var(--muted)]">
                {metrics != null
                  ? `WU ${metrics.latency_p95_ms?.wu?.toFixed(0) ?? '—'}ms · POLY ${metrics.latency_p95_ms?.poly?.toFixed(0) ?? '—'}ms`
                  : '—'}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[var(--muted)]">Uptime:</span>
              <span className="font-mono font-medium">
                {metrics?.uptime_s != null ? formatUptime(metrics.uptime_s) : '—'}
              </span>
            </div>
          </div>
          <div className="text-xs text-[var(--muted)]">
            Weather Trading Bot v2.0 — Built with precision
          </div>
        </div>
      </main>
    </div>
  )
}
