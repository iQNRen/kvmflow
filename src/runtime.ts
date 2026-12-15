import type { LayoutState } from './types'

export interface NativeStageStatus {
  state: 'stubbed' | 'idle' | 'ready' | 'paused' | 'error'
  detail: string
}

export interface LanPeer {
  id: string
  name: string
  platform: string
  machineRole: string
  clusterId: string
  pairingRequired: boolean
  host: string
  ip: string
  transportPort: number
  quicPort: number
  transportPublicKey: string
  protocolVersion: number
  screenCount: number
  inputReady: boolean
  upgrading?: boolean
  screens: LanPeerScreen[]
  appVersion: string
  lastSeenMs: number
}

export interface LanPeerScreen {
  id: string
  name: string
  x: number
  y: number
  width: number
  height: number
  scale: number
  isPrimary: boolean
}

export interface DiscoveryStatus {
  state: 'idle' | 'ready' | 'error'
  detail: string
  port: number
  localPeer: LanPeer
  peers: LanPeer[]
}

export interface PairingStatus {
  state: 'idle' | 'available' | 'requested' | 'paired'
  code: string
  requesterName: string
  requesterIp: string
  expiresAtMs: number
  detail: string
}

export interface MacosPermissionsStatus {
  accessibility: boolean
  inputMonitoring: boolean
  screenRecording: boolean
}

export interface RuntimeStatus {
  started: boolean
  transport: NativeStageStatus
  capture: NativeStageStatus
  inject: NativeStageStatus
  clipboard: NativeStageStatus
  discovery: DiscoveryStatus
  pairing: PairingStatus
  privilege: PrivilegeStatus
  inputService: InputServiceStatus
  inputProtection?: InputProtectionStatus
  peerRtts?: Record<string, number>
  activeTargetDeviceId?: string | null
  macosPermissions?: MacosPermissionsStatus
}

export interface ReceivedTransferEntry {
  name: string
  path: string
  sizeBytes: number
  isDir: boolean
  modifiedMs: number
}

export interface SecondaryDisplayOptions {
  width: number
  height: number
  hiDpi: boolean
  targetFps: number
  quality: number
  mirrorMain: boolean
  preferredPort: number
}

export interface SecondaryDisplayStatus {
  running: boolean
  supported: boolean
  permissionGranted: boolean
  mirrorMain: boolean
  width: number
  height: number
  hiDpi: boolean
  targetFps: number
  port: number
  token: string
  viewerUrl: string
  viewerUrls: string[]
  viewerCount: number
  framesSent: number
  displayId: number
  lastError?: string | null
}

export interface InputProtectionStatus {
  reason: 'localOnly' | 'fullscreen' | 'application' | null
  application: string
  captureAvailable: boolean
}

export interface AppStateSnapshot {
  layout: LayoutState
  runtime: RuntimeStatus
}

export interface DiagnosticInfo {
  report: string
  appVersion: string
  platform: string
  role: string
  runtimeStarted: boolean
  localName: string
  localIp: string
  discoveryPort: number
  quicPort: number
  peerCount: number
  logDir: string
  configDir: string
  networkHint: string
  firewallHint: string
}

export interface PrivilegeStatus {
  isElevated: boolean
  canElevate: boolean
  detail: string
}

export interface InputServiceStatus {
  installed: boolean
  running: boolean
  workerSessionId?: number | null
  pipeAvailable: boolean
  sasAvailable: boolean
  detail: string
}

export interface PerformanceSample {
  timestampMs: number
  appCpuPercent: number
  appMemoryMb: number
  transportPackets: number
  inputEvents: number
  clipboardPackets: number
}
