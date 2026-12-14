# Informativa sulla Privacy di Taktis

**Ultimo aggiornamento:** Dicembre 2026  
**Identificativo app Android:** `app.taktis.music`

Taktis è un player musicale progettato per il **self-hosting** e l'ascolto **offline / locale**. La tua privacy è garantita dall'architettura stessa dell'applicazione.

---

## 1. Zero Telemetria e Zero Raccolta Dati
- Taktis **non raccoglie, non traccia e non trasmette** dati analitici, metriche d'uso, crash report verso cloud esterni, identificatori pubblicitari o profili comportamentali.
- Non esiste alcun server centrale gestito dagli sviluppatori di Taktis.
- Tutti i dati di libreria, statistiche di ascolto (*Taktis Wrapped*), preset EQ, playlist dinamiche e preferenze UI restano sul tuo dispositivo o sul **tuo** server self-hosted.

---

## 2. Connessioni di Rete & Modalità "Solo Locale"
- **Server dell'utente:** Le connessioni principali avvengono esclusivamente verso gli endpoint configurati manualmente da te (Navidrome / Subsonic / OpenSubsonic, Jellyfin / Emby, Taktis Engine `:4536` sul tuo NAS/VPN).
- **Servizi esterni opzionali:** L'arricchimento metadati, testi e playlist settimanali (MusicBrainz, Cover Art Archive, LRCLIB, ListenBrainz, Last.fm, Deezer preview) viene interrogato solo quando le relative funzioni sono attive e mai in modalità offline.
- **Modalità Solo Locale (`localOnlySuspended`):** Quando attivi il profilo *Solo Locale*, Taktis blocca a livello centrale tutte le chiamate di rete remote verso NAS, Engine, Connect/Jam e servizi esterni.

---

## 3. Autorizzazioni Android Utilizzate
Taktis richiede solo i permessi strettamente necessari alle funzionalità locali:

| Permesso | Finalità d'uso | Trattamento dati |
| :--- | :--- | :--- |
| `CAMERA` | Scansione di codici QR per unirsi a sessioni *Taktis Jam* o importare playlist condivise/portatili. | Il flusso video viene elaborato **esclusivamente in tempo reale sul dispositivo** per decodificare il QR; nessuna immagine o video viene mai salvata o inviata in rete. La fotocamera viene immediatamente rilasciata al termine della scansione o al passaggio in background. |
| `READ_MEDIA_AUDIO` / Storage | Scansione dei file audio presenti nella memoria del dispositivo e lettura delle copertine integrate per l'ascolto offline / *Solo Locale*. | I metadati indicizzati restano nel database locale SQLite del dispositivo. |
| `INTERNET`, `ACCESS_NETWORK_STATE`, `ACCESS_WIFI_STATE`, `CHANGE_WIFI_MULTICAST_STATE` | Streaming dal tuo server NAS, rilevamento Wi-Fi vs rete dati 4G/5G, **Controllo LAN P2P v2** (`4540/4541`), **UPnP/DLNA** e **Google Cast** sulla rete locale. | Comunicazione diretta sulla rete configurata; nessun traffico verso terzi non autorizzati. |
| `FOREGROUND_SERVICE_MEDIA_PLAYBACK`, `POST_NOTIFICATIONS`, `WAKE_LOCK`, `MODIFY_AUDIO_SETTINGS` | Riproduzione audio continua in background, controlli multimediali, Android Auto, widget ed equalizzatore/DSP. | Elaborazione interamente locale sul dispositivo. |

---

## 4. Sicurezza delle Credenziali & Dispositivi Fidati
- Le password dei server (Subsonic/Navidrome/Jellyfin), i token API (ListenBrainz, Last.fm) e i token crittografici a 256-bit dei dispositivi fidati **LAN P2P v2** vengono cifrati localmente mediante **Android Keystore (AES-256-GCM)** attraverso `SecureCredsHelper` e non vengono esportati nei file di backup `.taktisbackup`.
- Le copertine servite ad Android Auto tramite `ArtworkProvider` sono protette da firma **HMAC-SHA256** per prevenire accessi non autorizzati da app esterne.

---

## 5. Contatti
Trattandosi di software open-source self-hosted privo di backend centralizzato, nessun dato personale lascia la tua infrastruttura. Eventuali segnalazioni possono essere inviate tramite il repository pubblico del progetto.
