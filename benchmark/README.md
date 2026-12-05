# AsterFlow benchmarks

[RESULTS.md](RESULTS.md) has one published run. This page explains how to make your own: two suites, one result format, one comparison tool.

| Suite | Tool | Entry | Measures |
|---|---|---|---|
| micro | [mitata](https://github.com/evanwashere/mitata) | `micro/index.ts` | router, pipeline, request, response, hooks and plugins in isolation (ns per call) |
| http | [autocannon](https://github.com/mcollina/autocannon) | `http/run.ts` | a real server on Bun and Node: req/s, latency, memory, event-loop lag, GC |

Install first with `bun install` at the repository root.

Every run writes `results/<kind>-<name>-<timestamp>.json` and `results/latest-<kind>-<name>.json`. `compare.ts` diffs each `latest-*` against the matching `baseline-*`. Result files describe one machine, so git ignores the whole `results/` folder.

All commands below run from `benchmark/`.

## Micro benchmarks

```bash
bun micro/index.ts                       # all suites, 3 passes
bun micro/index.ts --filter 'static'     # regex over benchmark names
bun micro/index.ts --runs 5              # more passes, tighter median
node --import tsx micro/index.ts         # same as `bun run bench:micro:node`
```

Suites: `router`, `pipeline`, `request`, `response`, `hooks`, `plugins` (`micro/*.bench.ts`).

Each pass runs the whole mitata suite. The result (`latest-micro-bun.json` or `latest-micro-node.json`) stores, per benchmark:

- `<name> avg` and `<name> p99`: the median over passes, in ns;
- `details.samples`: the value of every pass;
- `details.spread`: `(max - min) / median * 100`, in percent.

mitata already iterates each benchmark many times inside a pass, so `--runs` captures what changes between passes (JIT tiering, GC timing, CPU frequency), which a single pass cannot show.

With `--filter` only the timestamped file is written: a partial run never replaces `latest-micro-*`.

The pipeline and plugin suites check the status of every request once before timing it, and a benchmark that throws makes the run exit with code 1 without writing a result.

The Node run drives the Bun request wrapper (`request()` of `core/src/runtime/bun.ts` over the standard `Request`), so its numbers compare builds on Node; they do not predict the Node.js runtime. Use the HTTP suite for that.

## HTTP benchmarks

```bash
bun http/run.ts                                   # shared app, bun + node, every scenario
bun http/run.ts --runtime bun --scenario ping
bun http/run.ts --app kitchen                     # kitchen sink: every plugin registered
bun http/run.ts --app cors                        # one entry of the plugin matrix
bun http/run.ts --app matrix --scenario ping      # whole matrix plus kitchen
bun http/run.ts --runs 5 --duration 15 --pin
```

| Flag | Default | Meaning |
|---|---|---|
| `--runtime` | `all` | `bun`, `node` or `all` |
| `--scenario` | `all` | `ping` (`GET /ping`), `params` (`GET /users/42`), `echo` (`POST /echo`, JSON body; skipped on the CSRF-guarded `csrf` and `web-stack` apps, which reject a token-less POST with 403) or `all` |
| `--app` | `shared` | `shared`, `kitchen`, a matrix id, or `matrix` |
| `--duration` | `10` | seconds per measured window |
| `--warmup` | `3` | seconds of unmeasured load before the first window |
| `--connections` | `100` | autocannon connections |
| `--pipelining` | `1` | requests in flight per connection |
| `--runs` | `3` | measured windows per scenario; metrics are medians |
| `--profile` | off | CPU profile plus phase trace (see below) |
| `--pin` | off | pin server and load generator to disjoint CPUs (see below) |

For each app, runtime and scenario the runner:

1. spawns `http/server.ts` on a free port (`bun` directly, Node through `tsx`) with the app chosen by `BENCH_APP`;
2. warms it up with `--warmup` seconds of load;
3. for each of `--runs` windows: `POST /__bench/reset` (zeroes runtime counters and trace spans), drives `--duration` seconds of load, reads `GET /__bench/stats` (a refused control request aborts the run);
4. writes the median of every metric, plus per-window values (`details.runs`) and spread (`details.spread`).

The windows share one server process, so `--runs` measures load-to-load noise, not startup variance.

Every request carries browser-like headers (`origin`, `cookie`, `accept-encoding`, `user-agent`), so CORS, cookie, session and compression plugins take their active path (they parse, sign, set headers or compress) and do not skip the request early. A plugin that only does work on a route it owns (static, fs, openapi, multipart, websocket, http-proxy) shows the cost of being registered on the hot path, not the cost of its own feature.

### Apps

- `shared` (`shared/app.ts`): the minimal app with the three scenario routes. Result names: `<runtime>-<scenario>`.
- `kitchen` (`apps/kitchen-sink/`): every plugin and core feature. Result names: `<runtime>-kitchen-<scenario>`.
- Matrix (`shared/plugin-apps.ts`): `bare`, each official plugin alone (`cors`, `helmet`, `cookie`, `session`, `csrf`, `jwt`, `auth`, `rate-limit`, `compression`, `multipart`, `static`, `fs`, `openapi`, `http-proxy`, `websocket`), `api-stack` and `web-stack`. Result names: `<runtime>-<app>-<scenario>`.

Every matrix app exposes the same routes as `shared`, so one plugin's marginal cost is its result minus `bare`. With a saturated server, the cost per request is `1e6 / reqPerSec` µs.

### Metrics

| Id | Unit | Gates `compare.ts` |
|---|---|---|
| `reqPerSec` | req/s | yes |
| `latencyP50`, `latencyP90`, `latencyP99` | ms | yes |
| `latencyP999`, `latencyMax` | ms | no (informational) |
| `throughput` | B/s | yes |
| `errors` | count (errors + timeouts + non-2xx) | yes |
| `rss`, `heapUsed` | B, sampled after the window | yes |
| `eventLoopLagP99` | ms | yes |
| `gcCount`, `gcPause` | count, ms (only where the runtime reports GC) | no |

### WebSocket control

```bash
bun scripts/ws-control.ts --server-cpus 0-7 --client-cpus 8-15
```

The single-process `ws` client and Bun itself cap the `ws` scenario at roughly the rate of a bare `Bun.serve` echo, so its msg/s follows the machine. `ws-control.ts` alternates windows between that bare echo and the matrix `websocket` app and prints msg/s and server CPU per message for both. Run it before calling a `ws` change a regression: if `raw` moved as well, the machine changed.

## Profiling and tracing

```bash
bun http/run.ts --profile --app kitchen --runtime node --scenario ping
bun scripts/analyze-cpuprofile.ts results/profiles/*.cpuprofile --top 30
```

`--profile` starts the server with `--cpu-prof --cpu-prof-dir=results/profiles` and `ASTERFLOW_TRACE=1`. Both slow the server down, so profiled results get a `-profile` suffix and are never compared with plain baselines.

**Trace.** With `ASTERFLOW_TRACE=1` `http/server.ts` registers the plugin of [`dev/trace`](../dev/trace/src/TraceCollector.ts), which wraps the app and the adapter with mixins and times `match` (every route lookup), `handler` (body, middlewares, schemas and handler), `onSend` (hooks), `send` (writing the response), `onFinal` (hooks) and `total` (the whole request). `details.trace` holds `count`, `mean`, `p50`, `p99` and `max` per phase in ms. The `onRequest` and `onResponse` hooks and the parsing of path params have no span of their own: they are part of `total`. The runtime itself has no tracing code, so without the variable there is no cost.

**CPU profiles.** The profile is flushed when the server exits on SIGTERM, which the runner sends after the last window. `analyze-cpuprofile.ts` prints the functions with the most self time in AsterFlow source (`core/`, `packages/`, `plugins/`) as `file:line`, with their share of all sampled time.

- `--all` keeps runtime and dependency frames, so you can see how much time is spent outside AsterFlow (sockets, JSON, GC).
- `--json` prints machine-readable output.
- Self time belongs to the function itself, not to what it calls. A wrapper with high total time but low self time is not the bottleneck; look at its callees.
- The share is of all samples, idle time included. Compare functions within one profile, not absolute percentages across profiles.
- The profile includes warm-up and every window. JIT and inlining can merge small functions into their callers, which then get their self time.
- Open the `.cpuprofile` in Chrome DevTools (Performance tab, "Load profile") or [speedscope](https://www.speedscope.app) for flame charts.

**Allocations (Node).** `node --heap-prof` only reports objects still alive when it is written, so it hides the short-lived garbage that drives GC. Use:

```bash
bun scripts/alloc-profile.ts --app csrf               # current source
bun scripts/alloc-profile.ts --app csrf --entry a.js  # an already built bundle, to compare two builds
```

It prints GC per 100k requests for each window and bytes allocated per request by function. Compare GC per request, not per window: a faster server collects more often in the same time.

## Comparing and promoting

```bash
bun compare.ts                  # latest-* vs baseline-*, 10% threshold
bun compare.ts --threshold 5
bun compare.ts --promote        # copy every latest-* over its baseline-*
bun compare.ts --force          # compare even when the machine or the runtime version differs
```

Every result records the CPU, the core count, the platform, the runtime version and the commit. A baseline of another machine or runtime version is refused, because the difference would not come from the code. To compare two versions of the code, check out the first, run the suite, `--promote`, check out the second and run it again.

A metric is a regression when it moved in the bad direction by more than the threshold **and** by more than the run-to-run spread (the larger of baseline and latest `details.spread` for that metric). A latency must also move by more than 1 ms, which is the resolution of autocannon. Tail and extreme metrics (`latencyMax`, `latencyP999`, `gcCount`, `gcPause`, micro `p99`) are printed but never fail. The exit code is 1 when anything regressed or was refused. Results without a baseline are skipped.

Promote only after looking at a run: check that `errors` is 0 and the spread is small (a few percent for `reqPerSec`).

### Reading spread

Spread is the full range of the samples relative to the median: with 3 runs at 98k, 100k and 101k req/s it is 3%. It is not a confidence interval. A change smaller than the spread cannot be told apart from noise with this many runs; raise `--runs` (and `--duration`) when you need to resolve smaller differences. A large spread on one metric while the others are tight usually points to a background process or thermal throttling during one window.

## Limitations

- **Same host.** autocannon runs in the runner process on the same machine as the server and competes with it for CPU, caches and memory bandwidth. Numbers are for comparing builds on one machine, not absolute capacity. `--pin` reduces the contention.
- **Latency granularity.** autocannon reports latency in whole milliseconds. Fast servers sit at 1–3 ms p99, so a change below 1 ms shows up as a jump between integers or not at all. Use `reqPerSec`, the trace spans and micro benchmarks for sub-millisecond work.
- **Node through tsx.** Node runs the TypeScript sources through the `tsx` loader, not a build. Steady-state cost is unaffected after warm-up, but startup and the first requests are slower.
- **Short windows.** The default 10 s window and 3 runs are enough to catch regressions of about 5% or more. Smaller ones need longer windows and more runs.

### Reducing noise

```bash
sudo cpupower frequency-set -g performance   # or write "performance" to /sys/devices/system/cpu/cpu*/cpufreq/scaling_governor
bun http/run.ts --pin --runs 5
```

- **Governor.** With `powersave` or `schedutil`, frequency follows load and varies between windows. Set the `performance` governor while benchmarking and restore it afterwards.
- **`--pin`.** On Linux with `taskset`, the server runs on the first half of the CPUs and the runner (autocannon) is moved to the other half. It is ignored with a warning elsewhere. On hybrid CPUs (P and E cores) check `lscpu --extended` first: the halves may not be equal, and you can pin by hand with `taskset -c <cpus> bun http/run.ts ...`.
- Close browsers, IDE indexers and other busy processes. Keep the machine on AC power.
