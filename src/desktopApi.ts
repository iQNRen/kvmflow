import { invoke, isTauri } from '@tauri-apps/api/core'
import { APP_VERSION, RELEASES_URL, REPOSITORY_URL, UPSTREAM_URL } from './constants'
import { defaultLayout } from './defaultLayout'
import type {
  AppStateSnapshot,
  DiagnosticInfo,
  DiscoveryStatus,
  InputServiceStatus,
  PerformanceSample,
  ReceivedTransferEntry,
  RuntimeStatus,
  SecondaryDisplayOptions,
  SecondaryDisplayStatus,
} from './runtime'
import type {
  CapturableDisplay,
  LayoutState,
  PendingWebRtcAnswer,
  RemoteViewerSessionInfo,
  UpdateChannel,
  WebRtcHostStatus,
} from './types'

export interface AppUpdateInfo {
  version: string
  currentVersion?: string
  date?: string
  body?: string
}

export interface AppUpdateCheckResult {
  available: boolean
  latestVersion?: string | null
  update?: AppUpdateInfo
}

interface UpdaterMetadata extends AppUpdateInfo {
  rid: number
  currentVersion: string
  rawJson: Record<string, unknown>
}

interface NativeUpdateCheckResult {
  available: boolean
  latestVersion: string | null
  update: UpdaterMetadata | null
}

export interface FileTransferSummary {
  targetName: string
  fileCount: number
  byteCount: number
}

// ponytail: static stopped-state stub so `npm run dev` in a plain browser still
// renders the layout editor; the real runtime lives in the Tauri backend.
const STUB_DETAIL = 'Available only in the Tauri desktop runtime.'

export async function setHotkeyRecording(recording: boolean, captured: string | null = null): Promise<void> {
  if (isTauri()) await invoke('set_hotkey_recording', { recording, captured });
}

const BROWSER_RUNTIME: RuntimeStatus = {
  started: false,
  transport: { state: 'stubbed', detail: STUB_DETAIL },
  capture: { state: 'stubbed', detail: STUB_DETAIL },
  inject: { state: 'stubbed', detail: STUB_DETAIL },
  clipboard: { state: 'stubbed', detail: STUB_DETAIL },
  privilege: { isElevated: false, canElevate: false, detail: STUB_DETAIL },
  macosPermissions: {
    accessibility: true,
    inputMonitoring: true,
    screenRecording: true,
  },
  inputService: {
    installed: false,
    running: false,
    workerSessionId: null,
    pipeAvailable: false,
    sasAvailable: false,
    detail: STUB_DETAIL,
  },
  discovery: {
    state: 'idle',
    detail: STUB_DETAIL,
    port: defaultLayout.transportPort,
    localPeer: {
      id: 'browser-preview',
      name: 'Browser preview',
      platform: navigator.platform,
      machineRole: defaultLayout.machineRole,
      clusterId: defaultLayout.clusterId,
      pairingRequired: false,
      host: 'localhost',
      ip: '127.0.0.1',
      transportPort: defaultLayout.transportPort,
      quicPort: defaultLayout.quicPort,
      transportPublicKey: '',
      protocolVersion: 1,
      screenCount: 0,
      inputReady: false,
      screens: [],
      appVersion: APP_VERSION,
      lastSeenMs: 0,
    },
    peers: [],
  },
  pairing: {
    state: 'idle',
    code: '',
    requesterName: '',
    requesterIp: '',
    expiresAtMs: 0,
    detail: '',
  },
}

let browserLayout = defaultLayout

export async function loadAppState(): Promise<AppStateSnapshot> {
  if (!isTauri()) {
    return {
      layout: browserLayout,
      runtime: BROWSER_RUNTIME,
    }
  }

  return invoke<AppStateSnapshot>('load_app_state')
}

export async function saveLayout(layout: LayoutState): Promise<AppStateSnapshot> {
  if (!isTauri()) {
    browserLayout = layout
    return {
      layout,
      runtime: BROWSER_RUNTIME,
    }
  }

  return invoke<AppStateSnapshot>('save_layout', { layout })
}

export async function resetPairing(): Promise<AppStateSnapshot> {
  if (!isTauri()) {
    return {
      layout: { ...defaultLayout, pairedControllers: [] },
      runtime: BROWSER_RUNTIME,
    }
  }

  return invoke<AppStateSnapshot>('reset_pairing')
}

