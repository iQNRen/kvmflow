export type Platform = 'windows' | 'macos' | 'unknown'

export type MachineRole = 'unset' | 'server' | 'client'

export type AppLanguage = 'cn' | 'en'

export type ThemeMode = 'system' | 'dark' | 'light'

export type ThemePreset = 'ocean' | 'aurora' | 'emerald' | 'graphite' | 'amber'

export type TransportPortMode = 'auto' | 'fixed'

export type UpdateChannel = 'stable' | 'beta'

export type ModifierTarget = 'control' | 'alt' | 'meta' | 'same'

export interface ModifierMap {
  control: ModifierTarget
  alt: ModifierTarget
  meta: ModifierTarget
}

export interface ScreenSwitchHotkeys {
  left: string
  right: string
  up: string
  down: string
}

export interface PairedController {
  id: string
  name: string
  host: string
  ip: string
  transportPublicKey: string
  protocolVersion: number
  clusterId: string
  pairedAtMs: number
}

export interface Screen {
  id: string
  deviceId: string
  name: string
  x: number
  y: number
  width: number
  height: number
  scale: number
  isPrimary: boolean
}

export type EdgeCrossingModifier = 'none' | 'alt' | 'control' | 'meta'

export interface Device {
  id: string
  name: string
  platform: Platform
  host: string
  macAddress?: string
  transportPort: number
  quicPort: number
  transportPublicKey: string
  protocolVersion: number
  color: string
  online: boolean
  inputReady: boolean
  upgrading?: boolean
  /** Multipliers this controller applies when driving the device. */
  pointerSpeed?: number
  scrollSpeed?: number
  invertScroll?: boolean
  role: 'local' | 'server' | 'client'
  source?: 'detected' | 'manual'
  screens: Screen[]
}

export interface LayoutState {
  devices: Device[]
  activeDeviceId: string
  selectedScreenId: string
  inputMode: 'control' | 'receive'
  machineRole: MachineRole
  clusterId: string
  pairSecret: string
  pairedControllers: PairedController[]
  clipboardSync: boolean
  clipboardOnDemand?: boolean
  clipboardPasteHotkey?: string
  fileTransferEnabled: boolean
  /** Controller (macOS): forward files that land in Downloads to the remote. */
  airdropRelay?: AirdropRelayMode
  /** Delete files from the KVMFlow Transfers folder after this many days; 0 keeps them. */
  transfersCleanupDays?: TransfersCleanupDays
  /** Controller: locking this machine locks its online clients too. */
  lockSync?: boolean
  inputProtection?: InputProtection
  language: AppLanguage
  themeMode: ThemeMode
  themePreset?: ThemePreset
  updateChannel: UpdateChannel
  performanceMonitor: boolean
  transportPortMode: TransportPortMode
  transportPort: number
  quicPort: number
  modifierRemap: boolean
  modifierMap: ModifierMap
  edgeSwitchHotkey: string
  screenSwitchHotkeys: ScreenSwitchHotkeys
  cursorLocked?: boolean
  edgeCrossingDelayMs?: 0 | 120 | 240
  edgeCrossingModifier?: EdgeCrossingModifier
  forwardSystemShortcuts?: boolean
  localOnlyHotkeys?: string[]
  preventSleep?: boolean
  edgeCornerDeadzonePx?: 0 | 20 | 40
  autoPauseFullscreen?: boolean
  remoteAccess?: RemoteAccessConfig
}

export interface RemoteAccessConfig {
  enabled: boolean
  deviceId: string
  accessPassword: string
  signalingUrl: string
  stunServers: string[]
  turnUrl: string
  turnUsername: string
  turnPassword: string
}

export interface CapturableDisplay {
  id: number
  name: string
  x: number
  y: number
  width: number
  height: number
  isPrimary: boolean
}

export interface RemoteViewerSessionInfo {
  sessionId: string
  engine: 'quic' | 'webrtc' | string
  peerName: string
  wsUrl: string
  state: string
  detail: string
  codec: string
}

export interface WebRtcHostStatus {
  hosting: boolean
  deviceId: string
  port: number
  browserUrls: string[]
  activeViewers: number
  codec: string
  pendingOfferReady: boolean
  signalingState: string
  signalingDetail: string
  error?: string | null
}

export interface PendingWebRtcAnswer {
  answerCode: string
  viewer: RemoteViewerSessionInfo
}

export type AirdropRelayMode = 'auto' | 'always' | 'never'
export type TransfersCleanupDays = 0 | 1 | 7 | 30

export interface InputProtection {
  localOnly: boolean
  protectFullscreen: boolean
  blockedApplications: string[]
  lockHotkey: string
}
