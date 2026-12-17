<p align="center">
  <img src="assets/logo.png" alt="Taktis Logo" width="128" />
</p>

<h1 align="center">Taktis</h1>

<p align="center">
  <strong>Self-hosted Hi-Fi music player for Android, Android Auto &amp; Web, paired with a 3D micro-genre discovery engine.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Version-v2.0.0-E11D48?style=flat-square" alt="Version v2.0.0" />
  <img src="https://img.shields.io/badge/Android-Media3%20%7C%20Android%20Auto-3DDC84?style=flat-square&logo=android&logoColor=white" alt="Android" />
  <img src="https://img.shields.io/badge/Web-Expo%20Web%20%2B%20Nginx-009639?style=flat-square&logo=nginx&logoColor=white" alt="Web" />
  <img src="https://img.shields.io/badge/Docker-taktis--engine%20%2B%20taktis--web-2496ED?style=flat-square&logo=docker&logoColor=white" alt="Docker" />
  <img src="https://img.shields.io/badge/License-Apache%202.0-blue?style=flat-square" alt="License: Apache 2.0" />
  <a href="https://discord.gg/u92VrPhbQ"><img src="https://img.shields.io/badge/Discord-Join%20Community-5865F2?style=flat-square&logo=discord&logoColor=white" alt="Join Taktis Discord" /></a>
  <a href="https://ko-fi.com/taktis"><img src="https://img.shields.io/badge/Ko--fi-Support%20Taktis-FF5E5B?style=flat-square&logo=ko-fi&logoColor=white" alt="Support Taktis on Ko-fi" /></a>
</p>

<p align="center">
  <a href="docs/README_IT.md">🇮🇹 Leggi la documentazione in Italiano</a> •
  <a href="docs/01-installation-docker.md">🐳 Docker Installation</a> •
  <a href="docs/02-user-guide.md">📖 User Guide</a> •
  <a href="docs/03-architecture-and-engine.md">🧠 Architecture &amp; Engine</a> •
  <a href="docs/04-troubleshooting-and-logs.md">🛠️ Troubleshooting</a>
</p>

---

## Why Taktis?

Born as a personal solo-developer project built around my own Navidrome library and shared with the self-hosted community, Taktis is designed for listeners who own their music library and want **audiophile-grade playback**, **zero telemetry**, and **intelligent, coherent queues** without giving up convenience:

- **Hi-Fi Audio & Native Kotlin DSP:** Built on AndroidX Media3 (`ExoPlayer` + `MediaLibraryService`) with gapless playback, **10-band Equalizer** (`DynamicsProcessing` with legacy fallback), **Pre-Amp (`-12 dB` to `+12 dB`)**, **ReplayGain 2.0**, **L/R Stereo Balance**, **Mono Downmix**, configurable **Crossfade (`0–10s`)**, anti-click **Micro-Fade (`Off / 80 / 120 / 150 ms`)**, playback speed (`0.2x–4.0x`), **Synchronized LRC Lyrics** (NAS + LRCLIB with tap-to-seek), and full **Android Auto** support.
- **3D Infinite Queue (`taktis-engine` 3.0):** Pure Node.js 20 microservice (zero npm dependencies) powered by a **175-micro-genre 3D Atlas**, multiplicative veto scoring, *Bridge & Drift* transitions, and anti-repeat protection. *No heavy GPU or waveform audio scanning required:* it builds per-track passports in background from ID3 tags, MusicBrainz, Last.fm, and Deezer metadata **without ever modifying your audio files**, generating queues in milliseconds on any NAS or Raspberry Pi. Scrobbling is handled natively via your Navidrome/Jellyfin server (compatible with Last.fm, ListenBrainz, Maloja, or Multi-Scrobbler).
- **Discovery Modes:** Rediscover forgotten tracks inside your own NAS library, enjoy **Weekly Discovery** playlists (ListenBrainz / Last.fm), and let the Infinite Queue blend your library with curated discovery slots.
- **Connect, Jam & LAN P2P v2:**
  - **With NAS / Engine:** Full-App Mirror remote control, physical volume sync, **Taktis Jam** with 3-ping NTP `Auto-Sync`, 1-click Host EQ copy, and consent-based playlist sharing.
  - **Without NAS (LAN P2P v2):** Direct device-to-device Wi-Fi control & Jam over local ports `4540/4541` with 1-time PIN pairing, **256-bit Trusted Devices**, and **Trusted-Only Mode** for untrusted networks.
  - **Casting:** Google Cast and UPnP / DLNA speakers & TVs.
