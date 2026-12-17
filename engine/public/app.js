(function () {
  'use strict';

  const TOKEN_KEY = 'taktis_dash_token';
  const LANG_KEY = 'taktis_dash_lang';
  let authToken = sessionStorage.getItem(TOKEN_KEY) || '';
  let isFirstTimeSetup = false;
  let pollTimer = null;
  let lastOverviewData = null;

  const I18N = {
    en: {
      'auth.confirmPassword': 'Confirm password',
      'auth.repeatPassword': 'Repeat password',
      'auth.setupSubtitle': 'Configure Admin Password (First Boot)',
      'auth.setupDesc': 'No admin password is configured yet. Set a new password (at least 8 characters) to protect the Web Dashboard.',
      'auth.newPassword': 'New password',
      'auth.setupBtn': 'Save & Sign in',
      'auth.loginSubtitle': 'Dashboard Admin Login',
      'auth.loginDesc': 'Enter the admin password (or <code>TAKTIS_ENGINE_ADMIN_SECRET</code>) to manage your music server, external discovery, and cache.',
      'auth.passwordLabel': 'Admin password',
      'auth.loginBtn': 'Sign in',
      'auth.sessionExpired': 'Session expired or invalid password.',
      'auth.pwdMinLen': 'Password must be at least 8 characters.',
      'auth.pwdMismatch': 'Passwords do not match.',
      'auth.failed': 'Authentication failed',
      'auth.networkErr': 'Network error',
      'auth.unreachable': 'Unable to reach Taktis Engine.',
      'topbar.subtitle': 'Web Dashboard • Configuration, External Discovery & System',
      'topbar.online': '● Online',
      'topbar.port': 'Port {port}',
      'topbar.uptime': 'Uptime {uptime}',
      'topbar.catalogMonitor': 'Catalog Monitor',
      'topbar.refresh': 'Refresh',
      'topbar.logout': 'Sign out',
      'common.keepEmpty': 'Leave empty to keep',
      'common.setF': '● Set',
      'common.setM': '● Set',
      'common.saveErr': 'Save error',
      'server.title': 'Music Server & Indexing',
      'server.desc': 'Navidrome / Subsonic connection and in-memory 3D catalog status.',
      'server.ready': 'Ready',
      'server.scanning': 'Scanning...',
      'server.tracksIndexed': 'Indexed tracks',
      'server.artists': 'Artists',
      'server.passports': '4-Genre Passports',
      'server.deepLabel': 'Deep enrichment: {done} / {total} ({pct}%)',
      'server.lastSync': 'Last sync: {date}',
      'server.navUrlLabel': 'Navidrome / Subsonic URL',
      'server.subUserLabel': 'Subsonic Username',
      'server.subPassLabel': 'Subsonic Password',
      'server.saveBtn': 'Save server',
      'server.testBtn': 'Test connection',
      'server.scanBtn': 'Run manual scan',
      'server.savedBanner': 'Music server configuration saved.',
      'server.savedToast': 'Music server updated',
      'server.testing': 'Testing connection...',
      'server.testOk': 'Connected to {type} ({ver}) in {ms} ms',
      'server.testFail': 'Connection failed: {err}',
      'server.scanRunning': 'Scanning NAS library...',
      'server.scanOk': 'Scan complete: {tracks} tracks, {artists} artists, {passports} passports.',
      'server.scanToast': 'Scan complete',
      'server.scanErr': 'Error during scan',
      'discovery.title': 'External Discovery (Last.fm & ListenBrainz)',
      'discovery.desc': 'Managed centrally on Engine and served to the app via <code>/api/discovery/weekly</code>.',
      'discovery.playlistsCount': '{count} playlists',
      'discovery.lastUpdate': 'Last weekly playlist update: {date}',
      'discovery.lbUser': 'ListenBrainz Username',
      'discovery.lbToken': 'ListenBrainz Token (optional)',
      'discovery.lfmUser': 'Last.fm Username',
      'discovery.lfmKey': 'Last.fm API Key',
      'discovery.userPlaceholder': 'e.g. your_username',
      'discovery.saveBtn': 'Save External Discovery',
      'discovery.refreshBtn': 'Refresh playlists now',
      'discovery.lbErr': 'ListenBrainz: Error ({err})',
      'discovery.lbOk': 'ListenBrainz: Active ({count})',
      'discovery.lbOff': 'ListenBrainz: Not configured',
      'discovery.lfmErr': 'Last.fm: Error ({err})',
      'discovery.lfmOk': 'Last.fm: Active ({count})',
      'discovery.lfmOff': 'Last.fm: Not configured',
      'discovery.savedBanner': 'External Discovery credentials saved. Refreshing playlists...',
      'discovery.savedToast': 'External Discovery updated',
      'discovery.refreshing': 'Refreshing weekly playlists from ListenBrainz / Last.fm...',
      'discovery.refreshedBanner': 'Updated {count} weekly playlists.',
      'discovery.refreshedToast': 'Weekly playlists updated',
      'upgrades.title': 'Optional Upgrades & Time Capsule',
      'upgrades.desc': '100% optional AudioMuse-AI acoustic boost (leave empty to keep zero dependencies) and Time Capsule thresholds.',
      'upgrades.amUrlLabel': 'AudioMuse-AI URL (optional)',
      'upgrades.amWeightLabel': 'Acoustic Bonus Weight (0.05 – 0.35)',
      'upgrades.tcPlaysLabel': 'Time Capsule: Min Plays',
      'upgrades.tcDaysLabel': 'Time Capsule: Min Days Unplayed',
      'upgrades.saveBtn': 'Save Engine Upgrades',
      'upgrades.testBtn': 'Test AudioMuse-AI',
      'upgrades.amOn': 'AudioMuse: Active',
      'upgrades.amOff': 'AudioMuse: Off',
      'upgrades.savedBanner': 'Engine upgrades & Time Capsule settings saved.',
      'upgrades.savedToast': 'Engine upgrades saved',
      'upgrades.testOk': 'AudioMuse-AI reachable ({ms}ms via {ep})',
      'upgrades.testErr': 'AudioMuse-AI unreachable',
      'tabs.all': 'All',
      'tabs.server': 'Server & Index',
      'tabs.discovery': 'Discovery & Upgrades',
      'tabs.connect': 'Connect & QR',
      'tabs.system': 'Security & Logs',
      'discovery.refreshErr': 'Playlist refresh error',
      'discovery.perUserTitle': 'Per-User Overrides (Multi-User Navidrome)',
      'discovery.ovNavUser': 'Navidrome User',
      'discovery.ovLbUser': 'ListenBrainz',
      'discovery.ovLbToken': 'LB Token',
      'discovery.ovLfmUser': 'Last.fm',
      'discovery.ovLfmKey': 'LFM API Key',
      'discovery.ovSaveBtn': 'Save user override',
      'discovery.ovEmpty': 'No per-user overrides (all users use the default account above).',
      'discovery.ovRemove': 'Remove',
      'discovery.ovSaved': 'Saved discovery override for {user}.',
      'discovery.ovRemoved': 'Removed override for {user}.',
      'discovery.ovUserRequired': 'Enter a Navidrome username.',
      'qr.title': 'Quick App Connect (QR Code)',
      'qr.desc': 'Scan from the Taktis app (Settings → Server / Engine) or copy the <code>taktis://connect</code> link.',
      'qr.engineUrlLabel': 'Taktis Engine URL (reachable from phone)',
      'qr.navUrlLabel': 'Navidrome / Subsonic URL (optional)',
      'qr.copyBtn': 'Copy quick link',
      'qr.copiedToast': 'Quick link copied to clipboard',
      'qr.copyFallback': 'Copy manually from the link box',
      'cache.title': 'Discovery Cache & Connect / Jam',
      'cache.desc': 'Discovery audio/metadata cache usage and active multi-device sessions.',
      'cache.clearBtn': 'Clear cache',
      'cache.clearedToast': 'Cache cleared ({count} entries removed)',
      'cache.entries': 'Discovery Cache Entries',
      'cache.maxOf': 'of {max}',
      'cache.connectDevices': 'Connect Devices',
      'cache.jamRooms': 'Jam Rooms',
      'cache.activeDevices': 'Active Connect devices',
      'cache.noDevices': 'No connected devices',
      'cache.paused': 'Paused / idle',
      'cache.playing': 'Playing',
      'cache.online': 'Online',
      'cache.activeRooms': 'Active Jam rooms',
      'cache.noRooms': 'No active Jam rooms',
      'cache.roomLabel': 'Room {code}',
      'cache.roomMeta': 'Host: {host} • Guests: {guests}',
      'cache.active': 'Active',
      'logs.title': 'Essential Engine Logs',
      'logs.desc': 'Recent runtime events (sync, discovery, configuration, errors).',
      'logs.linesCount': '{count} lines',
      'logs.empty': 'No recent logs.',
      'adminPass.title': 'Dashboard Admin Password',
      'adminPass.desc': 'Change the administrator password used to access this Web Dashboard.',
      'adminPass.modeLocal': 'Local password',
      'adminPass.modeEnv': 'Managed via .env',
      'adminPass.envManaged': 'Managed via <code>TAKTIS_ENGINE_ADMIN_SECRET</code> in <code>.env</code>. Remove it from <code>.env</code> and restart the container to change the password from the browser.',
      'adminPass.currentLabel': 'Current password',
      'adminPass.newLabel': 'New password (min 8 chars)',
      'adminPass.confirmLabel': 'Confirm new password',
      'adminPass.saveBtn': 'Update password',
      'adminPass.currRequired': 'Enter your current password.',
      'adminPass.savedBanner': 'Admin password updated successfully.',
      'adminPass.savedToast': 'Admin password updated',
      'tabs.health': 'Metadata Health',
      'tabs.dossiers': 'User Dossiers',
      'health.title': 'Metadata Health',
      'health.desc': 'Track-First passport audit. Suggests NAS tag fixes without ever modifying audio files, with 1-click re-enrich & persistent Engine overrides.',
      'health.kpiComplete': 'Complete',
      'health.kpiPartial': 'Partial (Artist Fallback)',
      'health.kpiNeeds': 'Needs Improvement',
      'health.filterAll': 'All tracks',
      'health.filterMissingGenre': 'Missing genre',
      'health.filterRemaster': 'Suspected Remaster year',
      'health.filterMissingBpm': 'Missing BPM',
      'health.filterGeneric': 'Generic tags only',
      'health.filterArtistFallback': 'Artist fallback only',
      'health.filterUnparsed': 'Unparsed title',
      'health.searchPlaceholder': 'Filter by artist, title, genre...',
      'health.refreshBtn': 'Refresh audit',
      'health.auditRepairBtn': 'Check & Repair NAS Metadata',
      'health.schemaV14': 'Schema v14 (Spotify calibrated)',
      'health.schemaV12': 'Schema v12 (Legacy)',
      'health.forceRebuildBtn': 'Rebuild all passports on the selected schema',
      'health.schemaSaved': 'Active schema saved: v{version}',
      'health.schemaSaveFailed': 'Unable to save the active schema',
      'health.rebuildStarted': 'Forced passport rebuild started in background (schema v{version})',
      'health.rebuildProgress': 'Rebuilding {processed}/{total} ({percent}%) — regenerated {repaired}',
      'health.diskChecking': 'Disk write: checking...',
      'health.diskOk': 'Atomic write OK ({count} passports)',
      'health.diskErr': 'Disk write error',
      'health.auditIdle': 'Not started',
      'health.auditProgress': 'Repairing {processed}/{total} ({percent}%) — fixed {repaired}',
      'health.wikidataProgress': 'Wikidata pre-pass: {processed}/{total} artists — batch {batches}/{totalBatches}, resolved {resolved}',
      'health.auditCurrent': 'Current: {artist} - {title}',
      'health.auditDone': 'Repair complete: {repaired} fixed, {remaining} need manual fix',
      'health.auditStarted': 'Metadata repair started in background',
      'health.auditFailed': 'Metadata repair failed',
      'health.sourcesTitle': 'Tracks resolved by source (run / passports):',
      'health.sourceWikidata': 'Wikidata',
      'health.sourceAcousticbrainz': 'AcousticBrainz',
      'health.sourceMusicbrainz': 'MusicBrainz',
      'health.sourceDeezer': 'Deezer',
      'health.sourceDiscogs': 'Discogs',
      'health.sourceItunes': 'iTunes',
      'health.sourceLrclib': 'LRCLIB',
      'health.sourceListenbrainz': 'ListenBrainz',
      'health.sourceLocalDsp': 'Local DSP',
      'health.dspTitle': 'Local Audio DSP',
      'health.dspStart': 'Start DSP scan',
      'health.dspPause': 'Pause DSP scan',
      'health.dspIdle': 'DSP not started',
      'health.dspProgress': 'Local DSP: {analyzed}/{total} analyzed ({percent}%) — {queued} queued',
      'health.dspCurrent': 'Current: {artist} - {title}',
      'health.dspFailed': '{count} unreadable/failed',
      'health.discogsTokenLabel': 'Discogs token (optional)',
      'health.discogsActive': 'Active token',
      'health.applyArtistBtn': 'Apply to whole artist',
      'health.applyArtistOk': 'Language/genre applied to {count} tracks by {artist}',
      'health.discogsSaveBtn': 'Save Discogs token',
      'health.discogsClearBtn': 'Remove token',
      'health.discogsSavedToast': 'Discogs token saved',
      'health.discogsClearedToast': 'Discogs token removed',
      'health.discogsSaveErr': 'Unable to save the Discogs token',
      'health.remainingTitle': 'Tracks still needing manual correction ({count})',
      'health.loading': 'Loading metadata health...',
      'health.empty': 'No tracks match this filter.',
      'health.reenrichBtn': 'Re-enrich',
      'health.overrideBtn': 'Engine Override',
      'health.cancelBtn': 'Cancel',
      'health.ovGenre': 'Primary Genre (G1)',
      'health.ovYear': 'Original Year',
      'health.ovScene': 'Scene',
      'health.saveOverrideBtn': 'Save Engine Override',
      'health.reenrichOk': 'Passport re-enriched for {title}',
      'health.overrideOk': 'Local Engine override saved for {title}',
      'health.tipMissingGenre': 'Add a specific GENRE tag to this track in your NAS tagger (e.g. Picard/Mp3tag).',
      'health.tipRemaster': 'Set ORIGINALDATE / ORIGINALYEAR tag on NAS to the original release year.',
      'health.tipMissingBpm': 'Analyze BPM in your NAS library or re-enrich from Deezer.',
      'health.tipGeneric': 'Replace broad Pop/Rock/Indie tag with a more specific sub-genre.',
      'health.tipArtistFallback': 'Track has no song-level genre; add a specific track genre tag.',
      'health.tipUnparsed': 'Clean filename/video suffix from TITLE tag on NAS.',
      'health.tipHealthy': 'Passport healthy & Track-First verified.',
      'dossiers.title': 'Navidrome User Dossiers',
      'dossiers.desc': 'Strictly isolated per-user learning (0% cold-start → ±18% mature tie-breaker, never breaking 3D Macro-Family vetoes).',
      'dossiers.allUsers': 'All users',
      'dossiers.empty': 'No active user dossiers yet.',
      'dossiers.listens': 'Listens',
      'dossiers.completions': 'Completions',
      'dossiers.skips': 'Skips',
      'dossiers.dislikes': 'Dislikes',
      'dossiers.weight': 'Tie-breaker ±{pct}%',
      'dossiers.noGenres': 'Cold-start (no genres learned yet)',
    },
    it: {
      'auth.confirmPassword': 'Conferma password',
      'auth.repeatPassword': 'Ripeti la password',
      'auth.setupSubtitle': 'Configura password amministratore (Primo avvio)',
      'auth.setupDesc': 'Nessuna password amministratore configurata. Imposta una nuova password (minimo 8 caratteri) per proteggere la Dashboard Web.',
      'auth.newPassword': 'Nuova password',
      'auth.setupBtn': 'Salva e Accedi',
      'auth.loginSubtitle': 'Accesso amministratore Dashboard',
      'auth.loginDesc': 'Inserisci la password amministratore (o <code>TAKTIS_ENGINE_ADMIN_SECRET</code>) per gestire server musicale, scoperte esterne e cache.',
      'auth.passwordLabel': 'Password amministratore',
      'auth.loginBtn': 'Accedi',
      'auth.sessionExpired': 'Sessione scaduta o password non valida.',
      'auth.pwdMinLen': 'La password deve contenere almeno 8 caratteri.',
      'auth.pwdMismatch': 'Le password non coincidono.',
      'auth.failed': 'Autenticazione fallita',
      'auth.networkErr': 'Errore di rete',
      'auth.unreachable': 'Impossibile contattare Taktis Engine.',
      'topbar.subtitle': 'Dashboard Web • Configurazione, Scoperte Esterne & Sistema',
      'topbar.online': '● Online',
      'topbar.port': 'Porta {port}',
      'topbar.uptime': 'Uptime {uptime}',
      'topbar.catalogMonitor': 'Monitor Catalogo',
      'topbar.refresh': 'Aggiorna',
      'topbar.logout': 'Esci',
      'common.keepEmpty': 'Lascia vuoto per mantenere',
      'common.setF': '● Impostata',
      'common.setM': '● Impostato',
      'common.saveErr': 'Errore salvataggio',
      'server.title': 'Server Musicale & Indicizzazione',
      'server.desc': 'Connessione Navidrome / Subsonic e stato catalogo 3D in memoria.',
      'server.ready': 'Pronto',
      'server.scanning': 'Scansione in corso...',
      'server.tracksIndexed': 'Brani indicizzati',
      'server.artists': 'Artisti',
      'server.passports': 'Passaporti 4-Generi',
      'server.deepLabel': 'Arricchimento profondo: {done} / {total} ({pct}%)',
      'server.lastSync': 'Ultimo sync: {date}',
      'server.navUrlLabel': 'URL Navidrome / Subsonic',
      'server.subUserLabel': 'Username Subsonic',
      'server.subPassLabel': 'Password Subsonic',
      'server.saveBtn': 'Salva server',
      'server.testBtn': 'Testa connessione',
      'server.scanBtn': 'Avvia scansione manuale',
      'server.savedBanner': 'Configurazione server musicale salvata.',
      'server.savedToast': 'Server musicale aggiornato',
      'server.testing': 'Test connessione in corso...',
      'server.testOk': 'Connesso a {type} ({ver}) in {ms} ms',
      'server.testFail': 'Connessione fallita: {err}',
      'server.scanRunning': 'Scansione libreria NAS in corso...',
      'server.scanOk': 'Scansione completata: {tracks} brani, {artists} artisti, {passports} passaporti.',
      'server.scanToast': 'Scansione completata',
      'server.scanErr': 'Errore durante la scansione',
      'discovery.title': 'Scoperte Esterne (Last.fm & ListenBrainz)',
      'discovery.desc': "Gestite centralmente sull'Engine e servite all'app su <code>/api/discovery/weekly</code>.",
      'discovery.playlistsCount': '{count} playlist',
      'discovery.lastUpdate': 'Ultimo aggiornamento playlist settimanali: {date}',
      'discovery.lbUser': 'ListenBrainz Username',
      'discovery.lbToken': 'ListenBrainz Token (opzionale)',
      'discovery.lfmUser': 'Last.fm Username',
      'discovery.lfmKey': 'Last.fm API Key',
      'discovery.userPlaceholder': 'es. your_username',
      'discovery.saveBtn': 'Salva Scoperte Esterne',
      'discovery.refreshBtn': 'Aggiorna playlist ora',
      'discovery.lbErr': 'ListenBrainz: Errore ({err})',
      'discovery.lbOk': 'ListenBrainz: Attivo ({count})',
      'discovery.lbOff': 'ListenBrainz: Non configurato',
      'discovery.lfmErr': 'Last.fm: Errore ({err})',
      'discovery.lfmOk': 'Last.fm: Attivo ({count})',
      'discovery.lfmOff': 'Last.fm: Non configurato',
      'discovery.savedBanner': 'Credenziali Scoperte Esterne salvate. Aggiorno playlist...',
      'discovery.savedToast': 'Scoperte Esterne aggiornate',
      'discovery.refreshing': 'Aggiornamento playlist settimanali da ListenBrainz / Last.fm...',
      'discovery.refreshedBanner': 'Aggiornate {count} playlist settimanali.',
      'discovery.refreshedToast': 'Playlist settimanali aggiornate',
      'discovery.refreshErr': 'Errore aggiornamento playlist',
      'upgrades.title': 'Upgrade Opzionali & Time Capsule',
      'upgrades.desc': 'Boost acustico opzionale AudioMuse-AI (lascia vuoto per mantenere zero dipendenze) e soglie Time Capsule.',
      'upgrades.amUrlLabel': 'URL AudioMuse-AI (opzionale)',
      'upgrades.amWeightLabel': 'Peso Bonus Acustico (0.05 – 0.35)',
      'upgrades.tcPlaysLabel': 'Time Capsule: Ascolti Minimi',
      'upgrades.tcDaysLabel': 'Time Capsule: Giorni Senza Ascolto',
      'upgrades.saveBtn': 'Salva Upgrade Engine',
      'upgrades.testBtn': 'Testa AudioMuse-AI',
      'upgrades.amOn': 'AudioMuse: Attivo',
      'upgrades.amOff': 'AudioMuse: Off',
      'upgrades.savedBanner': 'Impostazioni Upgrade Engine e Time Capsule salvate.',
      'upgrades.savedToast': 'Upgrade Engine salvati',
      'upgrades.testOk': 'AudioMuse-AI raggiungibile ({ms}ms su {ep})',
      'upgrades.testErr': 'AudioMuse-AI non raggiungibile',
      'tabs.all': 'Tutti',
      'tabs.server': 'Server & Indice',
      'tabs.discovery': 'Scoperte & Upgrade',
      'tabs.connect': 'Connect & QR',
      'tabs.system': 'Sicurezza & Log',
      'discovery.perUserTitle': 'Override per Utente (Multi-Utente Navidrome)',
      'discovery.ovNavUser': 'Utente Navidrome',
      'discovery.ovLbUser': 'ListenBrainz',
      'discovery.ovLbToken': 'Token LB',
      'discovery.ovLfmUser': 'Last.fm',
      'discovery.ovLfmKey': 'API Key LFM',
      'discovery.ovSaveBtn': 'Salva override utente',
      'discovery.ovEmpty': 'Nessun override per utente (tutti usano l\'account predefinito sopra).',
      'discovery.ovRemove': 'Rimuovi',
      'discovery.ovSaved': 'Override salvato per {user}.',
      'discovery.ovRemoved': 'Override rimosso per {user}.',
      'discovery.ovUserRequired': 'Inserisci lo username Navidrome.',
      'qr.title': 'Collegamento Rapido App (QR Code)',
      'qr.desc': "Scansiona dall'app Taktis (Impostazioni → Server / Engine) oppure copia il link <code>taktis://connect</code>.",
      'qr.engineUrlLabel': 'URL Taktis Engine (raggiungibile dal telefono)',
      'qr.navUrlLabel': 'URL Navidrome / Subsonic (opzionale)',
      'qr.copyBtn': 'Copia link rapido',
      'qr.copiedToast': 'Link rapido copiato negli appunti',
      'qr.copyFallback': 'Copia manuale dal riquadro link',
      'cache.title': 'Cache Scoperte & Connect / Jam',
      'cache.desc': 'Spazio cache audio/metadati scoperte e sessioni multi-dispositivo attive.',
      'cache.clearBtn': 'Pulisci cache',
      'cache.clearedToast': 'Cache pulita ({count} voci rimosse)',
      'cache.entries': 'Voci cache Scoperte',
      'cache.maxOf': 'su {max}',
      'cache.connectDevices': 'Dispositivi Connect',
      'cache.jamRooms': 'Stanze Jam',
      'cache.activeDevices': 'Dispositivi Connect attivi',
      'cache.noDevices': 'Nessun dispositivo connesso',
      'cache.paused': 'In pausa / inattivo',
      'cache.playing': 'In riproduzione',
      'cache.online': 'Online',
      'cache.activeRooms': 'Stanze Jam attive',
      'cache.noRooms': 'Nessuna stanza Jam attiva',
      'cache.roomLabel': 'Stanza {code}',
      'cache.roomMeta': 'Host: {host} • Ospiti: {guests}',
      'cache.active': 'Attiva',
      'logs.title': 'Log Essenziali Engine',
      'logs.desc': 'Ultimi eventi di runtime (sync, scoperte, configurazione, errori).',
      'logs.linesCount': '{count} righe',
      'logs.empty': 'Nessun log recente.',
      'adminPass.title': 'Password Amministratore Dashboard',
      'adminPass.desc': 'Modifica la password amministratore usata per accedere a questa Dashboard Web.',
      'adminPass.modeLocal': 'Password locale',
      'adminPass.modeEnv': 'Gestita da .env',
      'adminPass.envManaged': 'Gestita tramite <code>TAKTIS_ENGINE_ADMIN_SECRET</code> in <code>.env</code>. Rimuovila da <code>.env</code> e riavvia il container per cambiarla dal browser.',
      'adminPass.currentLabel': 'Password attuale',
      'adminPass.newLabel': 'Nuova password (min 8 caratteri)',
      'adminPass.confirmLabel': 'Conferma nuova password',
      'adminPass.saveBtn': 'Aggiorna password',
      'adminPass.currRequired': 'Inserisci la password attuale.',
      'adminPass.savedBanner': 'Password amministratore aggiornata con successo.',
      'adminPass.savedToast': 'Password aggiornata',
      'tabs.health': 'Salute Metadati',
      'tabs.dossiers': 'Dossier Utenti',
      'health.title': 'Salute Metadati',
      'health.desc': 'Audit Track-First dei passaporti. Suggerisce cosa sistemare nei tag del NAS senza modificare i file audio, con riarricchimento e override locali persistenti.',
      'health.kpiComplete': 'Completi',
      'health.kpiPartial': 'Parziali (fallback artista)',
      'health.kpiNeeds': 'Da migliorare',
      'health.filterAll': 'Tutti i brani',
      'health.filterMissingGenre': 'Senza genere',
      'health.filterRemaster': 'Anno Remaster sospetto',
      'health.filterMissingBpm': 'BPM mancante',
      'health.filterGeneric': 'Solo tag generici',
      'health.filterArtistFallback': 'Solo fallback artista',
      'health.filterUnparsed': 'Titolo non pulito',
      'health.searchPlaceholder': 'Filtra per artista, titolo, genere...',
      'health.refreshBtn': 'Aggiorna audit',
      'health.auditRepairBtn': 'Controlla & Ripara Metadati NAS',
      'health.schemaV14': 'Schema v14 (Calibrato Spotify)',
      'health.schemaV12': 'Schema v12 (Legacy)',
      'health.forceRebuildBtn': 'Rigenera tutti i passaporti sullo schema selezionato',
      'health.schemaSaved': 'Schema attivo salvato: v{version}',
      'health.schemaSaveFailed': 'Impossibile salvare lo schema attivo',
      'health.rebuildStarted': 'Rigenerazione forzata avviata in background (schema v{version})',
      'health.rebuildProgress': 'Rigenerazione {processed}/{total} ({percent}%) — rigenerati {repaired}',
      'health.diskChecking': 'Scrittura disco: verifica...',
      'health.diskOk': 'Scrittura atomica OK ({count} passaporti)',
      'health.diskErr': 'Errore scrittura disco',
      'health.auditIdle': 'Non avviata',
      'health.auditProgress': 'Riparazione {processed}/{total} ({percent}%) — corretti {repaired}',
      'health.wikidataProgress': 'Pre-pass Wikidata: {processed}/{total} artisti — batch {batches}/{totalBatches}, risolti {resolved}',
      'health.auditCurrent': 'In corso: {artist} - {title}',
      'health.auditDone': 'Riparazione completata: {repaired} corretti, {remaining} da correggere a mano',
      'health.auditStarted': 'Riparazione metadati avviata in background',
      'health.auditFailed': 'Riparazione metadati fallita',
      'health.sourcesTitle': 'Brani risolti per fonte (esecuzione / passaporti):',
      'health.sourceWikidata': 'Wikidata',
      'health.sourceAcousticbrainz': 'AcousticBrainz',
      'health.sourceMusicbrainz': 'MusicBrainz',
      'health.sourceDeezer': 'Deezer',
      'health.sourceDiscogs': 'Discogs',
      'health.sourceItunes': 'iTunes',
      'health.sourceLrclib': 'LRCLIB',
      'health.sourceListenbrainz': 'ListenBrainz',
      'health.sourceLocalDsp': 'DSP Locale',
      'health.dspTitle': 'DSP Audio Locale',
      'health.dspStart': 'Avvia scansione DSP',
      'health.dspPause': 'Pausa scansione DSP',
      'health.dspIdle': 'DSP non avviato',
      'health.dspProgress': 'DSP locale: {analyzed}/{total} analizzati ({percent}%) — {queued} in coda',
      'health.dspCurrent': 'In corso: {artist} - {title}',
      'health.dspFailed': '{count} non leggibili/falliti',
      'health.discogsTokenLabel': 'Token Discogs (opzionale)',
      'health.discogsActive': 'Token attivo',
      'health.applyArtistBtn': 'Applica lingua/genere a tutto l\'artista',
      'health.applyArtistOk': 'Lingua/genere applicati a {count} brani di {artist}',
      'health.discogsSaveBtn': 'Salva token Discogs',
      'health.discogsClearBtn': 'Rimuovi token',
      'health.discogsSavedToast': 'Token Discogs salvato',
      'health.discogsClearedToast': 'Token Discogs rimosso',
      'health.discogsSaveErr': 'Impossibile salvare il token Discogs',
      'health.remainingTitle': 'Brani che restano da correggere a mano ({count})',
      'health.loading': 'Caricamento salute metadati...',
      'health.empty': 'Nessun brano corrisponde a questo filtro.',
      'health.reenrichBtn': 'Riarricchisci',
      'health.overrideBtn': 'Correzione locale',
      'health.cancelBtn': 'Annulla',
      'health.ovGenre': 'Genere primario (G1)',
      'health.ovYear': 'Anno originale',
      'health.ovScene': 'Scena',
      'health.saveOverrideBtn': 'Salva correzione Engine',
      'health.reenrichOk': 'Passaporto riarricchito per {title}',
      'health.overrideOk': 'Correzione locale salvata per {title}',
      'health.tipMissingGenre': 'Aggiungi un tag GENRE specifico sul NAS (es. Picard/Mp3tag).',
      'health.tipRemaster': 'Imposta ORIGINALDATE / anno prima uscita nei tag del NAS.',
      'health.tipMissingBpm': 'Calcola il BPM sui tag del NAS o usa Riarricchisci.',
      'health.tipGeneric': 'Sostituisci il tag generico Pop/Rock/Indie con un micro-genere preciso.',
      'health.tipArtistFallback': 'Nessun genere per singolo brano: aggiungi il genere specifico della traccia.',
      'health.tipUnparsed': 'Pulisci il tag TITLE sul NAS da suffissi filename/video.',
      'health.tipHealthy': 'Passaporto sano e verificato Track-First.',
      'dossiers.title': 'Dossier Utenti Navidrome',
      'dossiers.desc': 'Apprendimento strettamente isolato per utente (0% cold-start → ±18% tie-breaker maturo, senza mai violare il veto tra Macro-Famiglie 3D).',
      'dossiers.allUsers': 'Tutti gli utenti',
      'dossiers.empty': 'Nessun dossier utente attivo al momento.',
      'dossiers.listens': 'Ascolti',
      'dossiers.completions': 'Completamenti',
      'dossiers.skips': 'Skip',
      'dossiers.dislikes': 'Dislike',
      'dossiers.weight': 'Tie-breaker ±{pct}%',
      'dossiers.noGenres': 'Cold-start (nessun micro-genere appreso)',
    },
  };

  function getLangPref() {
    const v = localStorage.getItem(LANG_KEY);
    return v === 'it' ? 'it' : 'en';
  }

  function resolveLang() {
    return getLangPref();
  }

  function t(key, vars) {
    const lang = resolveLang();
    let str = (I18N[lang] && I18N[lang][key]) || I18N.en[key] || key;
    if (vars) {
      for (const [k, v] of Object.entries(vars)) {
        str = str.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
      }
    }
    return str;
  }

  const $ = (id) => document.getElementById(id);

  function applyTranslations() {
    const lang = resolveLang();
    const pref = getLangPref();
    document.documentElement.lang = lang;
    if ($('langSelect')) $('langSelect').value = pref;
    if ($('authLangSelect')) $('authLangSelect').value = pref;

    document.querySelectorAll('[data-i18n]').forEach((el) => {
      el.textContent = t(el.getAttribute('data-i18n'));
    });
    document.querySelectorAll('[data-i18n-html]').forEach((el) => {
      el.innerHTML = t(el.getAttribute('data-i18n-html'));
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
      el.placeholder = t(el.getAttribute('data-i18n-placeholder'));
    });

    if (!$('authView').classList.contains('hidden')) {
      updateAuthGateLabels();
    }
    if (lastOverviewData && !$('dashView').classList.contains('hidden')) {
      renderOverview(lastOverviewData, false);
    }
    if (lastHealthData && !$('dashView').classList.contains('hidden')) {
      renderMetadataHealth(lastHealthData);
    }
    if (lastDossiersData && !$('dashView').classList.contains('hidden')) {
      renderUserDossiers(lastDossiersData);
    }
  }

  function setLangPref(val) {
    localStorage.setItem(LANG_KEY, val);
    applyTranslations();
  }

  if ($('langSelect')) $('langSelect').addEventListener('change', (e) => setLangPref(e.target.value));
  if ($('authLangSelect')) $('authLangSelect').addEventListener('change', (e) => setLangPref(e.target.value));

  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.add('hidden'), 3200);
  }

  function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[c]));
  }

  function formatUptime(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    const dayUnit = resolveLang() === 'it' ? 'g' : 'd';
    if (d > 0) return `${d}${dayUnit} ${h}h ${m}m`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m ${s % 60}s`;
  }

  function formatDate(iso) {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleString();
    } catch {
      return String(iso);
    }
  }

  function formatBytesMb(bytes) {
    const mb = (Number(bytes) || 0) / (1024 * 1024);
    return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
  }

  async function apiFetch(url, opts = {}) {
    const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    if (authToken) headers['X-Taktis-Token'] = authToken;
    const res = await fetch(url, { ...opts, headers });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      authToken = '';
      sessionStorage.removeItem(TOKEN_KEY);
      showAuthGate(false, t('auth.sessionExpired'));
      throw new Error(data.error || 'Unauthorized');
    }
    return { status: res.status, ok: res.ok, data };
  }

  function updateAuthGateLabels() {
    if (isFirstTimeSetup) {
      $('authSubtitle').textContent = t('auth.setupSubtitle');
      $('authDesc').innerHTML = t('auth.setupDesc');
      $('authPasswordLabel').textContent = t('auth.newPassword');
      $('authPassword').minLength = 8;
      $('authPassword').autocomplete = 'new-password';
      $('authConfirmWrap').classList.remove('hidden');
      $('authPasswordConfirm').required = true;
      $('authPasswordConfirm').minLength = 8;
      $('authSubmitBtn').textContent = t('auth.setupBtn');
    } else {
      $('authSubtitle').textContent = t('auth.loginSubtitle');
      $('authDesc').innerHTML = t('auth.loginDesc');
      $('authPasswordLabel').textContent = t('auth.passwordLabel');
      $('authPassword').minLength = 1;
      $('authPassword').autocomplete = 'current-password';
      $('authConfirmWrap').classList.add('hidden');
      $('authPasswordConfirm').required = false;
      $('authSubmitBtn').textContent = t('auth.loginBtn');
    }
  }

  function showAuthGate(setupMode, errMsg) {
    isFirstTimeSetup = setupMode;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    $('dashView').classList.add('hidden');
    $('authView').classList.remove('hidden');
    updateAuthGateLabels();

    const errEl = $('authError');
    if (errMsg) {
      errEl.textContent = errMsg;
      errEl.classList.remove('hidden');
    } else {
      errEl.classList.add('hidden');
    }
  }

  function showDashboard() {
    $('authView').classList.add('hidden');
    $('dashView').classList.remove('hidden');
    applyTranslations();
    loadOverview(true);
    loadMetadataHealth();
    loadMetadataAuditStatus();
    loadAudioDspStatus();
    loadUserDossiers();
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(() => loadOverview(false), 15000);
  }

  function buildQuickConnectUri() {
    const engineUrl = ($('qrEngineUrl').value || window.location.origin).trim().replace(/\/+$/, '');
    const navUrl = ($('qrNavUrl').value || '').trim().replace(/\/+$/, '');
    const params = new URLSearchParams();
    params.set('v', '1');
    if (engineUrl) params.set('engine', engineUrl);
    if (navUrl) params.set('navidrome', navUrl);
    params.set('discovery', '1');
    return `taktis://connect?${params.toString()}`;
  }

  function updateQrPreview() {
    const uri = buildQuickConnectUri();
    $('qrPayloadPreview').textContent = uri;
    const container = $('qrContainer');
    try {
      container.innerHTML = window.TaktisQR.renderSvg(uri, { quietZone: 3, fg: '#0B0D12', bg: '#FFFFFF' });
    } catch (err) {
      container.innerHTML = `<div style="color:#111;font-size:12px;text-align:center;padding:8px;">${escapeHtml(err.message)}</div>`;
    }
  }

  function setStatusBanner(id, type, message) {
    const el = $(id);
    el.className = `status-banner ${type}`;
    el.textContent = message;
    el.classList.remove('hidden');
  }

  let formInitialized = false;

  function renderOverview(data, fillInputs) {
    lastOverviewData = data;

    // Topbar
    $('pillPort').textContent = t('topbar.port', { port: data.system.port });
    $('pillUptime').textContent = t('topbar.uptime', { uptime: formatUptime(data.system.uptime) });

    // Indexing
    const idx = data.indexing || {};
    $('statTracks').textContent = Number(idx.nasTracksIndexed || 0).toLocaleString();
    $('statArtists').textContent = Number(idx.nasArtistsIndexed || 0).toLocaleString();
    $('statPassports').textContent = Number(idx.passportsIndexed || 0).toLocaleString();
    $('statDeepLabel').textContent = t('server.deepLabel', {
      done: idx.passportsDeepEnriched || 0,
      total: idx.nasTracksIndexed || 0,
      pct: idx.percentComplete || 0,
    });
    $('statLastSync').textContent = t('server.lastSync', { date: formatDate(idx.lastSync) });
    $('deepProgressBar').style.width = `${Math.min(100, Number(idx.percentComplete || 0))}%`;
    const syncPill = $('pillSyncState');
    syncPill.textContent = idx.isSyncing ? t('server.scanning') : t('server.ready');
    syncPill.className = `pill ${idx.isSyncing ? 'warn' : 'ok'}`;

    // Config forms (populate on first load or explicit save)
    const cfg = data.config || {};
    if (fillInputs || !formInitialized) {
      formInitialized = true;
      $('cfgNavUrl').value = cfg.navidromeUrl || '';
      $('cfgSubUser').value = cfg.subsonicUser || '';
      $('cfgLbUser').value = cfg.listenbrainzUser || '';
      $('cfgLfmUser').value = cfg.lastfmUser || '';
      if ($('cfgAudioMuseUrl')) $('cfgAudioMuseUrl').value = cfg.audioMuseUrl || '';
      if ($('cfgAudioMuseWeight')) $('cfgAudioMuseWeight').value = cfg.audioMuseWeight ?? 0.15;
      if ($('healthSchemaSelect') && cfg.passportSchemaVersion) $('healthSchemaSelect').value = String(cfg.passportSchemaVersion);
      if ($('cfgTcMinPlays')) $('cfgTcMinPlays').value = cfg.timeCapsuleMinPlays ?? 5;
      if ($('cfgTcMinDays')) $('cfgTcMinDays').value = cfg.timeCapsuleMinDays ?? 90;

      if (!$('qrEngineUrl').value) {
        $('qrEngineUrl').value = window.location.origin;
      }
      if (!$('qrNavUrl').value && cfg.navidromeUrl && !cfg.navidromeUrl.includes('host.docker.internal') && !cfg.navidromeUrl.includes('localhost')) {
        $('qrNavUrl').value = cfg.navidromeUrl;
      }
      updateQrPreview();
    }
    $('badgeSubPass').textContent = cfg.hasSubsonicPass ? t('common.setF') : '';
    $('badgeLbToken').textContent = cfg.hasListenbrainzToken ? t('common.setM') : '';
    if ($('badgeDiscogsToken')) {
      $('badgeDiscogsToken').textContent = cfg.hasDiscogsToken ? t('health.discogsActive') : '';
      $('badgeDiscogsToken').style.color = cfg.hasDiscogsToken ? 'var(--green)' : '';
    }
    $('badgeLfmKey').textContent = cfg.hasLastfmApiKey ? t('common.setF') : '';

    if ($('pillAudioMuseStatus')) {
      const amOn = Boolean(cfg.audioMuseEnabled);
      $('pillAudioMuseStatus').textContent = amOn ? t('upgrades.amOn') : t('upgrades.amOff');
      $('pillAudioMuseStatus').className = 'pill ' + (amOn ? 'ok' : '');
    }

    // Per-user External Discovery overrides
    const ovUsers = Array.isArray(cfg.discoveryUsers) ? cfg.discoveryUsers : [];
    $('discoveryUsersList').innerHTML = ovUsers.length
      ? ovUsers.map((u) => `
        <div class="list-item">
          <div>
            <strong>${escapeHtml(u.username)}</strong>
            <small>LB: ${escapeHtml(u.listenbrainzUser || '—')}${u.hasListenbrainzToken ? ' • token' : ''} | LFM: ${escapeHtml(u.lastfmUser || '—')}${u.hasLastfmApiKey ? ' • key' : ''}</small>
          </div>
          <button type="button" class="btn-danger" style="padding:4px 10px;font-size:11.5px;" data-del-discovery-user="${escapeHtml(u.username)}">${escapeHtml(t('discovery.ovRemove'))}</button>
        </div>`).join('')
      : `<div class="list-item"><span style="color:var(--muted);">${escapeHtml(t('discovery.ovEmpty'))}</span></div>`;

    // Admin password mode
    const envManaged = Boolean(cfg.envAdminManaged);
    $('pillAdminAuthMode').textContent = envManaged ? t('adminPass.modeEnv') : t('adminPass.modeLocal');
    $('pillAdminAuthMode').className = `pill ${envManaged ? 'warn' : 'ok'}`;
    $('adminEnvNotice').classList.toggle('hidden', !envManaged);
    $('changePasswordForm').classList.toggle('hidden', envManaged);

    // Weekly Discovery
    const wd = data.weeklyDiscovery || {};
    $('pillWeeklyCount').textContent = t('discovery.playlistsCount', { count: wd.playlistCount || 0 });
    $('weeklyLastUpdate').textContent = t('discovery.lastUpdate', { date: formatDate(wd.updatedAt) });
    const lb = wd.providers?.listenbrainz || {};
    const lfm = wd.providers?.lastfm || {};
    const lbPill = $('pillLbStatus');
    lbPill.textContent = lb.configured
      ? lb.error ? t('discovery.lbErr', { err: lb.error }) : t('discovery.lbOk', { count: lb.count || 0 })
      : t('discovery.lbOff');
    lbPill.className = `pill ${lb.configured ? (lb.error ? 'err' : 'ok') : ''}`;

    const lfmPill = $('pillLfmStatus');
    lfmPill.textContent = lfm.configured
      ? lfm.error ? t('discovery.lfmErr', { err: lfm.error }) : t('discovery.lfmOk', { count: lfm.count || 0 })
      : t('discovery.lfmOff');
    lfmPill.className = `pill ${lfm.configured ? (lfm.error ? 'err' : 'ok') : ''}`;

    // Cache
    const cache = data.cache || {};
    $('statCacheEntries').textContent = Number(cache.entriesCount || 0).toLocaleString();
    $('statCacheSize').textContent = formatBytesMb(cache.totalBytes || 0);
    $('statCacheMax').textContent = t('cache.maxOf', { max: formatBytesMb(cache.maxBytes || 4 * 1024 * 1024 * 1024) });

    // Connect & Jam
    const devices = data.connect?.devices || [];
    const rooms = data.connect?.jamRooms || [];
    $('statConnectCount').textContent = String(devices.length);
    $('statJamCount').textContent = String(rooms.length);

    $('connectDevicesList').innerHTML = devices.length
      ? devices.map((d) => `
        <div class="list-item">
          <div>
            <strong>${escapeHtml(d.deviceName)}</strong> <span class="pill" style="padding:2px 7px;font-size:10.5px;">${escapeHtml(d.deviceType)}</span>
            <small>${d.currentTrack ? escapeHtml(d.currentTrack) : escapeHtml(t('cache.paused'))}</small>
          </div>
          <span class="pill ${d.isPlaying ? 'ok' : ''}">${escapeHtml(d.isPlaying ? t('cache.playing') : t('cache.online'))}</span>
        </div>`).join('')
      : `<div class="list-item"><span style="color:var(--muted);">${escapeHtml(t('cache.noDevices'))}</span></div>`;

    $('jamRoomsList').innerHTML = rooms.length
      ? rooms.map((r) => `
        <div class="list-item">
          <div>
            <strong>${escapeHtml(t('cache.roomLabel', { code: r.code }))}</strong>
            <small>${escapeHtml(t('cache.roomMeta', { host: r.hostName, guests: Number(r.guestsCount || 0) }))}</small>
          </div>
          <span class="pill ok">${escapeHtml(t('cache.active'))}</span>
        </div>`).join('')
      : `<div class="list-item"><span style="color:var(--muted);">${escapeHtml(t('cache.noRooms'))}</span></div>`;

    // Logs
    const logs = data.logs || [];
    $('pillLogCount').textContent = t('logs.linesCount', { count: logs.length });
    const logsBox = $('logsBox');
    logsBox.innerHTML = logs.length
      ? logs.map((l) => {
          const ts = l.ts ? l.ts.slice(11, 19) : '';
          const cls = l.level === 'error' ? 'log-error' : l.level === 'warn' ? 'log-warn' : 'log-info';
          return `<div class="log-line ${cls}"><span class="log-ts">[${escapeHtml(ts)}]</span>${escapeHtml(l.msg)}</div>`;
        }).join('')
      : `<div class="log-line log-info">${escapeHtml(t('logs.empty'))}</div>`;
    logsBox.scrollTop = logsBox.scrollHeight;
  }

  async function loadOverview(fillInputs) {
    try {
      const { ok, data } = await apiFetch('/api/dashboard/overview', { method: 'GET' });
      if (!ok || !data.ok) return;
      renderOverview(data, fillInputs);
    } catch (err) {
      console.warn('Overview refresh failed:', err);
    }
  }

  // === Metadata Health & Navidrome User Dossiers ===
  let lastHealthData = null;
  let lastDossiersData = null;
  let activeOverrideTrackId = null;

  function buildHealthSuggestion(warnings) {
    if (!Array.isArray(warnings) || warnings.length === 0) return t('health.tipHealthy');
    if (warnings.includes('missing_genre')) return t('health.tipMissingGenre');
    if (warnings.includes('remaster_year_suspected')) return t('health.tipRemaster');
    if (warnings.includes('unparsed_title')) return t('health.tipUnparsed');
    if (warnings.includes('artist_fallback_only')) return t('health.tipArtistFallback');
    if (warnings.includes('generic_tags_only')) return t('health.tipGeneric');
    if (warnings.includes('missing_bpm')) return t('health.tipMissingBpm');
    return t('health.tipHealthy');
  }

  let audioDspPollTimer = null;
  let lastAudioDspStatus = null;

  function scheduleAudioDspPoll() {
    if (!lastAudioDspStatus?.running || audioDspPollTimer) return;
    audioDspPollTimer = setTimeout(async () => {
      audioDspPollTimer = null;
      await loadAudioDspStatus();
    }, 1500);
  }

  function renderAudioDspStatus(dsp) {
    if (!dsp) return;
    lastAudioDspStatus = dsp;
    const total = Math.max(0, Number(dsp.total) || 0);
    const analyzed = Math.max(0, Number(dsp.analyzed) || 0);
    const percent = total > 0 ? Math.min(100, Math.round((analyzed / total) * 1000) / 10) : 0;
    if ($('healthDspProgressBar')) $('healthDspProgressBar').style.width = `${percent}%`;
    if ($('healthDspProgressText')) {
      $('healthDspProgressText').textContent = dsp.startedAt || dsp.running
        ? t('health.dspProgress', { analyzed, total, percent, queued: dsp.queued || 0 })
        : t('health.dspIdle');
    }
    if ($('btnToggleDsp')) {
      $('btnToggleDsp').textContent = t(dsp.running ? 'health.dspPause' : 'health.dspStart');
      $('btnToggleDsp').disabled = total === 0 && !dsp.running;
    }
    if ($('healthDspDetails')) {
      const parts = [];
      if (dsp.current?.artist) parts.push(t('health.dspCurrent', { artist: dsp.current.artist, title: dsp.current.title || '' }));
      if (Number(dsp.failed) > 0) parts.push(t('health.dspFailed', { count: dsp.failed }));
      $('healthDspDetails').textContent = parts.join(' · ');
    }
    scheduleAudioDspPoll();
  }

  async function loadAudioDspStatus() {
    try {
      const { ok, data } = await apiFetch('/api/dashboard/metadata-health/dsp', { method: 'GET' });
      if (ok && data.ok) renderAudioDspStatus(data.audioDsp);
    } catch (err) {
      console.warn('Audio DSP status failed:', err);
    }
  }

  async function toggleAudioDsp() {
    const btn = $('btnToggleDsp');
    if (btn) btn.disabled = true;
    try {
      const action = lastAudioDspStatus?.running ? 'pause' : 'start';
      const { ok, data } = await apiFetch('/api/dashboard/metadata-health/dsp', {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      if (ok && data.ok) {
        renderAudioDspStatus(data.audioDsp);
        if (action === 'start') scheduleAudioDspPoll();
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function renderMetadataHealth(data) {
    if (!data) return;
    lastHealthData = data;
    const kpi = data.kpi || {};
    if ($('pillHealthSchema')) $('pillHealthSchema').textContent = `Schema v${data.schemaVersion || 12}`;
    if ($('healthKpiComplete')) $('healthKpiComplete').textContent = `${kpi.complete?.count ?? 0} (${kpi.complete?.percent ?? 0}%)`;
    if ($('healthKpiPartial')) $('healthKpiPartial').textContent = `${kpi.partial?.count ?? 0} (${kpi.partial?.percent ?? 0}%)`;
    if ($('healthKpiNeeds')) $('healthKpiNeeds').textContent = `${kpi.needsImprovement?.count ?? 0} (${kpi.needsImprovement?.percent ?? 0}%)`;
    renderAudioDspStatus(data.audioDsp);

    if (Array.isArray(data.availableGenres) && $('healthGenreDatalist') && $('healthGenreDatalist').children.length === 0) {
      $('healthGenreDatalist').innerHTML = data.availableGenres.map((g) => `<option value="${escapeHtml(g)}"></option>`).join('');
    }

    const listEl = $('healthTrackList');
    if (!listEl) return;
    const items = Array.isArray(data.items) ? data.items : [];
    if (items.length === 0) {
      listEl.innerHTML = `<div class="list-item"><span style="color:var(--muted);">${escapeHtml(t('health.empty'))}</span></div>`;
      return;
    }

    listEl.innerHTML = items.map((it) => {
      const warns = Array.isArray(it.metadataWarnings) ? it.metadataWarnings : [];
      const warnBadges = warns.length
        ? warns.map((w) => `<span class="badge-warn">${escapeHtml(w)}</span>`).join('')
        : `<span class="badge-ok">OK</span>`;
      const ovBadge = it.hasManualOverride ? `<span class="badge-ov">Override</span>` : '';
      const tip = buildHealthSuggestion(warns);
      return `<div class="health-row">
        <div class="health-meta">
          <div><strong>${escapeHtml(it.artist)}</strong> — ${escapeHtml(it.title)} <span style="color:var(--muted);font-size:12px;">(${escapeHtml(it.primaryGenre || '—')} • ${escapeHtml(it.year || '—')} • ${escapeHtml(it.scene || 'global')})</span></div>
          <div class="health-badges">${warnBadges}${ovBadge}</div>
          <div class="health-hint">${escapeHtml(tip)}</div>
        </div>
        <div class="health-actions">
          <button type="button" class="btn-secondary btn-reenrich" data-id="${escapeHtml(it.id)}" data-title="${escapeHtml(it.title)}">${escapeHtml(t('health.reenrichBtn'))}</button>
          <button type="button" class="btn-secondary btn-override" data-id="${escapeHtml(it.id)}" data-title="${escapeHtml(it.artist + ' - ' + it.title)}" data-genre="${escapeHtml(it.primaryGenre || '')}" data-year="${escapeHtml(it.year || '')}" data-scene="${escapeHtml(it.scene || 'global')}">${escapeHtml(t('health.overrideBtn'))}</button>
          <button type="button" class="btn-secondary btn-apply-artist" data-id="${escapeHtml(it.id)}" data-artist="${escapeHtml(it.artist || '')}" data-lang="${escapeHtml(it.vocalLanguage || '')}" data-genre="${escapeHtml(it.primaryGenre || '')}" data-title="${escapeHtml(it.artist || '')}">${escapeHtml(t('health.applyArtistBtn'))}</button>
        </div>
      </div>`;
    }).join('');
  }

  async function loadMetadataHealth() {
    try {
      const filter = $('healthFilterSelect') ? $('healthFilterSelect').value : 'all';
      const search = $('healthSearchInput') ? $('healthSearchInput').value.trim() : '';
      const qs = new URLSearchParams({ filter, search, limit: '60' });
      const { ok, data } = await apiFetch(`/api/dashboard/metadata-health?${qs.toString()}`, { method: 'GET' });
      if (ok && data.ok) renderMetadataHealth(data);
    } catch (err) {
      console.warn('Metadata health refresh failed:', err);
    }
  }

  let metadataAuditPollTimer = null;
  let metadataAuditWasRunning = false;
  function renderMetadataAuditStatus(data) {
    const disk = data.diskWrite || data.lastSave || null;
    const badge = $('healthDiskBadge');
    if (badge) {
      if (!disk) {
        badge.textContent = t('health.diskChecking');
        badge.className = 'pill';
      } else if (disk.ok) {
        badge.textContent = t('health.diskOk', { count: disk.count ?? disk.saved ?? 0 });
        badge.className = 'pill ok';
      } else {
        badge.textContent = t('health.diskErr');
        badge.className = 'pill';
      }
    }
    const bar = $('healthAuditProgressBar');
    const txt = $('healthAuditProgressText');
    const progress = Math.max(0, Math.min(100, Number(data.percent) || 0));
    if (bar) bar.style.width = `${progress}%`;
    if (txt) {
      if (data.running && data.phase === 'wikidata') {
        const wp = data.wikidataPrepass || {};
        txt.textContent = t('health.wikidataProgress', {
          processed: wp.processedArtists || 0,
          total: wp.totalArtists || wp.fetched || wp.queried || 0,
          batches: wp.batches || 0,
          totalBatches: wp.totalBatches || 0,
          resolved: wp.resolved || 0,
        });
      } else if (data.running) {
        let line = t(data.forceRebuild ? 'health.rebuildProgress' : 'health.auditProgress', { processed: data.processed || 0, total: data.total || 0, percent: progress, repaired: data.repaired || 0 });
        if (data.current?.artist) line += ` · ${t('health.auditCurrent', { artist: data.current.artist, title: data.current.title || '' })}`;
        txt.textContent = line;
      } else if (data.phase === 'completed') {
        txt.textContent = t('health.auditDone', { repaired: data.repaired || 0, remaining: data.remaining || 0 });
      } else if (data.phase === 'error') {
        txt.textContent = data.error || t('health.auditFailed');
      } else {
        txt.textContent = t('health.auditIdle');
      }
    }
    const srcEl = $('healthSourceStats');
    if (srcEl) {
      const runSrc = data.sourceStats || {};
      const totalSrc = data.passportSourceCounts || {};
      const defs = [
        ['wikidata', 'health.sourceWikidata'],
        ['acousticbrainz', 'health.sourceAcousticbrainz'],
        ['musicbrainz', 'health.sourceMusicbrainz'],
        ['deezer', 'health.sourceDeezer'],
        ['discogs', 'health.sourceDiscogs'],
        ['itunes', 'health.sourceItunes'],
        ['lrclib', 'health.sourceLrclib'],
        ['listenbrainz', 'health.sourceListenbrainz'],
        ['local_dsp', 'health.sourceLocalDsp'],
      ];
      srcEl.innerHTML = `<span style="color:var(--muted);">${escapeHtml(t('health.sourcesTitle'))}</span>` + defs.map(([key, labelKey]) =>
        `<span class="pill">${escapeHtml(t(labelKey))}: <strong>${Number(runSrc[key]) || 0}</strong> / ${Number(totalSrc[key]) || 0}</span>`
      ).join('');
    }
    const wrap = $('healthAuditRemainingWrap');
    const title = $('healthAuditRemainingTitle');
    const listEl = $('healthAuditRemainingList');
    if (!wrap || !title || !listEl) return;
    const remaining = Array.isArray(data.remainingManual) ? data.remainingManual : [];
    if (remaining.length === 0) {
      wrap.classList.add('hidden');
      listEl.innerHTML = '';
      return;
    }
    wrap.classList.remove('hidden');
    title.textContent = t('health.remainingTitle', { count: data.remaining || remaining.length });
    listEl.innerHTML = remaining.map((it) => {
      const warns = Array.isArray(it.metadataWarnings) ? it.metadataWarnings : [];
      if (it.missingVocalLanguage) warns.push('missing_vocal_language');
      const badges = warns.map((w) => `<span class="badge-warn">${escapeHtml(w)}</span>`).join('');
      return `<div class="list-item"><div><strong>${escapeHtml(it.artist || '')}</strong> — ${escapeHtml(it.title || '')}<div class="health-badges">${badges}</div></div></div>`;
    }).join('');
  }

  async function loadMetadataAuditStatus() {
    try {
      const { ok, data } = await apiFetch('/api/dashboard/metadata-health/audit-status', { method: 'GET' });
      if (ok && data.ok) {
        renderMetadataAuditStatus(data);
        if (data.running) {
          metadataAuditWasRunning = true;
          if (!metadataAuditPollTimer) {
            metadataAuditPollTimer = setTimeout(async () => {
              metadataAuditPollTimer = null;
              await loadMetadataAuditStatus();
            }, 1000);
          }
        } else if (metadataAuditWasRunning) {
          metadataAuditWasRunning = false;
          loadMetadataHealth();
        }
      }
    } catch (err) {
      console.warn('Metadata audit status failed:', err);
    }
  }

  async function isAuditStillRunning() {
    try {
      const { ok, data } = await apiFetch('/api/dashboard/metadata-health/audit-status', { method: 'GET' });
      return Boolean(ok && data.ok && data.running);
    } catch {
      return false;
    }
  }

  async function startMetadataAuditRepair() {
    const btn = $('btnAuditRepair');
    if (btn) btn.disabled = true;
    try {
      const { ok, data } = await apiFetch('/api/dashboard/metadata-health/audit-repair', { method: 'POST', body: JSON.stringify({}) });
      if (ok && data.ok) {
        showToast(t('health.auditStarted'));
        renderMetadataAuditStatus(data);
        if (!metadataAuditPollTimer) {
          metadataAuditPollTimer = setTimeout(async () => {
            metadataAuditPollTimer = null;
            await loadMetadataAuditStatus();
          }, 700);
        }
      } else {
        showToast(data.error || t('health.auditFailed'));
      }
    } catch (err) {
      showToast(err?.message || t('health.auditFailed'));
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function saveHealthSchema() {
    const sel = $('healthSchemaSelect');
    if (!sel) return;
    const version = Number(sel.value) === 12 ? 12 : 14;
    try {
      const { ok, data } = await apiFetch('/api/dashboard/config', {
        method: 'POST',
        body: JSON.stringify({ passportSchemaVersion: version }),
      });
      if (ok && data.ok) {
        showToast(t('health.schemaSaved', { version }));
      } else {
        showToast((data && data.error) || t('health.schemaSaveFailed'));
      }
    } catch (err) {
      showToast(err?.message || t('health.schemaSaveFailed'));
    }
  }

  async function startForceRebuild() {
    const btn = $('btnForceRebuild');
    const sel = $('healthSchemaSelect');
    const version = sel && Number(sel.value) === 12 ? 12 : 14;
    if (btn) btn.disabled = true;
    try {
      const { ok, data } = await apiFetch('/api/dashboard/metadata-health/audit-repair', {
        method: 'POST',
        body: JSON.stringify({ forceRebuild: true, schemaVersion: version }),
      });
      if (ok && data.ok) {
        showToast(t('health.rebuildStarted', { version }));
        renderMetadataAuditStatus(data);
        if (!metadataAuditPollTimer) {
          metadataAuditPollTimer = setTimeout(async () => {
            metadataAuditPollTimer = null;
            await loadMetadataAuditStatus();
          }, 700);
        }
      } else {
        showToast((data && data.error) || t('health.auditFailed'));
      }
    } catch (err) {
      showToast(err?.message || t('health.auditFailed'));
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function renderUserDossiers(dossiers) {
    lastDossiersData = dossiers;
    const sel = $('dossierUserSelect');
    const container = $('dossiersContainer');
    if (!container) return;
    const list = Array.isArray(dossiers) ? dossiers : [];
    if (sel) {
      const prevVal = sel.value || '__all__';
      sel.innerHTML = `<option value="__all__">${escapeHtml(t('dossiers.allUsers'))}</option>` +
        list.map((d) => `<option value="${escapeHtml(d.username)}">${escapeHtml(d.username)}</option>`).join('');
      if ([...sel.options].some((o) => o.value === prevVal)) sel.value = prevVal;
    }
    const activeFilter = sel ? sel.value : '__all__';
    const filtered = activeFilter === '__all__' ? list : list.filter((d) => d.username === activeFilter);
    if (filtered.length === 0) {
      container.innerHTML = `<div class="list-item"><span style="color:var(--muted);">${escapeHtml(t('dossiers.empty'))}</span></div>`;
      return;
    }
    container.innerHTML = filtered.map((d) => {
      const genresHtml = Array.isArray(d.topGenres) && d.topGenres.length > 0
        ? d.topGenres.map((g) => `<span class="pill">${escapeHtml(g.genre)} (${Math.round(g.score * 100)}%)</span>`).join('')
        : `<span style="color:var(--muted);font-size:12px;">${escapeHtml(t('dossiers.noGenres'))}</span>`;
      return `<div class="dossier-card">
        <div class="dossier-head">
          <strong>@${escapeHtml(d.username)}</strong>
          <span class="pill ok">${escapeHtml(t('dossiers.weight', { pct: d.tieBreakerWeightPct || 0 }))}</span>
        </div>
        <div style="font-size:12px;color:var(--muted);">
          ${escapeHtml(t('dossiers.listens'))}: <strong>${d.totalListens || 0}</strong> ·
          ${escapeHtml(t('dossiers.completions'))}: <strong>${d.totalCompletions || 0}</strong> ·
          ${escapeHtml(t('dossiers.skips'))}: <strong>${d.rapidSkipsCount || 0}</strong> ·
          ${escapeHtml(t('dossiers.dislikes'))}: <strong>${d.dislikesCount || 0}</strong>
        </div>
        <div class="dossier-genres">${genresHtml}</div>
      </div>`;
    }).join('');
  }

  async function loadUserDossiers() {
    try {
      const { ok, data } = await apiFetch('/api/dashboard/dossiers', { method: 'GET' });
      if (ok && data.ok) renderUserDossiers(data.dossiers);
    } catch (err) {
      console.warn('Dossiers refresh failed:', err);
    }
  }

  // Auth form submit
  $('authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pwd = $('authPassword').value;
    const errEl = $('authError');
    errEl.classList.add('hidden');

    if (isFirstTimeSetup) {
      const confirmPwd = $('authPasswordConfirm').value;
      if (pwd.trim().length < 8) {
        errEl.textContent = t('auth.pwdMinLen');
        errEl.classList.remove('hidden');
        return;
      }
      if (pwd !== confirmPwd) {
        errEl.textContent = t('auth.pwdMismatch');
        errEl.classList.remove('hidden');
        return;
      }
    }

    const endpoint = isFirstTimeSetup ? '/api/admin/auth/setup' : '/api/admin/auth/login';
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: pwd }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok || !data.token) {
        errEl.textContent = data.error || t('auth.failed');
        errEl.classList.remove('hidden');
        return;
      }
      authToken = data.token;
      sessionStorage.setItem(TOKEN_KEY, authToken);
      $('authPassword').value = '';
      $('authPasswordConfirm').value = '';
      showDashboard();
    } catch (err) {
      errEl.textContent = err.message || t('auth.networkErr');
      errEl.classList.remove('hidden');
    }
  });

  // Save Subsonic config
  $('subsonicForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('btnSaveSubsonic');
    btn.disabled = true;
    try {
      const payload = {
        navidromeUrl: $('cfgNavUrl').value.trim(),
        subsonicUser: $('cfgSubUser').value.trim(),
      };
      const pass = $('cfgSubPass').value;
      if (pass) payload.subsonicPass = pass;
      const { ok, data } = await apiFetch('/api/dashboard/config', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (!ok || !data.ok) {
        setStatusBanner('subsonicStatus', 'err', data.error || t('common.saveErr'));
      } else {
        $('cfgSubPass').value = '';
        setStatusBanner('subsonicStatus', 'ok', t('server.savedBanner'));
        showToast(t('server.savedToast'));
        await loadOverview(true);
      }
    } finally {
      btn.disabled = false;
    }
  });

  // Test Subsonic connection
  $('btnTestSubsonic').addEventListener('click', async () => {
    const btn = $('btnTestSubsonic');
    btn.disabled = true;
    setStatusBanner('subsonicStatus', '', t('server.testing'));
    try {
      const { data } = await apiFetch('/api/dashboard/test-subsonic', {
        method: 'POST',
        body: JSON.stringify({
          navidromeUrl: $('cfgNavUrl').value.trim(),
          subsonicUser: $('cfgSubUser').value.trim(),
          subsonicPass: $('cfgSubPass').value,
        }),
      });
      if (data.ok) {
        setStatusBanner(
          'subsonicStatus',
          'ok',
          t('server.testOk', { type: data.type || 'Subsonic', ver: data.serverVersion || 'ok', ms: data.latencyMs })
        );
      } else {
        setStatusBanner('subsonicStatus', 'err', t('server.testFail', { err: data.error || 'error' }));
      }
    } finally {
      btn.disabled = false;
    }
  });

  // Manual scan
  $('btnManualScan').addEventListener('click', async () => {
    const btn = $('btnManualScan');
    btn.disabled = true;
    setStatusBanner('subsonicStatus', '', t('server.scanRunning'));
    try {
      const { ok, data } = await apiFetch('/api/dashboard/scan', { method: 'POST', body: '{}' });
      if (ok && data.ok) {
        setStatusBanner(
          'subsonicStatus',
          'ok',
          t('server.scanOk', {
            tracks: data.nasTracksIndexed,
            artists: data.nasArtistsIndexed,
            passports: data.passportsIndexed,
          })
        );
        showToast(t('server.scanToast'));
        await loadOverview(false);
      } else {
        setStatusBanner('subsonicStatus', 'err', data.error || t('server.scanErr'));
      }
    } finally {
      btn.disabled = false;
    }
  });

  // Dashboard Section Pill Tabs (Taktis-style navigation)
  if ($('dashTabs')) {
    $('dashTabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.tab-pill');
      if (!btn) return;
      const tab = btn.getAttribute('data-tab') || 'all';
      document.querySelectorAll('#dashTabs .tab-pill').forEach((el) => {
        el.classList.toggle('active', el === btn);
      });
      document.querySelectorAll('main.grid > section[data-section]').forEach((sec) => {
        const secName = sec.getAttribute('data-section');
        sec.classList.toggle('hidden', tab !== 'all' && secName !== tab);
      });
    });
  }

  // Save Optional Upgrades & Time Capsule
  if ($('upgradesForm')) {
    $('upgradesForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('btnSaveUpgrades');
      btn.disabled = true;
      try {
        const payload = {
          audioMuseUrl: $('cfgAudioMuseUrl').value.trim(),
          audioMuseWeight: Number($('cfgAudioMuseWeight').value || 0.15),
          timeCapsuleMinPlays: parseInt($('cfgTcMinPlays').value || '5', 10),
          timeCapsuleMinDays: parseInt($('cfgTcMinDays').value || '90', 10),
        };
        const { ok, data } = await apiFetch('/api/dashboard/config', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        if (!ok || !data.ok) {
          setStatusBanner('upgradesStatus', 'err', data.error || t('common.saveErr'));
        } else {
          setStatusBanner('upgradesStatus', 'ok', t('upgrades.savedBanner'));
          showToast(t('upgrades.savedToast'));
          await loadOverview(true);
        }
      } finally {
        btn.disabled = false;
      }
    });
  }

  if ($('btnTestAudioMuse')) {
    $('btnTestAudioMuse').addEventListener('click', async () => {
      const btn = $('btnTestAudioMuse');
      btn.disabled = true;
      try {
        const { ok, data } = await apiFetch('/api/dashboard/test-audiomuse', {
          method: 'POST',
          body: JSON.stringify({ audioMuseUrl: $('cfgAudioMuseUrl').value.trim() }),
        });
        if (ok && data.ok) {
          if (data.autoDetected && data.url && $('cfgAudioMuseUrl')) {
            $('cfgAudioMuseUrl').value = data.url;
          }
          setStatusBanner('upgradesStatus', 'ok', t('upgrades.testOk', { ms: data.latencyMs, ep: data.endpoint }));
        } else {
          setStatusBanner('upgradesStatus', 'err', data.error || t('upgrades.testErr'));
        }
      } finally {
        btn.disabled = false;
      }
    });
  }

  // Save External Discovery config
  $('discoveryForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('btnSaveDiscovery');
    btn.disabled = true;
    try {
      const payload = {
        listenbrainzUser: $('cfgLbUser').value.trim(),
        lastfmUser: $('cfgLfmUser').value.trim(),
      };
      const lbTok = $('cfgLbToken').value.trim();
      const lfmKey = $('cfgLfmKey').value.trim();
      if (lbTok) payload.listenbrainzToken = lbTok;
      if (lfmKey) payload.lastfmApiKey = lfmKey;

      const { ok, data } = await apiFetch('/api/dashboard/config', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (!ok || !data.ok) {
        setStatusBanner('discoveryStatus', 'err', data.error || t('common.saveErr'));
      } else {
        $('cfgLbToken').value = '';
        $('cfgLfmKey').value = '';
        setStatusBanner('discoveryStatus', 'ok', t('discovery.savedBanner'));
        await apiFetch('/api/dashboard/discovery/refresh', { method: 'POST', body: '{}' });
        showToast(t('discovery.savedToast'));
        await loadOverview(true);
      }
    } finally {
      btn.disabled = false;
    }
  });

  // Save / Delete Per-User Discovery Overrides
  $('discoveryUserForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = $('cfgOvNavUser').value.trim();
    if (!username) {
      setStatusBanner('discoveryUserStatus', 'err', t('discovery.ovUserRequired'));
      return;
    }
    const btn = $('btnSaveDiscoveryUser');
    btn.disabled = true;
    try {
      const payload = {
        username,
        listenbrainzUser: $('cfgOvLbUser').value.trim(),
        lastfmUser: $('cfgOvLfmUser').value.trim(),
      };
      const lbTok = $('cfgOvLbToken').value.trim();
      const lfmKey = $('cfgOvLfmKey').value.trim();
      if (lbTok) payload.listenbrainzToken = lbTok;
      if (lfmKey) payload.lastfmApiKey = lfmKey;

      const { ok, data } = await apiFetch('/api/dashboard/discovery/users', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (!ok || !data.ok) {
        setStatusBanner('discoveryUserStatus', 'err', data.error || t('common.saveErr'));
      } else {
        $('cfgOvNavUser').value = '';
        $('cfgOvLbUser').value = '';
        $('cfgOvLbToken').value = '';
        $('cfgOvLfmUser').value = '';
        $('cfgOvLfmKey').value = '';
        setStatusBanner('discoveryUserStatus', 'ok', t('discovery.ovSaved', { user: username }));
        await loadOverview(true);
      }
    } finally {
      btn.disabled = false;
    }
  });

  $('discoveryUsersList').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-del-discovery-user]');
    if (!btn) return;
    const username = btn.getAttribute('data-del-discovery-user');
    if (!username) return;
    btn.disabled = true;
    try {
      const { ok, data } = await apiFetch('/api/dashboard/discovery/users', {
        method: 'POST',
        body: JSON.stringify({ action: 'delete', username }),
      });
      if (ok && data.ok) {
        setStatusBanner('discoveryUserStatus', 'ok', t('discovery.ovRemoved', { user: username }));
        await loadOverview(true);
      }
    } finally {
      btn.disabled = false;
    }
  });

  // Refresh Weekly Discovery
  $('btnRefreshWeekly').addEventListener('click', async () => {
    const btn = $('btnRefreshWeekly');
    btn.disabled = true;
    setStatusBanner('discoveryStatus', '', t('discovery.refreshing'));
    try {
      const { ok, data } = await apiFetch('/api/dashboard/discovery/refresh', {
        method: 'POST',
        body: '{}',
      });
      if (ok && data.ok) {
        setStatusBanner(
          'discoveryStatus',
          'ok',
          t('discovery.refreshedBanner', { count: data.playlistCount })
        );
        showToast(t('discovery.refreshedToast'));
        await loadOverview(false);
      } else {
        setStatusBanner('discoveryStatus', 'err', data.error || t('discovery.refreshErr'));
      }
    } finally {
      btn.disabled = false;
    }
  });

  // Change Dashboard Admin Password
  $('changePasswordForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const currentPassword = $('cfgCurrAdminPass').value;
    const newPassword = $('cfgNewAdminPass').value.trim();
    const confirmPassword = $('cfgConfirmAdminPass').value.trim();

    if (!currentPassword) {
      setStatusBanner('adminPassStatus', 'err', t('adminPass.currRequired'));
      return;
    }
    if (newPassword.length < 8) {
      setStatusBanner('adminPassStatus', 'err', t('auth.pwdMinLen'));
      return;
    }
    if (newPassword !== confirmPassword) {
      setStatusBanner('adminPassStatus', 'err', t('auth.pwdMismatch'));
      return;
    }

    const btn = $('btnChangeAdminPass');
    btn.disabled = true;
    try {
      const { ok, data } = await apiFetch('/api/dashboard/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      if (!ok || !data.ok) {
        setStatusBanner('adminPassStatus', 'err', data.error || t('common.saveErr'));
      } else {
        if (data.token) {
          authToken = data.token;
          sessionStorage.setItem(TOKEN_KEY, authToken);
        }
        $('cfgCurrAdminPass').value = '';
        $('cfgNewAdminPass').value = '';
        $('cfgConfirmAdminPass').value = '';
        setStatusBanner('adminPassStatus', 'ok', t('adminPass.savedBanner'));
        showToast(t('adminPass.savedToast'));
      }
    } finally {
      btn.disabled = false;
    }
  });

  // Clear Cache
  $('btnClearCache').addEventListener('click', async () => {
    const btn = $('btnClearCache');
    btn.disabled = true;
    try {
      const { ok, data } = await apiFetch('/api/dashboard/cache/clear', { method: 'POST', body: '{}' });
      if (ok && data.ok) {
        showToast(t('cache.clearedToast', { count: data.removedEntries }));
        await loadOverview(false);
      }
    } finally {
      btn.disabled = false;
    }
  });

  // Quick Connect QR inputs & copy
  $('qrEngineUrl').addEventListener('input', updateQrPreview);
  $('qrNavUrl').addEventListener('input', updateQrPreview);
  $('btnCopyQuickLink').addEventListener('click', async () => {
    const uri = buildQuickConnectUri();
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(uri);
      } else {
        const ta = document.createElement('textarea');
        ta.value = uri;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      showToast(t('qr.copiedToast'));
    } catch {
      showToast(t('qr.copyFallback'));
    }
  });

  $('btnRefreshAll').addEventListener('click', () => {
    loadOverview(false);
    loadMetadataHealth();
    loadMetadataAuditStatus();
    loadUserDossiers();
  });

  if ($('discogsForm')) {
    $('discogsForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = $('cfgDiscogsToken');
      const token = input ? input.value.trim() : '';
      if (!token) {
        setStatusBanner('healthConfigStatus', 'err', t('health.discogsSaveErr'));
        return;
      }
      const btn = $('btnSaveDiscogs');
      if (btn) btn.disabled = true;
      try {
        const { ok, data } = await apiFetch('/api/dashboard/config', {
          method: 'POST',
          body: JSON.stringify({ discogsToken: token }),
        });
        if (!ok || !data.ok) {
          setStatusBanner('healthConfigStatus', 'err', (data && data.error) || t('health.discogsSaveErr'));
        } else {
          if (input) input.value = '';
          setStatusBanner('healthConfigStatus', 'ok', t('health.discogsSavedToast'));
          showToast(t('health.discogsSavedToast'));
          await loadOverview(true);
        }
      } catch (err) {
        setStatusBanner('healthConfigStatus', 'err', err?.message || t('health.discogsSaveErr'));
      } finally {
        if (btn) btn.disabled = false;
      }
    });
  }
  if ($('btnClearDiscogs')) {
    $('btnClearDiscogs').addEventListener('click', async () => {
      const btn = $('btnClearDiscogs');
      if (btn) btn.disabled = true;
      try {
        const { ok, data } = await apiFetch('/api/dashboard/config', {
          method: 'POST',
          body: JSON.stringify({ clearDiscogsToken: true }),
        });
        if (!ok || !data.ok) {
          setStatusBanner('healthConfigStatus', 'err', (data && data.error) || t('health.discogsSaveErr'));
        } else {
          if ($('cfgDiscogsToken')) $('cfgDiscogsToken').value = '';
          setStatusBanner('healthConfigStatus', 'ok', t('health.discogsClearedToast'));
          showToast(t('health.discogsClearedToast'));
          await loadOverview(true);
        }
      } catch (err) {
        setStatusBanner('healthConfigStatus', 'err', err?.message || t('health.discogsSaveErr'));
      } finally {
        if (btn) btn.disabled = false;
      }
    });
  }

  if ($('btnToggleDsp')) $('btnToggleDsp').addEventListener('click', toggleAudioDsp);
  if ($('btnAuditRepair')) $('btnAuditRepair').addEventListener('click', startMetadataAuditRepair);
  if ($('btnForceRebuild')) $('btnForceRebuild').addEventListener('click', startForceRebuild);
  if ($('healthSchemaSelect')) $('healthSchemaSelect').addEventListener('change', saveHealthSchema);
  if ($('btnRefreshHealth')) $('btnRefreshHealth').addEventListener('click', () => { loadMetadataHealth(); loadMetadataAuditStatus(); });
  if ($('healthFilterSelect')) $('healthFilterSelect').addEventListener('change', loadMetadataHealth);
  if ($('healthSearchInput')) $('healthSearchInput').addEventListener('input', loadMetadataHealth);
  if ($('btnRefreshDossiers')) $('btnRefreshDossiers').addEventListener('click', loadUserDossiers);
  if ($('dossierUserSelect')) $('dossierUserSelect').addEventListener('change', () => renderUserDossiers(lastDossiersData || []));

  if ($('btnCloseOverride')) {
    $('btnCloseOverride').addEventListener('click', () => {
      activeOverrideTrackId = null;
      $('healthOverridePanel').classList.add('hidden');
    });
  }
  if ($('btnSaveOverride')) {
    $('btnSaveOverride').addEventListener('click', async () => {
      if (!activeOverrideTrackId) return;
      const btn = $('btnSaveOverride');
      btn.disabled = true;
      try {
        const payload = {
          trackId: activeOverrideTrackId,
          primaryGenre: $('ovPrimaryGenre').value.trim(),
          year: $('ovOriginalYear').value.trim() ? Number($('ovOriginalYear').value.trim()) : undefined,
          scene: $('ovScene').value.trim() || undefined,
        };
        const { ok, data } = await apiFetch('/api/dashboard/metadata-health/override', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        if (ok && data.ok) {
          showToast(t('health.overrideOk', { title: $('healthOverrideTrackLabel').textContent }));
          $('healthOverridePanel').classList.add('hidden');
          activeOverrideTrackId = null;
          await loadMetadataHealth();
        }
      } finally {
        btn.disabled = false;
      }
    });
  }
  if ($('healthTrackList')) {
    $('healthTrackList').addEventListener('click', async (e) => {
      const reBtn = e.target.closest('.btn-reenrich');
      if (reBtn) {
        reBtn.disabled = true;
        try {
          const trackId = reBtn.getAttribute('data-id');
          const title = reBtn.getAttribute('data-title') || trackId;
          const { ok, data } = await apiFetch('/api/dashboard/metadata-health/reenrich', {
            method: 'POST',
            body: JSON.stringify({ trackId }),
          });
          if (ok && data.ok) {
            showToast(t('health.reenrichOk', { title }));
            await loadMetadataHealth();
          }
        } finally {
          reBtn.disabled = false;
        }
        return;
      }
      const applyBtn = e.target.closest('.btn-apply-artist');
      if (applyBtn) {
        applyBtn.disabled = true;
        try {
          const artist = applyBtn.getAttribute('data-artist') || applyBtn.getAttribute('data-title') || '';
          const payload = {
            trackId: applyBtn.getAttribute('data-id'),
            artist,
            vocalLanguage: applyBtn.getAttribute('data-lang') || undefined,
            primaryGenre: applyBtn.getAttribute('data-genre') || undefined,
          };
          const { ok, data } = await apiFetch('/api/dashboard/metadata-health/artist-apply', {
            method: 'POST',
            body: JSON.stringify(payload),
          });
          if (ok && data.ok) {
            showToast(t('health.applyArtistOk', { artist, count: data.updated || 0 }));
            await loadMetadataHealth();
          }
        } finally {
          applyBtn.disabled = false;
        }
        return;
      }
      const ovBtn = e.target.closest('.btn-override');
      if (ovBtn) {
        activeOverrideTrackId = ovBtn.getAttribute('data-id');
        $('healthOverrideTrackLabel').textContent = ovBtn.getAttribute('data-title') || activeOverrideTrackId;
        $('ovPrimaryGenre').value = ovBtn.getAttribute('data-genre') || '';
        $('ovOriginalYear').value = ovBtn.getAttribute('data-year') || '';
        $('ovScene').value = ovBtn.getAttribute('data-scene') || '';
        $('healthOverridePanel').classList.remove('hidden');
      }
    });
  }
  $('btnLogout').addEventListener('click', () => {
    authToken = '';
    sessionStorage.removeItem(TOKEN_KEY);
    showAuthGate(false);
  });

  // Bootstrap auth status
  async function init() {
    applyTranslations();
    try {
      const headers = {};
      if (authToken) headers['X-Taktis-Token'] = authToken;
      const res = await fetch('/api/admin/auth/status', { headers });
      const st = await res.json();
      if (st.needsSetup || !st.hasAdminSecret) {
        showAuthGate(true);
      } else if (st.authenticated) {
        showDashboard();
      } else {
        showAuthGate(false);
      }
    } catch {
      showAuthGate(false, t('auth.unreachable'));
    }
  }

  init();
})();
