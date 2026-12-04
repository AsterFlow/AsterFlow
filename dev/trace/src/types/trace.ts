/** Aggregated durations of one span, in milliseconds. */
export interface TraceSpanSummary {
  /** Number of recorded samples, including the overwritten ones. */
  count: number
  /** Mean of every recorded sample. */
  mean: number
  /** Median of the retained samples. */
  p50: number
  /** 99th percentile of the retained samples. */
  p99: number
  /** Largest recorded sample. */
  max: number
}

/** Running totals of one span plus a bounded ring of samples for percentiles. */
export interface SpanBucket {
  count: number
  total: number
  max: number
  samples: Float64Array
}
