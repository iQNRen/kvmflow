import { useEffect, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { isTauri } from '@tauri-apps/api/core'
import {
  hidePopoverWindow,
  isAutostartEnabled,
  loadAppState,
  openMainWindowTab,
  quitApp,
  readSecondaryDisplayStatus,
  saveLayout,
  sendSecureAttention,
  setAutostart,
  setCursorLocked,
  startRuntime,
  startSecondaryDisplay,
  stopRuntime,
  stopSecondaryDisplay,
  switchToDevice,
} from './desktopApi'
import type { AppStateSnapshot, RuntimeStatus, SecondaryDisplayStatus } from './runtime'
import type { AirdropRelayMode, LayoutState } from './types'
import { BrandMark } from './BrandMark'
import { DeviceGlyph } from './DeviceGlyph'
import { THEME_PRESETS } from './theme'
import './TrayPopover.css'

function resolveTheme(themeMode: LayoutState['themeMode']): 'dark' | 'light' {
  if (themeMode === 'light' || themeMode === 'dark') {
    return themeMode
  }
  return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
}

export default function TrayPopover() {
  const [snapshot, setSnapshot] = useState<AppStateSnapshot | null>(null)
  const [secondaryDisplay, setSecondaryDisplay] = useState<SecondaryDisplayStatus | null>(null)
  const [displayCopied, setDisplayCopied] = useState(false)
  const [autostart, setAutostartState] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    document.documentElement.dataset.view = 'popover'
    let active = true

    const syncFromBackend = () => {
      void Promise.all([
        loadAppState(),
        isAutostartEnabled().catch(() => false),
        readSecondaryDisplayStatus().catch(() => null),
      ])
        .then(([nextSnapshot, auto, displayStatus]) => {
          if (!active) return
          setSnapshot(nextSnapshot)
          setAutostartState(auto)
          if (displayStatus) {
            setSecondaryDisplay(displayStatus)
          }
        })
        .catch(() => {
          // Ignore transient errors while backend initializes
        })
    }

    syncFromBackend()

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        void hidePopoverWindow()
      }
    }
    const onFocus = () => {
      syncFromBackend()
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('focus', onFocus)

    const unlistenPromises: Promise<() => void>[] = []
    if (isTauri()) {
      unlistenPromises.push(
        listen<RuntimeStatus>('runtime-state-changed', (event) => {
          if (!active) return
          setSnapshot((prev) => (prev ? { ...prev, runtime: event.payload } : prev))
        }),
      )
      unlistenPromises.push(
        listen<AppStateSnapshot>('layout-state-changed', (event) => {
          if (!active) return
          setSnapshot(event.payload)
        }),
      )
    }

    return () => {
      active = false
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('focus', onFocus)
      for (const promise of unlistenPromises) {
        void promise.then((unlisten) => unlisten())
      }
    }
  }, [])

  const layout = snapshot?.layout
  const runtime = snapshot?.runtime
  const cn = (layout?.language ?? 'cn') === 'cn'
  const themeMode = layout?.themeMode ?? 'system'
  const themePreset = layout?.themePreset ?? 'ocean'
  const theme = resolveTheme(themeMode)

  async function mutateLayout(updater: (current: LayoutState) => LayoutState) {
    if (!layout || busy) return
    setBusy(true)
    try {
      const next = await saveLayout(updater(layout))
      setSnapshot(next)
    } finally {
      setBusy(false)
    }
  }

  async function handleToggleSharing() {
    if (!runtime || busy) return
    setBusy(true)
    try {
      const nextRuntime = runtime.started ? await stopRuntime() : await startRuntime()
      setSnapshot((prev) => (prev ? { ...prev, runtime: nextRuntime } : prev))
    } finally {
      setBusy(false)
    }
  }

  async function handleToggleRole() {
    await mutateLayout((current) => {
      const nextRole = current.machineRole === 'client' ? 'server' : 'client'
      return {
        ...current,
        machineRole: nextRole,
        inputMode: nextRole === 'client' ? 'receive' : 'control',
      }
    })
  }

  async function handleToggleAutostart() {
    if (busy) return
    setBusy(true)
    try {
      const next = await setAutostart(!autostart)
      setAutostartState(next)
    } finally {
      setBusy(false)
    }
  }

  const localDevice = layout?.devices.find((device) => device.role === 'local')
  const remoteDevices = (layout?.devices ?? []).filter((device) => device.role !== 'local')
  const onlineRemoteDevices = remoteDevices.filter((device) => device.online)
  const isMac = localDevice?.platform === 'macos'
  const isClient = layout?.machineRole === 'client'
  const cursorLocked = Boolean(layout?.cursorLocked)
  const activeTargetId = runtime?.activeTargetDeviceId ?? null
  const primaryOnlinePeer =
    onlineRemoteDevices.find((device) => device.id === activeTargetId) ??
    onlineRemoteDevices.find((device) => device.id === layout?.activeDeviceId) ??
    onlineRemoteDevices[0]

  async function handleToggleCursorLock() {
    if (!layout || busy) return
    setBusy(true)
    try {
      const next = await setCursorLocked(!cursorLocked)
      if (next) setSnapshot(next)
    } finally {
      setBusy(false)
    }
  }

  async function handleDeviceClick(deviceId: string, online: boolean) {
    if (!isClient && online && runtime?.started) {
      await switchToDevice(deviceId).catch(() => {})
      void hidePopoverWindow()
      return
    }
    void openMainWindowTab('devices')
  }

  async function handleSendCad() {
    if (!primaryOnlinePeer || busy) return
    setBusy(true)
    try {
      await sendSecureAttention(primaryOnlinePeer.id).catch(() => {})
    } finally {
      setBusy(false)
    }
  }

  async function handleToggleSecondaryDisplay() {
    if (busy) return
    setBusy(true)
    try {
      if (secondaryDisplay?.running) {
        const next = await stopSecondaryDisplay()
        setSecondaryDisplay(next)
      } else {
        const next = await startSecondaryDisplay({
          width: secondaryDisplay?.width || 1920,
          height: secondaryDisplay?.height || 1200,
          hiDpi: secondaryDisplay?.hiDpi ?? true,
          targetFps: secondaryDisplay?.targetFps || 45,
          quality: 0.72,
          mirrorMain: secondaryDisplay?.mirrorMain ?? false,
          preferredPort: 0,
        })
        setSecondaryDisplay(next)
      }
    } catch {
      void openMainWindowTab('displays')
    } finally {
      setBusy(false)
    }
  }

  async function handleCopyDisplayUrl() {
    const url = secondaryDisplay?.viewerUrl
    if (!url) return
    try {
      await navigator.clipboard.writeText(url)
      setDisplayCopied(true)
      window.setTimeout(() => setDisplayCopied(false), 1800)
    } catch {
      void openMainWindowTab('displays')
    }
  }

  const macPermissionNeeded =
    isMac &&
    ((runtime?.capture.state === 'error' &&
      (runtime.capture.detail.includes('辅助功能') ||
        runtime.capture.detail.includes('输入监控'))) ||
      (runtime?.inject.state === 'error' &&
        (runtime.inject.detail.includes('辅助功能') ||
          runtime.inject.detail.includes('输入监控'))))
  const roleLabel =
    layout?.machineRole === 'client'
      ? cn
        ? '受控端'
        : 'Client'
      : layout?.machineRole === 'server'
        ? cn
          ? '主控端'
          : 'Server'
        : cn
          ? '未设角色'
          : 'Role unset'

  return (
    <div className="popover-viewport">
      <div className={`popover-card ${theme === 'light' ? 'theme-light' : ''} theme-preset-${themePreset}`}>
        <header className="popover-header">
          <div className="popover-brand">
            <BrandMark className="popover-brand-mark" />
            <div className="popover-brand-meta">
              <div className="popover-title-row">
                <strong>KVMFlow</strong>
                <button
                  type="button"
                  className="popover-role-pill"
                  onClick={() => void handleToggleRole()}
                  title={cn ? '点击切换主控端 / 受控端' : 'Click to switch Server / Client'}
                >
                  {roleLabel}
                </button>
              </div>
              <div className="popover-subline">
                <span className={`popover-status-dot ${runtime?.started ? 'live' : ''}`} />
                <span>
                  {runtime?.started
                    ? cn
                      ? `运行中 · UDP ${runtime.discovery.port || layout?.transportPort || 47833}`
                      : `Active · UDP ${runtime.discovery.port || layout?.transportPort || 47833}`
                    : cn
                      ? '已暂停共享'
                      : 'Sharing paused'}
                </span>
              </div>
            </div>
          </div>

          <button
            type="button"
            className={`popover-power-btn ${runtime?.started ? 'active' : ''}`}
            onClick={() => void handleToggleSharing()}
            disabled={busy}
          >
            {runtime?.started ? (cn ? '暂停' : 'Pause') : cn ? '启动' : 'Start'}
          </button>
        </header>

        <div className="popover-body">
          <div className="popover-body-stack">
            {macPermissionNeeded ? (
            <button
              type="button"
              className="popover-permission-banner"
              onClick={() => void openMainWindowTab('settings')}
            >
              <span>
                {cn ? '⚠ macOS 输入权限尚未就绪' : '⚠ macOS permissions required'}
              </span>
              <span className="popover-permission-cta">
                {cn ? '去处理 ›' : 'Fix ›'}
              </span>
            </button>
          ) : null}

          {(runtime?.pairing.state === 'available' || runtime?.pairing.state === 'requested') &&
          runtime.pairing.code ? (
            <div className="popover-pairing-banner">
              <span>
                {cn
                  ? `来自 ${runtime.pairing.requesterName || runtime.pairing.requesterIp} 的配对码`
                  : `Pairing code for ${runtime.pairing.requesterName || runtime.pairing.requesterIp}`}
              </span>
              <span className="popover-pairing-code">{runtime.pairing.code}</span>
            </div>
          ) : null}

          <div className="popover-section-label">
            <span>{cn ? '设备概览' : 'Devices'}</span>
            <span>
              {remoteDevices.filter((d) => d.online).length}/{remoteDevices.length}{' '}
              {cn ? '在线' : 'online'}
            </span>
          </div>

          <div className="popover-devices">
            <button
              type="button"
              className="popover-device-card local"
              onClick={() => void openMainWindowTab('layout')}
            >
              <div className="popover-device-top">
                <DeviceGlyph platform={localDevice?.platform ?? 'unknown'} className="popover-device-icon local" size={16} />
                <span className="popover-device-badge online">{cn ? '主控' : 'Local'}</span>
              </div>
              <div className="popover-device-name">{localDevice?.name ?? 'This Computer'}</div>
              <div className="popover-device-sub">
                {runtime?.discovery.localPeer.ip || localDevice?.host || 'LAN'}
              </div>
            </button>

            {remoteDevices.length > 0 ? (
              remoteDevices.slice(0, 3).map((device) => {
                const rtt = runtime?.peerRtts?.[device.id]
                const isControlled = activeTargetId === device.id
                return (
                  <button
                    key={device.id}
                    type="button"
                    className={`popover-device-card ${isControlled ? 'active-target' : ''}`}
                    onClick={() => void handleDeviceClick(device.id, device.online)}
                    title={
                      !isClient && device.online && runtime?.started
                        ? cn
                          ? '点击立即切换控制此设备'
                          : 'Click to control this device'
                        : device.host
                    }
                  >
                    <div className="popover-device-top">
                      <DeviceGlyph platform={device.platform} className="popover-device-icon" size={16} />
                      <span className={`popover-device-badge ${device.online ? 'online' : ''}`}>
                        {device.online
                          ? rtt != null
                            ? `${rtt}ms`
                            : cn
                              ? '在线'
                              : 'Online'
                          : cn
                            ? '离线'
                            : 'Offline'}
                      </span>
                    </div>
                    <div className="popover-device-name">{device.name}</div>
                    <div className="popover-device-sub">
                      {isControlled
                        ? cn
                          ? '● 正在控制'
                          : '● Controlling'
                        : !isClient && device.online && runtime?.started
                          ? cn
                            ? '点击切换控制 ›'
                            : 'Click to switch ›'
                          : device.host}
                    </div>
                  </button>
                )
              })
            ) : (
              <button
                type="button"
                className="popover-empty-peer"
                onClick={() => void openMainWindowTab('devices')}
              >
                <strong style={{ fontSize: 12 }}>{cn ? '+ 添加或配对设备' : '+ Pair a device'}</strong>
                <span style={{ fontSize: 10.5, color: '#8b93a7' }}>
                  {cn ? '自动发现同网段电脑' : 'Find peers on LAN'}
                </span>
              </button>
            )}
          </div>

          {!isClient ? (
            <div className="popover-action-strip">
              <button
                type="button"
                className={`popover-action-btn ${cursorLocked ? 'active' : ''}`}
                disabled={busy}
                onClick={() => void handleToggleCursorLock()}
              >
                {cursorLocked ? (cn ? '已锁本屏' : 'Locked') : cn ? '锁定本屏' : 'Lock Screen'}
              </button>
              <button
                type="button"
                className="popover-action-btn"
                onClick={() => void openMainWindowTab('transfers')}
              >
                {cn ? '传输文件' : 'Transfers'}
              </button>
              <button
                type="button"
                className="popover-action-btn"
                disabled={!primaryOnlinePeer || !runtime?.started || busy}
                onClick={() => void handleSendCad()}
                title={
                  primaryOnlinePeer
                    ? `${cn ? '发送到' : 'Send to'} ${primaryOnlinePeer.name}`
                    : undefined
                }
              >
                Ctrl+Alt+Del
              </button>
            </div>
          ) : null}

          <div className="popover-section-label">
            <span>{cn ? '快捷开关' : 'Quick Controls'}</span>
          </div>

          <div className="popover-group">
            <div className="popover-row">
              <div className="popover-row-text">
                <strong>{cn ? '剪贴板同步' : 'Clipboard Sync'}</strong>
                <span>{cn ? '文本、图片与文件跨机粘贴' : 'Sync text, images & files'}</span>
              </div>
              <button
                type="button"
                className="popover-switch"
                aria-pressed={Boolean(layout?.clipboardSync)}
                aria-label={cn ? '剪贴板同步' : 'Clipboard Sync'}
                onClick={() =>
                  void mutateLayout((c) => ({ ...c, clipboardSync: !c.clipboardSync }))
                }
              />
            </div>

            {isMac && !isClient ? (
              <div className="popover-row">
                <div className="popover-row-text">
                  <strong>{cn ? 'AirDrop 转投' : 'AirDrop Relay'}</strong>
                  <span>{cn ? '隔空投送文件转发到 PC' : 'Forward AirDrops to PC'}</span>
                </div>
                <div className="popover-seg" role="group">
                  {(
                    [
                      ['auto', cn ? '对端' : 'Auto'],
                      ['always', cn ? '总是' : 'Always'],
                      ['never', cn ? '关' : 'Off'],
                    ] as const
                  ).map(([mode, label]: readonly [AirdropRelayMode, string]) => (
                    <button
                      key={mode}
                      type="button"
                      className={(layout?.airdropRelay ?? 'auto') === mode ? 'active' : ''}
                      onClick={() =>
                        void mutateLayout((c) => ({ ...c, airdropRelay: mode }))
                      }
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="popover-row">
              <div className="popover-row-text">
                <strong>{cn ? '⌘ ↔ Ctrl 智能映射' : '⌘ ↔ Ctrl Key Swap'}</strong>
                <span>{cn ? '跨系统自动适配复制粘贴键' : 'Auto-swap primary modifier'}</span>
              </div>
              <button
                type="button"
                className="popover-switch"
                aria-pressed={Boolean(layout?.modifierRemap)}
                aria-label={cn ? '快捷键映射' : 'Key Swap'}
                onClick={() =>
                  void mutateLayout((c) => ({ ...c, modifierRemap: !c.modifierRemap }))
                }
              />
            </div>

            {secondaryDisplay?.supported ? (
              <div className="popover-row">
                <div className="popover-row-text">
                  <strong>{cn ? '无线副屏' : 'Wireless Display'}</strong>
                  <span>
                    {secondaryDisplay.running
                      ? cn
                        ? `${secondaryDisplay.width}×${secondaryDisplay.height} · ${secondaryDisplay.viewerCount} 台已连`
                        : `${secondaryDisplay.width}×${secondaryDisplay.height} · ${secondaryDisplay.viewerCount} live`
                      : cn
                        ? 'iPad/手机扫码变身扩展屏'
                        : 'Extend display to tablet/phone'}
                  </span>
                </div>
                <div className="popover-inline-controls">
                  {secondaryDisplay.running && secondaryDisplay.viewerUrl ? (
                    <button
                      type="button"
                      className="popover-mini-btn"
                      onClick={() => void handleCopyDisplayUrl()}
                      title={secondaryDisplay.viewerUrl}
                    >
                      {displayCopied ? (cn ? '已复制' : 'Copied') : cn ? '复制链接' : 'Copy'}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="popover-switch"
                    disabled={busy}
                    aria-pressed={Boolean(secondaryDisplay.running)}
                    aria-label={cn ? '无线副屏' : 'Wireless Display'}
                    onClick={() => void handleToggleSecondaryDisplay()}
                  />
                </div>
              </div>
            ) : null}

            <div className="popover-row">
              <div className="popover-row-text">
                <strong>{cn ? '外观与主题' : 'Appearance & Theme'}</strong>
                <span>{cn ? '深浅模式与主题配色' : 'Mode & palette preset'}</span>
              </div>
              <div className="popover-theme-controls">
                <div className="popover-seg" role="group">
                  {(
                    [
                      ['system', cn ? '自动' : 'Auto'],
                      ['dark', cn ? '深' : 'Dark'],
                      ['light', cn ? '浅' : 'Light'],
                    ] as const
                  ).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      className={themeMode === mode ? 'active' : ''}
                      onClick={() => void mutateLayout((c) => ({ ...c, themeMode: mode }))}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="popover-swatches">
                  {THEME_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className={`popover-swatch-dot ${themePreset === preset.id ? 'active' : ''}`}
                      style={{ background: preset.swatch }}
                      title={cn ? preset.cn : preset.en}
                      aria-label={cn ? preset.cn : preset.en}
                      onClick={() =>
                        void mutateLayout((c) => ({ ...c, themePreset: preset.id }))
                      }
                    />
                  ))}
                </div>
              </div>
            </div>

            <div className="popover-row">
              <div className="popover-row-text">
                <strong>{cn ? '开机自动启动' : 'Launch at Login'}</strong>
                <span>{cn ? '登录后静默驻留菜单栏' : 'Start silently in menu bar'}</span>
              </div>
              <button
                type="button"
                className="popover-switch"
                aria-pressed={autostart}
                aria-label={cn ? '开机自动启动' : 'Launch at Login'}
                onClick={() => void handleToggleAutostart()}
              />
            </div>
            </div>
          </div>
        </div>

        <footer className="popover-footer">
          <div className="popover-nav-actions">
            <button
              type="button"
              className="popover-nav-btn"
              onClick={() => void openMainWindowTab('layout')}
            >
              {cn ? '屏幕排布' : 'Layout'}
            </button>
            <button
              type="button"
              className="popover-nav-btn"
              onClick={() => void openMainWindowTab('devices')}
            >
              {cn ? '设备' : 'Devices'}
            </button>
            <button
              type="button"
              className="popover-nav-btn"
              onClick={() => void openMainWindowTab('displays')}
            >
              {cn ? '副屏' : 'Display'}
            </button>
            <button
              type="button"
              className="popover-nav-btn"
              onClick={() => void openMainWindowTab('transfers')}
            >
              {cn ? '传输' : 'Files'}
            </button>
            <button
              type="button"
              className="popover-nav-btn"
              onClick={() => void openMainWindowTab('settings')}
            >
              {cn ? '设置' : 'Settings'}
            </button>
          </div>
          <button
            type="button"
            className="popover-quit-btn"
            onClick={() => void quitApp()}
          >
            {cn ? '退出' : 'Quit'}
          </button>
        </footer>
      </div>
    </div>
  )
}
