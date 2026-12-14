# 02 — Complete User Guide

This guide covers every screen, button, and feature of **Taktis** (Android, Tablet Landscape, Android Auto, and Web Player).

---

## 1. Home

The **Home** screen gives you quick access to your library and discovery feeds:

- **Top Filter Pills:** Filter Home between `All`, `Library`, and `Discoveries` (hidden automatically in Local-Only mode).
- **Quick Grid:**
  - The top-left tile is always **Liked Songs** (heart icon with dynamic gradient), followed by your most recent playlists and albums.
- **Quick Mixes (`MixCards`):** One-tap **Track Mix** and **Album Mix** buttons powered by your listening history and the 3D recommendation engine.
- **NAS Discoveries vs Weekly Discovery:**
  - **Discover something new (NAS):** A carousel built purely from your personal library (Navidrome / Subsonic / Jellyfin) to **rediscover forgotten or least-played tracks and albums** without leaving your NAS.
  - **Weekly Discovery:** Weekly playlists fetched by `taktis-engine` from **ListenBrainz** (JSPF) and **Last.fm** (including per-user overrides for multi-user Navidrome setups), matched against your library. Behaves like a normal playlist with **Play**, **Shuffle**, **Save as playlist** (saved with the week-start date), swipeable rows, and heart/favorite toggles.
- **Recently Added & Most Played:** Toggleable between **Albums** and **Tracks**, with a *See all* button to open the full grid/list.

---

## 2. Liked Songs

- Tap the **Heart** icon on any track from the Player, lists, or context menu (`...`).
- Opening **Liked Songs** from Home or Library shows all your favorites, synced in real time with Navidrome / Subsonic / Jellyfin.
- In **Local-Only** mode, favorites are stored locally on the device.

---

## 3. Library & Search

- **Library:** Organized into reorderable sections (**Playlists**, **Dynamic Playlists**, **Artists**, **Albums**, **Tracks**).
  - **Dynamic Playlists:** Combinable rule-based playlists by Genre, Artist, Decade or exact Year, Duration, Play Count, Favorites Only, Lossless Only (FLAC/WAV), Offline Only, Sort Order, and Track Limit.
  - **Filters & A–Z Scrollbar:** Fast alphabetical side scrollbar (configurable on the right or left for one-handed ergonomics) plus year/decade filters.
- **Search:** Instant search across tracks, albums, and artists + **BPM Finder** (via `taktis-engine` `/api/bpm`) to find tracks with matching tempo.

---

## 4. Infinite Queue & Discovery

Taktis cleanly separates manual additions from automatic recommendations:
- **User Queue (`userQueue`):** Tracks you queue manually (*Play next*, *Add to queue*) always play first.
- **Infinite Queue (`autoplayQueue`):** When the queue runs low, `taktis-engine` (or the built-in offline 3D fallback when disconnected) generates a coherent sequence using the 175-micro-genre 3D Atlas, preserving sonic, BPM, era, and genre continuity while avoiding recent repeats (300-track session anti-repeat registry and artist cooldowns).
- **Regenerate Queue / Discovery:** Tap the **Regenerate** button (`refresh` icon) or toggle **Discovery** (`sparkles` icon) in the Player/Queue to rebuild the Infinite Queue from the current track.

---

## 5. The Player: Controls & Buttons

### Top Bar & Artwork
- **Down Arrow / Swipe Down:** Minimizes the Player into the persistent Mini Player.
- **Source & Codec Badge (e.g. `FLAC · 960 kbps` / `CACHE` / `LOCAL`):** Shows format, real bitrate, and stream origin; tap for technical details or quality options.
- **Heart:** Adds or removes the track from Favorites.

### Progress Bar & Transport
- **Waveform Scrubber:** Interactive waveform progress bar for precise seeking.
- **Speed Badge (e.g. `1.0x`):** Opens the smooth playback speed selector (`0.2x` to `4.0x`).
- **Shuffle:** Toggles shuffle playback (including Smart Shuffle on playlists).
- **Previous / Play-Pause / Next:** Main transport controls. *Tip:* **long-press Play/Pause** to **Stop** playback and clear the active playback state.
- **Repeat:** Cycles between `Off`, `Repeat all`, and `Repeat one`.

### Bottom Toolbar
1. **Sleep Timer (Moon 🌙):** Auto-stop after N minutes or at **End of track**.
2. **Devices & Jam (Devices Icon 📱):** Opens **Connect, Jam, LAN P2P, Google Cast, and DLNA**. A colored dot indicates an active session.
3. **Queue (Center Chevron `⌃⌃` + count badge):** Opens the queue drawer with drag-and-drop reordering and *Save as playlist*.
4. **Regenerate Queue (Refresh Icon 🔄):** Rebuilds the Infinite Queue on the fly from the current track.
5. **Equalizer & DSP (Sliders):** Opens the 10-band Hardware Equalizer, Pre-Amp, L/R Balance, Mono Downmix, and presets.
6. **Lyrics Pill (bottom):** Opens synchronized LRC lyrics (from LRCLIB or NAS) with smooth auto-scroll, **tap-to-seek** (tap any line to jump there), and time-offset adjustment.

