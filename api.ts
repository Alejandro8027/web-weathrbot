const BASE = process.env.NEXT_PUBLIC_BOT_URL ?? 'http://localhost:8080'

// ─── Response types matching the bot's actual API shapes ─────────────────────

export interface BotHealth {
  db: string          // "ok" | "error: ..."
  weather_api: string // "ok" | "missing"
  polymarket: string  // "ok" | "missing"
  halted: boolean
  mode: 'DRY_RUN' | 'LIVE'
}

export interface BotCity {
  city: string
  enabled: boolean
  current_max_f: number | null
  scraper_max_f: number | null
  noaa_max_f: number | null
  temp_source: 'wu' | 'noaa' | null
  forecast_f: number | null
  forecast_sources: string[]
  forecast_conf: number | null
  forecast_nws_f: number | null
  forecast_open_meteo_f: number | null
  forecast_owm_f: number | null
  obs_count: number
  confidence: number | null
  in_peak_window: boolean
  peak_window_start: string | null
  peak_window_end: string | null
  is_stale: boolean
  last_update_secs: number | null
}

export interface BotStatus {
  cities: BotCity[]
  risk: { halted: boolean; daily_pnl: number }
}

export interface BotMetrics {
  uptime_s: number
  signals: { buy: number; sell: number; no_trade: number }
  latency_p95_ms: { wu: number; poly: number }
  risk: {
    halted: boolean
    daily_pnl: number   // pct of bankroll (already × 100)
    open_positions: number
    day_deployed: number
    bankroll_cap: number
    max_positions: number
  }
}

export interface BotEvent {
  timestamp: string
  city: string | null
  action: string        // "BUY" | "SELL" | "NO_TRADE" | etc.
  bin: string | null
  edge: number | null   // decimal 0–1
  confidence: number | null
  size_usd: number
  detail: string | null
}

export interface ScraperStatusEntry {
  station: string
  healthy: boolean
  last_obs_secs_ago: number | null
  obs_count_today: number
  browser_restarts: number
  browser_alive: boolean
  intercept_url: string | null
  intercept_temp_f: number | null
  intercept_ts: string | null
  error?: string
}

export type ScraperStatusData = Record<string, ScraperStatusEntry | null>

// ─── Fetch with timeout helper ────────────────────────────────────────────────

async function fetchWithTimeout(url: string, timeoutMs = 8000): Promise<Response> {
  const controller = new AbortController()
  const id = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, { signal: controller.signal })
    clearTimeout(id)
    return res
  } catch (e) {
    clearTimeout(id)
    throw e
  }
}

// ─── Fetch helpers ────────────────────────────────────────────────────────────

export async function fetchHealth(): Promise<BotHealth> {
  const res = await fetchWithTimeout(`${BASE}/healthz`)
  if (!res.ok) throw new Error(`/healthz ${res.status}`)
  return res.json()
}

export async function fetchStatus(): Promise<BotStatus> {
  const res = await fetchWithTimeout(`${BASE}/status`)
  if (!res.ok) throw new Error(`/status ${res.status}`)
  return res.json()
}

export async function fetchMetrics(): Promise<BotMetrics> {
  const res = await fetchWithTimeout(`${BASE}/metrics`)
  if (!res.ok) throw new Error(`/metrics ${res.status}`)
  return res.json()
}

export type CityObservations = Record<string, { ts: string; temp_f: number }[]>

export async function fetchObservations(): Promise<CityObservations> {
  const res = await fetchWithTimeout(`${BASE}/observations`)
  if (!res.ok) throw new Error(`/observations ${res.status}`)
  return res.json()
}

export interface DailyRecord {
  date: string   // "2026-05-22"
  max_f: number
  obs: number
}

export async function fetchHistory(city: string, days: number): Promise<DailyRecord[]> {
  const res = await fetchWithTimeout(`${BASE}/history?city=${encodeURIComponent(city)}&days=${days}`)
  if (!res.ok) throw new Error(`/history ${res.status}`)
  return res.json()
}

export interface ScraperIntercept {
  temp_f: number
  ts: string | null
  url: string | null
  dom_max_f: number | null
  delta_f: number | null
}

export type ScraperInterceptData = Record<string, ScraperIntercept | null>

export async function fetchScraperIntercept(): Promise<ScraperInterceptData> {
  const res = await fetchWithTimeout(`${BASE}/scraper/intercept`)
  if (!res.ok) throw new Error(`/scraper/intercept ${res.status}`)
  return res.json()
}

export async function fetchScraperStatus(): Promise<ScraperStatusData> {
  const res = await fetchWithTimeout(`${BASE}/scraper/status`)
  if (!res.ok) throw new Error(`/scraper/status ${res.status}`)
  return res.json()
}

export async function fetchRecentSignals(limit = 50): Promise<BotEvent[]> {
  const res = await fetchWithTimeout(`${BASE}/signals?limit=${limit}`)
  if (!res.ok) throw new Error(`/signals ${res.status}`)
  return res.json()
}

// Returns a cleanup function that closes the EventSource.
export function subscribeEvents(onEvent: (e: BotEvent) => void): () => void {
  const es = new EventSource(`${BASE}/events/stream`)
  es.onmessage = (msg) => {
    try {
      onEvent(JSON.parse(msg.data) as BotEvent)
    } catch {
      // ignore malformed frames
    }
  }
  // Reconectar automáticamente si el SSE se cae
  es.onerror = () => {
    // EventSource reconecta automáticamente — no hacer nada
  }
  return () => es.close()
}
