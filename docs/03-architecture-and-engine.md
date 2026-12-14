# 03 — Technical Architecture & Taktis Engine 3.0

Taktis consists of three main components designed to work together or standalone (including 100% Local-Only mode on smartphones):

1. **Taktis Mobile (`taktis-app`, closed-source Android APK):** Android, Tablet Landscape, Android Auto, and local-only client.
2. **Taktis Engine 3.0 (`engine/`, open-source Apache 2.0):** Pure Node.js 20 microservice (`taktis-engine`, port `4536`) for 3D recommendations, Infinite Queue, track passports, and Connect/Jam.
3. **Taktis Web (`taktis-web`, closed-source Docker image on GHCR):** Static Expo Web build served by non-root Nginx (`ghcr.io/mario-jpeg/taktis-web:latest`, port `8088` → `8080`).

---

## 1. Taktis Mobile

### Frontend Stack & State
- **Framework:** Expo SDK 58, React Native 0.88, React 19, TypeScript, `expo-router`.
- **State Management (Zustand 5):**
  - `playerStore`: playback state, strict separation between `userQueue` and `autoplayQueue`, shuffle/smart-shuffle, remote mirror, crossfade, ReplayGain.
  - `libraryStore`: local/remote library, sync stats, favorites, playlist cache.
  - `connectStore`: Connect devices, Jam Host/Guest sessions, playlist sharing offers.
  - `uiStore`: theme, accent colors, dynamic cover-art themes, right/left-handed layout, micro-fade, language (`en`, `it`, `es`, `de`, `zh`, `ja`, `ru`).
- **Network Policy & Isolation:** `networkPolicyService` + `serverProfilesService` manage multiple server profiles and the `localOnlySuspended` flag, which centrally blocks all outbound traffic when **Local-Only** mode is enabled.

### Native Android & Audio/DSP Pipeline (Kotlin + Media3)
All Android playback flows through a single JS↔Kotlin bridge (`NativeModules.AutoBridge` in `AutoBridgeModule.kt` ↔ `autoBridge.ts`):

```
UI / playerStore → audioService.ts → AutoBridge → SymMediaLibraryService (Media3 ExoPlayer)
                                                      ├── TaktisMediaCache (SimpleCache LRU)
                                                      ├── TaktisAudioProcessor (Pre-Amp, L/R Balance, Mono)
                                                      └── TaktisEqualizer (DynamicsProcessing 10-band EQ)
```

- **`SymMediaLibraryService.kt`:** AndroidX Media3 `MediaLibraryService` managing ExoPlayer, MediaSession, notifications, and the **Android Auto** browse tree.
- **`TaktisAudioProcessor.kt`:** Native Media3 `AudioProcessor` for Pre-Amp gain (`-12 dB` .. `+12 dB`), L/R stereo balance, and Mono downmix.
- **`TaktisEqualizer.kt`:** 10-band hardware equalizer built on `android.media.audiofx.DynamicsProcessing` with automatic legacy device fallback.
- **`TaktisMediaCache.kt`:** Media3 `SimpleCache` with configurable cap (`256 MB / 512 MB / 1 GB / 2 GB`), progressive streaming cache, and LRU eviction.
- **`SymCatalogDb.kt` & `TaktisLocalScanner.kt`:** Local SQLite catalog for instant offline/Android Auto access, plus `MediaStore`/SAF local file scanner.
- **`TaktisLanDirect.kt`:** Embedded HTTP server (`4540`) and UDP discovery (`4541`) for direct **LAN P2P v2** control & Jam without a NAS, using PIN pairing → 256-bit tokens stored in **Android Keystore AES-256-GCM** (`SecureCredsHelper.kt`).
- **`TaktisCastManager.kt` & `TaktisDlnaCast.kt`:** Google Cast (`MediaRouter` + `NsdManager`) and UPnP/DLNA (`SSDP` + `AVTransport`) support.
- **`ArtworkProvider.kt` & `TaktisWidgetProvider.kt`:** HMAC-SHA256 signed artwork ContentProvider (Android Auto) and Android 4×1 / 4×2 home screen widgets.

---

## 2. Taktis Engine 3.0 (`engine/`)

`taktis-engine` is an HTTP server written in **pure Node.js 20 with zero npm dependencies** (built-in `http`, `fs`, `crypto`, `path`, `url` modules only).

### 175-Micro-Genre 3D Atlas (`data/genre_atlas.json` + `genre_matrix_3d.js`)
- Each micro-genre (175 nodes total) lives in a continuous `[0, 1]^3` space with macro-family, normalized aliases, and weighted neighbor edges.
- Queue traversal uses weighted shortest paths up to **3 hops** (`findShortestGenrePath`, `getReachableGenreNodes`, `getCloseNeighbors`).
- Unknown or rare tags use `resolveGenreDescriptor` (deterministic token matching) and a 3D geometric fallback with inter-macro penalty (`0.28`) to prevent incoherent genre jumps.