- **100% Local-Only Mode + On-Device 3D Infinite Queue:** One-tap isolation (`localOnlySuspended`) that blocks all outbound NAS, Engine, and Connect/Jam traffic while playing local device files via Android `MediaStore` / folder picker — complete with a built-in **on-device 3D Matrix queue generator** (175 micro-genres, era protection, and local Bridge & Drift) that works completely offline.
- **Deep Personalization:** Accent & dynamic cover-art themes, right-handed or left-handed layout with dedicated fast A–Z scrollbar, and theme-synced app icons.
- **Controlled Audio & Art Cache:** Native Media3 `SimpleCache` with configurable cap (`256 MB`, `512 MB`, `1 GB`, `2 GB`), automatic cleanup, and **Offline Smart-Sync** over Wi-Fi.
- **Docker Web Player & Engine Dashboard:** Run `taktis-web` (`8088`) and `taktis-engine` (`4536`) with persistent Docker volumes (`taktis_engine_state`) and a built-in Engine Web Dashboard featuring **Quick Connect QR codes**.
- **Automatic Multi-Language (7 Languages):** English, Italian, Spanish, German, Chinese, Japanese, and Russian with CLDR plural rules.
- **Platform Support:** Currently **Android (7+)**, **Android Auto**, and **Docker Web** (`taktis-web`). An **iOS / CarPlay** port is not available yet (considered for a future phase after Android & Web stabilization).
  > **Android Auto Note (Sideloaded APK):** Android Auto hides apps installed outside the Play Store by default. To enable Taktis in your car, open **Android Auto Settings** on your phone → tap **Version** 10 times to enable Developer Mode → open the `⋮` menu → **Developer settings** → check **Unknown sources**.

---

## Screenshots

<table>
  <tr>
    <td align="center"><strong>Mobile Home</strong><br/><img src="assets/screenshots/mobile-home.jpg" width="210" alt="Mobile Home" /></td>
    <td align="center"><strong>Full Player</strong><br/><img src="assets/screenshots/mobile-player.jpg" width="210" alt="Full Player" /></td>
    <td align="center"><strong>3D Continuous Queue</strong><br/><img src="assets/screenshots/mobile-queue.jpg" width="210" alt="Continuous Queue" /></td>
    <td align="center"><strong>10-Band Hardware EQ</strong><br/><img src="assets/screenshots/mobile-eq.jpg" width="210" alt="10-Band EQ" /></td>
  </tr>
  <tr>
    <td align="center"><strong>Weekly Exploration</strong><br/><img src="assets/screenshots/mobile-weekly.jpg" width="210" alt="Weekly Exploration" /></td>
    <td align="center"><strong>Connect &amp; Devices</strong><br/><img src="assets/screenshots/mobile-devices.jpg" width="210" alt="Connect &amp; Devices" /></td>
    <td align="center"><strong>Taktis Jam</strong><br/><img src="assets/screenshots/mobile-jam.jpg" width="210" alt="Taktis Jam" /></td>
    <td align="center"></td>
  </tr>
</table>

<p align="center">
  <strong>Taktis Web Player (<code>:8088</code>)</strong><br/>
  <img src="assets/screenshots/taktis-web.jpg" width="760" alt="Taktis Web Player" />
</p>
<p align="center">
  <strong>Taktis Engine 3.0 Dashboard &amp; Quick Connect QR (<code>:4536</code>)</strong><br/>
  <img src="assets/screenshots/engine-dashboard.jpg" width="760" alt="Taktis Engine 3.0 Dashboard" />
