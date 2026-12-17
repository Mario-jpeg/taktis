<p align="center">
  <img src="../assets/logo.png" alt="Logo Taktis" width="128" />
</p>

<h1 align="center">Taktis — Documentazione Italiana</h1>

<p align="center">
  <strong>Player musicale Hi-Fi self-hosted per Android, Android Auto &amp; Web, abbinato a un motore di raccomandazione 3D a 175 micro-generi.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Versione-v2.0.0-E53935?style=flat-square" alt="Versione v2.0.0" />
  <img src="https://img.shields.io/badge/Android-Media3%20%7C%20Android%20Auto-3DDC84?style=flat-square&logo=android&logoColor=white" alt="Android" />
  <img src="https://img.shields.io/badge/Web-Expo%20Web%20%2B%20Nginx-009639?style=flat-square&logo=nginx&logoColor=white" alt="Web" />
  <img src="https://img.shields.io/badge/Docker-taktis--engine%20%2B%20taktis--web-2496ED?style=flat-square&logo=docker&logoColor=white" alt="Docker" />
  <img src="https://img.shields.io/badge/Licenza-Apache%202.0-blue?style=flat-square" alt="Licenza: Apache 2.0" />
  <a href="https://ko-fi.com/taktis"><img src="https://img.shields.io/badge/Ko--fi-Supporta%20Taktis-FF5E5B?style=flat-square&logo=kofi&logoColor=white" alt="Supporta Taktis su Ko-fi" /></a>
</p>

<p align="center">
  <a href="../README.md">🇬🇧 English README</a> •
  <a href="01-installation-docker.md">🐳 Installazione Docker</a> •
  <a href="02-user-guide.md">📖 Guida Utente</a> •
  <a href="03-architecture-and-engine.md">🧠 Architettura &amp; Engine</a> •
  <a href="04-troubleshooting-and-logs.md">🛠️ Diagnostica &amp; Log</a>
</p>

---

## Perché Taktis?

Nato come progetto personale sviluppato in autonomia per la mia libreria Navidrome e condiviso con la community self-hosted, Taktis è pensato per chi possiede la propria musica e desidera **qualità audio Hi-Fi**, **zero telemetria** e **code intelligenti e coerenti** senza rinunciare alla comodità:

- **Audio Hi-Fi & DSP Nativo Kotlin:** Basato su AndroidX Media3 (`ExoPlayer` + `MediaLibraryService`) con riproduzione gapless, **Equalizzatore a 10 bande** (`DynamicsProcessing` con fallback legacy automatico), **Pre-Amp (`-12 dB` / `+12 dB`)**, **ReplayGain 2.0**, **Bilanciamento L/R**, **Modalità Mono**, **Crossfade (`0–10s`)**, **Micro-Fade anti-click (`Off / 80 / 120 / 150 ms`)**, velocità (`0.2x–4.0x`), **Testi Sincronizzati LRC** (NAS + LRCLIB con tap-to-seek) e supporto completo **Android Auto**.
- **Coda Infinita 3D (`taktis-engine` 3.0):** Microservizio Node.js 20 puro (zero dipendenze npm) basato su un **Atlante 3D di 175 micro-generi**, formula di scoring moltiplicativo, transizioni *Bridge & Drift* e registro anti-ripetizione. *Nessuna scansione audio/GPU pesante:* costruisce passaporti per singola traccia in background da tag ID3, MusicBrainz, Last.fm e Deezer **senza mai modificare i tuoi file audio**, girando in millisecondi su qualsiasi NAS o Raspberry Pi. Lo scrobbling passa nativamente dal tuo server Navidrome/Jellyfin (compatibile con Last.fm, ListenBrainz, Maloja o Multi-Scrobbler).
- **Modalità Scoperte:** Riscopri i brani meno ascoltati della tua libreria NAS, esplora le **Scoperte Settimanali** (ListenBrainz / Last.fm) e lascia che la Coda Infinita integri brani di scoperta coerenti con ciò che stai ascoltando.
- **Jam & Controllo Dispositivi (con NAS o senza NAS):**
  - **Con NAS / Engine:** Telecomando *Full-App Mirror* con sincronizzazione tasti volume fisici, **Taktis Jam** con calibrazione NTP `Auto-Sync` a 3 ping, copia EQ dell'Host in 1 tap e condivisione playlist su consenso.
  - **Senza NAS (LAN P2P v2):** Controllo diretto e Jam su rete Wi-Fi locale (porte `4540/4541`) con pairing tramite PIN monouso, **Dispositivi Fidati a 256-bit** e **Modalità Solo Fidati** per reti condivise.
  - **Casting:** Supporto Google Cast e speaker/TV UPnP / DLNA.
