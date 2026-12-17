# 04 — Diagnostics, Logs & Troubleshooting

Taktis includes a **local, sanitized diagnostics** system to help troubleshoot network, audio, cache, or Android Auto issues without exposing credentials or sensitive data.

---

## 1. Enabling Verbose Diagnostics Logs

1. Open **Taktis** on your device.
2. Go to **Settings → Diagnostics & Support**.
3. Enable **Verbose diagnostics logging** (`verboseLogging`).
4. Reproduce the issue (e.g. play a track, test server connection, start a Jam session, or connect Android Auto).

> **What is recorded:** The logger (`debugLogger`) keeps an in-memory circular buffer (up to `1,500` lines / `~1 MB`) with timestamps, active mode (Local-Only / Provider / Connected Engine), cache limits, ExoPlayer/Media3 events, and essential HTTP responses.

---

## 2. 1-Tap Sanitized Export (`taktis_diagnostics.log`)

Before sharing or attaching the log file, Taktis automatically runs **sanitization** (`sanitizeLogText`), replacing passwords, API tokens, session keys, query parameters (`p=`, `t=`, `s=`, `password=`, `token=`, `apikey=`), and `Authorization` / `x-taktis-token` headers with `[REDACTED]`.

To export the log:
1. Go to **Settings → Diagnostics & Support**.
2. Tap **Export diagnostics log**.
3. The system share sheet opens with **`taktis_diagnostics.log`** ready to save, email, or attach to an issue.
4. *(Optional)* Use **Clear logs** to reset the buffer after exporting.

---

## 3. Reporting an Issue

You have two official channels for bug reports:

- **Support Email:** Tap **Report an issue** in **Settings → Diagnostics & Support** to open a pre-filled email to `taktis.audio@gmail.com` with your system summary, and attach `taktis_diagnostics.log`.
- **GitHub Issues:** Open an issue using the [Bug Report template](../.github/ISSUE_TEMPLATE/bug_report.yml), including:
  - App version (shown in *Settings → About*) and device model / Android version.
  - Active mode (**Navidrome / Subsonic**, **Jellyfin**, **Local-Only**, or **Web Player**).
  - Exact steps to reproduce the issue.
  - Your attached **`taktis_diagnostics.log`** file.

---

## 4. Common Troubleshooting

### Engine cannot connect to Navidrome / Subsonic
- If both run in Docker on the same host, `localhost` inside `taktis-engine` refers to the container itself, not the host. Use the Docker service name on the same network (e.g. `http://navidrome:4533`), `http://host.docker.internal:4533`, or your NAS LAN IP.
- Verify connectivity from the Web Dashboard (`http://<NAS_HOST>:4536/`) by clicking **Test connection**.

### Local Audio DSP fails to read tracks (`unreadable/failed`)
- By default, **Navidrome** (`ReportRealPath = false`) returns synthetic tag-based paths (e.g. `Artist/Album/01 - Title.mp3`) in the Subsonic `path` field instead of real disk paths.
- Enable `DefaultReportRealPath = true` under `[Subsonic]` in `navidrome.toml` (or set env `ND_SUBSONIC_DEFAULTREPORTREALPATH=true` on Navidrome) and restart Navidrome, and ensure your music library is mounted read-only in `taktis-engine` as `/path/to/music:/music:ro`.

### Quick Connect QR Code doesn't work outside home
- By default, the Dashboard QR uses your browser's current URL. If you connect remotely via VPN or HTTPS Reverse Proxy, enter your VPN/public URL in the **Taktis Engine URL** and **Navidrome / Subsonic URL** fields in the Dashboard before scanning the QR.

### Android Auto doesn't show the library or won't play
- Make sure you opened Taktis at least once after installation so the local SQLite catalog (`SymCatalogDb`) is synced.
- In **Local-Only** mode, Android Auto displays and plays only local tracks indexed on the device (zero network calls are made).

### LAN P2P v2 cannot find the other device
- Verify both devices are on the same Wi-Fi network and that router *AP / Client Isolation* is disabled.
- LAN P2P uses **TCP `4540`** and **UDP `4541`**.
- If **Trusted-Only Mode** is enabled, temporarily disable it to complete one-time PIN pairing, then re-enable it.

### Stuttering audio or high cache usage
- Check your `SimpleCache` cap (`256 MB` – `2 GB`) under **Settings → Storage & Cache**, and clear the streaming cache if a partial file was corrupted during a sudden network drop.
- If you hear a faint click on pause/resume with USB DACs or Bluetooth headphones, set **Micro-Fade** to `80 ms` or `120 ms` in audio settings.