</p>

---

## Quick Start (3 Scenarios)

### Scenario 1: Smartphone Only (Local-Only Mode)
No server, no NAS, no network required.
1. Install and open **Taktis** on Android.
2. In the onboarding flow (or **Settings → Connection & Server**), select **Local-Only (No NAS)**.
3. Grant audio storage permission (`READ_MEDIA_AUDIO`) or pick your local music folder.
4. Taktis indexes your local tracks into its SQLite catalog and enforces zero remote network traffic.

### Scenario 2: Smartphone + Navidrome / Subsonic / Jellyfin
Already running Navidrome, Subsonic, OpenSubsonic, or Jellyfin/Emby?
1. Open **Settings → Connection & Server**.
2. Enter your server **Host** (e.g., `<NAS_HOST>` or `music.example.com`) and **Port** (default `4533` for Navidrome), plus your username and password/token.
3. *(Optional)* Configure a **Remote / VPN URL** for automatic LAN ↔ VPN/HTTPS failover.
4. Tap **Test & Save** — your library, playlists, favorites, and Android Auto browse tree sync immediately.

### Scenario 3: Full Ecosystem with Docker (`taktis-engine` + `taktis-web`)
Deploy the complete self-hosted stack on your NAS or home server:

```bash
git clone https://github.com/Mario-jpeg/taktis.git
cd taktis
cp .env.example .env
# Edit .env with your SUBSONIC_URL, SUBSONIC_USER, SUBSONIC_PASS, and optional TAKTIS_ENGINE_ADMIN_SECRET
docker compose up -d
```

> **Note:** `taktis-engine` is open-source (built from `./engine` or pulled from `ghcr.io/mario-jpeg/taktis-engine:latest`), while `taktis-web` is distributed as an official precompiled Docker image (`ghcr.io/mario-jpeg/taktis-web:latest`).
>
> **Local Audio DSP (optional):** If you mount your music folder read-only into `taktis-engine` (`/path/to/music:/music:ro`), enable `DefaultReportRealPath = true` under `[Subsonic]` in Navidrome's `navidrome.toml` (or env `ND_SUBSONIC_DEFAULTREPORTREALPATH=true`) so the Subsonic API returns real disk paths.

- **Taktis Web Player:** `http://<NAS_HOST>:8088`
- **Taktis Engine 3.0 & Web Dashboard:** `http://<NAS_HOST>:4536`
- Open the Engine Dashboard on `:4536`: on first launch (unless `TAKTIS_ENGINE_ADMIN_SECRET` is already set in `.env`), you'll be guided to set an administrator password directly in the browser (stored securely with `scrypt` in `/app/engine/state/admin_auth.json`). Then scan the **Quick Connect QR Code** from the Taktis mobile app, and you're connected.

For platform-specific guides (**CasaOS**, **ZimaOS**, **Portainer**, **Unraid**, **Synology DSM**, **TrueNAS Scale**, **Reverse Proxy HTTPS**), see [docs/01-installation-docker.md](docs/01-installation-docker.md).

---

## Documentation

| Guide | Description |
| :--- | :--- |
| [01 — Docker Installation](docs/01-installation-docker.md) | CasaOS, ZimaOS, Portainer, Unraid, Synology DSM, TrueNAS Scale, Docker CLI, env vars, HTTPS Reverse Proxy, Engine Dashboard & QR setup. |
| [02 — User Guide](docs/02-user-guide.md) | Every screen and button explained: Home, Favorites, NAS vs Weekly Discovery, Infinite Queue, Player controls, Jam & Devices (NAS vs LAN P2P), Personalization, Cache & Local-Only. |
| [03 — Architecture & Engine](docs/03-architecture-and-engine.md) | Taktis Mobile (Expo + Media3 + Kotlin DSP), `taktis-engine` 3.0 (175-micro-genre 3D Atlas, multiplicative scoring, Bridge & Drift, DiscoveryGuard, LRU cache, REST API), and `taktis-web`. |
| [04 — Troubleshooting & Logs](docs/04-troubleshooting-and-logs.md) | Enabling verbose diagnostics, 1-tap sanitized `taktis_diagnostics.log` export, and reporting issues effectively. |
| [Privacy Policy](PRIVACY.md) | Zero telemetry, Android permissions breakdown, Keystore encryption, and Local-Only guarantees. |