### Multiplicative Veto Scoring & Bridge & Drift (`matrix_queue_engine.js`)
Each candidate track is scored using a multiplicative veto formula:

$$\text{Score} = \text{Audio}^{0.45} \times \text{Genre}^{0.45} \times \text{EraLang}^{0.10}$$

- **Veto effect:** If any dimension collapses (e.g. incompatible genre = `0.15`), the total score collapses even if acoustic affinity is high.
- **Quality floor:** Library NAS tracks must exceed `DEFAULT_MIN_NAS_SCORE` (`0.56`).
- **Bridge & Drift:** When nearby tracks are scarce (`BRIDGE_SCARCITY_THRESHOLD = 2`), the cursor performs controlled transitions within `DEFAULT_DRIFT_LIMIT_HOPS = 3` hops while preserving close affinity (`BRIDGE_CLOSE_AFFINITY = 0.85`).
- **Context & Deduplication Guards:** Automatic isolation of holiday, comedy, children's, Halloween, and soundtrack/classical contexts; deterministic canonical key normalization (`metadata_normalizer.js`) to prevent duplicates, live/remix variants, and cover bands.

### DiscoveryGuard (`discovery_guard.js`)
Protects external providers and keeps requests human-like:
- **Skip Debounce:** `2.5s` (`2500 ms` default) — skips Discovery fetches during rapid consecutive skips.
- **Single Late Pre-Fetch:** Triggers at most 1 pre-fetch only after the current track reaches `75%` (`0.75`) progress.
- **Configurable Soft Caps:** Default `60/hour` and `200/day` per user; silently falls back to `100% NAS + Cache` when exceeded and logs the reason on `/api/discovery/diagnostics`.

### Persistent LRU Cache (`discovery_cache.js`)
- Stored in `/cache/discoveries` inside `DATA_DIR` (`/app/engine/state`) with configurable cap (default `4 GB` via `TAKTIS_DISCOVERY_CACHE_MAX_MB`) and `72-hour` TTL.
- **Cache-first** lookup before querying external services.
- Immediate removal from disk and index on **quick skip** (`< 30s`), repeated skips, dislikes, TTL expiration, and LRU eviction.
- Automatic `promoteToNas` flag when a discovered track is hearted or reaches at least 2 full plays.

### Cataloger, Weekly Discovery & Web Dashboard
- **`track_cataloger.js`:** Builds per-track 4-genre passports using MusicBrainz, Cover Art Archive, Deezer, and Last.fm.
- **`weekly_discovery.js`:** Fetches and caches weekly playlists from ListenBrainz (JSPF) and Last.fm, supporting per-user overrides for multi-user Navidrome setups.
- **`engine_config.js` + `public/`:** Manages atomic configuration (`engine_config.json`), `scrypt` admin authentication with 12h session tokens (including in-browser setup and password change), and the responsive dark Web Dashboard with **SVG QR generator (`taktis://connect`)**.

### Main REST Endpoints (`:4536`)
| Group | Endpoint | Description |
| :--- | :--- | :--- |
| **System & Sync** | `GET /health`, `POST /api/sync`, `GET /api/nas-tracks`, `GET /api/catalog/status` | Engine status, library sync, and catalog index |
| **3D Engine & Mixes** | `POST /api/recommendations/autoplay`, `GET /api/recommendations/hub`, `POST /api/mixes/{smart,daily,artist}`, `GET /api/bpm`, `GET /api/passport`, `GET /api/matrix/neighbors` | 3D queue generation, home hub, smart mixes, BPM search |
| **Discovery & Feedback** | `GET /api/discovery/weekly`, `POST /api/discovery/impression`, `GET /api/discovery/diagnostics`, `POST /api/feedback/dislike` | Weekly discovery, local cache/guard diagnostics, dislikes |
| **Connect, Jam & NTP** | `POST /api/connect/{heartbeat,claim,release,kick,command}`, `GET /api/connect/{devices,listen,watch}`, `POST /api/jam/*`, `GET /api/time`, `/api/shared-playlists/*` | Device remote control, NTP-synced Jam, shared playlists |
| **Admin Dashboard** | `GET /`, `/api/dashboard/{auth/*,overview,config,test-subsonic,scan,discovery/refresh,discovery/users,cache/clear}` | Web admin UI, multi-user discovery overrides, and QR Code |

---

## 3. Taktis Web (`taktis-web`)

- **Multi-Stage Build:**
  - *Stage 1 (`node:20-alpine`):* Exports the static Expo Web bundle (`npx expo export --platform web`).
  - *Stage 2 (`nginx:alpine`):* Serves the static bundle as non-root `nginx` on port `8080` (mapped to `8088` by default).
- **Nginx Configuration:** Gzip compression, security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`), `no-cache` on `index.html`, 1-year immutable caching for static JS/CSS/font/image assets, SPA fallback to `/index.html`, and `/healthz` endpoint.