export async function isAutostartEnabled(): Promise<boolean> {
  if (!isTauri()) {
    return false
  }

  return invoke<boolean>('is_autostart_enabled')
}

export async function setAutostart(enabled: boolean): Promise<boolean> {
  if (!isTauri()) {
    return enabled
  }

  return invoke<boolean>('set_autostart', { enabled })
}

export async function startRuntime(): Promise<RuntimeStatus> {
  if (!isTauri()) {
    return BROWSER_RUNTIME
  }

  return invoke<RuntimeStatus>('start_runtime')
}

export async function readRuntimeStatus(): Promise<RuntimeStatus> {
  if (!isTauri()) {
    return BROWSER_RUNTIME
  }

  return invoke<RuntimeStatus>('read_runtime_status')
}

export async function readDiagnosticInfo(): Promise<DiagnosticInfo> {
  if (!isTauri()) {
    return {
      report: STUB_DETAIL,
      appVersion: APP_VERSION,
      platform: navigator.platform,
      role: defaultLayout.machineRole,
      runtimeStarted: false,
      localName: BROWSER_RUNTIME.discovery.localPeer.name,
      localIp: BROWSER_RUNTIME.discovery.localPeer.ip,
      discoveryPort: BROWSER_RUNTIME.discovery.port,
      quicPort: BROWSER_RUNTIME.discovery.localPeer.quicPort,
      peerCount: 0,
      logDir: '',
      configDir: '',
      networkHint: STUB_DETAIL,
      firewallHint: STUB_DETAIL,
    }
  }

  return invoke<DiagnosticInfo>('read_diagnostic_info')
}

export async function openLogDirectory(): Promise<void> {
  if (!isTauri()) {
    return
  }

  await invoke('open_log_directory')
}

export async function openMacosPermissionSettings(
  target: 'accessibility' | 'input_monitoring' | 'screen_recording',
): Promise<void> {
  if (!isTauri()) {
    return
  }

  await invoke('open_macos_permission_settings', { target })
}

export async function resetMacosTccPermissions(): Promise<void> {
  if (!isTauri()) {
    return
  }

  await invoke('reset_macos_tcc_permissions')
}

export async function stopRuntime(): Promise<RuntimeStatus> {
  if (!isTauri()) {
    return BROWSER_RUNTIME
  }

  return invoke<RuntimeStatus>('stop_runtime')
}

export async function pasteRemoteClipboard(): Promise<void> {
  if (!isTauri()) return
  await invoke('paste_remote_clipboard')
}

export async function cancelFileTransfer(transferId: string): Promise<boolean> {
  if (!isTauri()) return false
  return invoke<boolean>('cancel_file_transfer', { transferId })
}

export async function scanLanPeers(): Promise<DiscoveryStatus> {
  if (!isTauri()) {
    return BROWSER_RUNTIME.discovery
  }

  return invoke<DiscoveryStatus>('scan_lan_peers')
}

export async function probeLanPeer(host: string) {
  if (!isTauri()) {
    throw new Error('Direct peer probing is available only in the Tauri desktop runtime.')
  }

  return invoke<DiscoveryStatus['localPeer']>('probe_lan_peer', { host })
}

export async function requestLanPairing(host: string) {
  if (!isTauri()) {
    throw new Error('LAN pairing is available only in the Tauri desktop runtime.')
  }

  return invoke<DiscoveryStatus['localPeer']>('request_lan_pairing', { host })
}

export async function confirmLanPairing(host: string, code: string) {
  if (!isTauri()) {
    throw new Error('LAN pairing is available only in the Tauri desktop runtime.')
  }

  return invoke<DiscoveryStatus['localPeer']>('confirm_lan_pairing', {
    host,
    code,
  })
}

export async function dismissPairingRequest(): Promise<RuntimeStatus> {
  if (!isTauri()) {
    return BROWSER_RUNTIME
  }

  return invoke<RuntimeStatus>('dismiss_pairing_request')
}

export async function writeClipboardText(text: string): Promise<void> {
  if (!isTauri()) {
    return
  }

  await invoke('write_clipboard_text', { text })
}

export async function readPerformanceSample(): Promise<PerformanceSample> {
  if (!isTauri()) {
    return {
      timestampMs: Date.now(),
      appCpuPercent: 0,
      appMemoryMb: 0,
      transportPackets: 0,
      inputEvents: 0,
      clipboardPackets: 0,
    }
  }

  return invoke<PerformanceSample>('read_performance_sample')
}