---

## Community, Support & License

- **Discord Community (Support, Bugs & Ideas):** [Join the Taktis Discord](https://discord.gg/u92VrPhbQ) (`discord.gg/u92VrPhbQ`) — chat with other self-hosters, report Android/Docker bugs quickly, and suggest features.
- **Instagram (Demos, Guides & Updates):** [@taktis.audio](https://www.instagram.com/taktis.audio/) — follow for feature walkthroughs, app usage videos, and release announcements.
- **Support & Bug Reports Email:** [Taktis.audio@gmail.com](mailto:Taktis.audio@gmail.com) *(default destination for in-app diagnostics reports; see [04 — Troubleshooting & Logs](docs/04-troubleshooting-and-logs.md) for how to export `taktis_diagnostics.log`)*.
- **Issues, Feedback & Feature Requests:** Your feedback helps make Taktis better! If you spot a bug, have an idea, or want to suggest UI/UX improvements, please open an issue using our [GitHub Issue Templates](.github/ISSUE_TEMPLATE/) (attach `taktis_diagnostics.log` for bugs) or write directly to [Taktis.audio@gmail.com](mailto:Taktis.audio@gmail.com).
- **Support the Project:** [![Ko-fi](https://img.shields.io/badge/Ko--fi-Support%20Taktis-FF5E5B?style=flat-square&logo=ko-fi&logoColor=white)](https://ko-fi.com/taktis) ([ko-fi.com/taktis](https://ko-fi.com/taktis))
- **License & Distribution Model:**
  - **Open-Source (Apache 2.0):** **Taktis Engine (`engine/`)**, **Docker stack (`docker-compose.yml`)**, and **Documentation (`docs/`)** are open-source under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for third-party attributions.
  - **Closed-Source Official Binaries:** **Taktis Mobile (Android / Android Auto)** and **Taktis Web Client (`taktis-web`)** are proprietary and distributed exclusively as official compiled binaries (signed APK with SHA-256 checksums via [GitHub Releases](https://github.com/Mario-jpeg/taktis/releases) — Obtainium-compatible — and prebuilt Docker image `ghcr.io/mario-jpeg/taktis-web:latest` on GHCR). Keeping the clients closed-source protects official signed builds from unauthorized clones while keeping the recommendation engine, metadata pipeline, and Docker stack 100% auditable under Apache 2.0.
  - **BYOS Disclaimer:** Taktis does not host, provide, or distribute any audio files. Users are solely responsible for the self-hosted media servers and local libraries they connect.

## Known Issues (`4.0.0`, rinviati a `4.0.1`)

- **Fallback `?q=reggaeton` su scene piccole:** sulle scene con pochi brani, il fallback testuale di Deezer può pescare brani da compilation/kids.
- **Assenza header `Accept-Language` su Deezer:** alcuni titoli Discovery arrivano localizzati nella lingua dell'IP (es. francese).
- **Falsi `scene=latin` / brani ponte:** alcuni brani ponte (es. *212*, *Je So' Pazzo*) vengono classificati erroneamente in `scene=latin` o su quartetti generici (`alt-rock/indie-pop`, `hip-hop-classic/jazz-rap`).
- **Fallback oltre `maxDiscPerArtist`:** in alcuni casi il fallback può superare il limite `maxDiscPerArtist` in Discovery.
- **Passaporti orfani:** i passaporti orfani (es. 10 tracce rimosse) non vengono potati automaticamente durante delete/sync dal NAS.
- **`source` non persistito:** il campo `source` non viene persistito in `discovery_cache.json`.
