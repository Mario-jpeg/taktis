# 01 — Docker Installation & Server Configuration

This guide explains how to deploy the **Taktis** stack (`taktis-engine` + `taktis-web`) via Docker on all major NAS and home-server platforms: **CasaOS**, **ZimaOS**, **Portainer**, **Unraid**, **Synology DSM**, **UGREEN NAS (UGOS Pro)**, **TrueNAS Scale**, and **Docker CLI**.

---

## Services & Ports Overview

| Service | Image / Build | Container Port | Default Host Port | Persistent Volume | Role |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`taktis-engine`** | `ghcr.io/mario-jpeg/taktis-engine:latest` (multi-arch `amd64`/`arm64`; local fallback `./engine/Dockerfile`) | `4536` | `4536` | `${TAKTIS_DATA_DIR:-./data}/engine:/app/engine/state` | 3D Engine (175 micro-genres), Infinite Queue, Discovery, Connect/Jam NTP, Web Dashboard & QR |
| **`taktis-web`** | `ghcr.io/mario-jpeg/taktis-web:latest` (multi-arch `amd64`/`arm64`) | `8080` | `8088` | *(stateless)* | Taktis Web Player accessible from desktop/mobile browsers |

> **Note:** Make sure your primary music server (**Navidrome**, **Subsonic**, **OpenSubsonic**, or **Jellyfin/Emby**) is already running and reachable from the `taktis-engine` container (default port `4533` for Navidrome).
>
> **Local Audio DSP (optional):** If you mount your music library read-only into `taktis-engine` (`/path/to/music:/music:ro`), also enable real file paths in **Navidrome** (`DefaultReportRealPath = true` under `[Subsonic]` in `navidrome.toml`, or env `ND_SUBSONIC_DEFAULTREPORTREALPATH=true`) so the Subsonic API returns real disk paths instead of synthetic tag-based paths.

---

## Environment Variables

You can copy `.env.example` to `.env` or enter the variables directly in your orchestrator UI:

| Variable | Default | Description |
| :--- | :--- | :--- |
| `TAKTIS_DATA_DIR` | `./data` | Base host folder for persistent `taktis-engine` data (`${TAKTIS_DATA_DIR}/engine` → `/app/engine/state`). On **CasaOS / ZimaOS**, use e.g. `/DATA/AppData/taktis`. |
| `TAKTIS_WEB_PORT` | `8088` | Host port exposed for the Web Player (`taktis-web`). |
| `TAKTIS_ENGINE_PORT` | `4536` | Host port exposed for `taktis-engine` and the Web Dashboard. |
| `TZ` | `Europe/Rome` | Container timezone (IANA format, e.g. `Europe/Rome`, `UTC`). |
| `SUBSONIC_URL` | `http://host.docker.internal:4533` | Music server URL reachable **from inside** the container (e.g. `http://navidrome:4533` or `http://<NAS_HOST>:4533`). |
| `SUBSONIC_USER` | *(empty)* | Navidrome / Subsonic username. |
| `SUBSONIC_PASS` | *(empty)* | Navidrome / Subsonic password or API token. |
| `TAKTIS_ENGINE_ADMIN_SECRET` | *(empty)* | Optional secret protecting the Web Dashboard and admin endpoints (`/api/dashboard/*`, `/api/admin/*`). If left empty, on first visit to `:4536` you can set the admin password directly in the browser (min 8 chars, stored as `scrypt` hash in `/app/engine/state/admin_auth.json`). |
| `RESET_ADMIN_PASSWORD` | `false` | Set to `true` temporarily to reset `admin_auth.json` on next startup, then set back to `false`. |
| `REMOTE_PROXY_URL` | *(empty)* | Optional user-configured external discovery/proxy URL (BYOS). |
| `LASTFM_API_KEY` | *(empty)* | Optional Last.fm API key for artist tags and Weekly Discovery. |
| `LASTFM_USER` | *(empty)* | Optional default Last.fm username. |
| `LISTENBRAINZ_USER` | *(empty)* | Optional default ListenBrainz username for JSPF weekly playlists. |
| `LISTENBRAINZ_TOKEN` | *(empty)* | Optional ListenBrainz user token. |
| `LISTENBRAINZ_BASE_URL` | `https://api.listenbrainz.org` | ListenBrainz base endpoint (useful for custom instances). |
| `TAKTIS_DISCOVERY_CACHE_MAX_MB` | `4096` | Max size in MB of the `/cache/discoveries` LRU cache (default `4 GB`). |
| `TAKTIS_DISCOVERY_SKIP_DEBOUNCE_MS` | `2500` | Debounce on consecutive rapid skips to protect external rate limits. |
| `TAKTIS_DISCOVERY_PREFETCH_THRESHOLD` | `0.75` | Track progress threshold (`75%`) before pre-fetching a discovery track. |
| `TAKTIS_DISCOVERY_HOURLY_CAP` | `60` | Hourly Discovery fetch cap per user (falls back to `NAS + Cache` when exceeded). |
| `TAKTIS_DISCOVERY_DAILY_CAP` | `200` | Daily Discovery fetch cap per user. |