export async function restartAsAdmin(): Promise<void> {
  if (!isTauri()) {
    return
  }

  await invoke('restart_as_admin')
}

export async function readInputServiceStatus(): Promise<InputServiceStatus> {
  if (!isTauri()) {
    return BROWSER_RUNTIME.inputService
  }

  return invoke<InputServiceStatus>('read_input_service_status')
}

export async function installInputService(): Promise<InputServiceStatus> {
  if (!isTauri()) {
    return BROWSER_RUNTIME.inputService
  }

  return invoke<InputServiceStatus>('install_input_service')
}

export async function uninstallInputService(): Promise<InputServiceStatus> {
  if (!isTauri()) {
    return BROWSER_RUNTIME.inputService
  }

  return invoke<InputServiceStatus>('uninstall_input_service')
}

export async function sendSecureAttention(deviceId: string): Promise<void> {
  if (!isTauri()) {
    return
  }
  await invoke('send_secure_attention', { deviceId })
}

export async function setCursorLocked(locked: boolean): Promise<AppStateSnapshot | null> {
  if (!isTauri()) {
    return null
  }
  return invoke<AppStateSnapshot>('set_cursor_locked', { locked })
}

export async function switchToDevice(deviceId: string): Promise<void> {
  if (!isTauri()) {
    return
  }
  await invoke('switch_to_device', { deviceId })
}

export async function wakeDeviceWol(
  deviceId?: string,
  macAddress?: string,
  ipHint?: string,
): Promise<string> {
  if (!isTauri()) {
    return macAddress ?? ''
  }
  return invoke<string>('wake_device_wol', {
    deviceId: deviceId ?? null,
    macAddress: macAddress ?? null,
    ipHint: ipHint ?? null,
  })
}

export async function pickFilesForTransfer(pickFolders = false): Promise<string[]> {
  if (!isTauri()) {
    return []
  }
  return invoke<string[]>('pick_files_for_transfer', { pickFolders })
}

export async function openTransfersDirectory(): Promise<string> {
  if (!isTauri()) {
    return ''
  }
  return invoke<string>('open_transfers_directory')
}

export async function revealTransferEntry(path: string): Promise<void> {
  if (!isTauri() || !path) {
    return
  }
  await invoke('reveal_transfer_entry', { path })
}

export async function listReceivedTransfers(): Promise<ReceivedTransferEntry[]> {
  if (!isTauri()) {
    return []
  }
  return invoke<ReceivedTransferEntry[]>('list_received_transfers')
}

export async function readSecondaryDisplayStatus(): Promise<SecondaryDisplayStatus> {
  if (!isTauri()) {
    return {
      running: false,
      supported: false,
      permissionGranted: false,
      mirrorMain: false,
      width: 1920,
      height: 1200,
      hiDpi: true,
      targetFps: 45,
      port: 0,
      token: '',
      viewerUrl: '',
      viewerUrls: [],
      viewerCount: 0,
      framesSent: 0,
      displayId: 0,
      lastError: null,
    }
  }
  return invoke<SecondaryDisplayStatus>('read_secondary_display_status')
}

export async function startSecondaryDisplay(
  options: SecondaryDisplayOptions,
): Promise<SecondaryDisplayStatus> {
  if (!isTauri()) {
    throw new Error('Secondary display requires the Tauri desktop runtime.')
  }
  return invoke<SecondaryDisplayStatus>('start_secondary_display', { options })
}

export async function stopSecondaryDisplay(): Promise<SecondaryDisplayStatus> {
  if (!isTauri()) {
    return readSecondaryDisplayStatus()
  }
  return invoke<SecondaryDisplayStatus>('stop_secondary_display')
}

export async function requestScreenCapturePermission(): Promise<boolean> {
  if (!isTauri()) {
    return false
  }
  return invoke<boolean>('request_screen_capture_permission')
}

export async function openSecondaryDisplayViewer(
  url: string,
  title?: string,
  fullscreen = false,
): Promise<void> {
  if (!isTauri()) {
    window.open(url, '_blank', 'noopener,noreferrer')
    return
  }
  await invoke('open_secondary_display_viewer', {
    url,
    title: title ?? null,
    fullscreen,
  })
}

