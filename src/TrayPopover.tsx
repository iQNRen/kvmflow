import { useEffect, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { isTauri } from '@tauri-apps/api/core'
import {
  hidePopoverWindow,
  isAutostartEnabled,
  loadAppState,
  openMainWindowTab,
  quitApp,
  saveLayout,
  setAutostart,
  startRuntime,
  stopRuntime,
} from './desktopApi'
import type { AppStateSnapshot, RuntimeStatus } from './runtime'
import type { AirdropRelayMode, LayoutState } from './types'
import { DeviceGlyph } from './DeviceGlyph'
import './TrayPopover.css'

function resolveTheme(themeMode: LayoutState['themeMode']): 'dark' | 'light' {
  if (themeMode === 'light' || themeMode === 'dark') {
    return themeMode
  }
  return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
}

export default function TrayPopover() {
  const [snapshot, setSnapshot] = useState<AppStateSnapshot | null>(null)
  const [autostart, setAutostartState] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    document.documentElement.dataset.view = 'popover'
    let active = true

    const syncFromBackend = () => {
      void Promise.all([
        loadAppState(),
        isAutostartEnabled().catch(() => false),
      ])
        .then(([nextSnapshot, auto]) => {
          if (!active) return
          setSnapshot(nextSnapshot)
          setAutostartState(auto)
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
  const theme = resolveTheme(layout?.themeMode ?? 'system')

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
  const isMac = localDevice?.platform === 'macos'
  const isClient = layout?.machineRole === 'client'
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
      <div className={`popover-card ${theme === 'light' ? 'theme-light' : ''}`}>
        <header className="popover-header">
          <div className="popover-brand">
            <div className="popover-brand-icon">KF</div>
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
                      ? `运行中 · UDP ${layout?.transportPort ?? 47833}`
                      : `Active · UDP ${layout?.transportPort ?? 47833}`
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
              remoteDevices.slice(0, 3).map((device) => (
                <button
                  key={device.id}
                  type="button"
                  className="popover-device-card"
                  onClick={() => void openMainWindowTab('devices')}
                >
                  <div className="popover-device-top">
                    <DeviceGlyph platform={device.platform} className="popover-device-icon" size={16} />
                    <span className={`popover-device-badge ${device.online ? 'online' : ''}`}>
                      {device.online ? (cn ? '在线' : 'Online') : cn ? '离线' : 'Offline'}
                    </span>
                  </div>
                  <div className="popover-device-name">{device.name}</div>
                  <div className="popover-device-sub">{device.host}</div>
                </button>
              ))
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