---

## 1. Docker CLI (Linux / macOS / Windows)

```bash
git clone https://github.com/Mario-jpeg/taktis.git
cd taktis
cp .env.example .env
# Edit .env with your preferred editor
docker compose up -d
```

> **Note:** `docker compose up -d` automatically pulls the multi-architecture prebuilt images (`linux/amd64` and `linux/arm64`) from GitHub Container Registry (`ghcr.io/mario-jpeg/taktis-engine:latest` and `ghcr.io/mario-jpeg/taktis-web:latest`). To build `taktis-engine` locally from source, use `docker compose up -d --build taktis-engine`.

Verify both containers are `healthy`:
```bash
docker compose ps
curl -s http://localhost:4536/health
curl -s http://localhost:8088/healthz
```

To update in the future with prebuilt images:
```bash
docker compose pull
docker compose up -d
```

---

## 2. CasaOS & ZimaOS

The root `docker-compose.yml` already includes `x-casaos` metadata ready for direct import.

1. Open the **CasaOS** or **ZimaOS** dashboard.
2. Go to **App Store → Custom Install** (or **Import Docker Compose**).
3. Paste the contents of `docker-compose.yml` (or select the cloned folder on your NAS).
4. Under **Environment**, set `TAKTIS_DATA_DIR` (e.g. `/DATA/AppData/taktis`), `SUBSONIC_URL`, `SUBSONIC_USER`, `SUBSONIC_PASS`, and optional `TAKTIS_ENGINE_ADMIN_SECRET`.
5. Verify that the `/app/engine/state` bind mount points to your desired persistent folder (e.g. `/DATA/AppData/taktis/engine`).
6. Start the stack: the **Taktis Music** tile opens the Web Player on `http://<NAS_HOST>:8088`.

> **CasaOS / ZimaOS Tip (Dedicated Taktis Engine Tile):**
> The combined stack (`docker-compose.yml`) displays a single tile on the CasaOS home screen for **Taktis Web** (`:8088`). If you want **two separate tiles** (one for *Taktis Web* `:8088` and one for the *Taktis Engine* Dashboard `:4536`), you can also import [`engine/docker-compose.yml`](../engine/docker-compose.yml) as a separate app (exposing the `Taktis Engine` tile with `port_map: "4536"`), or add a manual external link on CasaOS pointing to `http://<NAS_IP>:4536`.

---

## 3. Portainer (Stacks)

1. Open **Portainer → Stacks → Add stack**.
2. Name it `taktis`.
3. Select **Repository** (or **Web editor** using `docker-compose.yml`).
4. In **Environment variables**, add the main variables (`TAKTIS_WEB_PORT`, `TAKTIS_ENGINE_PORT`, `SUBSONIC_URL`, `SUBSONIC_USER`, `SUBSONIC_PASS`, `TAKTIS_ENGINE_ADMIN_SECRET`).
5. Click **Deploy the stack**.
6. Check `taktis-engine` logs to confirm startup on port `4536` completed cleanly.

---

## 4. Unraid

You can deploy Taktis on Unraid using **Docker Compose Manager** (recommended):

1. Install the **Compose Manager** plugin from Community Applications.
2. Create a new stack named `taktis` and copy `docker-compose.yml` into the stack folder.
3. Set `TAKTIS_DATA_DIR=/mnt/user/appdata/taktis` in `.env` (which maps `/mnt/user/appdata/taktis/engine` to `/app/engine/state`), or edit the bind mount directly:
   ```yaml
   volumes:
     - /mnt/user/appdata/taktis/engine:/app/engine/state
   ```
4. Set `SUBSONIC_URL` to your local Navidrome address (e.g. `http://<UNRAID_HOST>:4533`) and click **Compose Up**.

---

## 5. Synology DSM (Container Manager) — No Terminal

The prebuilt `ghcr.io` images (`amd64` and `arm64`) let you install Taktis on Synology DSM from the GUI without SSH:

1. **Prepare the persistent folder:** Open **File Station**, create `/docker/taktis/engine` (for profiles, cache, and configuration) and verify the Docker user/group has read/write permissions.
2. **Create the project:** Open **Container Manager → Project → Create**.
3. Set **Project name:** `taktis` and **Path:** `/docker/taktis`.
4. Under **Source**, choose **Create docker-compose.yml** (or **Upload** [`docker-compose.yml`](../docker-compose.yml)).
5. Set the main environment variables (`TZ`, `SUBSONIC_URL`, `SUBSONIC_USER`, `SUBSONIC_PASS`, `TAKTIS_ENGINE_ADMIN_SECRET`) and `TAKTIS_DATA_DIR=/volume1/docker/taktis`.
6. Click **Next** and **Done** with **Start the project after creation** checked.
7. Container Manager pulls `ghcr.io/mario-jpeg/taktis-engine:latest` and `ghcr.io/mario-jpeg/taktis-web:latest` and starts both services:
   - Web Player: `http://<SYNOLOGY_IP>:8088`
   - Engine Dashboard: `http://<SYNOLOGY_IP>:4536`
