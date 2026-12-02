# Benchmark results

One run of the HTTP suite, to show the order of magnitude and what each plugin costs. The numbers depend on the machine: use them to compare rows with each other, and [measure your own](README.md) before drawing conclusions about a deployment.

## Method

- **Measured** on 2026-12-02, on the development tree that became 3.0.0-beta.0, before its last correctness and security fixes. The table is updated when the suite is run again for a release, not by hand.
- **Machine:** Intel Core i7-13620H (16 logical CPUs), Linux x64, performance power profile, Bun 1.4.0 and Node 26.7.0.
- **Command:** `scripts/full-matrix.sh`. Each row is a new server process: 2 s of warm-up, then 3 windows of 5 s (5 windows for Node `bare`, `compression`, `multipart` and `rate-limit`) with 100 connections and no pipelining. The value is the median of the windows.
- **Load generator:** autocannon on the same machine, pinned to the other half of the CPUs (`--pin`). It sends browser headers (`origin`, `cookie`, `accept-encoding`), so plugins do their work.
- **Node** runs JavaScript bundled by the suite (`--node-build`), except the app with all plugins.
- **spread** is (highest - lowest) / median of the windows. A difference smaller than the spread means nothing. p99 is rounded to whole milliseconds by autocannon.
- No request failed in any of these runs.

## Whole application

| | Bun req/s | p99 ms | spread | Node req/s | p99 ms | spread |
|---|---:|---:|---:|---:|---:|---:|
| `GET /ping`, no plugin | 175,450 | 1 | 12.2% | 75,974 | 3 | 13.3% |
| `GET /users/:id.number`, no plugin | 82,246 | 2 | 1.4% | 48,714 | 4 | 5.5% |
| `POST /echo`, JSON validated with zod, no plugin | 33,605 | 6 | 11.8% | 62,442 | 3 | 4.6% |
| `GET /ping`, cors + helmet + jwt + rate-limit | 72,275 | 3 | 6.2% | 47,798 | 5 | 0.2% |
| `GET /ping`, cookie + session + csrf + compression + static | 140,275 | 1 | 2.2% | 59,235 | 4 | 2.4% |
| `GET /ping`, all 15 plugins (Node through `tsx`) | 48,086 | 3 | 6.0% | 27,355 | 7 | 0.4% |

## Each plugin doing its work

One plugin per app. Compare the `GET /ping` rows with `GET /ping` without plugins above; the other rows do more work per request than a ping.

| | Bun req/s | p99 ms | spread | Node req/s | p99 ms | spread |
|---|---:|---:|---:|---:|---:|---:|
| cors: `GET /ping` | 133,677 | 1 | 14.1% | 61,827 | 4 | 7.1% |
| helmet: `GET /ping` | 99,846 | 2 | 3.0% | 58,397 | 5 | 1.7% |
| rate-limit: `GET /ping` | 114,182 | 2 | 3.0% | 62,845 | 4 | 4.5% |
| cookie: `GET /ping` | 172,378 | 1 | 7.9% | 73,222 | 3 | 1.1% |
| session: session read and write | 82,323 | 2 | 2.6% | 42,608 | 5 | 2.6% |
| csrf: token checked on a POST | 106,208 | 2 | 1.4% | 62,320 | 3 | 1.4% |
| jwt: HS256 token verified | 85,894 | 2 | 1.7% | 38,414 | 7 | 5.7% |
| auth: bearer guard | 77,792 | 2 | 5.4% | 34,941 | 6 | 2.5% |
| compression: 4.8 kB JSON body | 33,776 | 3 | 5.2% | 25,371 | 8 | 6.8% |
| multipart: 2 kB file | 49,200 | 3 | 3.2% | 29,490 | 7 | 5.8% |
| static: small file | 30,526 | 6 | 14.9% | 16,238 | 12 | 5.3% |
| http-proxy: upstream on the same machine | 17,893 | 9 | 6.0% | 11,540 | 16 | 3.5% |
| websocket: echo, messages/s | 404,863 | n/a | 10.2% | 208,143 | n/a | 1.0% |