### Android Auto (Sideloaded APK Setup)
Because Taktis is distributed as a signed APK from GitHub Releases / Obtainium (outside the Google Play Store), Android Auto hides it by default until you enable sideloaded apps:
1. On your Android phone, open **Settings → Connected devices → Connection preferences → Android Auto** (or search *Android Auto* in Settings).
2. Scroll to the bottom and tap **Version** 10 times until Developer Mode is enabled.
3. Tap the `⋮` menu in the top-right → **Developer settings** → enable **Unknown sources**.
4. Reconnect to your car: Taktis will appear in the Android Auto launcher with full library browsing (Recent, Favorites, Playlists, Local) and steering-wheel controls.

---

## 6. Jam & Devices: NAS Mode vs LAN P2P Mode

From **Devices & Jam** you can link multiple devices in three ways:

### A. NAS / Engine Mode (`taktis-engine` `:4536`)
Requires devices to point to the same `taktis-engine`:
- **Taktis Connect (Remote Control):** Lists active devices on your account. Selecting one enters **Full-App Mirror** mode: remote play/pause/seek/queue control and physical volume key synchronization.
- **Taktis Jam (Group Listening):**
  - The **Host** starts a Jam and shares a code or **QR Code**.
  - **Guests** join by scanning the QR or entering the code.
  - Synchronization uses **3-ping NTP calibration (`Auto-Sync` on `/api/time`)** to compensate for network latency.
  - Includes **1-tap Host EQ Copy** and **consent-based Playlist Sharing** between Host and Guests.

### B. LAN P2P v2 Mode (No NAS Required)
Works **directly over local Wi-Fi** with zero NAS or Engine (TCP port `4540` + UDP discovery `4541`):
- Ideal when traveling or playing local files across two phones/tablets.
- **Secure Pairing:** One device starts the local LAN server; the other discovers or pairs via a **one-time PIN**, exchanging a **256-bit cryptographic token** stored in **Trusted Devices**.
- **Trusted-Only Mode:** On shared or public Wi-Fi networks, blocks any device that has not already been paired.
- Supports **Full-App Mirror**, **LAN P2P Jam**, and automatic disconnect detection. Activating **Local-Only** mode automatically isolates and stops the LAN P2P server.

### C. Google Cast & UPnP / DLNA
- **Google Cast:** Automatic discovery (`MediaRouter` + Android `NsdManager` fallback) for Chromecast and Google TV.
- **UPnP / DLNA:** Local SSDP scan to stream audio to compatible Hi-Fi speakers, network amplifiers, and Smart TVs.

---

## 7. Personalization

Under **Settings → Appearance & Behavior**:
- **Themes & Accents:** Choose color presets for UI accents and source badges.
- **Dynamic Cover Theme:** Automatically extracts dominant colors from the current track's artwork to theme the Player.
- **Right-Handed / Left-Handed Layout:** Moves the **A–Z Fast Scrollbar** (`FloatingFastScrollbar`) and side controls to the right or left for comfortable one-handed use.
- **Crossfade & Transitions:**
  - **Crossfade (`0–10 seconds`):** Smooth overlap between the end of one track and the start of the next.
  - **Anti-Click Micro-Fade (`Off / 80 / 120 / 150 ms`):** Smooth ramp on pause/resume to prevent DAC clicks.
- **App Icons:** Switch the Android launcher icon manually or enable automatic sync with your accent color.

---

## 8. Controlled Audio & Art Cache, Smart-Sync & Local-Only

### Streaming Cache (Media3 `SimpleCache`)
Under **Settings → Storage & Cache**:
- Set the progressive audio cache cap: **`256 MB`**, **`512 MB`** (default), **`1 GB`**, or **`2 GB`**.
- Streamed tracks are cached progressively during playback without duplicate downloads. When the cap is reached, older segments are evicted automatically (LRU), with separate buttons to clear audio cache or cover art cache.

### Offline Smart-Sync
- Mark playlists or Liked Songs with **Keep offline on Wi-Fi**: Taktis automatically downloads newly added tracks only while connected to Wi-Fi.

### Local-Only Mode (`localOnlySuspended`)
- Can be enabled from onboarding or **Settings → Connection & Server**.
- Completely suspends all outbound network traffic to NAS, Engine, Connect/Jam, and external services while preserving saved credentials for when you reconnect.
- Indexes local device audio files via Android `MediaStore` or folder picker (SAF) and keeps the local 3D Infinite Queue, DSP, Equalizer, and **Android Auto** working 100% offline.