8. If the Synology firewall is enabled, allow TCP ports `4536` and `8088` on your LAN (or expose them over HTTPS via **Control Panel → Login Portal → Advanced → Reverse Proxy**).

---

## 6. UGREEN NAS (UGOS Pro Docker) — No Terminal

1. **Prepare the data folder:** Open **Files** in UGOS Pro, go to your Docker folder (e.g. `/volume1/docker`), and create `taktis/engine`.
2. **Open Docker → Project → Create**.
3. Enter **Project name:** `taktis` and select `/volume1/docker/taktis` as the storage path.
4. In the **Compose configuration** editor, click **Import** for [`docker-compose.yml`](../docker-compose.yml) (or paste its contents), point the `taktis-engine` volume to `/volume1/docker/taktis/engine:/app/engine/state`, and fill in `TZ`, `SUBSONIC_URL` (use your NAS LAN IP e.g. `http://192.168.1.50:4533` if `host.docker.internal` is not resolved), `SUBSONIC_USER`, `SUBSONIC_PASS`, and optional `TAKTIS_ENGINE_ADMIN_SECRET`.
5. Click **Deploy / Create** and open:
   - **Taktis Web Player:** `http://<UGREEN_NAS_IP>:8088`
   - **Taktis Engine Dashboard:** `http://<UGREEN_NAS_IP>:4536`

---

## 7. TrueNAS Scale

1. Go to **Apps → Discover Apps → Custom App** (or **Install via YAML** on Electric Eel / Dragonfish+ with native Docker).
2. Paste `docker-compose.yml` and map a persistent ZFS dataset to `/app/engine/state` (e.g. `/mnt/<POOL>/apps/taktis/state`).
3. Set `TZ`, `SUBSONIC_URL`, `SUBSONIC_USER`, `SUBSONIC_PASS`.
4. Update `TAKTIS_WEB_PORT` and `TAKTIS_ENGINE_PORT` if you need custom host ports.

---

## Changing Ports

To move services to different host ports without touching internal container ports:
1. Edit `.env`:
   ```env
   TAKTIS_WEB_PORT=9088
   TAKTIS_ENGINE_PORT=9536
   ```
2. Restart the stack:
   ```bash
   docker compose up -d
   ```

---

## Reverse Proxy & HTTPS

To access **Taktis Web** and **Taktis Engine** securely over HTTPS (public domain or VPN with TLS):

### Nginx Example
```nginx
server {
    listen 443 ssl http2;
    server_name taktis.example.com;

    # TLS certificates...

    location / {
        proxy_pass http://127.0.0.1:8088;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}

server {
    listen 443 ssl http2;
    server_name engine.example.com;

    # TLS certificates...

    location / {
        proxy_pass http://127.0.0.1:4536;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        # Support long-polling / SSE for Connect & Jam
        proxy_read_timeout 120s;
    }
}
```

### Caddy Example
```caddyfile
taktis.example.com {
    reverse_proxy 127.0.0.1:8088
}

engine.example.com {
    reverse_proxy 127.0.0.1:4536
}
```

> **Tip:** If you expose the Engine over a Reverse Proxy, always set `TAKTIS_ENGINE_ADMIN_SECRET` (or configure an admin password in the Web Dashboard on first visit).

---

## Web Dashboard & QR Code Setup

`taktis-engine` includes a built-in **Web Dashboard** at `http://<NAS_HOST>:4536/`:

1. **First-Run Setup:** If `TAKTIS_ENGINE_ADMIN_SECRET` is not set in `.env`, the first visit to `:4536` prompts you to create an administrator password directly in the browser (min 8 characters, stored as `salt` + `scrypt` hash in `/app/engine/state/admin_auth.json`). You can update it anytime from the **Dashboard Admin Password** card inside the Dashboard.
2. **Server & Multi-User External Discovery:** Enter or update your Navidrome/Subsonic URL & credentials, default Last.fm/ListenBrainz credentials, and optional **Per-User Overrides** (mapping each Navidrome username to its own ListenBrainz/Last.fm account). Click **Test connection** to verify and start the initial catalog scan.
3. **Cache & Catalog Status:** Monitor the 3D Atlas, cataloged tracks, and Discovery cache (`/cache/discoveries`), or clear/refresh with one click.
4. **Quick Connect QR (`taktis://connect`):**
   - In the **Quick App Connect (QR Code)** card, verify the Engine URL and Navidrome URL (replacing `localhost` or `host.docker.internal` with the address reachable from your phone).
   - Open **Taktis** on your phone → **Settings → Connection & Server → Taktis Engine 3.0 → Scan QR Code** and point the camera at the screen.