- **Modalità Solo Locale (`localOnlySuspended`) + Coda Infinita On-Device:** Isolamento totale in un tap che blocca qualsiasi traffico verso NAS, Engine e Connect/Jam e riproduce i file locali tramite `MediaStore` o selettore cartelle — con **motore 3D locale integrato** (175 micro-generi, protezione annata e Bridge & Drift locale) completamente offline.
- **Personalizzazione Spinta:** Temi e accenti cromatici, **Temi Dinamici** estratti dalla copertina del brano, layout **Destrorso / Mancino** con scrollbar rapida A–Z dedicata sul lato scelto, e icone app sincronizzabili con il tema.
- **Cache Controllata Audio & Copertine:** `SimpleCache` nativa Media3 con limite configurabile (`256 MB`, `512 MB`, `1 GB`, `2 GB`), pulizia automatica e **Smart-Sync Offline** su Wi-Fi.
- **Web Player Docker & Dashboard Engine:** Stack Docker con `taktis-web` (`8088`) e `taktis-engine` (`4536`) con volume persistente (`taktis_engine_state`) e Dashboard Web integrata con **QR Code di connessione rapida**.
- **Multilingua Automatico (7 Lingue):** Italiano, Inglese, Spagnolo, Tedesco, Cinese, Giapponese e Russo con gestione plurali CLDR.
- **Piattaforme Supportate:** Attualmente **Android (7+)**, **Android Auto** e **Web Docker** (`taktis-web`). Un eventuale porting **iOS / CarPlay** non è ancora disponibile (valutato per una fase futura dopo il consolidamento di Android e Web).
  > **Nota Android Auto (APK da GitHub/Obtainium):** Android Auto nasconde di default le app installate fuori dal Play Store. Per abilitare Taktis in auto: apri **Impostazioni Android Auto** sul telefono → tocca **Versione** 10 volte per attivare la Modalità Sviluppatore → menu `⋮` → **Impostazioni sviluppatore** → spunta **Origini sconosciute**.

---

## Quick Start (3 Scenari)

### Scenario 1: Solo Smartphone (Modalità Solo Locale)
Nessun server, nessun NAS, nessuna connessione richiesta.
1. Installa e apri **Taktis** su Android.
2. Nella guida iniziale (oppure in **Impostazioni → Connessione & Server**), scegli **Solo Locale (Senza NAS)**.
3. Concedi il permesso ai file audio (`READ_MEDIA_AUDIO`) o seleziona la cartella musicale sul dispositivo.
4. Taktis indicizza i brani nel database SQLite locale e garantisce zero traffico di rete verso l'esterno.

### Scenario 2: Smartphone + Navidrome / Server Subsonic / Jellyfin
Hai già un server Navidrome, Subsonic, OpenSubsonic o Jellyfin/Emby?
1. Apri **Impostazioni → Connessione & Server**.
2. Compila i campi **Host** (es. `<NAS_HOST>` o `music.example.com`) e **Porta** (default `4533` per Navidrome), insieme a username e password/token.
3. *(Opzionale)* Configura un **URL Remoto / VPN** per il failover automatico tra rete locale e connessione esterna.
4. Tocca **Testa e Salva**: libreria, playlist, preferiti e albero Android Auto saranno subito pronti.

### Scenario 3: Ecosistema Completo con Docker (`taktis-engine` + `taktis-web`)
Avvia l'intero stack self-hosted sul tuo NAS o server domestico:

```bash
git clone https://github.com/Mario-jpeg/taktis.git
cd taktis
cp .env.example .env
# Modifica .env inserendo SUBSONIC_URL, SUBSONIC_USER, SUBSONIC_PASS e l'eventuale TAKTIS_ENGINE_ADMIN_SECRET
docker compose up -d
```

> **Nota:** `taktis-engine` è open-source (compilabile da `./engine` o scaricabile da `ghcr.io/mario-jpeg/taktis-engine:latest`), mentre `taktis-web` è distribuito come immagine Docker ufficiale precompilata (`ghcr.io/mario-jpeg/taktis-web:latest`).
>
> **Local Audio DSP (opzionale):** Se monti la tua libreria musicale in sola lettura in `taktis-engine` (`/path/to/music:/music:ro`), abilita `DefaultReportRealPath = true` sotto `[Subsonic]` in `navidrome.toml` (oppure la variabile `ND_SUBSONIC_DEFAULTREPORTREALPATH=true`) così Navidrome espone i percorsi reali su disco invece di quelli sintetici.

- **Taktis Web Player:** `http://<NAS_HOST>:8088`
- **Taktis Engine 3.0 & Dashboard Web:** `http://<NAS_HOST>:4536`
- Apri la Dashboard dell'Engine, scansiona il **QR Code di Connessione Rapida** dall'app mobile Taktis e sei subito operativo.