export async function sendFilesToDevice(deviceId: string, paths: string[]): Promise<FileTransferSummary> {
  if (!isTauri()) {
    return {
      targetName: 'Desktop fallback',
      fileCount: paths.length,
      byteCount: 0,
    }
  }

  return invoke<FileTransferSummary>('send_files_to_device', { deviceId, paths })
}

export async function requestClientUpdate(deviceId: string): Promise<void> {
  if (!isTauri()) {
    return
  }

  await invoke('request_client_update', { deviceId })
}

export async function fetchClientLog(deviceId: string): Promise<string> {
  if (!isTauri()) {
    return ''
  }

  return invoke<string>('fetch_client_log', { deviceId })
}

export async function relaunchApp(): Promise<void> {
  if (!isTauri()) {
    window.location.reload()
    return
  }

  const { relaunch } = await import('@tauri-apps/plugin-process')
  await relaunch()
}

export async function syncWindowChrome(theme: 'dark' | 'light'): Promise<void> {
  if (!isTauri()) {
    return
  }

  await invoke('sync_window_chrome', { theme })
}

export async function minimizeMainWindow(): Promise<void> {
  if (!isTauri()) {
    return
  }

  await invoke('minimize_main_window')
}

export async function hideMainWindow(): Promise<void> {
  if (!isTauri()) {
    return
  }

  await invoke('hide_main_window')
}

export async function startWindowDrag(): Promise<void> {
  if (!isTauri()) {
    return
  }

  await invoke('start_window_drag')
}

export async function toggleMaximizeMainWindow(): Promise<void> {
  if (!isTauri()) {
    return
  }

  await invoke('toggle_maximize_main_window')
}

export async function openMainWindowTab(tab?: 'layout' | 'devices' | 'displays' | 'transfers' | 'settings'): Promise<void> {
  if (!isTauri()) {
    return
  }

  await invoke('open_main_window_tab', { tab: tab ?? null })
}

export async function hidePopoverWindow(): Promise<void> {
  if (!isTauri()) {
    return
  }

  await invoke('hide_popover_window')
}

export async function quitApp(): Promise<void> {
  if (!isTauri()) {
    return
  }

  await invoke('quit_app')
}

export async function openRepositoryUrl(): Promise<void> {
  if (!isTauri()) {
    window.open(REPOSITORY_URL, '_blank', 'noopener,noreferrer')
    return
  }

  await invoke('open_repository_url')
}

export async function openUpstreamUrl(): Promise<void> {
  if (!isTauri()) {
    window.open(UPSTREAM_URL, '_blank', 'noopener,noreferrer')
    return
  }

  await invoke('open_upstream_url')
}

export async function openUpdateReleasePage(channel: UpdateChannel = 'stable'): Promise<void> {
  if (!isTauri()) {
    window.open(channel === 'beta' ? `${REPOSITORY_URL}/releases/tag/beta` : RELEASES_URL, '_blank', 'noopener,noreferrer')
    return
  }

  await invoke('open_releases_url', { channel })
}

export async function isPortableMode(): Promise<boolean> {
  if (!isTauri()) {
    return false
  }

  return invoke<boolean>('is_portable_mode')
}

export async function checkForAppUpdate(channel: UpdateChannel): Promise<AppUpdateCheckResult> {
  if (!isTauri()) {
    return { available: false }
  }

  const result = await invoke<NativeUpdateCheckResult>('check_app_update', { channel })
  if (!result.update) return { available: false, latestVersion: result.latestVersion }
  const { Update } = await import('@tauri-apps/plugin-updater')
  const update = new Update(result.update)
  try {
    return {
      available: result.available,
      latestVersion: result.latestVersion,
      update: { version: update.version, currentVersion: update.currentVersion, date: update.date, body: update.body },
    }
  } finally {
    await update.close()
  }
}

export async function setAppUpgrading(enabled: boolean): Promise<void> {
  if (!isTauri()) return
  await invoke('set_app_upgrading', { enabled })
}