Per le guide dettagliate su **CasaOS**, **ZimaOS**, **Portainer**, **Unraid**, **Synology DSM**, **TrueNAS Scale** e **Reverse Proxy HTTPS**, consulta [01-installation-docker.md](01-installation-docker.md).

---

## Indice della Documentazione

| Guida | Contenuto |
| :--- | :--- |
| [01 — Installazione Docker](01-installation-docker.md) | CasaOS, ZimaOS, Portainer, Unraid, Synology DSM, TrueNAS Scale, Docker CLI, variabili d'ambiente, Reverse Proxy HTTPS, Dashboard Engine & QR Code. |
| [02 — Guida Utente](02-user-guide.md) | Spiegazione di ogni schermata e tasto: Home, Preferiti, Scoperte NAS vs Settimanali, Coda Infinita, pulsanti Player, Jam & Dispositivi (NAS vs LAN P2P), Personalizzazione, Cache & Solo Locale. |
| [03 — Architettura & Engine](03-architecture-and-engine.md) | Architettura Taktis Mobile (Expo + Media3 + DSP Kotlin), `taktis-engine` 3.0 (Atlante 3D 175 micro-generi, scoring moltiplicativo, Bridge & Drift, DiscoveryGuard, cache LRU, API REST) e `taktis-web`. |
| [04 — Diagnostica & Log](04-troubleshooting-and-logs.md) | Attivazione log verbosi, esportazione sanitizzata `taktis_diagnostics.log` in 1 tap e apertura segnalazioni utili. |
| [Informativa Privacy](../PRIVACY.md) | Zero telemetria, dettaglio permessi Android, cifratura Keystore e garanzie Solo Locale. |

---

## Supporto, Community & Licenza

- **Community Discord (Supporto, Bug & Idee):** [Entra nel Discord di Taktis](https://discord.gg/u92VrPhbQ) (`discord.gg/u92VrPhbQ`) — supporto rapido su Docker/Android, segnalazione bug e nuove proposte.
- **Instagram (Video, Guide & Aggiornamenti):** [@taktis.audio](https://www.instagram.com/taktis.audio/) — video dimostrativi sul funzionamento dell'app, novità e aggiornamenti.
- **Email di Supporto & Segnalazioni:** [Taktis.audio@gmail.com](mailto:Taktis.audio@gmail.com) *(destinazione predefinita per l'invio diagnostica dall'app; vedi [04 — Diagnostica & Log](04-troubleshooting-and-logs.md) per esportare `taktis_diagnostics.log`)*.
- **Segnalazioni, Feedback & Idee:** Il tuo feedback è fondamentale per migliorare Taktis! Se trovi un bug, hai un suggerimento o vuoi proporre nuove funzioni, apri una segnalazione con i [GitHub Issue Templates](../.github/ISSUE_TEMPLATE/) (allega `taktis_diagnostics.log` in caso di bug) oppure scrivi a [Taktis.audio@gmail.com](mailto:Taktis.audio@gmail.com).
- **Supporta il Progetto:** [![Ko-fi](https://img.shields.io/badge/Ko--fi-Support%20Taktis-FF5E5B?style=flat-square&logo=ko-fi&logoColor=white)](https://ko-fi.com/taktis) ([ko-fi.com/taktis](https://ko-fi.com/taktis))
- **Licenza & Modello di Distribuzione:**
  - **Open-Source (Apache 2.0):** **Taktis Engine (`engine/`)**, **stack Docker (`docker-compose.yml`)** e **Documentazione (`docs/`)** sono open-source sotto licenza [Apache License 2.0](../LICENSE). Vedi [NOTICE](../NOTICE) per le attribuzioni delle librerie open-source.
  - **Binari Ufficiali Closed-Source:** **Taktis Mobile (Android / Android Auto)** e **Taktis Web Client (`taktis-web`)** sono proprietari e distribuiti esclusivamente come binari ufficiali precompilati (APK firmato con checksum SHA-256 nelle [GitHub Releases](https://github.com/Mario-jpeg/taktis/releases), compatibile con Obtainium, e immagine Docker precompilata `ghcr.io/mario-jpeg/taktis-web:latest` su GHCR). Tenere chiusi i client protegge le build ufficiali firmate da cloni non autorizzati, lasciando al 100% ispezionabili sotto Apache 2.0 il motore di raccomandazione, la pipeline metadati e lo stack Docker.
  - **Disclaimer BYOS:** Taktis non ospita, fornisce né distribuisce alcun file audio. Gli utenti sono gli unici responsabili dei server multimediali self-hosted e delle librerie locali che collegano.