export async function installAppUpdate(channel: UpdateChannel): Promise<boolean> {
  if (!isTauri()) {
    return false
  }

  const [{ Update }, { relaunch }] = await Promise.all([
    import('@tauri-apps/plugin-updater'),
    import('@tauri-apps/plugin-process'),
  ])
  const result = await invoke<NativeUpdateCheckResult>('check_app_update', { channel })
  if (!result.available || !result.update) return false
  const update = new Update(result.update)

  await setAppUpgrading(true).catch(() => {})
  let handedOff = false
  try {
    await update.download()
    // On Windows install() ends this process without the exit hooks: close
    // the network first so the controller reconnects at once (to the input
    // service while the installer runs) instead of timing out.
    await invoke('prepare_update_install').catch(() => {})
    handedOff = true
    await update.install()
  } catch (error) {
    await setAppUpgrading(false).catch(() => {})
    if (handedOff) {
      await startRuntime().catch(() => {})
    }
    throw error
  } finally {
    await update.close().catch(() => {})
  }
  await relaunch()
  return true
}

export async function listRemoteDisplays(): Promise<CapturableDisplay[]> {
  if (!isTauri()) return []
  return invoke<CapturableDisplay[]>('list_remote_displays')
}

export async function readRemoteDesktopViewer(): Promise<RemoteViewerSessionInfo | null> {
  if (!isTauri()) return null
  return invoke<RemoteViewerSessionInfo | null>('read_remote_desktop_viewer')
}

export async function stopRemoteDesktopViewer(): Promise<void> {
  if (!isTauri()) return
  await invoke('stop_remote_desktop_viewer')
}

export async function startQuicRemoteDesktop(params: {
  deviceId?: string
  directHost?: string
  accessPassword?: string
  displayId?: number
  fps?: number
  preferH264?: boolean
}): Promise<RemoteViewerSessionInfo> {
  if (!isTauri()) {
    throw new Error('Remote desktop is only available in the Tauri desktop runtime.')
  }
  return invoke<RemoteViewerSessionInfo>('start_quic_remote_desktop', params)
}

export async function readWebRtcRemoteStatus(): Promise<WebRtcHostStatus> {
  if (!isTauri()) {
    return {
      hosting: false,
      deviceId: '482910374',
      port: 0,
      browserUrls: [],
      activeViewers: 0,
      codec: 'h264',
      pendingOfferReady: false,
      signalingState: 'idle',
      signalingDetail: 'Browser preview mode',
      error: null,
    }
  }
  return invoke<WebRtcHostStatus>('read_webrtc_remote_status')
}

export async function startWebRtcBrowserHost(): Promise<WebRtcHostStatus> {
  if (!isTauri()) {
    throw new Error('WebRTC host requires desktop runtime.')
  }
  return invoke<WebRtcHostStatus>('start_webrtc_browser_host')
}

export async function stopWebRtcBrowserHost(): Promise<WebRtcHostStatus> {
  if (!isTauri()) {
    return readWebRtcRemoteStatus()
  }
  return invoke<WebRtcHostStatus>('stop_webrtc_browser_host')
}

export async function createWebRtcOfferCode(): Promise<string> {
  if (!isTauri()) {
    throw new Error('WebRTC P2P offer requires desktop runtime.')
  }
  return invoke<string>('create_webrtc_offer_code')
}

export async function acceptWebRtcOfferCode(
  offerCode: string,
  accessPassword: string,
): Promise<PendingWebRtcAnswer> {
  if (!isTauri()) {
    throw new Error('WebRTC P2P answer requires desktop runtime.')
  }
  return invoke<PendingWebRtcAnswer>('accept_webrtc_offer_code', {
    offerCode,
    accessPassword,
  })
}

export async function completeWebRtcAnswerCode(answerCode: string): Promise<void> {
  if (!isTauri()) {
    throw new Error('WebRTC P2P completion requires desktop runtime.')
  }
  await invoke('complete_webrtc_answer_code', { answerCode })
}

export async function connectWebRtcSignaling(): Promise<WebRtcHostStatus> {
  if (!isTauri()) {
    return readWebRtcRemoteStatus()
  }
  return invoke<WebRtcHostStatus>('connect_webrtc_signaling')
}

export async function disconnectWebRtcSignaling(): Promise<WebRtcHostStatus> {
  if (!isTauri()) {
    return readWebRtcRemoteStatus()
  }
  return invoke<WebRtcHostStatus>('disconnect_webrtc_signaling')
}

export async function connectWebRtcById(
  deviceId: string,
  password: string,
): Promise<RemoteViewerSessionInfo> {
  if (!isTauri()) {
    throw new Error('WebRTC signaling connection requires desktop runtime.')
  }
  return invoke<RemoteViewerSessionInfo>('connect_webrtc_by_id', {
    deviceId,
    password,
  })
}
