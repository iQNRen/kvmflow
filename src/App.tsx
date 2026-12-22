import { DeviceSettingsModal } from "./DeviceSettingsModal";
import { formatUnknownError } from "./errors";
import { InfoTip } from "./InfoTip";
import {
  type CSSProperties,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { Theme } from "@tauri-apps/api/window";
import "./App.css";
import {
  acceptWebRtcOfferCode,
  checkForAppUpdate,
  completeWebRtcAnswerCode,
  confirmLanPairing,
  connectWebRtcById,
  connectWebRtcSignaling,
  createWebRtcOfferCode,
  disconnectWebRtcSignaling,
  dismissPairingRequest,
  hideMainWindow,
  installInputService,
  installAppUpdate,
  isAutostartEnabled,
  isPortableMode,
  listReceivedTransfers,
  loadAppState,
  minimizeMainWindow,
  openLogDirectory,
  openMacosPermissionSettings,
  openSecondaryDisplayViewer,
  openTransfersDirectory,
  openUpdateReleasePage,
  pickFilesForTransfer,
  probeLanPeer,
  readDiagnosticInfo,
  readInputServiceStatus,
  readPerformanceSample,
  readRuntimeStatus,
  readSecondaryDisplayStatus,
  readWebRtcRemoteStatus,
  relaunchApp,
  requestLanPairing,
  requestScreenCapturePermission,
  resetMacosTccPermissions,
  resetPairing,
  restartAsAdmin,
  revealTransferEntry,
  saveLayout,
  sendFilesToDevice,
  sendSecureAttention,
  fetchClientLog,
  requestClientUpdate,
  setAutostart,
  setCursorLocked,
  setHotkeyRecording,
  scanLanPeers,
  startQuicRemoteDesktop,
  startRuntime,
  startSecondaryDisplay,
  startWebRtcBrowserHost,
  startWindowDrag,
  stopRemoteDesktopViewer,
  stopRuntime,
  stopSecondaryDisplay,
  stopWebRtcBrowserHost,
  switchToDevice,
  cancelFileTransfer,
  syncWindowChrome,
  toggleMaximizeMainWindow,
  uninstallInputService,
  wakeDeviceWol,
  writeClipboardText,
} from "./desktopApi";
import type { AppUpdateInfo } from "./desktopApi";
import { RemoteDesktopViewer } from "./RemoteDesktopViewer";
import { compareVersions } from "./versions";
import { APP_VERSION } from "./constants";
import { defaultLayout } from "./defaultLayout";
import { TEXT } from "./i18n";
import type { AppText } from "./i18n";
import {
  formatEdgeSwitchHotkeyForDisplay,
  hotkeyFromKeyboardEvent,
  metaKeyLabelForPlatform,
} from "./hotkeyInput";
import { BrandMark } from "./BrandMark";
import { DeviceGlyph } from "./DeviceGlyph";
import { generateQrMatrix } from "./qrCode";
import { THEME_PRESETS, themePresetLabel } from "./theme";
import {
  autoArrangeLayout,
  flattenScreens,
  getLayoutBounds,
  getScreenById,
  getSharedEdgeSegments,
  moveScreen,
  screenPositionOverlaps,
  snapOverlappingScreenPosition,
  snapScreenPosition,
} from "./layout";
import type { FlattenedScreen, LayoutBounds } from "./layout";
import type {
  AppStateSnapshot,
  DiagnosticInfo,
  LanPeer,
  LanPeerScreen,
  PerformanceSample,
  ReceivedTransferEntry,
  RuntimeStatus,
  SecondaryDisplayStatus,
} from "./runtime";
import type {
  AirdropRelayMode,
  AppLanguage,
  Device,
  EdgeCrossingModifier,
  LayoutState,
  MachineRole,
  ModifierMap,
  ModifierTarget,
  Platform,
  RemoteViewerSessionInfo,
  Screen,
  ThemeMode,
  ThemePreset,
  TransfersCleanupDays,
  TransportPortMode,
  UpdateChannel,
  WebRtcHostStatus,
} from "./types";

const DEFAULT_BOARD_WIDTH = 1040;
const DEFAULT_BOARD_HEIGHT = 640;
const BOARD_FILL_RATIO = 0.74;
const BOARD_ZOOM_MIN = 0.35;
const BOARD_ZOOM_MAX = 2.4;
const BOARD_ZOOM_STEP = 0.15;
const SNAP_SIZE = 20;
const DEVICE_COLORS = [
  "#2f7af8",
  "#0f766e",
  "#b45309",
  "#7c3aed",
  "#be123c",
  "#0891b2",
];
const PLATFORM_LABELS = {
  windows: "Windows",
  macos: "macOS",
  unknown: "Unknown",
} as const;
const WORKSPACE_TABS = [
  { id: "layout" },
  { id: "devices" },
  { id: "remote" },
  { id: "displays" },
  { id: "transfers" },
  { id: "settings" },
] as const;

type DisplayPresetId = "1920x1200" | "2388x1668" | "1920x1080" | "1280x800";
const DISPLAY_PRESETS: Record<DisplayPresetId, { width: number; height: number; labelCn: string; labelEn: string }> = {
  "1920x1200": { width: 1920, height: 1200, labelCn: "1920×1200 · 16:10 平板", labelEn: "1920×1200 · 16:10 Tablet" },
  "2388x1668": { width: 2388, height: 1668, labelCn: "2388×1668 · iPad Pro 11\"", labelEn: "2388×1668 · iPad Pro" },
  "1920x1080": { width: 1920, height: 1080, labelCn: "1920×1080 · 全高清 16:9", labelEn: "1920×1080 · FHD 16:9" },
  "1280x800": { width: 1280, height: 800, labelCn: "1280×800 · 流畅低带宽", labelEn: "1280×800 · Low Bandwidth" },
};

type WorkspaceTab = (typeof WORKSPACE_TABS)[number]["id"];
type SettingsCategory = "general" | "input" | "shortcuts" | "network";

const PERFORMANCE_SAMPLE_LIMIT = 32;
const UPDATE_DISMISSED_VERSION_KEY = "kvmflow:update:dismissedVersion";
type UpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "current"
  | "installing"
  | "error";
type InputServiceAction = "install" | "uninstall";

interface ServerPairingState {
  peer: LanPeer;
  host: string;
  manual: boolean;
  alias: string;
}

interface DragState {
  pointerId: number;
  screenId: string;
  originClientX: number;
  originClientY: number;
  startX: number;
  startY: number;
  viewport?: BoardViewport;
}

interface BoardMetrics {
  scale: number;
  offsetX: number;
  offsetY: number;
}

interface BoardViewport {
  bounds: LayoutBounds;
  metrics: BoardMetrics;
}

interface FileDropPosition {
  x: number;
  y: number;
}

type NativeFileDragPayload =
  | { type: "over"; position: FileDropPosition }
  | { type: "drop"; paths: string[]; position?: FileDropPosition }
  | { type: "cancel" }
  | { type: string; paths?: string[]; position?: FileDropPosition };

// Mirrors the Rust FileTransferProgress payload (camelCase serde).
interface FileTransferProgressEntry {
  transferId: string;
  fileName: string;
  targetName: string;
  sentBytes: number;
  totalBytes: number;
  fileIndex: number;
  fileCount: number;
  done: boolean;
  error: string | null;
  direction?: "send" | "receive";
  startedAtMs?: number;
  lastUpdatedMs?: number;
  speedBytesPerSec?: number;
}

const INPUT_SERVICE_OFFER_DISMISSED_KEY = "kvmflow.inputServiceOfferDismissed";

function App() {
  const [snapshot, setSnapshot] = useState<AppStateSnapshot | null>(null);
  const [dragState, setDragState] = useState<DragState | null>(null);
  const [boardSize, setBoardSize] = useState({
    width: DEFAULT_BOARD_WIDTH,
    height: DEFAULT_BOARD_HEIGHT,
  });
  const [isSaving, setIsSaving] = useState(false);
  const [editingDevice, setEditingDevice] = useState<Device | null>(null);
  const [isRuntimePending, setIsRuntimePending] = useState(false);
  const [isScanningLan, setIsScanningLan] = useState(false);
  const [scanCountdown, setScanCountdown] = useState(0);
  const [isAddingDevice, setIsAddingDevice] = useState(false);
  const [isPairingDevice, setIsPairingDevice] = useState(false);
  const [isDismissingPairing, setIsDismissingPairing] = useState(false);
  const [fileTransferPendingTargetId, setFileTransferPendingTargetId] =
    useState<string | null>(null);
  const [fileDragTargetId, setFileDragTargetId] = useState<string | null>(null);
  const [fileTransferMessage, setFileTransferMessage] = useState<{ text: string } | null>(
    null,
  );
  const [fileTransfers, setFileTransfers] = useState<
    Record<string, FileTransferProgressEntry>
  >({});
  const [isAdminRestartPending, setIsAdminRestartPending] = useState(false);
  const [isAppRelaunchPending, setIsAppRelaunchPending] = useState(false);
  const [isInputServicePending, setIsInputServicePending] = useState(false);
  const [inputServiceAction, setInputServiceAction] =
    useState<InputServiceAction | null>(null);
  const [inputServiceOfferDismissed, setInputServiceOfferDismissed] = useState(
    () => {
      try {
        return Boolean(localStorage.getItem(INPUT_SERVICE_OFFER_DISMISSED_KEY));
      } catch {
        return true;
      }
    },
  );
  const [boardZoom, setBoardZoom] = useState(1);
  const [manualDeviceName, setManualDeviceName] = useState("");
  const [manualDeviceHost, setManualDeviceHost] = useState("");
  const [serverPairing, setServerPairing] =
    useState<ServerPairingState | null>(null);
  const [serverPairingCode, setServerPairingCode] = useState("");
  const [serverPairingError, setServerPairingError] = useState<string | null>(
    null,
  );
  const [diagnosticInfo, setDiagnosticInfo] =
    useState<DiagnosticInfo | null>(null);
  const [diagnosticMessage, setDiagnosticMessage] = useState<string | null>(
    null,
  );
  const [isDiagnosticPending, setIsDiagnosticPending] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [showModifierDetails, setShowModifierDetails] = useState(false);
  const [performanceSamples, setPerformanceSamples] = useState<
    PerformanceSample[]
  >([]);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>("idle");
  const [availableUpdate, setAvailableUpdate] =
    useState<AppUpdateInfo | null>(null);
  const [latestReleaseVersion, setLatestReleaseVersion] = useState<string | null>(null);
  const [updateMessage, setUpdateMessage] = useState<string | null>(null);
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<
    string | null
  >(() => localStorage.getItem(UPDATE_DISMISSED_VERSION_KEY));
  const [isPortable, setIsPortable] = useState(false);
  const [autostartEnabled, setAutostartEnabled] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem("kvmflow.sidebarWidth"));
      if (Number.isFinite(saved) && saved >= 176 && saved <= 340) {
        return saved;
      }
    } catch {
      // Ignore storage access failures.
    }
    return 216;
  });
  const [isResizingSidebar, setIsResizingSidebar] = useState(false);
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const themeMenuRef = useRef<HTMLDivElement | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isCapturingEdgeSwitchHotkey, setIsCapturingEdgeSwitchHotkey] =
    useState(false);
  const [capturingDirection, setCapturingDirection] = useState<
    "left" | "right" | "up" | "down" | null
  >(null);
  const [capturingLocalHotkey, setCapturingLocalHotkey] = useState(false);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("layout");
  const [settingsCategory, setSettingsCategory] =
    useState<SettingsCategory>("general");
  const [receivedTransfers, setReceivedTransfers] = useState<
    ReceivedTransferEntry[]
  >([]);
  const [sentHistory, setSentHistory] = useState<
    Array<{
      transferId: string;
      fileName: string;
      targetName: string;
      totalBytes: number;
      error: string | null;
      finishedAtMs: number;
    }>
  >([]);
  const [transferTargetDeviceId, setTransferTargetDeviceId] =
    useState<string>("");
  const [isPickingTransferFiles, setIsPickingTransferFiles] = useState(false);
  const [secondaryDisplay, setSecondaryDisplay] =
    useState<SecondaryDisplayStatus | null>(null);
  const [displayPreset, setDisplayPreset] =
    useState<DisplayPresetId>("1920x1200");
  const [displayHiDpi, setDisplayHiDpi] = useState(true);
  const [displayFps, setDisplayFps] = useState<30 | 45 | 60>(45);
  const [displayQuality, setDisplayQuality] = useState<0.55 | 0.72 | 0.88>(0.72);
  const [displayMirrorMain, setDisplayMirrorMain] = useState(false);
  const [isDisplayBusy, setIsDisplayBusy] = useState(false);
  const [remoteDisplayUrl, setRemoteDisplayUrl] = useState("");
  const [qrCopied, setQrCopied] = useState(false);
  const [activeViewerSession, setActiveViewerSession] =
    useState<RemoteViewerSessionInfo | null>(null);
  const [webrtcStatus, setWebrtcStatus] = useState<WebRtcHostStatus | null>(null);
  const [remoteDirectHost, setRemoteDirectHost] = useState("");
  const [remoteDirectPassword, setRemoteDirectPassword] = useState("");
  const [remoteTargetId, setRemoteTargetId] = useState("");
  const [remoteTargetPassword, setRemoteTargetPassword] = useState("");
  const [remoteOfferOutput, setRemoteOfferOutput] = useState("");
  const [remoteOfferInput, setRemoteOfferInput] = useState("");
  const [remoteAnswerOutput, setRemoteAnswerOutput] = useState("");
  const [remoteAnswerInput, setRemoteAnswerInput] = useState("");
  const [remotePreferH264, setRemotePreferH264] = useState(false);
  const [isRemoteBusy, setIsRemoteBusy] = useState(false);
  const [remoteFeedback, setRemoteFeedback] = useState<string | null>(null);
  const [systemTheme, setSystemTheme] = useState<Exclude<ThemeMode, "system">>(
    () => getSystemTheme(),
  );
  const boardRef = useRef<HTMLDivElement | null>(null);
  const edgeSwitchHotkeyButtonRef = useRef<HTMLButtonElement | null>(null);
  const localHotkeyButtonRef = useRef<HTMLButtonElement | null>(null);
  const screenSwitchButtonRefs = useRef<
    Record<"left" | "right" | "up" | "down", HTMLButtonElement | null>
  >({ left: null, right: null, up: null, down: null });
  const fileDragTargetIdRef = useRef<string | null>(null);
  const fileTransferFallbackTargetIdRef = useRef<string | null>(null);
  const updateCheckRequest = useRef(0);
  const snapshotRef = useRef<AppStateSnapshot | null>(null);
  // The 2 s poll returns the layout on disk; a drag or a save still in flight
  // holds newer positions that it must not replace.
  const draggingRef = useRef(false);
  const savesInFlight = useRef(0);
  const lastRuntimeError = useRef<string | null>(null);

  useEffect(() => {
    snapshotRef.current = snapshot;
  }, [snapshot]);

  useEffect(() => {
    draggingRef.current = dragState !== null;
  }, [dragState]);

  useEffect(() => {
    if (!fileTransferMessage) return;
    const timeout = window.setTimeout(() => setFileTransferMessage(null), 5_000);
    return () => window.clearTimeout(timeout);
  }, [fileTransferMessage]);

  useEffect(() => {
    fileTransferFallbackTargetIdRef.current =
      snapshot?.layout.fileTransferEnabled &&
      snapshot.layout.machineRole === "client"
        ? (preferredPairedControllerId(
            snapshot.layout,
            snapshot.runtime.discovery.peers,
          ) ?? null)
        : null;
  }, [snapshot]);

  useEffect(() => {
    fileDragTargetIdRef.current = fileDragTargetId;
  }, [fileDragTargetId]);

  useEffect(() => {
    if (!isTauri()) {
      return;
    }

    const allowNativeFileDrop = (event: DragEvent) => {
      event.preventDefault();
      if (event.type === "dragover" && event.dataTransfer) {
        const targetDeviceId =
          snapshotRef.current?.layout.fileTransferEnabled === false
            ? null
            : fileTransferTargetIdAtPosition(
                {
                  x: event.clientX,
                  y: event.clientY,
                },
                fileTransferFallbackTargetIdRef.current,
              );
        event.dataTransfer.dropEffect =
          targetDeviceId === null ? "none" : "copy";
      }
    };

    window.addEventListener("dragover", allowNativeFileDrop);
    window.addEventListener("drop", allowNativeFileDrop);

    return () => {
      window.removeEventListener("dragover", allowNativeFileDrop);
      window.removeEventListener("drop", allowNativeFileDrop);
    };
  }, []);

  useEffect(() => {
    if (!isTauri()) {
      return;
    }

    let active = true;
    let unlisten: (() => void) | null = null;
    const removalTimers = new Map<string, ReturnType<typeof setTimeout>>();

    void import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<FileTransferProgressEntry>(
          "file-transfer-progress",
          ({ payload }) => {
            if (!active) {
              return;
            }
            const now = Date.now();
            setFileTransfers((current) => {
              const previous = current[payload.transferId];
              const startedAtMs = previous?.startedAtMs ?? now;
              const prevBytes = previous?.sentBytes ?? 0;
              const prevTime = previous?.lastUpdatedMs ?? startedAtMs;
              const elapsedDelta = (now - prevTime) / 1000;
              const totalElapsed = Math.max(0.15, (now - startedAtMs) / 1000);
              const instantSpeed =
                elapsedDelta >= 0.1 && payload.sentBytes > prevBytes
                  ? (payload.sentBytes - prevBytes) / elapsedDelta
                  : payload.sentBytes / totalElapsed;
              const smoothedSpeed =
                previous?.speedBytesPerSec && instantSpeed > 0
                  ? previous.speedBytesPerSec * 0.55 + instantSpeed * 0.45
                  : instantSpeed;
              return {
                ...current,
                [payload.transferId]: {
                  ...payload,
                  startedAtMs,
                  lastUpdatedMs: now,
                  speedBytesPerSec: payload.done ? 0 : Math.max(0, smoothedSpeed),
                },
              };
            });
            // A finished (or failed) toast lingers briefly, then disappears.
            if (payload.done) {
              if (payload.direction === "receive") {
                if (!payload.error) {
                  void listReceivedTransfers()
                    .then((items) => {
                      if (active) setReceivedTransfers(items);
                    })
                    .catch(() => {});
                }
              } else {
                setSentHistory((prev) => {
                  const rest = prev.filter((item) => item.transferId !== payload.transferId);
                  return [
                    {
                      transferId: payload.transferId,
                      fileName: payload.fileName,
                      targetName: payload.targetName,
                      totalBytes: payload.totalBytes,
                      error: payload.error,
                      finishedAtMs: Date.now(),
                    },
                    ...rest,
                  ].slice(0, 20);
                });
              }
              const existing = removalTimers.get(payload.transferId);
              if (existing) {
                clearTimeout(existing);
              }
              removalTimers.set(
                payload.transferId,
                setTimeout(() => {
                  setFileTransfers((current) => {
                    const next = { ...current };
                    delete next[payload.transferId];
                    return next;
                  });
                  removalTimers.delete(payload.transferId);
                }, 3000),
              );
            }
          },
        ),
      )
      .then((stop) => {
        if (active) {
          unlisten = stop;
          return;
        }
        stop();
      })
      .catch(() => {
        // Progress toasts are a nicety; a missing listener just hides them.
      });

    return () => {
      active = false;
      unlisten?.();
      for (const timer of removalTimers.values()) {
        clearTimeout(timer);
      }
      removalTimers.clear();
    };
  }, []);

  useEffect(() => {
    if (!isTauri()) {
      return;
    }

    let active = true;
    const unlisteners: Array<() => void> = [];

    void import("@tauri-apps/api/event")
      .then(async ({ listen }) => {
        const runtimeUnlisten = await listen<RuntimeStatus>(
          "runtime-state-changed",
          ({ payload }) => {
            if (!active) {
              return;
            }

            setSnapshot((current) =>
              current
                ? {
                    ...current,
                    runtime: payload,
                  }
                : current,
            );
          },
        );
        const layoutUnlisten = await listen<AppStateSnapshot>(
          "layout-state-changed",
          ({ payload }) => {
            if (active) {
              setSnapshot(payload);
            }
          },
        );
        const tabUnlisten = await listen<string>(
          "open-workspace-tab",
          ({ payload }) => {
            if (!active) {
              return;
            }
            if (
              payload === "layout" ||
              payload === "devices" ||
              payload === "displays" ||
              payload === "transfers" ||
              payload === "settings"
            ) {
              setActiveTab(payload);
            }
          },
        );

        const created = [runtimeUnlisten, layoutUnlisten, tabUnlisten];
        if (active) {
          unlisteners.push(...created);
        } else {
          created.forEach((unlisten) => unlisten());
        }
      })
      .catch(() => {
        // Runtime events are an instant UI sync path; polling remains the fallback.
      });

    return () => {
      active = false;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, []);

  useEffect(() => {
    let active = true;

    loadAppState()
      .then((nextSnapshot) => {
        if (active) {
          setSnapshot(nextSnapshot);
        }
        // A controlled (client) machine usually has no local operator, so make
        // sure it relaunches itself after a reboot/upgrade and reconnects on its
        // own (pairing is persisted). Enable launch-at-startup once per install,
        // so a later manual toggle is still respected.
        if (
          active &&
          nextSnapshot.layout.machineRole === "client" &&
          !localStorage.getItem("kvmflow.clientAutostartInit")
        ) {
          void setAutostart(true)
            .then(() =>
              localStorage.setItem("kvmflow.clientAutostartInit", "1"),
            )
            .catch(() => {});
        }
        if (
          active &&
          nextSnapshot.layout.machineRole === "client" &&
          !nextSnapshot.runtime.started
        ) {
          setIsRuntimePending(true);
          startRuntime()
            .then((nextRuntime) => {
              if (!active) {
                return;
              }
              setSnapshot((current) =>
                current
                  ? {
                      ...current,
                      runtime: nextRuntime,
                    }
                  : current,
              );
            })
            .catch((error: unknown) => {
              if (active) {
                setErrorMessage(
                  error instanceof Error
                    ? error.message
                    : TEXT.cn.errors.updateRuntime,
                );
              }
            })
            .finally(() => {
              if (active) {
                setIsRuntimePending(false);
              }
            });
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setErrorMessage(
            error instanceof Error ? error.message : TEXT.cn.errors.loadState,
          );
        }
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    let dispose: (() => void) | null = null;
    void import("@tauri-apps/api/event").then(({ listen }) => listen<string>("clipboard-paste-error", ({ payload }) => {
      if (active) setErrorMessage(payload);
    })).then(stop => { if (active) dispose = stop; else stop(); }).catch(() => {});
    return () => { active = false; dispose?.(); };
  }, []);

  useEffect(() => {
    let active = true;

    isPortableMode()
      .then((portable) => {
        if (active) {
          setIsPortable(portable);
        }
      })
      .catch(() => {
        // Portable detection is a convenience for update flow, not startup-critical.
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;

    isAutostartEnabled()
      .then((enabled) => {
        if (active) {
          setAutostartEnabled(enabled);
        }
      })
      .catch(() => {
        // Launch-at-startup state is best-effort; ignore if unavailable.
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const darkMedia = window.matchMedia("(prefers-color-scheme: dark)");
    const lightMedia = window.matchMedia("(prefers-color-scheme: light)");
    let active = true;
    let unlistenTheme: (() => void) | null = null;

    const syncSystemTheme = (theme?: Theme | null) => {
      if (!active) {
        return;
      }

      setSystemTheme(theme ?? getSystemTheme());
    };
    const syncMediaTheme = () => syncSystemTheme();

    darkMedia.addEventListener("change", syncMediaTheme);
    lightMedia.addEventListener("change", syncMediaTheme);
    syncSystemTheme();

    if (isTauri()) {
      void import("@tauri-apps/api/window")
        .then(async ({ getCurrentWindow }) => {
          if (!active) {
            return null;
          }

          const appWindow = getCurrentWindow();

          appWindow
            .theme()
            .then((theme) => syncSystemTheme(theme))
            .catch(() => {
              // Some platforms only report changes through media queries.
            });

          return appWindow.onThemeChanged(({ payload }) =>
            syncSystemTheme(payload),
          );
        })
        .then((unlisten) => {
          if (!unlisten) {
            return;
          }

          if (active) {
            unlistenTheme = unlisten;
            return;
          }

          unlisten();
        })
        .catch(() => {
          // Keep CSS media-query tracking as the fallback.
        });
    }

    return () => {
      active = false;
      darkMedia.removeEventListener("change", syncMediaTheme);
      lightMedia.removeEventListener("change", syncMediaTheme);
      unlistenTheme?.();
    };
  }, []);

  useEffect(() => {
    let active = true;

    const refreshRuntime = () => {
      if (document.visibilityState === "hidden") {
        return;
      }

      // Refresh runtime + layout together: device online/inputReady status
      // lives in layout, and without re-fetching it the UI shows stale
      // "offline" even after discovery has found the peer again.
      Promise.all([readRuntimeStatus(), loadAppState()])
        .then(([nextRuntime, nextSnapshot]) => {
          if (!active) {
            return;
          }

          setSnapshot((current) =>
            current
              ? {
                  ...nextSnapshot,
                  layout:
                    draggingRef.current || savesInFlight.current > 0
                      ? current.layout
                      : nextSnapshot.layout,
                  runtime: nextRuntime,
                }
              : nextSnapshot,
          );

          const currentSnapshot = snapshotRef.current;
          if (
            currentSnapshot?.layout.machineRole === "client" &&
            (currentSnapshot.layout.pairedControllers.length === 0 ||
              currentSnapshot.runtime?.pairing.state === "requested") &&
            nextRuntime.pairing.state === "paired"
          ) {
            void loadAppState()
              .then((pairingSnapshot) => {
                if (active) {
                  setSnapshot({
                    ...pairingSnapshot,
                    runtime: nextRuntime,
                  });
                }
              })
              .catch(() => {});
          }

          // Keep runtime capture/inject errors non-blocking during background polls
          // and mode switches; the inline permission bar surfaces them calmly.
          const runtimeError = !nextRuntime.started
            ? null
            : nextRuntime.capture.state === "error"
              ? nextRuntime.capture.detail
              : nextRuntime.inject.state === "error"
                ? nextRuntime.inject.detail
                : null;
          lastRuntimeError.current = runtimeError;
        })
        .catch(() => {
          // Keep the current UI state if a transient refresh fails.
        });
    };

    const intervalId = window.setInterval(refreshRuntime, 2000);
    document.addEventListener("visibilitychange", refreshRuntime);
    window.addEventListener("focus", refreshRuntime);

    return () => {
      active = false;
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", refreshRuntime);
      window.removeEventListener("focus", refreshRuntime);
    };
  }, []);

  useEffect(() => {
    const board = boardRef.current;
    if (!board) {
      return;
    }

    const updateBoardSize = () => {
      setBoardSize({
        width: Math.max(board.clientWidth, 1),
        height: Math.max(board.clientHeight, 1),
      });
    };
    const resizeObserver = new ResizeObserver(updateBoardSize);

    updateBoardSize();
    resizeObserver.observe(board);

    return () => resizeObserver.disconnect();
  }, [activeTab, snapshot?.layout.machineRole]);

  const layout = snapshot?.layout;
  const runtime = snapshot?.runtime;
  const discovery = runtime?.discovery;
  const appVersion = discovery?.localPeer.appVersion || APP_VERSION;
  const displayLayout = useMemo(
    () => (layout ? applyPeerPresence(layout, discovery?.peers ?? []) : null),
    [layout, discovery],
  );
  const screens = useMemo(
    () => (displayLayout ? flattenScreens(displayLayout) : []),
    [displayLayout],
  );
  const bounds = useMemo(
    () => getLayoutBounds(screens.length > 0 ? screens : [fallbackScreen()]),
    [screens],
  );
  const boardMetrics = useMemo(
    () => getBoardMetrics(bounds, boardSize, boardZoom),
    [bounds, boardSize, boardZoom],
  );
  const boardViewport: BoardViewport = dragState?.viewport ?? {
    bounds,
    metrics: boardMetrics,
  };
  const sharedEdges = useMemo(
    () => getSharedEdgeSegments(screens),
    [screens],
  );
  const displayQrMatrix = useMemo(() => {
    if (!secondaryDisplay?.running || !secondaryDisplay.viewerUrl) return null;
    try {
      return generateQrMatrix(secondaryDisplay.viewerUrl);
    } catch {
      return null;
    }
  }, [secondaryDisplay]);
  const machineRole = layout?.machineRole ?? "unset";
  const language = layout?.language ?? "cn";
  const themeMode = layout?.themeMode ?? "system";
  const themePreset: ThemePreset = layout?.themePreset ?? "ocean";
  const updateChannel = layout?.updateChannel ?? "stable";
  const resolvedTheme = resolveTheme(themeMode, systemTheme);
  const ui = TEXT[language];
  const hasLoadedSnapshot = Boolean(snapshot);
  const isAvailableUpdateDismissed =
    Boolean(availableUpdate) &&
    dismissedUpdateVersion === availableUpdate?.version;
  const latestVersionLabel = latestReleaseVersion;
  const hasActionableUpdate =
    Boolean(availableUpdate) && !isAvailableUpdateDismissed;
  const visibleTabs = WORKSPACE_TABS;
  const currentTab: WorkspaceTab = activeTab;
  const localPlatform =
    runtime?.discovery.localPeer.platform.toLowerCase() ??
    navigator.platform.toLowerCase();
  const metaKeyLabel = metaKeyLabelForPlatform(localPlatform);
  const usesWindowsChrome = localPlatform.includes("win");
  const inputServiceInstalled = Boolean(runtime?.inputService.installed);
  const inputServiceReady =
    inputServiceInstalled &&
    Boolean(runtime?.inputService.running) &&
    Boolean(runtime?.inputService.pipeAvailable);
  const inputServiceStatusLabel = inputServiceReady
    ? ui.settings.inputServiceReady
    : inputServiceInstalled
      ? ui.settings.inputServiceInstalledStatus
      : ui.settings.inputServiceNeedsInstall;
  // Install/uninstall elevate on their own (one UAC prompt), so the app does
  // not have to be running as administrator.
  const canManageInputService = usesWindowsChrome && machineRole === "client";
  // Without the input service a Windows client cannot be controlled while
  // KVMFlow restarts (every update) or before sign-in: offer it until it is
  // installed or the offer is dismissed (remembered across launches).
  const offerInputService =
    canManageInputService &&
    Boolean(runtime) &&
    !inputServiceInstalled &&
    !inputServiceOfferDismissed;
  const shownInputServiceAction: InputServiceAction | null =
    inputServiceAction ?? (offerInputService ? "install" : null);

  function closeInputServicePrompt() {
    if (shownInputServiceAction === "install" && !inputServiceInstalled) {
      setInputServiceOfferDismissed(true);
      try {
        localStorage.setItem(INPUT_SERVICE_OFFER_DISMISSED_KEY, "1");
      } catch {
        // Storage unavailable: the offer shows again next launch.
      }
    }
    setInputServiceAction(null);
  }

  const hasBlockingOverlay =
    Boolean(shownInputServiceAction) ||
    Boolean(errorMessage) ||
    isScanningLan ||
    Boolean(serverPairing) ||
    runtime?.pairing.state === "requested";
  const isPerformanceActive =
    currentTab === "settings" &&
    Boolean(layout?.performanceMonitor) &&
    !hasBlockingOverlay;
  const isMacOverlay =
    isTauri() && !usesWindowsChrome && localPlatform.includes("mac");
  const chromeClassName = usesWindowsChrome
    ? "custom-chrome custom-chrome-windows"
    : isMacOverlay
      ? "macos-overlay-chrome"
      : "";
  const isLayoutActive = currentTab === "layout";
  const shellClassName = `app-shell ${chromeClassName} ${isLayoutActive ? "layout-active" : ""} theme-${resolvedTheme} theme-preset-${themePreset}`;

  function handleWindowDragPointerDown(event: ReactPointerEvent<HTMLElement>) {
    if (event.button !== 0 || !isTauri()) {
      return;
    }
    const target = event.target as HTMLElement | null;
    if (target?.closest("button, a, input, select, textarea, [role='button']")) {
      return;
    }
    void startWindowDrag();
  }

  function handleWindowDragDoubleClick(event: ReactMouseEvent<HTMLElement>) {
    if (!isTauri()) {
      return;
    }
    const target = event.target as HTMLElement | null;
    if (target?.closest("button, a, input, select, textarea, [role='button']")) {
      return;
    }
    void toggleMaximizeMainWindow();
  }

  function handleSidebarResizeStart(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = sidebarWidth;
    setIsResizingSidebar(true);

    const handleMove = (moveEvent: PointerEvent) => {
      const nextWidth = Math.round(
        Math.min(340, Math.max(176, startWidth + (moveEvent.clientX - startX))),
      );
      setSidebarWidth(nextWidth);
    };

    const handleEnd = (endEvent: PointerEvent) => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleEnd);
      window.removeEventListener("pointercancel", handleEnd);
      setIsResizingSidebar(false);
      const finalWidth = Math.round(
        Math.min(340, Math.max(176, startWidth + (endEvent.clientX - startX))),
      );
      try {
        localStorage.setItem("kvmflow.sidebarWidth", String(finalWidth));
      } catch {
        // Ignore storage write failures.
      }
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleEnd);
    window.addEventListener("pointercancel", handleEnd);
  }

  function renderWindowTitlebar() {
    if (!usesWindowsChrome) {
      return null;
    }

    return (
      <div className="app-titlebar app-titlebar-windows">
        <div
          className="titlebar-drag-region"
          data-tauri-drag-region
          aria-hidden="true"
          onPointerDown={(event) => {
            if (event.button === 0) {
              void startWindowDrag();
            }
          }}
          onDoubleClick={() => void toggleMaximizeMainWindow()}
        />
        <div className="window-controls win-window-controls">
          <button
            type="button"
            className="window-control-button"
            title={ui.common.minimize}
            aria-label={ui.common.minimize}
            onClick={() => void minimizeMainWindow()}
          >
            <WindowMinimizeIcon />
          </button>
          <button
            type="button"
            className="window-control-button"
            title={ui.common.maximize}
            aria-label={ui.common.maximize}
            onClick={() => void toggleMaximizeMainWindow()}
          >
            <WindowMaximizeIcon />
          </button>
          <button
            type="button"
            className="window-control-button close"
            title={ui.common.close}
            aria-label={ui.common.close}
            onClick={() => void hideMainWindow()}
          >
            <WindowCloseIcon />
          </button>
        </div>
      </div>
    );
  }

  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme;
    document.documentElement.dataset.themePreset = themePreset;
    document.documentElement.style.colorScheme = resolvedTheme;

    if (isTauri()) {
      void import("@tauri-apps/api/window")
        .then(({ getCurrentWindow }) =>
          getCurrentWindow().setTheme(
            themeMode === "system" ? null : resolvedTheme,
          ),
        )
        .then(() => syncWindowChrome(resolvedTheme))
        .catch(() => {
          // Native theme sync is best-effort; CSS classes still drive the UI.
        });
    }
  }, [resolvedTheme, themeMode, themePreset]);

  useEffect(() => {
    if (!themeMenuOpen) {
      return;
    }
    const handlePointerDown = (event: PointerEvent) => {
      if (!themeMenuRef.current?.contains(event.target as Node)) {
        setThemeMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setThemeMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [themeMenuOpen]);

  const checkUpdateAutomatically = useEffectEvent(async (channel: UpdateChannel) => {
    const request = ++updateCheckRequest.current;
    setUpdateStatus("checking");
    setUpdateMessage(null);
    try {
      const result = await checkForAppUpdate(channel);
      if (request !== updateCheckRequest.current || snapshotRef.current?.layout.updateChannel !== channel) return;
      setLatestReleaseVersion(result.latestVersion ?? null);
      if (!result.available || !result.update) {
        setAvailableUpdate(null);
        setUpdateStatus("current");
        return;
      }
      setAvailableUpdate(result.update);
      if (dismissedUpdateVersion === result.update.version) {
        setUpdateStatus("idle");
        setUpdateMessage(ui.settings.updateDismissed);
      } else {
        setUpdateStatus("available");
        setUpdateMessage(`${ui.settings.updateAvailable}: v${result.update.version}`);
      }
    } catch (error: unknown) {
      if (request !== updateCheckRequest.current) return;
      setUpdateStatus("error");
      setUpdateMessage(formatUpdaterError(error, ui.errors.checkUpdate,
        ui.errors.updateSignatureMismatch, ui.errors.updateManifestUnavailable));
    }
  });

  useEffect(() => {
    if (!hasLoadedSnapshot || !isTauri()) return;
    const requestRef = updateCheckRequest;
    const timerId = window.setTimeout(() => void checkUpdateAutomatically(updateChannel), 1200);
    return () => {
      window.clearTimeout(timerId);
      requestRef.current++;
    };
  }, [hasLoadedSnapshot, updateChannel]);

  useEffect(() => {
    if (!isPerformanceActive) {
      return;
    }

    let active = true;
    const samplePerformance = () => {
      if (document.visibilityState === "hidden") {
        return;
      }
      readPerformanceSample()
        .then((sample) => {
          if (!active) {
            return;
          }

          setPerformanceSamples((samples) =>
            [...samples, sample].slice(-PERFORMANCE_SAMPLE_LIMIT),
          );
        })
        .catch(() => {
          // Keep the previous chart if a platform sample fails.
        });
    };
    samplePerformance();
    const intervalId = window.setInterval(samplePerformance, 3000);

    return () => {
      active = false;
      window.clearInterval(intervalId);
    };
  }, [isPerformanceActive]);

  useEffect(() => {
    if (currentTab !== "settings" || !hasLoadedSnapshot) {
      return;
    }

    let active = true;
    const refresh = () => {
      if (document.visibilityState === "hidden") {
        return;
      }
      readDiagnosticInfo()
        .then((info) => {
          if (active) {
            setDiagnosticInfo(info);
          }
        })
        .catch(() => {
          // Diagnostics are helpful but not required for the settings screen.
        });
    };

    refresh();
    const intervalId = window.setInterval(refresh, 5000);

    return () => {
      active = false;
      window.clearInterval(intervalId);
    };
  }, [currentTab, hasLoadedSnapshot]);

  async function refreshDiagnostics() {
    setIsDiagnosticPending(true);
    setDiagnosticMessage(null);

    try {
      setDiagnosticInfo(await readDiagnosticInfo());
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof Error ? error.message : ui.errors.updateRuntime,
      );
    } finally {
      setIsDiagnosticPending(false);
    }
  }

  async function copyDiagnostics() {
    setIsDiagnosticPending(true);
    setDiagnosticMessage(null);

    try {
      const info = diagnosticInfo ?? (await readDiagnosticInfo());
      setDiagnosticInfo(info);
      await navigator.clipboard
        .writeText(info.report)
        .catch(() => writeClipboardText(info.report));
      setDiagnosticMessage(ui.settings.diagnosticsCopied);
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof Error ? error.message : ui.errors.writeClipboard,
      );
    } finally {
      setIsDiagnosticPending(false);
    }
  }

  async function handleOpenLogDirectory() {
    setIsDiagnosticPending(true);
    setDiagnosticMessage(null);

    try {
      await openLogDirectory();
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof Error ? error.message : ui.errors.updateRuntime,
      );
    } finally {
      setIsDiagnosticPending(false);
    }
  }

  async function handleRequestClientUpdate(deviceId: string) {
    setErrorMessage(null);
    setFileTransferMessage(null);
    try {
      await requestClientUpdate(deviceId);
      setFileTransferMessage({ text: ui.settings.updateClientSent });
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof Error ? error.message : ui.errors.updateRuntime,
      );
    }
  }

  async function handleFetchClientLog() {
    const layout = snapshotRef.current?.layout;
    // A server fetches its online clients' logs; a client its controller's.
    const targetIds = !layout
      ? []
      : layout.machineRole === "client"
        ? layout.pairedControllers.map((controller) => controller.id)
        : layout.devices
            .filter(
              (device) =>
                device.role !== "local" &&
                device.online &&
                device.inputReady &&
                device.transportPublicKey.trim().length > 0,
            )
            .map((device) => device.id);
    if (targetIds.length === 0) {
      setDiagnosticMessage(ui.settings.fetchClientLogNoTarget);
      return;
    }
    setIsDiagnosticPending(true);
    setDiagnosticMessage(null);
    try {
      for (const deviceId of targetIds) {
        await fetchClientLog(deviceId);
      }
      setDiagnosticMessage(ui.settings.fetchClientLogSent);
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof Error ? error.message : ui.errors.updateRuntime,
      );
    } finally {
      setIsDiagnosticPending(false);
    }
  }

  async function persistLayout(nextLayout: LayoutState) {
    setIsSaving(true);
    savesInFlight.current += 1;
    try {
      const persistedSnapshot = await saveLayout(nextLayout);
      setSnapshot(persistedSnapshot);
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof Error ? error.message : ui.errors.saveLayout,
      );
    } finally {
      savesInFlight.current -= 1;
      setIsSaving(false);
    }
  }

  async function saveModalLayout(mutator: (current: LayoutState) => LayoutState) {
    const current = snapshotRef.current?.layout;
    if (!current) throw new Error(ui.errors.saveLayout);
    setIsSaving(true);
    savesInFlight.current += 1;
    try { setSnapshot(await saveLayout(mutator(current))); }
    finally { savesInFlight.current -= 1; setIsSaving(false); }
  }

  const sendDroppedFiles = useEffectEvent(
    async (targetDeviceId: string, paths: string[]) => {
      if (snapshotRef.current?.layout.fileTransferEnabled === false) {
        return;
      }

      const transferPaths = paths.filter((path) => path.trim().length > 0);
      if (transferPaths.length === 0) {
        return;
      }

      setFileTransferPendingTargetId(targetDeviceId);
      setFileTransferMessage(null);
      setErrorMessage(null);

      try {
        const summary = await sendFilesToDevice(targetDeviceId, transferPaths);
        setFileTransferMessage({ text: formatFileTransferSummary(summary, language) });
      } catch (error: unknown) {
        setErrorMessage(
          error instanceof Error ? error.message : ui.errors.fileTransfer,
        );
      } finally {
        setFileTransferPendingTargetId(null);
      }
    },
  );

  useEffect(() => {
    if (!isTauri()) {
      return;
    }

    let disposed = false;
    let unlisten: (() => void) | null = null;

    getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload as NativeFileDragPayload;
        if (snapshotRef.current?.layout.fileTransferEnabled === false) {
          setFileDragTargetId(null);
          return;
        }

        if (payload.type === "over") {
          setFileDragTargetId(
            fileTransferTargetIdAtPosition(
              payload.position,
              fileTransferFallbackTargetIdRef.current,
            ),
          );
          return;
        }

        if (payload.type === "drop") {
          const targetDeviceId =
            fileTransferTargetIdAtPosition(
              payload.position,
              fileTransferFallbackTargetIdRef.current,
            ) ??
            fileDragTargetIdRef.current;
          setFileDragTargetId(null);
          if (targetDeviceId && payload.paths?.length) {
            void sendDroppedFiles(targetDeviceId, payload.paths);
          }
          return;
        }

        setFileDragTargetId(null);
      })
      .then((nextUnlisten) => {
        if (disposed) {
          nextUnlisten();
        } else {
          unlisten = nextUnlisten;
        }
      })
      .catch(() => {
        // File drag-and-drop is a native desktop affordance; the rest of the app
        // should keep working if the webview cannot register this listener.
      });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const endDrag = useEffectEvent(() => {
    if (layout && dragState) {
      const screen = getScreenById(layout, dragState.screenId);
      const currentPosition = screen ? { x: screen.x, y: screen.y } : null;
      const startPosition = { x: dragState.startX, y: dragState.startY };
      const nextLayout =
        screen &&
        currentPosition &&
        screenPositionOverlaps(layout, dragState.screenId, currentPosition)
          ? moveScreen(
              layout,
              dragState.screenId,
              snapOverlappingScreenPosition(
                layout,
                dragState.screenId,
                currentPosition,
                startPosition,
              ) ?? startPosition,
            )
          : layout;

      setSnapshot((current) =>
        current ? { ...current, layout: nextLayout } : current,
      );
      void persistLayout(nextLayout);
    }
    setDragState(null);
  });

  const handleGlobalPointerMove = useEffectEvent((event: PointerEvent) => {
    if (!dragState || !layout || event.pointerId !== dragState.pointerId) {
      return;
    }

    event.preventDefault();

    const dragViewport = dragState.viewport ?? boardViewport;
    const deltaX =
      Math.round(
        (event.clientX - dragState.originClientX) /
          dragViewport.metrics.scale /
          SNAP_SIZE,
      ) * SNAP_SIZE;
    const deltaY =
      Math.round(
        (event.clientY - dragState.originClientY) /
          dragViewport.metrics.scale /
          SNAP_SIZE,
      ) * SNAP_SIZE;

    setSnapshot((current) => {
      if (!current) {
        return current;
      }

      const nextPosition = snapScreenPosition(current.layout, dragState.screenId, {
        x: dragState.startX + deltaX,
        y: dragState.startY + deltaY,
      });
      const screen = getScreenById(current.layout, dragState.screenId);
      if (screen && screen.x === nextPosition.x && screen.y === nextPosition.y) {
        return current;
      }

      return {
        ...current,
        layout: moveScreen(current.layout, dragState.screenId, nextPosition),
      };
    });
  });

  useEffect(() => {
    if (!dragState) {
      return;
    }

    const onPointerMove = (event: PointerEvent) =>
      handleGlobalPointerMove(event);
    const onPointerUp = () => endDrag();

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);

    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
    };
  }, [dragState]);

  async function setRuntimeState(
    nextStarted: boolean,
    options?: { quiet?: boolean },
  ) {
    const quiet = Boolean(options?.quiet);
    setIsRuntimePending(true);
    if (!quiet) {
      setErrorMessage(null);
    }

    try {
      const nextRuntime = nextStarted
        ? await startRuntime()
        : await stopRuntime();
      const stageDetail =
        nextRuntime.capture.state === "error"
          ? nextRuntime.capture.detail
          : nextRuntime.inject.state === "error"
            ? nextRuntime.inject.detail
            : null;
      // Permission warnings live calmly in the header pill and Settings page
      // instead of blocking the user with modal popups.
      if (!quiet && nextStarted && stageDetail && !shouldOfferPermissionRelaunch(stageDetail)) {
        setErrorMessage(stageDetail);
      }
      setSnapshot((current) =>
        current
          ? {
              ...current,
              runtime: nextRuntime,
            }
          : current,
      );
    } catch (error: unknown) {
      if (!quiet) {
        setErrorMessage(
          error instanceof Error ? error.message : ui.errors.updateRuntime,
        );
      }
    } finally {
      setIsRuntimePending(false);
    }
  }

  function updateInputServiceStatus(
    inputService: RuntimeStatus["inputService"],
  ) {
    setSnapshot((current) =>
      current
        ? {
            ...current,
            runtime: {
              ...current.runtime,
              inputService,
            },
          }
        : current,
    );
  }

  async function refreshInputService() {
    if (!isTauri()) {
      return;
    }

    setIsInputServicePending(true);
    setErrorMessage(null);
    try {
      updateInputServiceStatus(await readInputServiceStatus());
    } catch (error: unknown) {
      setErrorMessage(formatUnknownError(error, ui.errors.updateRuntime));
    } finally {
      setIsInputServicePending(false);
    }
  }

  async function handleInstallInputService() {
    setIsInputServicePending(true);
    setErrorMessage(null);
    try {
      updateInputServiceStatus(await installInputService());
      setInputServiceAction(null);
    } catch (error: unknown) {
      setErrorMessage(formatUnknownError(error, ui.errors.updateRuntime));
    } finally {
      setIsInputServicePending(false);
    }
  }

  async function handleUninstallInputService() {
    setIsInputServicePending(true);
    setErrorMessage(null);
    try {
      updateInputServiceStatus(await uninstallInputService());
      setInputServiceAction(null);
    } catch (error: unknown) {
      setErrorMessage(formatUnknownError(error, ui.errors.updateRuntime));
    } finally {
      setIsInputServicePending(false);
    }
  }

  async function scanLan() {
    setErrorMessage(null);
    setScanCountdown(6);
    setIsScanningLan(true);

    // Let the browser paint the modal before we hit the blocking backend call,
    // otherwise the IPC freezes the UI thread and the modal never shows.
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await new Promise((resolve) => setTimeout(resolve, 0));

    const countdownTimer = setInterval(() => {
      setScanCountdown((remaining) => (remaining > 0 ? remaining - 1 : 0));
    }, 1000);
    const startedAt = Date.now();

    try {
      const discovery = await scanLanPeers();
      setSnapshot((current) =>
        current
          ? {
              ...current,
              runtime: {
                ...current.runtime,
                discovery,
              },
            }
          : current,
      );
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof Error ? error.message : ui.errors.scanLan,
      );
    } finally {
      clearInterval(countdownTimer);
      const elapsed = Date.now() - startedAt;
      const minDisplayMs = 2500;
      if (elapsed < minDisplayMs) {
        setTimeout(() => {
          setScanCountdown(0);
          setIsScanningLan(false);
        }, minDisplayMs - elapsed);
      } else {
        setScanCountdown(0);
        setIsScanningLan(false);
      }
    }
  }

  function boardRect(screen: Screen) {
    return {
      left:
        boardViewport.metrics.offsetX +
        (screen.x - boardViewport.bounds.minX) * boardViewport.metrics.scale,
      top:
        boardViewport.metrics.offsetY +
        (screen.y - boardViewport.bounds.minY) * boardViewport.metrics.scale,
      width: screen.width * boardViewport.metrics.scale,
      height: screen.height * boardViewport.metrics.scale,
    };
  }

  function setBoardZoomValue(nextZoom: number) {
    setBoardZoom(clampZoom(nextZoom));
  }

  function zoomBoard(delta: number) {
    setBoardZoom((currentZoom) => clampZoom(currentZoom + delta));
  }

  function updateLayout(mutator: (layoutState: LayoutState) => LayoutState) {
    setSnapshot((current) => {
      if (!current) {
        return current;
      }

      const nextLayout = mutator(current.layout);
      if (nextLayout === current.layout) {
        return current;
      }
      void persistLayout(nextLayout);

      return {
        ...current,
        layout: nextLayout,
      };
    });
  }

  function handleScreenPointerDown(
    event: React.PointerEvent<HTMLButtonElement>,
    screen: Screen,
  ) {
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    setSnapshot((current) =>
      current
        ? {
            ...current,
            layout: {
              ...current.layout,
              activeDeviceId: screen.deviceId,
              selectedScreenId: screen.id,
            },
          }
        : current,
    );
    setDragState({
      pointerId: event.pointerId,
      screenId: screen.id,
      originClientX: event.clientX,
      originClientY: event.clientY,
      startX: screen.x,
      startY: screen.y,
      viewport: {
        bounds,
        metrics: boardMetrics,
      },
    });
  }

  function handleScreenKeyDown(
    event: React.KeyboardEvent<HTMLButtonElement>,
    screen: Screen,
  ) {
    const step = event.shiftKey ? SNAP_SIZE * 5 : SNAP_SIZE;
    const deltas: Partial<Record<string, { x: number; y: number }>> = {
      ArrowLeft: { x: -step, y: 0 },
      ArrowRight: { x: step, y: 0 },
      ArrowUp: { x: 0, y: -step },
      ArrowDown: { x: 0, y: step },
    };
    const delta = deltas[event.key];
    if (!delta) {
      return;
    }

    event.preventDefault();
    updateLayout((layoutState) => {
      const currentScreen = getScreenById(layoutState, screen.id);
      if (!currentScreen) {
        return layoutState;
      }

      // No edge snapping: its pull is wider than a key step, so an aligned
      // screen was dragged straight back and the arrow keys did nothing.
      const nextPosition = {
        x: currentScreen.x + delta.x,
        y: currentScreen.y + delta.y,
      };

      if (screenPositionOverlaps(layoutState, currentScreen.id, nextPosition)) {
        return layoutState;
      }

      return moveScreen(layoutState, currentScreen.id, nextPosition);
    });
  }

  function setClipboardSync(clipboardSync: boolean) {
    updateLayout((layoutState) => ({
      ...layoutState,
      clipboardSync,
      clipboardOnDemand: false,
      clipboardPasteHotkey: "disabled",
    }));
  }

  function setFileTransferEnabled(fileTransferEnabled: boolean) {
    updateLayout((layoutState) => ({
      ...layoutState,
      fileTransferEnabled,
    }));
  }

  function setTransfersCleanupDays(transfersCleanupDays: TransfersCleanupDays) {
    updateLayout((layoutState) => ({
      ...layoutState,
      transfersCleanupDays,
    }));
  }

  function setAirdropRelay(airdropRelay: AirdropRelayMode) {
    updateLayout((layoutState) => ({
      ...layoutState,
      airdropRelay,
    }));
  }

  function setLockSync(lockSync: boolean) {
    updateLayout((layoutState) => ({ ...layoutState, lockSync }));
  }

  function setEdgeCrossingDelayMs(edgeCrossingDelayMs: 0 | 120 | 240) {
    updateLayout((layoutState) => ({ ...layoutState, edgeCrossingDelayMs }));
  }

  function setEdgeCrossingModifier(edgeCrossingModifier: EdgeCrossingModifier) {
    updateLayout((layoutState) => ({ ...layoutState, edgeCrossingModifier }));
  }

  function setForwardSystemShortcuts(forwardSystemShortcuts: boolean) {
    updateLayout((layoutState) => ({
      ...layoutState,
      forwardSystemShortcuts,
    }));
  }

  function setPreventSleep(preventSleep: boolean) {
    updateLayout((layoutState) => ({ ...layoutState, preventSleep }));
  }

  function setEdgeCornerDeadzonePx(edgeCornerDeadzonePx: 0 | 20 | 40) {
    updateLayout((layoutState) => ({ ...layoutState, edgeCornerDeadzonePx }));
  }

  function setAutoPauseFullscreen(autoPauseFullscreen: boolean) {
    updateLayout((layoutState) => ({ ...layoutState, autoPauseFullscreen }));
  }

  function addLocalOnlyHotkey(hotkey: string) {
    const clean = hotkey.trim().toLowerCase().replace(/\s+/g, "");
    if (!clean || clean === "disabled") return;
    updateLayout((layoutState) => {
      const existing = layoutState.localOnlyHotkeys ?? [];
      if (existing.includes(clean)) return layoutState;
      return {
        ...layoutState,
        localOnlyHotkeys: [...existing, clean].slice(0, 16),
      };
    });
  }

  function removeLocalOnlyHotkey(hotkey: string) {
    updateLayout((layoutState) => ({
      ...layoutState,
      localOnlyHotkeys: (layoutState.localOnlyHotkeys ?? []).filter(
        (item) => item !== hotkey,
      ),
    }));
  }

  function applyScenePreset(preset: "office" | "focus") {
    updateLayout((layoutState) =>
      preset === "office"
        ? {
            ...layoutState,
            clipboardSync: true,
            fileTransferEnabled: true,
            airdropRelay: "auto",
            edgeCrossingDelayMs: 0,
          }
        : {
            ...layoutState,
            clipboardSync: false,
            fileTransferEnabled: false,
            edgeCrossingDelayMs: 120,
          },
    );
  }

  async function refreshReceivedTransfers() {
    try {
      const items = await listReceivedTransfers();
      setReceivedTransfers(items);
    } catch {
      // Best-effort listing
    }
  }

  async function handleToggleCursorLock() {
    if (!layout) return;
    try {
      const next = await setCursorLocked(!layout.cursorLocked);
      if (next) setSnapshot(next);
    } catch (error) {
      setErrorMessage(
        formatUnknownError(error, language === "cn" ? "操作失败。" : "Operation failed."),
      );
    }
  }

  async function handleSwitchToDevice(deviceId: string) {
    try {
      await switchToDevice(deviceId);
    } catch (error) {
      setErrorMessage(
        formatUnknownError(error, language === "cn" ? "操作失败。" : "Operation failed."),
      );
    }
  }

  async function handleSendSecureAttention(deviceId: string) {
    try {
      await sendSecureAttention(deviceId);
      setFileTransferMessage({
        text:
          language === "cn"
            ? "已发送 Ctrl+Alt+Del 安全注意信号"
            : "Sent Ctrl+Alt+Del secure attention signal",
      });
    } catch (error) {
      setErrorMessage(
        formatUnknownError(error, language === "cn" ? "操作失败。" : "Operation failed."),
      );
    }
  }

  async function handleWakeDevice(device: Device) {
    try {
      const mac = await wakeDeviceWol(device.id, device.macAddress, device.host);
      setFileTransferMessage({
        text:
          language === "cn"
            ? `已向 ${device.name} (${mac}) 发送网络唤醒包`
            : `Sent Wake-on-LAN packet to ${device.name} (${mac})`,
      });
    } catch (error) {
      setErrorMessage(
        formatUnknownError(error, language === "cn" ? "操作失败。" : "Operation failed."),
      );
    }
  }

  async function handlePickAndSendFiles(pickFolders: boolean, deviceId?: string) {
    const targetId =
      deviceId ||
      transferTargetDeviceId ||
      serverFileTransferTargets[0]?.id ||
      layout?.pairedControllers[0]?.id;
    if (!targetId) {
      setErrorMessage(
        language === "cn"
          ? "暂无可用的在线已配对设备。"
          : "No online paired device is available for transfer.",
      );
      return;
    }
    setIsPickingTransferFiles(true);
    try {
      const paths = await pickFilesForTransfer(pickFolders);
      if (paths.length === 0) return;
      const summary = await sendFilesToDevice(targetId, paths);
      setFileTransferMessage({ text: formatFileTransferSummary(summary, language) });
      void refreshReceivedTransfers();
    } catch (error) {
      setErrorMessage(
        formatUnknownError(error, language === "cn" ? "操作失败。" : "Operation failed."),
      );
    } finally {
      setIsPickingTransferFiles(false);
    }
  }

  function setModifierRemap(modifierRemap: boolean) {
    updateLayout((layoutState) => ({
      ...layoutState,
      modifierRemap,
    }));
  }

  function setModifierMapTarget(key: keyof ModifierMap, value: ModifierTarget) {
    updateLayout((layoutState) => ({
      ...layoutState,
      modifierMap: { ...layoutState.modifierMap, [key]: value },
    }));
  }

  function setLanguage(language: AppLanguage) {
    updateLayout((layoutState) => ({
      ...layoutState,
      language,
    }));
  }

  function setThemeMode(themeMode: ThemeMode) {
    updateLayout((layoutState) => ({
      ...layoutState,
      themeMode,
    }));
  }

  function setThemePreset(themePreset: ThemePreset) {
    updateLayout((layoutState) => ({
      ...layoutState,
      themePreset,
    }));
  }

  function setPerformanceMonitor(performanceMonitor: boolean) {
    updateLayout((layoutState) => ({
      ...layoutState,
      performanceMonitor,
    }));
    if (!performanceMonitor) {
      setPerformanceSamples([]);
    }
  }

  function setEdgeSwitchHotkey(edgeSwitchHotkey: string) {
    updateLayout((layoutState) => ({
      ...layoutState,
      edgeSwitchHotkey,
    }));
  }

  function commitEdgeSwitchHotkey(value: string) {
    setEdgeSwitchHotkey(normalizeEdgeSwitchHotkeyInput(value));
  }

  const captureEdgeSwitchHotkey = useEffectEvent((event: KeyboardEvent) => {
    const hotkey = hotkeyFromKeyboardEvent(event, metaKeyLabel);
    if (!hotkey) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    void setHotkeyRecording(false, hotkey).catch((error: unknown) => setErrorMessage(String(error)));
    commitEdgeSwitchHotkey(hotkey);
    setIsCapturingEdgeSwitchHotkey(false);
  });

  useEffect(() => {
    if (!isCapturingEdgeSwitchHotkey) {
      return;
    }

    const cancelIfOutsideRecorder = (event: Event) => {
      const target = event.target;
      const button = edgeSwitchHotkeyButtonRef.current;
      if (target instanceof Node && button?.contains(target)) {
        return;
      }
      setIsCapturingEdgeSwitchHotkey(false);
    };
    const cancelRecording = () => setIsCapturingEdgeSwitchHotkey(false);

    window.addEventListener("keydown", captureEdgeSwitchHotkey, true);
    document.addEventListener("pointerdown", cancelIfOutsideRecorder, true);
    document.addEventListener("focusin", cancelIfOutsideRecorder, true);
    window.addEventListener("blur", cancelRecording);
    return () => {
      window.removeEventListener("keydown", captureEdgeSwitchHotkey, true);
      document.removeEventListener(
        "pointerdown",
        cancelIfOutsideRecorder,
        true,
      );
      document.removeEventListener("focusin", cancelIfOutsideRecorder, true);
      window.removeEventListener("blur", cancelRecording);
    };
  }, [isCapturingEdgeSwitchHotkey]);

  function setScreenSwitchHotkey(
    direction: "left" | "right" | "up" | "down",
    value: string,
  ) {
    updateLayout((layoutState) => ({
      ...layoutState,
      screenSwitchHotkeys: {
        ...layoutState.screenSwitchHotkeys,
        [direction]: value,
      },
    }));
  }

  const captureScreenSwitchHotkey = useEffectEvent((event: KeyboardEvent) => {
    const direction = capturingDirection;
    if (!direction) {
      return;
    }
    const hotkey = hotkeyFromKeyboardEvent(event, metaKeyLabel);
    if (!hotkey) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    void setHotkeyRecording(false, hotkey).catch((error: unknown) => setErrorMessage(String(error)));
    setScreenSwitchHotkey(direction, hotkey);
    setCapturingDirection(null);
  });

  useEffect(() => {
    if (!capturingDirection) {
      return;
    }
    const cancelIfOutsideRecorder = (event: Event) => {
      const target = event.target;
      const button = screenSwitchButtonRefs.current[capturingDirection];
      if (target instanceof Node && button?.contains(target)) {
        return;
      }
      setCapturingDirection(null);
    };
    const cancelRecording = () => setCapturingDirection(null);

    window.addEventListener("keydown", captureScreenSwitchHotkey, true);
    document.addEventListener("pointerdown", cancelIfOutsideRecorder, true);
    document.addEventListener("focusin", cancelIfOutsideRecorder, true);
    window.addEventListener("blur", cancelRecording);
    return () => {
      window.removeEventListener("keydown", captureScreenSwitchHotkey, true);
      document.removeEventListener(
        "pointerdown",
        cancelIfOutsideRecorder,
        true,
      );
      document.removeEventListener("focusin", cancelIfOutsideRecorder, true);
      window.removeEventListener("blur", cancelRecording);
    };
  }, [capturingDirection]);

  const captureLocalOnlyHotkey = useEffectEvent((event: KeyboardEvent) => {
    const hotkey = hotkeyFromKeyboardEvent(event, metaKeyLabel);
    if (!hotkey) return;
    event.preventDefault();
    event.stopPropagation();
    void setHotkeyRecording(false, hotkey).catch(() => {});
    addLocalOnlyHotkey(hotkey);
    setCapturingLocalHotkey(false);
  });

  useEffect(() => {
    if (!capturingLocalHotkey) return;
    const cancelIfOutside = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && localHotkeyButtonRef.current?.contains(target)) {
        return;
      }
      setCapturingLocalHotkey(false);
    };
    const cancel = () => setCapturingLocalHotkey(false);
    window.addEventListener("keydown", captureLocalOnlyHotkey, true);
    document.addEventListener("pointerdown", cancelIfOutside, true);
    document.addEventListener("focusin", cancelIfOutside, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", captureLocalOnlyHotkey, true);
      document.removeEventListener("pointerdown", cancelIfOutside, true);
      document.removeEventListener("focusin", cancelIfOutside, true);
      window.removeEventListener("blur", cancel);
    };
  }, [capturingLocalHotkey]);

  useEffect(() => {
    const recording =
      isCapturingEdgeSwitchHotkey ||
      capturingDirection !== null ||
      capturingLocalHotkey;
    void setHotkeyRecording(recording).catch(() => {});
    return () => {
      if (recording) void setHotkeyRecording(false).catch(() => {});
    };
  }, [isCapturingEdgeSwitchHotkey, capturingDirection, capturingLocalHotkey]);

  useEffect(() => {
    if (activeTab !== "transfers") return;
    let active = true;
    listReceivedTransfers()
      .then((items) => {
        if (active) setReceivedTransfers(items);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [activeTab]);

  const webrtcQrMatrix = useMemo(() => {
    const url = webrtcStatus?.browserUrls?.[0];
    if (!webrtcStatus?.hosting || !url) return null;
    try {
      return generateQrMatrix(url);
    } catch {
      return null;
    }
  }, [webrtcStatus]);

  useEffect(() => {
    if (activeTab !== "remote") return;
    let active = true;
    const syncRemote = () => {
      readWebRtcRemoteStatus()
        .then((next) => {
          if (active) setWebrtcStatus(next);
        })
        .catch(() => {});
    };
    syncRemote();
    const timer = window.setInterval(syncRemote, 2000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [activeTab]);

  async function handleStartQuicRemote(params: { deviceId?: string; directHost?: string }) {
    if (isRemoteBusy) return;
    setIsRemoteBusy(true);
    setRemoteFeedback(null);
    try {
      const viewer = await startQuicRemoteDesktop({
        deviceId: params.deviceId,
        directHost: params.directHost,
        accessPassword: remoteDirectPassword,
        fps: 30,
        preferH264: remotePreferH264,
      });
      setActiveViewerSession(viewer);
    } catch (error: unknown) {
      setRemoteFeedback(
        formatUnknownError(
          error,
          language === "cn" ? "启动 QUIC 远程桌面失败。" : "Failed to start QUIC remote desktop.",
        ),
      );
    } finally {
      setIsRemoteBusy(false);
    }
  }

  async function handleToggleWebRtcBrowserHost() {
    if (isRemoteBusy) return;
    setIsRemoteBusy(true);
    setRemoteFeedback(null);
    try {
      const next = webrtcStatus?.hosting
        ? await stopWebRtcBrowserHost()
        : await startWebRtcBrowserHost();
      setWebrtcStatus(next);
    } catch (error: unknown) {
      setRemoteFeedback(
        formatUnknownError(
          error,
          language === "cn" ? "启动 WebRTC 网页端失败。" : "Failed to start WebRTC host.",
        ),
      );
    } finally {
      setIsRemoteBusy(false);
    }
  }

  async function handleCreateWebRtcOffer() {
    if (isRemoteBusy) return;
    setIsRemoteBusy(true);
    setRemoteFeedback(null);
    try {
      const code = await createWebRtcOfferCode();
      setRemoteOfferOutput(code);
      setRemoteFeedback(
        language === "cn"
          ? "已生成 P2P 连接码，发给控制端并等待对方回传应答码。"
          : "Offer code generated. Share it with controller and paste back their answer.",
      );
    } catch (error: unknown) {
      setRemoteFeedback(formatUnknownError(error, "生成 P2P 连接码失败"));
    } finally {
      setIsRemoteBusy(false);
    }
  }

  async function handleAcceptWebRtcOffer() {
    if (isRemoteBusy || !remoteOfferInput.trim()) return;
    setIsRemoteBusy(true);
    setRemoteFeedback(null);
    try {
      const res = await acceptWebRtcOfferCode(
        remoteOfferInput.trim(),
        remoteTargetPassword,
      );
      setRemoteAnswerOutput(res.answerCode);
      setActiveViewerSession(res.viewer);
    } catch (error: unknown) {
      setRemoteFeedback(formatUnknownError(error, "解析 P2P 连接码失败"));
    } finally {
      setIsRemoteBusy(false);
    }
  }

  async function handleCompleteWebRtcAnswer() {
    if (isRemoteBusy || !remoteAnswerInput.trim()) return;
    setIsRemoteBusy(true);
    setRemoteFeedback(null);
    try {
      await completeWebRtcAnswerCode(remoteAnswerInput.trim());
      setRemoteFeedback(
        language === "cn"
          ? "已应用应答码，WebRTC P2P 打洞连接中…"
          : "Answer applied, establishing WebRTC P2P session…",
      );
    } catch (error: unknown) {
      setRemoteFeedback(formatUnknownError(error, "应用 P2P 应答码失败"));
    } finally {
      setIsRemoteBusy(false);
    }
  }

  async function handleToggleWebRtcSignaling() {
    if (isRemoteBusy) return;
    setIsRemoteBusy(true);
    setRemoteFeedback(null);
    try {
      const connected =
        webrtcStatus?.signalingState === "ready" ||
        webrtcStatus?.signalingState === "connecting";
      const next = connected
        ? await disconnectWebRtcSignaling()
        : await connectWebRtcSignaling();
      setWebrtcStatus(next);
    } catch (error: unknown) {
      setRemoteFeedback(formatUnknownError(error, "连接信令服务失败"));
    } finally {
      setIsRemoteBusy(false);
    }
  }

  async function handleConnectWebRtcById() {
    if (isRemoteBusy || !remoteTargetId.trim()) return;
    setIsRemoteBusy(true);
    setRemoteFeedback(null);
    try {
      const viewer = await connectWebRtcById(
        remoteTargetId.trim(),
        remoteTargetPassword,
      );
      setActiveViewerSession(viewer);
    } catch (error: unknown) {
      setRemoteFeedback(formatUnknownError(error, "通过识别码连接失败"));
    } finally {
      setIsRemoteBusy(false);
    }
  }

  useEffect(() => {
    if (activeTab !== "displays") return;
    let active = true;
    const syncDisplay = () => {
      readSecondaryDisplayStatus()
        .then((next) => {
          if (active) setSecondaryDisplay(next);
        })
        .catch(() => {});
    };
    syncDisplay();
    const timer = window.setInterval(syncDisplay, 1500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [activeTab]);

  async function handleToggleSecondaryDisplay() {
    if (isDisplayBusy) return;
    setIsDisplayBusy(true);
    try {
      if (secondaryDisplay?.running) {
        const next = await stopSecondaryDisplay();
        setSecondaryDisplay(next);
      } else {
        const preset = DISPLAY_PRESETS[displayPreset];
        const next = await startSecondaryDisplay({
          width: preset.width,
          height: preset.height,
          hiDpi: displayHiDpi,
          targetFps: displayFps,
          quality: displayQuality,
          mirrorMain: displayMirrorMain,
          preferredPort: 0,
        });
        setSecondaryDisplay(next);
      }
    } catch (error) {
      setErrorMessage(
        formatUnknownError(
          error,
          language === "cn" ? "启动无线副屏失败。" : "Failed to start secondary display.",
        ),
      );
    } finally {
      setIsDisplayBusy(false);
    }
  }

  async function handleRequestScreenPermission() {
    const granted = await requestScreenCapturePermission().catch(() => false);
    const next = await readSecondaryDisplayStatus().catch(() => null);
    if (next) setSecondaryDisplay(next);
    if (!granted) {
      void openMacosPermissionSettings("screen_recording").catch(() => {});
    }
  }

  async function handleOpenViewerWindow(url: string, fullscreen: boolean) {
    const target = url.trim();
    if (!target) return;
    try {
      await openSecondaryDisplayViewer(
        target,
        language === "cn" ? "KVMFlow 无线副屏" : "KVMFlow Secondary Display",
        fullscreen,
      );
    } catch (error) {
      setErrorMessage(
        formatUnknownError(
          error,
          language === "cn" ? "打开副屏窗口失败。" : "Failed to open display viewer.",
        ),
      );
    }
  }

  function setTransportPortMode(transportPortMode: TransportPortMode) {
    updateLayout((layoutState) => ({
      ...layoutState,
      transportPortMode,
    }));
  }

  function setTransportPort(transportPort: number) {
    const normalizedPort = normalizePort(transportPort);
    updateLayout((layoutState) => ({
      ...layoutState,
      transportPort: normalizedPort,
      quicPort: normalizePort(normalizedPort + 1),
      transportPortMode: "fixed",
    }));
  }

  async function handleRestartAsAdmin() {
    setIsAdminRestartPending(true);
    setErrorMessage(null);

    try {
      await restartAsAdmin();
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof Error ? error.message : ui.errors.updateRuntime,
      );
      setIsAdminRestartPending(false);
    }
  }

  async function handleRelaunchApp() {
    setIsAppRelaunchPending(true);

    try {
      await relaunchApp();
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof Error ? error.message : ui.errors.updateRuntime,
      );
      setIsAppRelaunchPending(false);
    }
  }

  async function setMachineRole(machineRole: Exclude<MachineRole, "unset">) {
    if (!layout) {
      return;
    }

    const nextLayout: LayoutState = {
      ...layout,
      machineRole,
      inputMode: machineRole === "client" ? "receive" : "control",
    };

    setErrorMessage(null);
    await persistLayout(nextLayout);

    if (machineRole === "client" && !runtime?.started) {
      await setRuntimeState(true, { quiet: true });
    }
  }

  async function handleResetPairing() {
    setErrorMessage(null);
    try {
      const nextSnapshot = await resetPairing();
      setSnapshot(nextSnapshot);
    } catch (error: unknown) {
      setErrorMessage(formatUnknownError(error, ui.errors.pairingFailed));
    }
  }

  async function handleSetAutostart(enabled: boolean) {
    if (enabled === autostartEnabled) {
      return;
    }
    setErrorMessage(null);
    try {
      const next = await setAutostart(enabled);
      setAutostartEnabled(next);
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof Error ? error.message : ui.errors.updateRuntime,
      );
    }
  }

  async function handleAddManualDevice(
    event: FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();
    const host = manualDeviceHost.trim();
    if (!host) {
      setErrorMessage(ui.errors.manualHostRequired);
      return;
    }

    setIsAddingDevice(true);
    setErrorMessage(null);

    try {
      const peer = await probeLanPeer(host);
      if (peer.screens.length === 0) {
        setErrorMessage(`${host}: ${ui.errors.connectedWithoutScreens}`);
        return;
      }

      if (peer.pairingRequired || !layout?.devices.some((device) =>
        device.transportPublicKey.length > 0 && device.transportPublicKey === peer.transportPublicKey)) {
        await beginPairing(host, true, manualDeviceName.trim());
        return;
      }

      updateLayout((layoutState) =>
        upsertPeerDevice(layoutState, peer, manualDeviceName.trim(), true),
      );
      setManualDeviceName("");
      setManualDeviceHost("");
    } catch (error: unknown) {
      if (layout?.machineRole === "server") {
        try {
          const challengePeer = await requestLanPairing(host);
          setServerPairing({
            peer: challengePeer,
            host,
            manual: true,
            alias: manualDeviceName.trim(),
          });
          setServerPairingCode("");
          setServerPairingError(null);
          return;
        } catch {
          // Keep the original discovery error if the host is not reachable for pairing either.
        }
      }
      setErrorMessage(
        formatUnknownError(error, `${host}: ${ui.errors.probeFailed}`),
      );
    } finally {
      setIsAddingDevice(false);
    }
  }

  function handleAddPeer(peer: LanPeer) {
    if (peer.screens.length === 0) {
      setErrorMessage(`${peer.name} ${ui.errors.peerWithoutScreens}`);
      return;
    }

    if (peer.pairingRequired || !layout?.devices.some((device) =>
      device.transportPublicKey.length > 0 && device.transportPublicKey === peer.transportPublicKey)) {
      void beginPairing(peer.ip || peer.host);
      return;
    }

    updateLayout((layoutState) => {
      return upsertPeerDevice(layoutState, peer);
    });
  }

  async function beginPairing(hostInput: string, manual = false, alias = "") {
    const host = hostInput.trim();
    if (!host) {
      setErrorMessage(ui.errors.manualHostRequired);
      return;
    }

    setIsPairingDevice(true);
    setErrorMessage(null);

    try {
      const challengePeer = await requestLanPairing(host);
      setServerPairing({ peer: challengePeer, host, manual, alias });
      setServerPairingCode("");
      setServerPairingError(null);
    } catch (error: unknown) {
      setErrorMessage(formatUnknownError(error, ui.errors.pairingFailed));
    } finally {
      setIsPairingDevice(false);
    }
  }

  // Re-pair an already-added device (server side). The client shows the code
  // on its own screen, so this works even when the client has no keyboard or
  // mouse and the cursor can no longer cross to it.
  async function handleRepairDevice(device: Device) {
    const host = (device.host || "").split("/").pop()?.trim() || "";
    if (!host) {
      setErrorMessage(ui.errors.manualHostRequired);
      return;
    }
    await beginPairing(host, device.source === "manual");
  }

  async function confirmPairing(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!serverPairing) {
      return;
    }

    const code = serverPairingCode.trim();
    if (!code) {
      setServerPairingError(ui.errors.pairingCodeRequired);
      return;
    }

    setIsPairingDevice(true);
    setServerPairingError(null);

    try {
      const pairedPeer = await confirmLanPairing(serverPairing.host, code);
      if (pairedPeer.screens.length === 0) {
        setServerPairingError(
          `${pairedPeer.name}: ${ui.errors.connectedWithoutScreens}`,
        );
        return;
      }
      updateLayout((layoutState) => upsertPeerDevice(layoutState, pairedPeer, serverPairing.alias, serverPairing.manual));
      setServerPairing(null);
      setServerPairingCode("");
      setServerPairingError(null);
    } catch (error: unknown) {
      setServerPairingError(formatUnknownError(error, ui.errors.pairingFailed));
    } finally {
      setIsPairingDevice(false);
    }
  }

  async function dismissClientPairing() {
    setIsDismissingPairing(true);
    setErrorMessage(null);

    try {
      const nextRuntime = await dismissPairingRequest();
      setSnapshot((current) =>
        current
          ? {
              ...current,
              runtime: nextRuntime,
            }
          : current,
      );
    } catch (error: unknown) {
      setErrorMessage(formatUnknownError(error, ui.errors.pairingFailed));
    } finally {
      setIsDismissingPairing(false);
    }
  }

  function handleRemoveDevice(deviceId: string) {
    updateLayout((layoutState) => {
      const nextDevices = layoutState.devices.filter(
        (device) => device.id !== deviceId,
      );
      const fallbackDevice = nextDevices[0];
      const activeDeviceId = nextDevices.some(
        (device) => device.id === layoutState.activeDeviceId,
      )
        ? layoutState.activeDeviceId
        : (fallbackDevice?.id ?? layoutState.activeDeviceId);
      const selectedScreenId = nextDevices.some((device) =>
        device.screens.some(
          (screen) => screen.id === layoutState.selectedScreenId,
        ),
      )
        ? layoutState.selectedScreenId
        : (fallbackDevice?.screens[0]?.id ?? layoutState.selectedScreenId);

      return {
        ...layoutState,
        devices: nextDevices,
        activeDeviceId,
        selectedScreenId,
      };
    });
  }

  async function checkDesktopUpdate() {
    if (!isTauri()) {
      setUpdateStatus("current");
      setAvailableUpdate(null);
      setUpdateMessage(ui.settings.updatesBrowserCopy);
      return;
    }

    setUpdateStatus("checking");
    setUpdateMessage(null);
    const request = ++updateCheckRequest.current;
    const channel = updateChannel;

    try {
      const result = await checkForAppUpdate(channel);
      if (request !== updateCheckRequest.current || snapshotRef.current?.layout.updateChannel !== channel) return;
      setLatestReleaseVersion(result.latestVersion ?? null);

      if (result.available && result.update) {
        localStorage.removeItem(UPDATE_DISMISSED_VERSION_KEY);
        setDismissedUpdateVersion(null);
        setAvailableUpdate(result.update);
        setUpdateStatus("available");
        setUpdateMessage(`${ui.settings.updateAvailable}: v${result.update.version}`);
        return;
      }

      setAvailableUpdate(null);
      setUpdateStatus("current");
      setUpdateMessage(ui.settings.updateCurrent);
    } catch (error: unknown) {
      if (request !== updateCheckRequest.current) return;
      setUpdateStatus("error");
      setUpdateMessage(
        formatUpdaterError(
          error,
          ui.errors.checkUpdate,
          ui.errors.updateSignatureMismatch,
          ui.errors.updateManifestUnavailable,
        ),
      );
    }
  }

  async function changeUpdateChannel(channel: UpdateChannel) {
    if (channel === updateChannel || updateStatus === "installing") return;
    updateCheckRequest.current++;
    setAvailableUpdate(null);
    setLatestReleaseVersion(null);
    setUpdateStatus("idle");
    setUpdateMessage(null);
    try {
      await saveModalLayout((current) => ({ ...current, updateChannel: channel }));
    } catch (error: unknown) {
      setErrorMessage(formatUnknownError(error, ui.errors.saveLayout));
    }
  }

  async function installDesktopUpdate() {
    if (!availableUpdate || updateStatus === "installing") {
      return;
    }

    setUpdateStatus("installing");
    setUpdateMessage(`${ui.settings.updateInstalling}: v${availableUpdate.version}`);

    try {
      if (isPortable) {
        await openUpdateReleasePage(updateChannel);
        setUpdateStatus("available");
        setUpdateMessage(ui.settings.portableUpdateCopy);
        return;
      }

      if (!(await installAppUpdate(updateChannel))) await checkDesktopUpdate();
    } catch (error: unknown) {
      await openUpdateReleasePage(updateChannel).catch(() => {
        // The original update error is more useful than a secondary browser error.
      });
      const errorText = formatUpdaterError(
        error,
        ui.errors.installUpdate,
        ui.errors.updateSignatureMismatch,
        ui.errors.updateManifestUnavailable,
      );
      setUpdateStatus("error");
      setUpdateMessage(`${errorText} ${ui.settings.updateFallback}`);
    }
  }

  function dismissDesktopUpdate() {
    if (!availableUpdate) {
      return;
    }

    localStorage.setItem(UPDATE_DISMISSED_VERSION_KEY, availableUpdate.version);
    setDismissedUpdateVersion(availableUpdate.version);
    setUpdateStatus("idle");
    setUpdateMessage(ui.settings.updateDismissed);
  }

  function openUpdateDownloads() {
    void openUpdateReleasePage(updateChannel);
  }

  function renderErrorDialog(message: string) {
    const canRelaunch = shouldOfferPermissionRelaunch(message);
    const wantsAccessibility =
      message.includes("辅助功能") || message.includes("Accessibility");
    const wantsInputMonitoring =
      message.includes("输入监控") || message.includes("Input Monitoring");
    const wantsScreenRecording =
      message.includes("屏幕录制") ||
      message.includes("Screen Recording") ||
      message.includes("ScreenCapture");

    return (
      <div className="error-dialog-backdrop" role="presentation">
        <section className="error-dialog" role="alertdialog" aria-modal="true">
          <div className="error-dialog-header">
            <span className="error-dialog-badge" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 9v4" />
                <path d="M12 17h.01" />
                <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
              </svg>
            </span>
            <div className="error-dialog-body">
              <h2>{ui.errors.title}</h2>
              <p className="error-dialog-message">{message}</p>
            </div>
          </div>
          <div className="error-dialog-actions">
            {canRelaunch && localPlatform.includes("mac") ? (
              <>
                {wantsScreenRecording ? (
                  <button
                    type="button"
                    className="secondary-button compact-button"
                    onClick={() => void handleOpenMacosPermission("screen_recording")}
                  >
                    {language === "cn" ? "打开屏幕录制" : "Screen Recording"}
                  </button>
                ) : null}
                {wantsAccessibility ? (
                  <button
                    type="button"
                    className="secondary-button compact-button"
                    onClick={() => void handleOpenMacosPermission("accessibility")}
                  >
                    {language === "cn" ? "打开辅助功能" : "Accessibility"}
                  </button>
                ) : null}
                {wantsInputMonitoring ? (
                  <button
                    type="button"
                    className="secondary-button compact-button"
                    onClick={() => void handleOpenMacosPermission("input_monitoring")}
                  >
                    {language === "cn" ? "打开输入监控" : "Input Monitoring"}
                  </button>
                ) : null}
              </>
            ) : null}
            <button
              type="button"
              className="secondary-button compact-button"
              onClick={() => setErrorMessage(null)}
            >
              {ui.errors.close}
            </button>
            {canRelaunch ? (
              <button
                type="button"
                className="primary-button compact-button"
                onClick={() => void handleRelaunchApp()}
                disabled={isAppRelaunchPending}
              >
                <RestartIcon />
                <span>
                  {isAppRelaunchPending
                    ? ui.common.relaunching
                    : ui.common.relaunch}
                </span>
              </button>
            ) : null}
          </div>
        </section>
      </div>
    );
  }

  async function handleOpenMacosPermission(
    target: "accessibility" | "input_monitoring" | "screen_recording",
  ) {
    try {
      await openMacosPermissionSettings(target);
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof Error ? error.message : ui.errors.updateRuntime,
      );
    }
  }

  async function handleResetMacosPermissions() {
    try {
      await resetMacosTccPermissions();
      const nextRuntime = await readRuntimeStatus().catch(() => null);
      if (nextRuntime) {
        setSnapshot((current) =>
          current ? { ...current, runtime: nextRuntime } : current,
        );
      }
      setFileTransferMessage({
        text:
          language === "cn"
            ? "已重置旧签名授权记录，请在刚刚打开的「系统设置」中重新勾选 KVMFlow 后重启应用。"
            : "Reset stale TCC grants. Re-enable KVMFlow in System Settings, then relaunch.",
      });
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof Error ? error.message : ui.errors.updateRuntime,
      );
    }
  }

  function renderInfoBanner(message: string) {
    return (
      <div className="info-banner" role="status">
        <span>{message}</span>
        <button
          type="button"
          className="info-banner-close"
          onClick={() => setFileTransferMessage(null)}
          aria-label={ui.errors.close}
          title={ui.errors.close}
        >
          <WindowCloseIcon />
        </button>
      </div>
    );
  }

  function renderFileTransferToasts() {
    const transfers = Object.values(fileTransfers);
    if (transfers.length === 0) {
      return null;
    }
    // Newest first, so a fresh transfer appears on top of the stack.
    transfers.sort((a, b) => b.transferId.localeCompare(a.transferId));

    return (
      <div className="file-transfer-toasts" aria-live="polite">
        {transfers.map((transfer) => {
          const percent =
            transfer.totalBytes > 0
              ? Math.min(
                  100,
                  Math.round((transfer.sentBytes / transfer.totalBytes) * 100),
                )
              : transfer.done && !transfer.error
                ? 100
                : 0;
          const failed = Boolean(transfer.error);
          const isReceive = transfer.direction === "receive";
          const status = failed
            ? ui.devices.fileTransferFailed
            : transfer.done
              ? isReceive
                ? language === "cn"
                  ? "已接收"
                  : "Received"
                : ui.devices.fileTransferSent
              : isReceive
                ? language === "cn"
                  ? "接收中"
                  : "Receiving"
                : ui.devices.fileTransferSending;
          const counter =
            transfer.fileCount > 1
              ? ` (${transfer.fileIndex}/${transfer.fileCount})`
              : "";
          return (
            <div
              key={transfer.transferId}
              className={`file-transfer-toast${failed ? " failed" : ""}${
                transfer.done && !failed ? " done" : ""
              }`}
              role="status"
            >
              <div className="file-transfer-toast-head">
                <span className="file-transfer-toast-name" title={transfer.fileName}>
                  {transfer.fileName}
                </span>
                <span className="file-transfer-toast-status">
                  {status}
                  {counter}
                </span>
                {!transfer.done ? <button type="button" className="secondary-button compact-button"
                  onClick={() => void cancelFileTransfer(transfer.transferId)}>{ui.common.cancel}</button> : null}
              </div>
              <div className="file-transfer-toast-track">
                <div
                  className="file-transfer-toast-fill"
                  style={{ width: `${failed ? 100 : percent}%` }}
                />
              </div>
              <div className="file-transfer-toast-meta">
                {failed
                  ? transfer.error
                  : formatTransferProgressMeta(transfer, language)}
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  function renderInputServicePrompt(action: InputServiceAction) {
    const title =
      action === "uninstall"
        ? ui.settings.uninstallInputServicePromptTitle
        : ui.settings.inputServicePromptTitle;
    const copy =
      action === "uninstall"
        ? ui.settings.uninstallInputServicePromptCopy
        : ui.settings.inputServicePromptCopy;
    const label =
      action === "uninstall"
        ? ui.settings.uninstallInputService
        : ui.settings.installInputService;
    const confirmAction =
      action === "uninstall"
        ? handleUninstallInputService
        : handleInstallInputService;

    return (
      <div className="pairing-modal-backdrop" role="presentation">
        <section
          className="pairing-modal pairing-modal-client"
          role="dialog"
          aria-modal="true"
          aria-labelledby="input-service-prompt-title"
        >
          <button
            type="button"
            className="pairing-close-button"
            onClick={closeInputServicePrompt}
            disabled={isInputServicePending}
            title={ui.common.cancel}
            aria-label={ui.common.cancel}
          >
            <WindowCloseIcon />
          </button>
          <div>
            <p className="eyebrow">{ui.settings.inputServiceEyebrow}</p>
            <h2 id="input-service-prompt-title">{title}</h2>
            <p>{copy}</p>
          </div>
          <div className="pairing-actions">
            <button
              type="button"
              className={
                action === "uninstall"
                  ? "secondary-button compact-button danger-button"
                  : "primary-button compact-button"
              }
              onClick={() => void confirmAction()}
              disabled={isInputServicePending}
            >
              {isInputServicePending ? ui.common.pending : label}
            </button>
            <button
              type="button"
              className="secondary-button compact-button"
              onClick={closeInputServicePrompt}
              disabled={isInputServicePending}
            >
              {ui.common.cancel}
            </button>
          </div>
        </section>
      </div>
    );
  }

  if (!snapshot || !layout || !runtime || !displayLayout) {
    return (
      <main className={shellClassName}>
        {renderWindowTitlebar()}
        <section className="loading-panel">
          <p className="eyebrow">KVMFlow</p>
          <h1>{ui.loading.title}</h1>
          <p>{ui.loading.copy}</p>
          {errorMessage ? renderErrorDialog(errorMessage) : null}
        </section>
      </main>
    );
  }

  if (machineRole === "unset") {
    return (
      <main className={`${shellClassName} onboarding-shell`}>
        {renderWindowTitlebar()}
        <section className="onboarding-panel">
          <div className="onboarding-copy">
            <p className="eyebrow">{ui.onboarding.eyebrow}</p>
            <h1>{ui.onboarding.title}</h1>
            <p>{ui.onboarding.copy}</p>
          </div>

          <div className="role-choice-grid">
            <button
              type="button"
              className="role-choice-card"
              onClick={() => void setMachineRole("server")}
            >
              <div className="role-choice-head">
                <span className="role-choice-badge">
                  <DeviceGlyph platform="macos" size={20} />
                </span>
                <span className="role-choice-tag">
                  {language === "cn" ? "主控端" : "Controller"}
                </span>
              </div>
              <strong>{ui.onboarding.serverTitle}</strong>
              <p>{ui.onboarding.serverCopy}</p>
            </button>
            <button
              type="button"
              className="role-choice-card"
              onClick={() => void setMachineRole("client")}
            >
              <div className="role-choice-head">
                <span className="role-choice-badge">
                  <DeviceGlyph platform="windows" size={20} />
                </span>
                <span className="role-choice-tag">
                  {language === "cn" ? "受控端" : "Receiver"}
                </span>
              </div>
              <strong>{ui.onboarding.clientTitle}</strong>
              <p>{ui.onboarding.clientCopy}</p>
            </button>
          </div>
        </section>
      </main>
    );
  }

  const activeDevice = displayLayout.devices.find(
    (device) => device.id === layout.activeDeviceId,
  );
  const selectedScreenDevice = displayLayout.devices.find((device) =>
    device.screens.some((screen) => screen.id === layout.selectedScreenId),
  );
  const tunedRemoteDevice =
    (selectedScreenDevice && selectedScreenDevice.role !== "local"
      ? selectedScreenDevice
      : displayLayout.devices.find((device) => device.role !== "local")) ?? null;
  const roleLabel = ui.roles[machineRole];
  const lanPeers = runtime.discovery.peers;
  const fileTransferEnabled = layout.fileTransferEnabled;
  const addedOnlyDevices = displayLayout.devices.filter(
    (device) => !lanPeers.some((peer) => deviceMatchesPeer(layout, device, peer)),
  );
  const serverFileTransferTargets = displayLayout.devices.filter(
    (device) =>
      device.role !== "local" &&
      device.online &&
      device.inputReady &&
      device.transportPublicKey.trim().length > 0,
  );
  const serverFileTransferTargetIds = new Set(
    serverFileTransferTargets.map((device) => device.id),
  );

  function screenFileTransferTargetId(screen: FlattenedScreen) {
    if (
      !fileTransferEnabled ||
      machineRole !== "server" ||
      screen.role === "local" ||
      !screen.online ||
      !screen.inputReady ||
      !serverFileTransferTargetIds.has(screen.deviceId)
    ) {
      return null;
    }

    return screen.deviceId;
  }

  function renderAddedDeviceActions(device: Device) {
    if (device.role === "local") {
      return null;
    }

    const canControl =
      machineRole === "server" &&
      Boolean(runtime?.started) &&
      device.online &&
      device.inputReady;
    const isControlled = runtime?.activeTargetDeviceId === device.id;

    return (
      <div className="inline-actions">
        {machineRole === "server" && device.online && device.inputReady ? (
          <button
            type="button"
            className={`${isControlled ? "primary-button" : "secondary-button"} compact-button`}
            disabled={!canControl || isSaving}
            onClick={() => void handleSwitchToDevice(device.id)}
          >
            {isControlled
              ? language === "cn"
                ? "切回本机"
                : "Return"
              : language === "cn"
                ? "控制"
                : "Control"}
          </button>
        ) : null}
        {machineRole === "server" && device.online && fileTransferEnabled ? (
          <button
            type="button"
            className="secondary-button compact-button"
            disabled={isSaving}
            onClick={() => {
              setTransferTargetDeviceId(device.id);
              setActiveTab("transfers");
            }}
          >
            {language === "cn" ? "传文件" : "Send"}
          </button>
        ) : null}
        {machineRole === "server" && device.online ? (
          <button
            type="button"
            className="secondary-button compact-button"
            disabled={!runtime?.started || isSaving}
            onClick={() => void handleSendSecureAttention(device.id)}
            title={
              language === "cn"
                ? "向该设备发送 Ctrl+Alt+Del 安全注意信号"
                : "Send Ctrl+Alt+Del to this device"
            }
          >
            Ctrl+Alt+Del
          </button>
        ) : null}
        {machineRole === "server" && !device.online ? (
          <button
            type="button"
            className="secondary-button compact-button"
            disabled={isSaving}
            onClick={() => void handleWakeDevice(device)}
          >
            {language === "cn" ? "唤醒" : "Wake"}
          </button>
        ) : null}
        <button
          type="button"
          className="secondary-button compact-button"
          disabled={isPairingDevice || isSaving}
          onClick={() => setEditingDevice(device)}
        >
          {language === "cn" ? "设置" : "Settings"}
        </button>
      </div>
    );
  }

  const runtimePermissionDetail =
    runtime.capture.state === "error"
      ? runtime.capture.detail
      : runtime.inject.state === "error"
        ? runtime.inject.detail
        : null;
  const needsMacPermission =
    Boolean(runtimePermissionDetail) &&
    shouldOfferPermissionRelaunch(runtimePermissionDetail ?? "");
  const macPermissions = runtime.macosPermissions ?? {
    accessibility: !needsMacPermission,
    inputMonitoring: !needsMacPermission,
    screenRecording: Boolean(secondaryDisplay?.permissionGranted),
  };
  const macPermissionItems: Array<{
    key: "accessibility" | "input_monitoring" | "screen_recording";
    title: string;
    description: string;
    granted: boolean;
    pendingRestart: boolean;
  }> = [
    {
      key: "accessibility",
      title: language === "cn" ? "辅助功能 (Accessibility)" : "Accessibility",
      description:
        language === "cn"
          ? "跨端鼠标点击、键盘输入注入与全局切换控制。"
          : "Inject remote clicks, keystrokes, and global cursor transitions.",
      granted: macPermissions.accessibility,
      pendingRestart:
        macPermissions.accessibility &&
        runtime.inject.state === "error" &&
        shouldOfferPermissionRelaunch(runtime.inject.detail),
    },
    {
      key: "input_monitoring",
      title: language === "cn" ? "输入监控 (Input Monitoring)" : "Input Monitoring",
      description:
        language === "cn"
          ? "主控端捕获本地鼠标键盘并跨屏发送到远端设备。"
          : "Capture local mouse and keyboard events as Server.",
      granted: macPermissions.inputMonitoring,
      pendingRestart:
        macPermissions.inputMonitoring &&
        runtime.capture.state === "error" &&
        shouldOfferPermissionRelaunch(runtime.capture.detail),
    },
    {
      key: "screen_recording",
      title: language === "cn" ? "屏幕录制 (Screen Recording)" : "Screen Recording",
      description:
        language === "cn"
          ? "无线副屏功能需要捕获虚拟屏或主屏画面。"
          : "Required only when streaming Wireless Secondary Display.",
      granted:
        macPermissions.screenRecording ||
        Boolean(secondaryDisplay?.permissionGranted),
      pendingRestart: false,
    },
  ];
  const allCoreMacPermissionsReady =
    macPermissionItems[0].granted &&
    !macPermissionItems[0].pendingRestart &&
    macPermissionItems[1].granted &&
    !macPermissionItems[1].pendingRestart &&
    !needsMacPermission;
  const allMacPermissionsReady =
    allCoreMacPermissionsReady && macPermissionItems[2].granted;
  const missingMacPermissionCount = macPermissionItems.filter(
    (item) => !item.granted || item.pendingRestart,
  ).length;
  const anyMacPendingRestart =
    needsMacPermission || macPermissionItems.some((item) => item.pendingRestart);
  const isFocusPreset =
    !layout.clipboardSync &&
    !layout.fileTransferEnabled &&
    (layout.edgeCrossingDelayMs ?? 0) >= 120;
  const activeTransfersCount = Object.values(fileTransfers).filter(
    (transfer) => !transfer.done && !transfer.error,
  ).length;
  const viewTitle =
    currentTab === "layout"
      ? ui.tabs.layout
      : currentTab === "devices"
        ? `${ui.tabs.devices} (${layout.devices.length})`
        : currentTab === "remote"
          ? language === "cn"
            ? "远程桌面"
            : "Remote Desktop"
          : currentTab === "displays"
            ? language === "cn"
              ? "无线副屏"
              : "Wireless Display"
            : currentTab === "transfers"
              ? language === "cn"
                ? "文件传输"
                : "File Transfers"
              : ui.tabs.settings;

  return (
    <main className={shellClassName}>
      {renderWindowTitlebar()}
      <div
        className={`app-workspace-frame ${isResizingSidebar ? "resizing-sidebar" : ""}`}
        style={{ "--sidebar-width": `${sidebarWidth}px` } as CSSProperties}
      >
        <aside className="app-sidebar" aria-label="KVMFlow Navigation">
          <div
            className="sidebar-brand-zone"
            data-tauri-drag-region
            onPointerDown={handleWindowDragPointerDown}
            onDoubleClick={handleWindowDragDoubleClick}
          >
            <div className="brand-lockup" data-tauri-drag-region>
              <BrandMark />
              <div className="brand-copy" data-tauri-drag-region>
                <div className="brand-title-row" data-tauri-drag-region>
                  <strong>KVMFlow</strong>
                  {needsMacPermission ? (
                    <button
                      type="button"
                      className="header-live-pill permission"
                      onClick={() => {
                        setSettingsCategory("network");
                        setActiveTab("settings");
                      }}
                      title={runtimePermissionDetail ?? undefined}
                    >
                      {language === "cn" ? "需系统授权 ›" : "Needs Permission ›"}
                    </button>
                  ) : (
                    <span className={`header-live-pill ${runtime.started ? "live" : ""}`}>
                      {runtime.started
                        ? language === "cn"
                          ? "已就绪"
                          : "Ready"
                        : language === "cn"
                          ? "已暂停"
                          : "Paused"}
                    </span>
                  )}
                  {hasActionableUpdate && availableUpdate ? (
                    <button
                      type="button"
                      className="brand-update-badge"
                      onClick={() => {
                        setSettingsCategory("general");
                        setActiveTab("settings");
                      }}
                      title={`${ui.settings.updateAvailable}: v${availableUpdate.version}`}
                      aria-label={`${ui.settings.updateAvailable}: v${availableUpdate.version}`}
                    >
                      <DownloadIcon />
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          </div>

          <nav className="sidebar-nav" aria-label="KVMFlow sections">
            {visibleTabs.map((tab) => {
              const label =
                tab.id === "remote"
                  ? language === "cn"
                    ? "远程桌面"
                    : "Remote"
                  : tab.id === "displays"
                    ? language === "cn"
                      ? "无线副屏"
                      : "Displays"
                    : tab.id === "transfers"
                      ? language === "cn"
                        ? "文件传输"
                        : "Transfers"
                      : ui.tabs[tab.id];
              const badge =
                tab.id === "devices"
                  ? layout.devices.length
                  : tab.id === "remote" && (webrtcStatus?.hosting || activeViewerSession)
                    ? webrtcStatus?.activeViewers || 1
                    : tab.id === "displays" && secondaryDisplay?.running
                      ? secondaryDisplay.viewerCount || 1
                      : tab.id === "transfers" && activeTransfersCount > 0
                        ? activeTransfersCount
                        : null;
              return (
                <button
                  key={tab.id}
                  type="button"
                  className={`sidebar-nav-item ${currentTab === tab.id ? "active" : ""}`}
                  onClick={() => setActiveTab(tab.id)}
                >
                  <span className="sidebar-nav-icon" aria-hidden="true">
                    {tab.id === "layout" ? (
                      <SidebarLayoutIcon />
                    ) : tab.id === "devices" ? (
                      <SidebarDevicesIcon />
                    ) : tab.id === "remote" ? (
                      <SidebarRemoteDesktopIcon />
                    ) : tab.id === "displays" ? (
                      <SidebarDisplayExtendIcon />
                    ) : tab.id === "transfers" ? (
                      <SidebarTransfersIcon />
                    ) : (
                      <SidebarSettingsIcon />
                    )}
                  </span>
                  <span className="sidebar-nav-label">{label}</span>
                  {badge !== null ? (
                    <span className="sidebar-nav-badge">{badge}</span>
                  ) : null}
                </button>
              );
            })}
          </nav>

          <div className="sidebar-quick-box">
            {machineRole === "server" ? (
              <>
                <button
                  type="button"
                  className={`sidebar-lock-btn ${layout.cursorLocked ? "active" : ""}`}
                  onClick={() => void handleToggleCursorLock()}
                  title={
                    language === "cn"
                      ? "锁定后鼠标不会从边缘穿越到其他电脑"
                      : "Keep cursor locked to local display"
                  }
                >
                  <span>
                    {layout.cursorLocked
                      ? language === "cn"
                        ? "已锁定本屏"
                        : "Screen Locked"
                      : language === "cn"
                        ? "锁定在本屏"
                        : "Lock to Screen"}
                  </span>
                  <span className="sidebar-lock-dot" aria-hidden="true" />
                </button>
                <div className="sidebar-preset-block">
                  <span className="sidebar-preset-label">
                    {language === "cn" ? "场景模式" : "Preset"}
                  </span>
                  <div className="segmented-control sidebar-preset-seg">
                    <button
                      type="button"
                      className={!isFocusPreset ? "active" : ""}
                      onClick={() => applyScenePreset("office")}
                    >
                      {language === "cn" ? "办公" : "Office"}
                    </button>
                    <button
                      type="button"
                      className={isFocusPreset ? "active" : ""}
                      onClick={() => applyScenePreset("focus")}
                    >
                      {language === "cn" ? "专注" : "Focus"}
                    </button>
                  </div>
                </div>
              </>
            ) : null}
            <div className="sidebar-net-meta">
              <span>UDP {runtime.discovery.port}</span>
              <span>QUIC {runtime.discovery.localPeer.quicPort}</span>
            </div>
          </div>
        </aside>

        <div
          className={`sidebar-resizer ${isResizingSidebar ? "active" : ""}`}
          role="separator"
          aria-orientation="vertical"
          aria-label={language === "cn" ? "拖动调整侧边栏宽度" : "Resize sidebar"}
          aria-valuenow={sidebarWidth}
          aria-valuemin={176}
          aria-valuemax={340}
          onPointerDown={handleSidebarResizeStart}
          onDoubleClick={() => {
            setSidebarWidth(216);
            try {
              localStorage.setItem("kvmflow.sidebarWidth", "216");
            } catch {
              // Ignore storage write failures.
            }
          }}
        />

        <div className="app-content-column">
          <header
            className="app-header"
            data-tauri-drag-region
            onPointerDown={handleWindowDragPointerDown}
            onDoubleClick={handleWindowDragDoubleClick}
          >
            <div className="header-view-title" data-tauri-drag-region>
              <span>{viewTitle}</span>
            </div>

            <div className="header-actions">
              <div className="header-theme-wrap" ref={themeMenuRef}>
                <button
                  type="button"
                  className={`header-theme-pill ${themeMenuOpen ? "open" : ""}`}
                  aria-expanded={themeMenuOpen}
                  aria-haspopup="menu"
                  onClick={() => setThemeMenuOpen((open) => !open)}
                  title={
                    language === "cn"
                      ? `外观与主题 · ${themePresetLabel(themePreset, "cn")}`
                      : `Theme · ${themePresetLabel(themePreset, "en")}`
                  }
                >
                  <span
                    className="theme-dot"
                    style={{
                      background:
                        THEME_PRESETS.find((item) => item.id === themePreset)?.swatch ??
                        "#0a84ff",
                    }}
                  />
                  <span>{themePresetLabel(themePreset, language)}</span>
                </button>
                {themeMenuOpen ? (
                  <div className="header-theme-popover" role="menu">
                    <div className="theme-popover-section">
                      <span className="theme-popover-label">
                        {language === "cn" ? "外观模式" : "Appearance"}
                      </span>
                      <div className="segmented-control theme-popover-seg">
                        {(["system", "dark", "light"] as ThemeMode[]).map((mode) => (
                          <button
                            key={mode}
                            type="button"
                            className={themeMode === mode ? "active" : ""}
                            onClick={() => setThemeMode(mode)}
                          >
                            {mode === "system"
                              ? ui.settings.system
                              : mode === "dark"
                                ? ui.settings.dark
                                : ui.settings.light}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="theme-popover-section">
                      <span className="theme-popover-label">
                        {language === "cn" ? "主题配色" : "Palette"}
                      </span>
                      <div className="theme-swatch-list">
                        {THEME_PRESETS.map((preset) => (
                          <button
                            key={preset.id}
                            type="button"
                            className={`theme-swatch-pill ${themePreset === preset.id ? "active" : ""}`}
                            onClick={() => setThemePreset(preset.id)}
                          >
                            <span
                              className="theme-dot"
                              style={{ background: preset.swatch }}
                            />
                            <span>{language === "cn" ? preset.cn : preset.en}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
              <span className="header-role-label">
                {language === "cn" ? "本机角色:" : "Role:"}
              </span>
              <button
                type="button"
                className="header-role-pill"
                disabled={isSaving}
                onClick={() =>
                  void setMachineRole(machineRole === "client" ? "server" : "client")
                }
                title={
                  language === "cn"
                    ? "点击切换主控端 / 受控端"
                    : "Click to switch Server / Client"
                }
              >
                {machineRole === "server"
                  ? language === "cn"
                    ? "主控端 (Server)"
                    : "Server"
                  : machineRole === "client"
                    ? language === "cn"
                      ? "受控端 (Client)"
                      : "Client"
                    : roleLabel}
              </button>
              <button
                type="button"
                className={`runtime-toggle-pill ${runtime.started ? "running" : "stopped"} ${
                  isRuntimePending ? "pending" : ""
                }`}
                onClick={() => void setRuntimeState(!runtime.started)}
                disabled={isRuntimePending}
                aria-label={
                  isRuntimePending
                    ? ui.common.pending
                    : runtime.started
                      ? ui.common.stop
                      : ui.common.start
                }
                title={
                  isRuntimePending
                    ? ui.common.pending
                    : runtime.started
                      ? ui.common.stop
                      : ui.common.start
                }
              >
                {runtime.started ? <StopIcon /> : <PlayIcon />}
                <span>
                  {isRuntimePending
                    ? ui.common.pending
                    : runtime.started
                      ? language === "cn"
                        ? "暂停"
                        : "Pause"
                      : language === "cn"
                        ? "启动"
                        : "Start"}
                </span>
              </button>
            </div>
          </header>

          <div className="app-main-pane">
      {errorMessage ? renderErrorDialog(errorMessage) : null}
      {fileTransferMessage ? renderInfoBanner(fileTransferMessage.text) : null}
      {renderFileTransferToasts()}
      {shownInputServiceAction
        ? renderInputServicePrompt(shownInputServiceAction)
        : null}

      {currentTab === "layout" ? (
        <section className="workspace-shell">
          <section className="layout-panel">
            <div className="layout-toolbar">
              <p className="layout-hint">
                {machineRole === "client"
                  ? language === "cn"
                    ? "当前本机为受控端（Client），桌面排布由主控端统一管理。"
                    : "This computer is a Client; display arrangement is managed by the Server."
                  : layout.cursorLocked
                    ? language === "cn"
                      ? "当前已锁定光标在本机屏幕，暂停边缘跨屏穿越。"
                      : "Cursor is locked to this screen; edge crossing paused."
                    : language === "cn"
                      ? "拖动显示器摆放到与实际桌面一致的位置；高亮边线代表鼠标可直接穿过的通道。"
                      : "Drag displays to match your desk; glowing edges mark active crossing paths."}
              </p>
              <div className="toolbar-actions">
                {isSaving ? (
                  <span className="status-pill saving">{ui.common.saving}</span>
                ) : null}
                {machineRole === "server" ? (
                  <>
                    <div
                      className="segmented-control"
                      role="group"
                      aria-label={language === "cn" ? "边缘穿越阻力" : "Edge dwell"}
                      title={
                        language === "cn"
                          ? "边缘防误触延迟：防止鼠标滑过边缘误切换设备"
                          : "Edge crossing dwell delay"
                      }
                    >
                      {(
                        [
                          [0, language === "cn" ? "即时" : "0ms"],
                          [120, "120ms"],
                          [240, "240ms"],
                        ] as const
                      ).map(([ms, label]) => (
                        <button
                          key={ms}
                          type="button"
                          className={
                            (layout.edgeCrossingDelayMs ?? 0) === ms ? "active" : ""
                          }
                          onClick={() => setEdgeCrossingDelayMs(ms)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      className="secondary-button compact-button"
                      disabled={isSaving || screens.length < 2}
                      onClick={() => void persistLayout(autoArrangeLayout(layout))}
                    >
                      {language === "cn" ? "✨ 自动对齐" : "✨ Auto Align"}
                    </button>
                  </>
                ) : null}
              </div>
            </div>

            <div className="layout-board" ref={boardRef}>
              <div className="board-grid" />
              {sharedEdges.map((edge) => {
                const left =
                  boardViewport.metrics.offsetX +
                  (edge.x1 - boardViewport.bounds.minX) * boardViewport.metrics.scale;
                const top =
                  boardViewport.metrics.offsetY +
                  (edge.y1 - boardViewport.bounds.minY) * boardViewport.metrics.scale;
                const width =
                  edge.orientation === "vertical"
                    ? 4
                    : Math.max(
                        12,
                        (edge.x2 - edge.x1) * boardViewport.metrics.scale,
                      );
                const height =
                  edge.orientation === "horizontal"
                    ? 4
                    : Math.max(
                        12,
                        (edge.y2 - edge.y1) * boardViewport.metrics.scale,
                      );
                return (
                  <div
                    key={edge.key}
                    className="edge-bridge"
                    aria-hidden="true"
                    style={{
                      left: edge.orientation === "vertical" ? left - 2 : left,
                      top: edge.orientation === "horizontal" ? top - 2 : top,
                      width,
                      height,
                    }}
                  />
                );
              })}
              {screens.map((screen) => {
                const rect = boardRect(screen);
                const statusKind = screenStatusKind(screen);
                const fileTargetId = screenFileTransferTargetId(screen);
                const isFileTargetHovering =
                  fileTargetId !== null && fileDragTargetId === fileTargetId;
                const isFileTargetPending =
                  fileTargetId !== null &&
                  fileTransferPendingTargetId === fileTargetId;

                return (
                  <button
                    key={screen.id}
                    type="button"
                    className={`screen-rect ${layout.selectedScreenId === screen.id ? "selected" : ""} ${
                      dragState?.screenId === screen.id ? "dragging" : ""
                    } ${fileTargetId ? "file-target" : ""} ${
                      isFileTargetHovering ? "file-drag-over" : ""
                    } ${isFileTargetPending ? "file-transfer-pending" : ""} ${statusKind}`}
                    data-file-transfer-target={
                      fileTargetId && !fileTransferPendingTargetId
                        ? fileTargetId
                        : undefined
                    }
                    style={
                      {
                        left: rect.left,
                        top: rect.top,
                        width: rect.width,
                        height: rect.height,
                        "--screen-color": screen.deviceColor,
                      } as CSSProperties
                    }
                    onPointerDown={(event) =>
                      handleScreenPointerDown(event, screen)
                    }
                    onKeyDown={(event) => handleScreenKeyDown(event, screen)}
                  >
                    <div className="screen-card-top">
                      <span className="screen-device-title">
                        <DeviceGlyph platform={screen.platform} size={14} />
                        <strong>{screen.deviceName}</strong>
                      </span>
                      {statusKind === "local" ||
                      statusKind === "online" ||
                      statusKind === "offline" ? (
                        <em className={`screen-status ${statusKind}`}>
                          {screenStatusLabel(screen, {
                            local: ui.devices.local,
                            online: ui.common.online,
                            offline: ui.common.offline,
                          })}
                        </em>
                      ) : null}
                    </div>
                    <div className="screen-wallpaper-preview">
                      <small>{screenResolutionLabel(screen)}</small>
                    </div>
                    <div className="screen-card-bottom">
                      <span>
                        {PLATFORM_LABELS[screen.platform]} ·{" "}
                        {screen.role === "local"
                          ? language === "cn"
                            ? "本机"
                            : "This computer"
                          : displayLayout.devices.find((d) => d.id === screen.deviceId)?.host ||
                            screen.name}
                      </span>
                      <small>
                        {screen.role === "local"
                          ? runtime.capture.state === "ready"
                            ? language === "cn"
                              ? "● 捕获正常"
                              : "● Capture ready"
                            : screen.name
                          : `${(
                              displayLayout.devices.find((d) => d.id === screen.deviceId)
                                ?.pointerSpeed ?? 1
                            ).toFixed(1)}×`}
                      </small>
                    </div>
                  </button>
                );
              })}
              <div className="board-zoom-controls">
                <button
                  type="button"
                  title={ui.layout.zoomOut}
                  aria-label={ui.layout.zoomOut}
                  onClick={() => zoomBoard(-BOARD_ZOOM_STEP)}
                  disabled={boardZoom <= BOARD_ZOOM_MIN}
                >
                  <ZoomOutIcon />
                </button>
                <button
                  type="button"
                  className="board-zoom-reset"
                  title={ui.layout.fitView}
                  aria-label={ui.layout.fitView}
                  onClick={() => setBoardZoomValue(1)}
                >
                  {formatZoom(boardZoom)}
                </button>
                <button
                  type="button"
                  title={ui.layout.zoomIn}
                  aria-label={ui.layout.zoomIn}
                  onClick={() => zoomBoard(BOARD_ZOOM_STEP)}
                  disabled={boardZoom >= BOARD_ZOOM_MAX}
                >
                  <ZoomInIcon />
                </button>
              </div>
            </div>
            {machineRole === "client" ? (
              <div className="layout-device-bar layout-device-bar-empty">
                <span>
                  {layout.pairedControllers.length > 0
                    ? `${ui.settings.pairedWith}: ${layout.pairedControllers
                        .map((c) => c.name || c.ip || c.id)
                        .join("、")}`
                    : language === "cn"
                      ? `受控端待命中 · 本机 IP ${runtime.discovery.localPeer.ip}（端口 ${runtime.discovery.port}），等待主控端发起配对`
                      : `Client ready · ${runtime.discovery.localPeer.ip}:${runtime.discovery.port}, waiting for Server`}
                </span>
                <button
                  type="button"
                  className="secondary-button compact-button"
                  disabled={isSaving}
                  onClick={() => void setMachineRole("server")}
                >
                  {language === "cn" ? "切回主控端" : "Switch to Server"}
                </button>
              </div>
            ) : tunedRemoteDevice ? (
              <div className="layout-device-bar">
                <div className="layout-slider-item">
                  <div className="layout-slider-head">
                    <span>
                      {tunedRemoteDevice.name}{" "}
                      {language === "cn" ? "指针速度" : "Pointer speed"}
                    </span>
                    <strong>{(tunedRemoteDevice.pointerSpeed ?? 1).toFixed(1)}×</strong>
                  </div>
                  <input
                    type="range"
                    min="0.5"
                    max="2.0"
                    step="0.1"
                    value={tunedRemoteDevice.pointerSpeed ?? 1}
                    onChange={(event) => {
                      const nextSpeed = Number(event.target.value);
                      setSnapshot((current) =>
                        current
                          ? {
                              ...current,
                              layout: {
                                ...current.layout,
                                devices: current.layout.devices.map((device) =>
                                  device.id === tunedRemoteDevice.id
                                    ? { ...device, pointerSpeed: nextSpeed }
                                    : device,
                                ),
                              },
                            }
                          : current,
                      );
                    }}
                    onPointerUp={() => {
                      if (layout) void persistLayout(layout);
                    }}
                    onKeyUp={() => {
                      if (layout) void persistLayout(layout);
                    }}
                  />
                </div>
                <div className="layout-slider-item">
                  <div className="layout-slider-head">
                    <span>{language === "cn" ? "滚轮速度" : "Scroll speed"}</span>
                    <strong>{(tunedRemoteDevice.scrollSpeed ?? 1).toFixed(1)}×</strong>
                  </div>
                  <input
                    type="range"
                    min="0.5"
                    max="3.0"
                    step="0.1"
                    value={tunedRemoteDevice.scrollSpeed ?? 1}
                    onChange={(event) => {
                      const nextScroll = Number(event.target.value);
                      setSnapshot((current) =>
                        current
                          ? {
                              ...current,
                              layout: {
                                ...current.layout,
                                devices: current.layout.devices.map((device) =>
                                  device.id === tunedRemoteDevice.id
                                    ? { ...device, scrollSpeed: nextScroll }
                                    : device,
                                ),
                              },
                            }
                          : current,
                      );
                    }}
                    onPointerUp={() => {
                      if (layout) void persistLayout(layout);
                    }}
                    onKeyUp={() => {
                      if (layout) void persistLayout(layout);
                    }}
                  />
                </div>
                <div className="layout-bar-actions">
                  <label className="layout-invert-toggle">
                    <span>{language === "cn" ? "反转远端滚轮" : "Invert scroll"}</span>
                    <button
                      type="button"
                      className="ios-pill-switch"
                      aria-pressed={tunedRemoteDevice.invertScroll}
                      aria-label={language === "cn" ? "反转远端滚轮" : "Invert scroll"}
                      onClick={() =>
                        updateLayout((current) => ({
                          ...current,
                          devices: current.devices.map((device) =>
                            device.id === tunedRemoteDevice.id
                              ? { ...device, invertScroll: !device.invertScroll }
                              : device,
                          ),
                        }))
                      }
                    />
                  </label>
                  <button
                    type="button"
                    className="secondary-button compact-button"
                    onClick={() => setEditingDevice(tunedRemoteDevice)}
                  >
                    {language === "cn" ? "设备设置" : "Device"}
                  </button>
                </div>
              </div>
            ) : (
              <div className="layout-device-bar layout-device-bar-empty">
                <span>
                  {language === "cn"
                    ? "尚未添加远端设备：在局域网打开另一台 KVMFlow / MyKVM，或点击右侧手动添加。"
                    : "No remote device yet: open KVMFlow / MyKVM on another computer, or add one manually."}
                </span>
                <button
                  type="button"
                  className="primary-button compact-button"
                  onClick={() => setActiveTab("devices")}
                >
                  {language === "cn" ? "配对新设备 →" : "Pair device →"}
                </button>
              </div>
            )}
          </section>
        </section>
      ) : null}

      {currentTab === "devices" ? (
        <section className="page-panel" key="devices">
          {machineRole === "client" ? (
            <div className="settings-sections devices-sections">
              <section className="settings-section">
                <h3 className="settings-section-title">
                  {language === "cn" ? "受控端状态" : "Client Status"}
                </h3>
                <div className="settings-group-card">
                  <div className="settings-group-row">
                    <div className="settings-row-label">
                      <strong>
                        {language === "cn"
                          ? "正在等待主控端连接"
                          : "Waiting for Server"}
                      </strong>
                      <span>
                        {language === "cn"
                          ? `本机地址 ${runtime.discovery.localPeer.ip} · UDP ${runtime.discovery.port} · QUIC ${runtime.discovery.localPeer.quicPort}`
                          : `${runtime.discovery.localPeer.ip} · UDP ${runtime.discovery.port} · QUIC ${runtime.discovery.localPeer.quicPort}`}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="secondary-button compact-button"
                      disabled={isSaving}
                      onClick={() => void setMachineRole("server")}
                    >
                      {language === "cn" ? "切回主控端" : "Switch to Server"}
                    </button>
                  </div>
                </div>
              </section>

              <section className="settings-section">
                <div className="settings-section-head">
                  <h3 className="settings-section-title">
                    {ui.settings.pairedWith}
                  </h3>
                  <span className="settings-disclosure-pill">
                    {layout.pairedControllers.length}
                  </span>
                </div>
                <div className="settings-group-card">
                  {layout.pairedControllers.length === 0 ? (
                    <div className="settings-group-row">
                      <div className="settings-row-label">
                        <strong>{ui.settings.notPaired}</strong>
                        <span>
                          {language === "cn"
                            ? "在另一台主控端扫描或输入本机 IP 发起配对时，这里会弹出 6 位验证码。"
                            : "Initiate pairing from your Server device to show the 6-digit code here."}
                        </span>
                      </div>
                    </div>
                  ) : (
                    layout.pairedControllers.map((controller) => (
                      <div
                        className="settings-group-row"
                        key={controller.id}
                      >
                        <div className="connection-main">
                          <div className="connection-icon-box online">
                            <DeviceGlyph platform="unknown" size={18} />
                          </div>
                          <div className="device-row-text">
                            <div className="connection-title">
                              <strong>
                                {controller.name || controller.ip || controller.id}
                              </strong>
                            </div>
                            <p className="connection-meta">
                              {controller.ip || controller.id}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          className="secondary-button compact-button danger-button"
                          onClick={() => void handleResetPairing()}
                        >
                          {ui.settings.resetPairing}
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </section>
            </div>
          ) : (
          <div className="settings-sections devices-sections">
            <section className="settings-section">
              <h3 className="settings-section-title">{ui.devices.addTitle}</h3>
              <div className="settings-group-card">
                <div className="settings-group-row">
                  <div className="settings-row-label">
                    <strong>{ui.devices.scanLan}</strong>
                    <span>{ui.devices.addCopy}</span>
                  </div>
                  <button
                    type="button"
                    className="secondary-button compact-button"
                    onClick={() => void scanLan()}
                    disabled={isScanningLan}
                  >
                    {isScanningLan ? ui.devices.scanning : ui.devices.scanLan}
                  </button>
                </div>

                <div className="settings-group-block">
                  <form
                    className="devices-manual-form"
                    onSubmit={handleAddManualDevice}
                  >
                    <input
                      value={manualDeviceName}
                      aria-label={ui.devices.deviceNamePlaceholder}
                      onChange={(event) => setManualDeviceName(event.target.value)}
                      placeholder={ui.devices.deviceNamePlaceholder}
                    />
                    <input
                      value={manualDeviceHost}
                      aria-label={ui.devices.hostPlaceholder}
                      onChange={(event) => setManualDeviceHost(event.target.value)}
                      placeholder={ui.devices.hostPlaceholder}
                      title={ui.devices.hostHelp}
                    />
                    <button
                      type="submit"
                      className="primary-button compact-button"
                      disabled={isAddingDevice || isPairingDevice}
                    >
                      {isAddingDevice || isPairingDevice
                        ? ui.common.connecting
                        : ui.common.add}
                    </button>
                  </form>
                </div>
              </div>
            </section>

            <section className="settings-section">
              <div className="settings-section-head">
                <h3 className="settings-section-title">
                  {ui.devices.listTitle}
                </h3>
                <span className="settings-disclosure-pill">
                  {lanPeers.length + addedOnlyDevices.length}
                </span>
              </div>
              <div className="settings-group-card">
                {lanPeers.length === 0 && addedOnlyDevices.length === 0 ? (
                  <div className="settings-group-row">
                    <div className="settings-row-label">
                      <strong>
                        {language === "cn"
                          ? "暂未发现其他局域网设备"
                          : "No other LAN devices discovered yet"}
                      </strong>
                      <span>
                        {language === "cn"
                          ? "请在另一台电脑打开 KVMFlow / MyKVM，或点击上方「扫描局域网」/ 手动输入 IP 添加。"
                          : "Open KVMFlow / MyKVM on another computer, or scan / add by IP above."}
                      </span>
                    </div>
                  </div>
                ) : null}

                {lanPeers.map((peer) => {
                  const addedDevice = findPeerDevice(layout, peer);
                  const screenCount =
                    peer.screens.length || addedDevice?.screens.length || 0;
                  // A client older than this controller can be updated from here.
                  const localVersion = runtime.discovery.localPeer.appVersion;
                  const canUpdatePeer =
                    machineRole === "server" &&
                    Boolean(addedDevice) &&
                    !addedDevice?.upgrading &&
                    Boolean(peer.appVersion && localVersion) &&
                    compareVersions(peer.appVersion, localVersion) < 0;

                  return (
                    <article
                      key={`peer-${peer.id}`}
                      className={`settings-group-row device-group-row ${
                        addedDevice?.id === layout.activeDeviceId ? "active" : ""
                      }`}
                    >
                      <div className="connection-main">
                        <div className="connection-icon-box online">
                          <DeviceGlyph platform={peer.platform} size={18} />
                        </div>
                        <div className="device-row-text">
                          <div className="connection-title">
                            <strong>{addedDevice?.name ?? peer.name}</strong>
                            <div className="connection-tags">
                              <span className="tag-pill tag-pill-lan">
                                {ui.devices.lan}
                              </span>
                              {(addedDevice ? runtime.peerRtts?.[addedDevice.id] : runtime.peerRtts?.[peer.id]) != null ? (
                                <span className="tag-pill tag-pill-rtt">
                                  {addedDevice
                                    ? runtime.peerRtts?.[addedDevice.id]
                                    : runtime.peerRtts?.[peer.id]}{" "}
                                  ms
                                </span>
                              ) : null}
                              {addedDevice &&
                              runtime.activeTargetDeviceId === addedDevice.id ? (
                                <span className="tag-pill tag-pill-controlling">
                                  {language === "cn" ? "控制中" : "Active"}
                                </span>
                              ) : null}
                              {addedDevice?.upgrading ? (
                                <span className="tag-pill tag-pill-upgrading">
                                  {ui.common.upgrading}
                                </span>
                              ) : null}
                              {!peer.inputReady ? (
                                <span className="tag-pill tag-pill-warning">
                                  {ui.devices.inputNotReady}
                                </span>
                              ) : null}
                              {canUpdatePeer ? (
                                <span className="tag-pill tag-pill-warning">
                                  {ui.settings.clientUpdateAvailable}
                                </span>
                              ) : null}
                            </div>
                          </div>
                          <p className="connection-meta">
                            {peer.platform} · {peer.ip} ·{" "}
                            {screenCount > 0
                              ? formatScreenCount(screenCount, language)
                              : ui.devices.noScreens}
                          </p>
                        </div>
                      </div>

                      <div className="connection-actions">
                        {canUpdatePeer && addedDevice ? (
                          <button
                            type="button"
                            className="primary-button compact-button"
                            onClick={() =>
                              void handleRequestClientUpdate(addedDevice.id)
                            }
                          >
                            {ui.settings.updateClient}
                          </button>
                        ) : null}
                        {addedDevice ? (
                          renderAddedDeviceActions(addedDevice)
                        ) : (
                          <button
                            type="button"
                            className="primary-button compact-button"
                            onClick={() => handleAddPeer(peer)}
                            disabled={
                              peer.screens.length === 0 || isPairingDevice
                            }
                          >
                            {peer.screens.length === 0
                              ? ui.devices.noScreens
                              : peer.pairingRequired
                                ? ui.devices.pair
                                : ui.common.add}
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}

                {addedOnlyDevices.map((device) => (
                  <article
                    key={`device-${device.id}`}
                    className={`settings-group-row device-group-row ${
                      layout.activeDeviceId === device.id ? "active" : ""
                    }`}
                  >
                    <div className="connection-main">
                      <div
                        className={`connection-icon-box ${
                          device.online ? "online" : ""
                        } ${deviceBadgeStatusClass(device)}`}
                      >
                        <DeviceGlyph platform={device.platform} size={18} />
                      </div>
                      <div className="device-row-text">
                        <div className="connection-title">
                          <strong>{device.name}</strong>
                          <div className="connection-tags">
                            <span
                              className={`tag-pill ${deviceSourceTagClass(device)}`}
                            >
                              {deviceSourceLabel(device, language)}
                            </span>
                            {runtime.peerRtts?.[device.id] != null ? (
                              <span className="tag-pill tag-pill-rtt">
                                {runtime.peerRtts[device.id]} ms
                              </span>
                            ) : null}
                            {runtime.activeTargetDeviceId === device.id ? (
                              <span className="tag-pill tag-pill-controlling">
                                {language === "cn" ? "控制中" : "Active"}
                              </span>
                            ) : null}
                            {device.upgrading ? (
                              <span className="tag-pill tag-pill-upgrading">
                                {ui.common.upgrading}
                              </span>
                            ) : null}
                            {device.role !== "local" &&
                            device.online &&
                            !device.inputReady ? (
                              <span className="tag-pill tag-pill-warning">
                                {ui.devices.inputNotReady}
                              </span>
                            ) : null}
                          </div>
                        </div>
                        <p className="connection-meta">
                          {PLATFORM_LABELS[device.platform]} · {device.host} ·{" "}
                          {formatScreenCount(device.screens.length, language)}
                        </p>
                      </div>
                    </div>

                    <div className="connection-actions">
                      {renderAddedDeviceActions(device)}
                    </div>
                  </article>
                ))}
              </div>
            </section>
          </div>
          )}
        </section>
      ) : null}

      {currentTab === "remote" ? (
        <section className="page-panel" key="remote">
          <div className="settings-sections transfers-workspace">
            <section className="settings-section">
              <div className="settings-section-head">
                <h3 className="settings-section-title">
                  {language === "cn"
                    ? "本机远程识别码与被控共享（UU / CrossDesk 模式）"
                    : "This Device · Remote Identity & Host"}
                </h3>
                <span className="settings-disclosure-pill">
                  QUIC + WebRTC ({webrtcStatus?.codec?.toUpperCase() || "H264"})
                </span>
              </div>
              <div className="settings-group-card">
                <div className="settings-group-row">
                  <div className="settings-row-label">
                    <strong>{language === "cn" ? "本机 9 位识别码" : "Device ID"}</strong>
                    <span className="rd-id-badge">
                      {(layout.remoteAccess?.deviceId ?? "482910374").replace(
                        /(\d{3})(\d{3})(\d+)/,
                        "$1 $2 $3",
                      )}
                    </span>
                  </div>
                  <div className="inline-actions">
                    <button
                      type="button"
                      className="secondary-button compact-button"
                      onClick={() =>
                        void writeClipboardText(layout.remoteAccess?.deviceId ?? "")
                      }
                    >
                      {language === "cn" ? "复制 ID" : "Copy ID"}
                    </button>
                  </div>
                </div>

                <div className="settings-group-row">
                  <div className="settings-row-label">
                    <strong>{language === "cn" ? "访问密码" : "Access Password"}</strong>
                    <span>
                      {language === "cn"
                        ? "用于跨网 WebRTC 鉴权或未经局域网配对的 Direct IP 验证。"
                        : "Used for cross-network WebRTC or unpaired Direct IP auth."}
                    </span>
                  </div>
                  <div className="inline-actions">
                    <input
                      style={{ width: 130 }}
                      value={layout.remoteAccess?.accessPassword ?? ""}
                      onChange={(event) => {
                        const val = event.target.value;
                        updateLayout((current) => ({
                          ...current,
                          remoteAccess: {
                            ...(current.remoteAccess ?? defaultLayout.remoteAccess!),
                            accessPassword: val,
                          },
                        }));
                      }}
                    />
                    <button
                      type="button"
                      className="secondary-button compact-button"
                      onClick={() => {
                        const nextPin = String(
                          100000 + Math.floor(Math.random() * 899999),
                        );
                        updateLayout((current) => ({
                          ...current,
                          remoteAccess: {
                            ...(current.remoteAccess ?? defaultLayout.remoteAccess!),
                            accessPassword: nextPin,
                          },
                        }));
                      }}
                    >
                      {language === "cn" ? "刷新密码" : "Refresh"}
                    </button>
                  </div>
                </div>

                <div className="settings-group-row">
                  <div className="settings-row-label">
                    <strong>
                      {language === "cn"
                        ? "允许远程观看与控制本机"
                        : "Allow Remote View & Control"}
                    </strong>
                    <span>
                      {language === "cn"
                        ? "开启后，已配对或通过密码校验的远程桌面会话可查看主屏并控制键鼠。"
                        : "Authorized remote desktop sessions can view and control this screen."}
                    </span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={layout.remoteAccess?.enabled ?? true}
                    className={`switch-control ${layout.remoteAccess?.enabled ?? true ? "on" : ""}`}
                    onClick={() =>
                      updateLayout((current) => ({
                        ...current,
                        remoteAccess: {
                          ...(current.remoteAccess ?? defaultLayout.remoteAccess!),
                          enabled: !(current.remoteAccess?.enabled ?? true),
                        },
                      }))
                    }
                  >
                    <span className="switch-thumb" />
                  </button>
                </div>

                <div className="settings-group-row">
                  <div className="settings-row-label">
                    <strong>
                      {language === "cn"
                        ? "网页 / 手机端 WebRTC H.264 免装直连"
                        : "WebRTC Browser / Mobile Host"}
                    </strong>
                    <span>
                      {webrtcStatus?.hosting
                        ? `${webrtcStatus.browserUrls[0] ?? ""} · ${webrtcStatus.activeViewers} ${language === "cn" ? "人在线" : "connected"}`
                        : language === "cn"
                          ? "基于 pure-Rust WebRTC + VideoToolbox H.264，手机或浏览器扫码打开即可超低延迟控机。"
                          : "Pure-Rust WebRTC + H.264 host for browser & mobile viewing."}
                    </span>
                  </div>
                  <div className="inline-actions">
                    <button
                      type="button"
                      className={
                        webrtcStatus?.hosting
                          ? "secondary-button compact-button"
                          : "primary-button compact-button"
                      }
                      disabled={isRemoteBusy}
                      onClick={() => void handleToggleWebRtcBrowserHost()}
                    >
                      {webrtcStatus?.hosting
                        ? language === "cn"
                          ? "停止网页端"
                          : "Stop Web Host"
                        : language === "cn"
                          ? "启动 WebRTC 网页端"
                          : "Start WebRTC Host"}
                    </button>
                    {layout.remoteAccess?.signalingUrl?.trim() ? (
                      <button
                        type="button"
                        className="secondary-button compact-button"
                        disabled={isRemoteBusy}
                        onClick={() => void handleToggleWebRtcSignaling()}
                      >
                        {webrtcStatus?.signalingState === "ready" ||
                        webrtcStatus?.signalingState === "connecting"
                          ? language === "cn"
                            ? "断开信令"
                            : "Disconnect Signaling"
                          : language === "cn"
                            ? "上线信令服务"
                            : "Connect Signaling"}
                      </button>
                    ) : null}
                  </div>
                </div>

                {webrtcStatus?.hosting && webrtcQrMatrix && webrtcStatus.browserUrls[0] ? (
                  <div className="settings-group-block qr-card-row">
                    <div className="qr-svg-wrap" title={webrtcStatus.browserUrls[0]}>
                      <svg
                        viewBox={`0 0 ${webrtcQrMatrix.size + 4} ${webrtcQrMatrix.size + 4}`}
                        className="qr-svg-code"
                      >
                        <rect
                          width={webrtcQrMatrix.size + 4}
                          height={webrtcQrMatrix.size + 4}
                          fill="#ffffff"
                          rx="2"
                        />
                        {webrtcQrMatrix.modules.map((row, y) =>
                          row.map((dark, x) =>
                            dark ? (
                              <rect
                                key={`${x}-${y}`}
                                x={x + 2}
                                y={y + 2}
                                width={1.03}
                                height={1.03}
                                fill="#0f172a"
                              />
                            ) : null,
                          ),
                        )}
                      </svg>
                    </div>
                    <div className="qr-meta-col">
                      <strong>
                        {language === "cn"
                          ? "扫码用浏览器直接控制本机（WebRTC）"
                          : "Scan to Control via Browser (WebRTC)"}
                      </strong>
                      <code className="qr-url-code">{webrtcStatus.browserUrls[0]}</code>
                      <div className="inline-actions">
                        <button
                          type="button"
                          className="secondary-button compact-button"
                          onClick={() =>
                            void writeClipboardText(webrtcStatus.browserUrls[0])
                          }
                        >
                          {language === "cn" ? "复制链接" : "Copy URL"}
                        </button>
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            </section>

            <section className="settings-section">
              <div className="settings-section-head">
                <h3 className="settings-section-title">
                  {language === "cn"
                    ? "发起远程控制（QUIC 专线 & Direct IP & 识别码）"
                    : "Connect to Remote Desktop"}
                </h3>
                <label className="inline-actions" style={{ fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={remotePreferH264}
                    onChange={(e) => setRemotePreferH264(e.target.checked)}
                  />
                  <span>{language === "cn" ? "macOS 对端优先 H.264 硬编" : "Prefer H.264"}</span>
                </label>
              </div>
              <div className="settings-group-card">
                {layout.devices.filter((d) => d.role !== "local").length > 0 ? (
                  <div className="settings-group-block">
                    <div className="rd-peer-list">
                      {layout.devices
                        .filter((device) => device.role !== "local")
                        .map((device) => (
                        <div key={device.id} className="rd-peer-item">
                          <div className="rd-peer-meta">
                            <strong>
                              {device.name} {device.online ? "· 在线" : "· 离线"}
                            </strong>
                            <span>
                              {device.platform} · {device.host} · QUIC {device.quicPort || device.transportPort + 1}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="primary-button compact-button"
                            disabled={isRemoteBusy}
                            onClick={() => void handleStartQuicRemote({ deviceId: device.id })}
                          >
                            {language === "cn" ? "QUIC 远程桌面" : "Control (QUIC)"}
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                <div className="settings-group-block">
                  <div className="settings-row-label" style={{ marginBottom: 8 }}>
                    <strong>
                      {language === "cn"
                        ? "Direct IP 直连（局域网 / Tailscale / EasyTier / 公网端口）"
                        : "Direct IP Connect (QUIC)"}
                    </strong>
                    <span>
                      {language === "cn"
                        ? "参考 CrossDesk Direct IP：直接输入对方 IP 或组网 IP（可选 :端口 与访问密码）建立加密控制。"
                        : "Connect directly via LAN, Tailscale/EasyTier, or forwarded IP[:port]."}
                    </span>
                  </div>
                  <div className="devices-manual-form">
                    <input
                      value={remoteDirectHost}
                      onChange={(e) => setRemoteDirectHost(e.target.value)}
                      placeholder="192.168.8.19 或 100.x.x.x:47833"
                    />
                    <input
                      type="password"
                      value={remoteDirectPassword}
                      onChange={(e) => setRemoteDirectPassword(e.target.value)}
                      placeholder={language === "cn" ? "密码（已配对可留空）" : "Password (optional)"}
                    />
                    <button
                      type="button"
                      className="primary-button compact-button"
                      disabled={isRemoteBusy || !remoteDirectHost.trim()}
                      onClick={() =>
                        void handleStartQuicRemote({ directHost: remoteDirectHost.trim() })
                      }
                    >
                      {language === "cn" ? "直连控制" : "Connect"}
                    </button>
                  </div>
                </div>

                <div className="settings-group-block">
                  <div className="settings-row-label" style={{ marginBottom: 8 }}>
                    <strong>
                      {language === "cn"
                        ? "识别码跨网连接（WSS 信令 + WebRTC NAT 打洞 / TURN）"
                        : "Device ID Connect (WebRTC Signaling)"}
                    </strong>
                    <span>
                      {webrtcStatus?.signalingDetail ||
                        (language === "cn"
                          ? "在「设置 → 网络」填入 WSS 信令地址后，输入对方 9 位 ID 与密码即可跨外网打洞连接。"
                          : "Configure WSS signaling in Settings -> Network, then dial 9-digit ID.")}
                    </span>
                  </div>
                  <div className="devices-manual-form">
                    <input
                      value={remoteTargetId}
                      onChange={(e) => setRemoteTargetId(e.target.value)}
                      placeholder={language === "cn" ? "对方 9 位设备识别码" : "Remote 9-digit ID"}
                    />
                    <input
                      type="password"
                      value={remoteTargetPassword}
                      onChange={(e) => setRemoteTargetPassword(e.target.value)}
                      placeholder={language === "cn" ? "对方访问密码" : "Access password"}
                    />
                    <button
                      type="button"
                      className="secondary-button compact-button"
                      disabled={isRemoteBusy || !remoteTargetId.trim()}
                      onClick={() => void handleConnectWebRtcById()}
                    >
                      {language === "cn" ? "ID 穿透连接" : "Connect by ID"}
                    </button>
                  </div>
                </div>
              </div>
            </section>

            <section className="settings-section">
              <div className="settings-section-head">
                <h3 className="settings-section-title">
                  {language === "cn"
                    ? "免服务器跨外网 P2P 连接码（STUN / TURN 无信令握手）"
                    : "Serverless Cross-NAT P2P Handshake (STUN / TURN)"}
                </h3>
                <span className="settings-disclosure-pill">Zero-Server</span>
              </div>
              <div className="settings-group-card">
                <div className="settings-group-block" style={{ display: "grid", gap: 8 }}>
                  <div className="inline-actions" style={{ justifyContent: "space-between" }}>
                    <strong>
                      {language === "cn" ? "1. 被控端：生成 P2P 连接码" : "1. Host: Generate Offer Code"}
                    </strong>
                    <div className="inline-actions">
                      <button
                        type="button"
                        className="primary-button compact-button"
                        disabled={isRemoteBusy}
                        onClick={() => void handleCreateWebRtcOffer()}
                      >
                        {language === "cn" ? "生成连接码" : "Generate Offer"}
                      </button>
                      {remoteOfferOutput ? (
                        <button
                          type="button"
                          className="secondary-button compact-button"
                          onClick={() => void writeClipboardText(remoteOfferOutput)}
                        >
                          {language === "cn" ? "复制连接码" : "Copy"}
                        </button>
                      ) : null}
                    </div>
                  </div>
                  {remoteOfferOutput ? (
                    <textarea className="rd-token-box" readOnly value={remoteOfferOutput} />
                  ) : null}
                </div>

                <div className="settings-group-block" style={{ display: "grid", gap: 8 }}>
                  <strong>
                    {language === "cn"
                      ? "2. 控制端：粘贴连接码 → 自动打开远控窗口并生成应答码"
                      : "2. Controller: Paste Offer Code → Open Viewer & Answer Code"}
                  </strong>
                  <textarea
                    className="rd-token-box"
                    value={remoteOfferInput}
                    onChange={(e) => setRemoteOfferInput(e.target.value)}
                    placeholder="kvmflow-rtc1:..."
                  />
                  <div className="inline-actions">
                    <input
                      type="password"
                      style={{ width: 150 }}
                      value={remoteTargetPassword}
                      onChange={(e) => setRemoteTargetPassword(e.target.value)}
                      placeholder={language === "cn" ? "被控端访问密码" : "Host password"}
                    />
                    <button
                      type="button"
                      className="primary-button compact-button"
                      disabled={isRemoteBusy || !remoteOfferInput.trim()}
                      onClick={() => void handleAcceptWebRtcOffer()}
                    >
                      {language === "cn" ? "接受并连接" : "Accept & Open Viewer"}
                    </button>
                    {remoteAnswerOutput ? (
                      <button
                        type="button"
                        className="secondary-button compact-button"
                        onClick={() => void writeClipboardText(remoteAnswerOutput)}
                      >
                        {language === "cn" ? "复制应答码" : "Copy Answer"}
                      </button>
                    ) : null}
                  </div>
                  {remoteAnswerOutput ? (
                    <textarea className="rd-token-box" readOnly value={remoteAnswerOutput} />
                  ) : null}
                </div>

                <div className="settings-group-block" style={{ display: "grid", gap: 8 }}>
                  <strong>
                    {language === "cn"
                      ? "3. 被控端：粘贴控制端回传的应答码完成穿透"
                      : "3. Host: Paste Answer Code to Complete Punching"}
                  </strong>
                  <textarea
                    className="rd-token-box"
                    value={remoteAnswerInput}
                    onChange={(e) => setRemoteAnswerInput(e.target.value)}
                    placeholder="kvmflow-ans1:..."
                  />
                  <div className="inline-actions">
                    <button
                      type="button"
                      className="primary-button compact-button"
                      disabled={isRemoteBusy || !remoteAnswerInput.trim()}
                      onClick={() => void handleCompleteWebRtcAnswer()}
                    >
                      {language === "cn" ? "完成 P2P 握手" : "Complete P2P Handshake"}
                    </button>
                  </div>
                </div>
              </div>
              {remoteFeedback ? (
                <p className="inline-feedback" style={{ marginTop: 10 }}>
                  {remoteFeedback}
                </p>
              ) : null}
            </section>
          </div>
        </section>
      ) : null}

      {currentTab === "displays" ? (
        <section className="page-panel" key="displays">
          <div className="settings-sections displays-workspace">
            <div className="displays-grid">
              <section className="settings-section">
                <div className="settings-section-head">
                  <h3 className="settings-section-title">
                    {language === "cn"
                      ? "无线扩展副屏（iPad / 安卓平板 / 手机免安装扫码）"
                      : "Wireless Secondary Display Host"}
                  </h3>
                  <span className="settings-disclosure-pill">
                    {secondaryDisplay?.running
                      ? `${secondaryDisplay.width}×${secondaryDisplay.height} · ${secondaryDisplay.targetFps}fps`
                      : language === "cn"
                        ? "未开启"
                        : "Off"}
                  </span>
                </div>
                <div className="settings-group-card">
                  {secondaryDisplay?.supported && !secondaryDisplay.permissionGranted ? (
                    <div className="settings-group-row">
                      <div className="settings-row-label">
                        <strong>
                          {language === "cn"
                            ? "需要 macOS「屏幕录制」权限"
                            : "macOS Screen Recording Permission Needed"}
                        </strong>
                        <span>
                          {language === "cn"
                            ? "首次使用无线副屏需授权 Screen Recording，否则无法捕获扩展屏画面。"
                            : "Grant Screen Recording in System Settings to stream extended screens."}
                        </span>
                      </div>
                      <div className="inline-actions">
                        <button
                          type="button"
                          className="primary-button compact-button"
                          onClick={() => void handleRequestScreenPermission()}
                        >
                          {language === "cn" ? "去授权" : "Grant Access"}
                        </button>
                      </div>
                    </div>
                  ) : null}

                  <div className="settings-group-row">
                    <div className="settings-row-label">
                      <strong>
                        {language === "cn" ? "投屏模式" : "Display Mode"}
                      </strong>
                      <span>
                        {language === "cn"
                          ? "虚拟扩展屏会在本机新增一块独立桌面（可拖窗口过去）；镜像主屏适合手机远程遥控。"
                          : "Virtual Display creates an extra extended screen; Mirror shares main screen."}
                      </span>
                    </div>
                    <div className="segmented-control">
                      <button
                        type="button"
                        disabled={Boolean(secondaryDisplay?.running)}
                        className={!displayMirrorMain ? "active" : ""}
                        onClick={() => setDisplayMirrorMain(false)}
                      >
                        {language === "cn" ? "虚拟扩展屏" : "Extend"}
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(secondaryDisplay?.running)}
                        className={displayMirrorMain ? "active" : ""}
                        onClick={() => setDisplayMirrorMain(true)}
                      >
                        {language === "cn" ? "镜像主屏" : "Mirror"}
                      </button>
                    </div>
                  </div>

                  {!displayMirrorMain ? (
                    <>
                      <div className="settings-group-row">
                        <div className="settings-row-label">
                          <strong>
                            {language === "cn" ? "分辨率比例" : "Resolution Preset"}
                          </strong>
                        </div>
                        <select
                          className="transfers-target-select"
                          disabled={Boolean(secondaryDisplay?.running)}
                          value={displayPreset}
                          onChange={(e) =>
                            setDisplayPreset(e.target.value as DisplayPresetId)
                          }
                        >
                          {(Object.keys(DISPLAY_PRESETS) as DisplayPresetId[]).map(
                            (id) => (
                              <option key={id} value={id}>
                                {language === "cn"
                                  ? DISPLAY_PRESETS[id].labelCn
                                  : DISPLAY_PRESETS[id].labelEn}
                              </option>
                            ),
                          )}
                        </select>
                      </div>

                      <div className="settings-group-row settings-group-row-toggle">
                        <div className="settings-row-label">
                          <strong>
                            {language === "cn" ? "Retina HiDPI 清晰模式" : "HiDPI Rendering"}
                          </strong>
                          <span>
                            {language === "cn"
                              ? "按高分屏缩放文本与界面，适配 iPad / 平板观感"
                              : "Enable macOS HiDPI scaling on the virtual screen"}
                          </span>
                        </div>
                        <button
                          type="button"
                          disabled={Boolean(secondaryDisplay?.running)}
                          className="ios-pill-switch"
                          aria-pressed={displayHiDpi}
                          onClick={() => setDisplayHiDpi((v) => !v)}
                        />
                      </div>
                    </>
                  ) : null}

                  <div className="settings-group-row">
                    <div className="settings-row-label">
                      <strong>{language === "cn" ? "目标帧率" : "Target FPS"}</strong>
                    </div>
                    <div className="segmented-control">
                      {([30, 45, 60] as const).map((fps) => (
                        <button
                          key={fps}
                          type="button"
                          disabled={Boolean(secondaryDisplay?.running)}
                          className={displayFps === fps ? "active" : ""}
                          onClick={() => setDisplayFps(fps)}
                        >
                          {fps} FPS
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="settings-group-row">
                    <div className="settings-row-label">
                      <strong>{language === "cn" ? "画质档位" : "Stream Quality"}</strong>
                      <span>
                        {language === "cn"
                          ? "Wi-Fi 拥挤时可选省流模式，高分阅读文本推荐高清"
                          : "Lower bitrate for congested Wi-Fi or higher clarity for crisp text"}
                      </span>
                    </div>
                    <div className="segmented-control">
                      {(
                        [
                          [0.55, language === "cn" ? "省流" : "Low"],
                          [0.72, language === "cn" ? "均衡" : "Balanced"],
                          [0.88, language === "cn" ? "高清" : "High"],
                        ] as const
                      ).map(([q, label]) => (
                        <button
                          key={q}
                          type="button"
                          disabled={Boolean(secondaryDisplay?.running)}
                          className={displayQuality === q ? "active" : ""}
                          onClick={() => setDisplayQuality(q)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="settings-group-block displays-host-footer">
                    <button
                      type="button"
                      className={
                        secondaryDisplay?.running
                          ? "secondary-button danger-button"
                          : "primary-button"
                      }
                      disabled={isDisplayBusy || secondaryDisplay?.supported === false}
                      onClick={() => void handleToggleSecondaryDisplay()}
                    >
                      {isDisplayBusy
                        ? ui.common.pending
                        : secondaryDisplay?.running
                          ? language === "cn"
                            ? "停止无线副屏"
                            : "Stop Wireless Display"
                          : language === "cn"
                            ? "启动无线副屏"
                            : "Start Wireless Display"}
                    </button>
                    {secondaryDisplay?.supported === false ? (
                      <span className="muted-copy">
                        {language === "cn"
                          ? "当前系统暂不支持创建虚拟副屏主机，可使用右侧/下方接收端连接其他 Mac 主机。"
                          : "Host virtual display currently requires macOS; this machine can act as a receiver."}
                      </span>
                    ) : null}
                  </div>
                </div>
              </section>

              <section className="settings-section">
                <div className="settings-section-head">
                  <h3 className="settings-section-title">
                    {language === "cn" ? "扫码连接 / 桌面端副屏接收" : "QR Connect & Desktop Receiver"}
                  </h3>
                  {secondaryDisplay?.running ? (
                    <span className="tag-pill tag-pill-rtt">
                      {language === "cn"
                        ? `${secondaryDisplay.viewerCount} 台已连 · ${secondaryDisplay.framesSent} 帧`
                        : `${secondaryDisplay.viewerCount} connected`}
                    </span>
                  ) : null}
                </div>
                <div className="settings-group-card">
                  {secondaryDisplay?.running && displayQrMatrix ? (
                    <div className="settings-group-block qr-connect-box">
                      <div className="qr-svg-wrap" title={secondaryDisplay.viewerUrl}>
                        <svg
                          viewBox={`0 0 ${displayQrMatrix.size + 4} ${displayQrMatrix.size + 4}`}
                          className="qr-svg"
                          role="img"
                          aria-label={secondaryDisplay.viewerUrl}
                        >
                          <rect
                            width={displayQrMatrix.size + 4}
                            height={displayQrMatrix.size + 4}
                            fill="#ffffff"
                            rx="2"
                          />
                          {displayQrMatrix.modules.map((row, r) =>
                            row.map((dark, c) =>
                              dark ? (
                                <rect
                                  key={`${r}-${c}`}
                                  x={c + 2}
                                  y={r + 2}
                                  width={1.03}
                                  height={1.03}
                                  fill="#111827"
                                />
                              ) : null,
                            ),
                          )}
                        </svg>
                      </div>
                      <div className="qr-meta-col">
                        <strong>
                          {language === "cn"
                            ? "用 iPad / 手机相机扫码即可使用"
                            : "Scan with iPad or phone camera"}
                        </strong>
                        <p className="muted-copy">
                          {language === "cn"
                            ? "无需安装任何 App，Safari / Chrome 打开即显示独立副屏，支持触控点击、双指滚动与软件键盘。"
                            : "Zero install needed: open in Safari/Chrome for full-screen display and touch control."}
                        </p>
                        <code className="qr-url-code">{secondaryDisplay.viewerUrl}</code>
                        <div className="inline-actions">
                          <button
                            type="button"
                            className="secondary-button compact-button"
                            onClick={() => {
                              void writeClipboardText(secondaryDisplay.viewerUrl);
                              setQrCopied(true);
                              window.setTimeout(() => setQrCopied(false), 2000);
                            }}
                          >
                            {qrCopied
                              ? language === "cn"
                                ? "已复制链接"
                                : "Copied"
                              : language === "cn"
                                ? "复制副屏链接"
                                : "Copy URL"}
                          </button>
                          <button
                            type="button"
                            className="secondary-button compact-button"
                            onClick={() =>
                              void handleOpenViewerWindow(secondaryDisplay.viewerUrl, false)
                            }
                          >
                            {language === "cn" ? "本机窗口预览" : "Preview Window"}
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="settings-group-row">
                      <div className="settings-row-label">
                        <strong>
                          {language === "cn"
                            ? "启动左侧无线副屏后自动生成连接二维码"
                            : "QR code will appear once wireless display starts"}
                        </strong>
                        <span>
                          {language === "cn"
                            ? "同局域网下的 iPad、安卓平板、手机或另一台电脑可直接接入。"
                            : "Connect any tablet, phone, or desktop on the same LAN."}
                        </span>
                      </div>
                    </div>
                  )}

                  <div className="settings-group-block">
                    <div className="settings-row-label" style={{ marginBottom: 8 }}>
                      <strong>
                        {language === "cn"
                          ? "电脑端用作副屏接收（Mac ↔ Windows 互投）"
                          : "Use This Computer as a Secondary Display"}
                      </strong>
                      <span>
                        {language === "cn"
                          ? "输入另一台 KVMFlow 主机生成的副屏链接，即可以全屏窗口形式接收它的扩展屏幕。"
                          : "Paste a host's secondary display URL to open it inside a native receiver window."}
                      </span>
                    </div>
                    <div className="devices-manual-form">
                      <input
                        value={remoteDisplayUrl}
                        onChange={(e) => setRemoteDisplayUrl(e.target.value)}
                        placeholder="http://192.168.x.x:47845/?token=..."
                        aria-label={language === "cn" ? "副屏连接地址" : "Secondary display URL"}
                      />
                      <button
                        type="button"
                        className="secondary-button compact-button"
                        disabled={!remoteDisplayUrl.trim()}
                        onClick={() => void handleOpenViewerWindow(remoteDisplayUrl, false)}
                      >
                        {language === "cn" ? "窗口打开" : "Window"}
                      </button>
                      <button
                        type="button"
                        className="primary-button compact-button"
                        disabled={!remoteDisplayUrl.trim()}
                        onClick={() => void handleOpenViewerWindow(remoteDisplayUrl, true)}
                      >
                        {language === "cn" ? "全屏副屏" : "Fullscreen"}
                      </button>
                    </div>
                  </div>
                </div>
              </section>
            </div>
          </div>
        </section>
      ) : null}

      {currentTab === "transfers" ? (
        <section className="page-panel" key="transfers">
          <div className="settings-sections transfers-workspace">
            <section className="settings-section">
              <div className="settings-section-head">
                <h3 className="settings-section-title">
                  {language === "cn" ? "发送文件到远端设备" : "Send Files to Device"}
                </h3>
                <span className="settings-disclosure-pill">QUIC</span>
              </div>
              <div className="settings-group-card">
                <div className="settings-group-row">
                  <div className="settings-row-label">
                    <strong>
                      {language === "cn" ? "选择目标设备" : "Target Device"}
                    </strong>
                    <span>
                      {language === "cn"
                        ? "支持单文件、大文件夹与断点续传，也可直接将文件拖入屏幕画布对应设备。"
                        : "Supports files, folders, and resumable raw QUIC streaming."}
                    </span>
                  </div>
                  <div className="inline-actions">
                    {(machineRole === "client"
                      ? layout.pairedControllers.map((c) => ({
                          id: c.id,
                          name: c.name || c.ip || c.id,
                        }))
                      : serverFileTransferTargets
                    ).length > 0 ? (
                      <select
                        className="transfers-target-select"
                        aria-label={language === "cn" ? "目标设备" : "Target device"}
                        value={
                          transferTargetDeviceId ||
                          (machineRole === "client"
                            ? layout.pairedControllers[0]?.id ?? ""
                            : serverFileTransferTargets[0]?.id ?? "")
                        }
                        onChange={(event) =>
                          setTransferTargetDeviceId(event.target.value)
                        }
                      >
                        {(machineRole === "client"
                          ? layout.pairedControllers.map((c) => ({
                              id: c.id,
                              name: c.name || c.ip || c.id,
                            }))
                          : serverFileTransferTargets
                        ).map((target) => (
                          <option key={target.id} value={target.id}>
                            {target.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="tag-pill tag-pill-warning">
                        {language === "cn" ? "暂无在线设备" : "No online target"}
                      </span>
                    )}
                  </div>
                </div>

                <div className="settings-group-block">
                  <div className="transfers-drop-actions">
                    <button
                      type="button"
                      className="primary-button"
                      disabled={isPickingTransferFiles || !fileTransferEnabled}
                      onClick={() => void handlePickAndSendFiles(false)}
                    >
                      {isPickingTransferFiles
                        ? language === "cn"
                          ? "发送中…"
                          : "Sending…"
                        : language === "cn"
                          ? "选择文件发送"
                          : "Choose Files to Send"}
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={isPickingTransferFiles || !fileTransferEnabled}
                      onClick={() => void handlePickAndSendFiles(true)}
                    >
                      {language === "cn" ? "选择文件夹发送" : "Choose Folder"}
                    </button>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={!isTauri()}
                      onClick={() => void openTransfersDirectory()}
                    >
                      {language === "cn" ? "打开接收目录" : "Open Transfers Folder"}
                    </button>
                  </div>
                  {!fileTransferEnabled ? (
                    <p className="muted-copy" style={{ marginTop: 10 }}>
                      {language === "cn"
                        ? "文件传输当前已关闭，可在「设置 › 防误触与键鼠」或切换为「办公」场景开启。"
                        : "File transfer is disabled. Enable it in Settings or switch to Office preset."}
                    </p>
                  ) : null}
                </div>
              </div>
            </section>

            {Object.values(fileTransfers).length > 0 ? (
              <section className="settings-section">
                <div className="settings-section-head">
                  <h3 className="settings-section-title">
                    {language === "cn" ? "正在传输" : "Active Transfers"}
                  </h3>
                  <span className="settings-disclosure-pill">
                    {Object.values(fileTransfers).length}
                  </span>
                </div>
                <div className="settings-group-card">
                  {Object.values(fileTransfers).map((transfer) => {
                    const percent =
                      transfer.totalBytes > 0
                        ? Math.min(
                            100,
                            Math.round((transfer.sentBytes / transfer.totalBytes) * 100),
                          )
                        : transfer.done
                          ? 100
                          : 0;
                    return (
                      <div className="settings-group-row" key={transfer.transferId}>
                        <div className="settings-row-label" style={{ width: "100%" }}>
                          <div className="card-title-row">
                            <strong>
                              {transfer.direction === "receive"
                                ? `${transfer.fileName} ← ${transfer.targetName}`
                                : `${transfer.fileName} → ${transfer.targetName}`}
                            </strong>
                            <div className="inline-actions">
                              <span className="tag-pill">
                                {transfer.error
                                  ? language === "cn"
                                    ? "失败"
                                    : "Failed"
                                  : transfer.done
                                    ? transfer.direction === "receive"
                                      ? language === "cn"
                                        ? "已接收"
                                        : "Received"
                                      : language === "cn"
                                        ? "已完成"
                                        : "Done"
                                    : `${percent}%`}
                              </span>
                              {!transfer.done && transfer.direction !== "receive" ? (
                                <button
                                  type="button"
                                  className="secondary-button compact-button danger-button"
                                  onClick={() =>
                                    void cancelFileTransfer(transfer.transferId)
                                  }
                                >
                                  {language === "cn" ? "取消" : "Cancel"}
                                </button>
                              ) : null}
                            </div>
                          </div>
                          <div className="file-transfer-toast-track" style={{ marginTop: 6 }}>
                            <div
                              className="file-transfer-toast-fill"
                              style={{ width: `${percent}%` }}
                            />
                          </div>
                          <span style={{ marginTop: 4 }}>
                            {transfer.error
                              ? transfer.error
                              : formatTransferProgressMeta(transfer, language)}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            ) : null}

            {sentHistory.length > 0 ? (
              <section className="settings-section">
                <div className="settings-section-head">
                  <h3 className="settings-section-title">
                    {language === "cn" ? "最近发送记录" : "Recent Sent History"}
                  </h3>
                  <button
                    type="button"
                    className="settings-link-action"
                    onClick={() => setSentHistory([])}
                  >
                    {language === "cn" ? "清空记录" : "Clear"}
                  </button>
                </div>
                <div className="settings-group-card">
                  {sentHistory.map((item) => (
                    <div className="settings-group-row" key={item.transferId}>
                      <div className="settings-row-label">
                        <strong>
                          {item.fileName} → {item.targetName}
                        </strong>
                        <span>
                          {formatFileTransferBytes(item.totalBytes)} ·{" "}
                          {new Date(item.finishedAtMs).toLocaleTimeString()}
                        </span>
                      </div>
                      <span
                        className={`tag-pill ${
                          item.error ? "tag-pill-warning" : "tag-pill-rtt"
                        }`}
                      >
                        {item.error
                          ? item.error
                          : language === "cn"
                            ? "已送达"
                            : "Delivered"}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            <section className="settings-section">
              <div className="settings-section-head">
                <h3 className="settings-section-title">
                  {language === "cn" ? "已接收文件记录 (KVMFlow Transfers)" : "Received Files"}
                </h3>
                <button
                  type="button"
                  className="settings-link-action"
                  onClick={() => void refreshReceivedTransfers()}
                >
                  {ui.common.refresh}
                </button>
              </div>
              <div className="settings-group-card">
                {receivedTransfers.length === 0 ? (
                  <div className="settings-group-row">
                    <div className="settings-row-label">
                      <strong>
                        {language === "cn" ? "暂无接收文件" : "No received files yet"}
                      </strong>
                      <span>
                        {language === "cn"
                          ? "远端发送的文件会自动保存在「下载 / KVMFlow Transfers」。"
                          : "Files sent from paired peers appear here."}
                      </span>
                    </div>
                  </div>
                ) : (
                  receivedTransfers.map((entry) => (
                    <div className="settings-group-row" key={entry.path}>
                      <div className="settings-row-label">
                        <strong>
                          {entry.isDir ? "📁 " : "📄 "}
                          {entry.name}
                        </strong>
                        <span>
                          {entry.isDir
                            ? language === "cn"
                              ? "文件夹"
                              : "Folder"
                            : formatFileTransferBytes(entry.sizeBytes)}{" "}
                          ·{" "}
                          {entry.modifiedMs
                            ? new Date(entry.modifiedMs).toLocaleString()
                            : ""}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="secondary-button compact-button"
                        onClick={() =>
                          void revealTransferEntry(entry.path).catch(() =>
                            openTransfersDirectory(),
                          )
                        }
                      >
                        {language === "cn" ? "在访达中显示" : "Reveal"}
                      </button>
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>
        </section>
      ) : null}

      {currentTab === "settings" ? (
        <section className="page-panel" key="settings">
          <div className="settings-sections">
            <div className="settings-category-bar" role="tablist" aria-label={ui.tabs.settings}>
              {(
                [
                  ["general", language === "cn" ? "常规" : "General"],
                  ["input", language === "cn" ? "防误触与键鼠" : "Input & Guard"],
                  ["shortcuts", language === "cn" ? "快捷键与透传" : "Shortcuts"],
                  ["network", language === "cn" ? "网络与诊断" : "Network"],
                ] as const
              ).map(([cat, label]) => (
                <button
                  key={cat}
                  type="button"
                  role="tab"
                  aria-selected={settingsCategory === cat}
                  className={`settings-category-pill ${
                    settingsCategory === cat ? "active" : ""
                  }`}
                  onClick={() => setSettingsCategory(cat)}
                >
                  {label}
                  {cat === "network" && needsMacPermission ? (
                    <span className="settings-cat-alert-dot" aria-hidden="true" />
                  ) : null}
                </button>
              ))}
            </div>

            {settingsCategory === "general" ? (
              <div className="settings-cat-grid">
                <section className="settings-section">
                  <h3 className="settings-section-title">
                    {language === "cn" ? "通用与外观" : "General & Appearance"}
                  </h3>
                  <div className="settings-group-card">
                    <div className="settings-group-row">
                      <div className="settings-row-label">
                        <strong>{ui.settings.roleTitle}</strong>
                        <span>{ui.settings.roleCopy}</span>
                      </div>
                      <div className="segmented-control">
                        <button
                          type="button"
                          className={machineRole === "server" ? "active" : ""}
                          onClick={() => void setMachineRole("server")}
                        >
                          {ui.roles.server}
                        </button>
                        <button
                          type="button"
                          className={machineRole === "client" ? "active" : ""}
                          onClick={() => void setMachineRole("client")}
                        >
                          {ui.roles.client}
                        </button>
                      </div>
                    </div>

                    <div className="settings-group-row">
                      <div className="settings-row-label">
                        <strong>{ui.settings.language}</strong>
                      </div>
                      <div className="segmented-control">
                        <button
                          type="button"
                          className={language === "cn" ? "active" : ""}
                          onClick={() => setLanguage("cn")}
                        >
                          {ui.settings.simplifiedChinese}
                        </button>
                        <button
                          type="button"
                          className={language === "en" ? "active" : ""}
                          onClick={() => setLanguage("en")}
                        >
                          {ui.settings.english}
                        </button>
                      </div>
                    </div>

                    <div className="settings-group-row">
                      <div className="settings-row-label">
                        <strong>{ui.settings.theme}</strong>
                      </div>
                      <div className="segmented-control">
                        {(["system", "dark", "light"] as ThemeMode[]).map(
                          (mode) => (
                            <button
                              key={mode}
                              type="button"
                              className={themeMode === mode ? "active" : ""}
                              onClick={() => setThemeMode(mode)}
                            >
                              {mode === "system"
                                ? ui.settings.system
                                : mode === "dark"
                                  ? ui.settings.dark
                                  : ui.settings.light}
                            </button>
                          ),
                        )}
                      </div>
                    </div>

                    <div className="settings-group-row settings-group-row-wrap">
                      <div className="settings-row-label">
                        <strong>
                          {language === "cn" ? "主题配色" : "Color Theme"}
                        </strong>
                        <span>
                          {language === "cn"
                            ? "可随时切换经典蓝、极光紫、森系绿、石墨灰或暖阳琥珀"
                            : "Customize workspace surface and accent palette"}
                        </span>
                      </div>
                      <div className="theme-swatch-row">
                        {THEME_PRESETS.map((preset) => (
                          <button
                            key={preset.id}
                            type="button"
                            className={`theme-swatch-pill ${themePreset === preset.id ? "active" : ""}`}
                            onClick={() => setThemePreset(preset.id)}
                          >
                            <span
                              className="theme-dot"
                              style={{ background: preset.swatch }}
                            />
                            <span>{language === "cn" ? preset.cn : preset.en}</span>
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="settings-group-row settings-group-row-toggle">
                      <div className="settings-row-label">
                        <strong>{ui.settings.autostart}</strong>
                        <span>
                          {language === "cn"
                            ? "登录系统后静默驻留右上角菜单栏"
                            : "Start quietly in the menu bar at login"}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="ios-pill-switch"
                        aria-pressed={autostartEnabled}
                        aria-label={ui.settings.autostart}
                        onClick={() => void handleSetAutostart(!autostartEnabled)}
                      />
                    </div>

                    <div className="settings-group-row settings-group-row-toggle">
                      <div className="settings-row-label">
                        <strong>
                          {language === "cn" ? "共享时保持唤醒" : "Prevent System Sleep"}
                        </strong>
                        <span>
                          {language === "cn"
                            ? "共享运行期间防止本机自动熄屏或休眠导致断连"
                            : "Keep display & system awake while sharing is active"}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="ios-pill-switch"
                        aria-pressed={Boolean(layout.preventSleep)}
                        aria-label={
                          language === "cn" ? "共享时保持唤醒" : "Prevent Sleep"
                        }
                        onClick={() => setPreventSleep(!layout.preventSleep)}
                      />
                    </div>
                  </div>
                </section>

                <section className="settings-section">
                  <div className="settings-section-head">
                    <h3 className="settings-section-title">{ui.settings.updates}</h3>
                    <span className={`update-status-badge ${updateStatus}`}>
                      {updateStatusLabel(updateStatus, ui)}
                    </span>
                  </div>
                  <div className="settings-group-card">
                    <div className="settings-group-row">
                      <div className="settings-row-label">
                        <strong>{ui.settings.updateChannel}</strong>
                      </div>
                      <div
                        className="segmented-control"
                        role="group"
                        aria-label={ui.settings.updateChannel}
                      >
                        {(["stable", "beta"] as UpdateChannel[]).map((channel) => (
                          <button
                            key={channel}
                            type="button"
                            className={updateChannel === channel ? "active" : ""}
                            aria-pressed={updateChannel === channel}
                            disabled={isSaving || updateStatus === "installing"}
                            onClick={() => void changeUpdateChannel(channel)}
                          >
                            {channel === "stable"
                              ? ui.settings.stableChannel
                              : ui.settings.betaChannel}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="settings-group-row">
                      <div className="settings-row-label">
                        <strong>
                          {ui.settings.currentVersion} v{appVersion}
                        </strong>
                        <span>
                          {updateMessage ||
                            (latestVersionLabel
                              ? `${ui.settings.latestVersion} v${latestVersionLabel}`
                              : ui.settings.updatesCopy)}
                        </span>
                      </div>
                      <div className="inline-actions">
                        <button
                          type="button"
                          className="secondary-button compact-button"
                          onClick={() => void checkDesktopUpdate()}
                          disabled={
                            updateStatus === "checking" ||
                            updateStatus === "installing"
                          }
                        >
                          {updateStatus === "checking"
                            ? ui.settings.checkingUpdate
                            : ui.settings.checkUpdate}
                        </button>
                        {availableUpdate ? (
                          <>
                            <button
                              type="button"
                              className="primary-button compact-button"
                              onClick={() => void installDesktopUpdate()}
                              disabled={
                                updateStatus === "checking" ||
                                updateStatus === "installing"
                              }
                            >
                              {updateStatus === "installing"
                                ? ui.settings.installingUpdate
                                : ui.settings.installUpdate}
                            </button>
                            <button
                              type="button"
                              className="secondary-button compact-button"
                              onClick={dismissDesktopUpdate}
                              disabled={
                                isAvailableUpdateDismissed ||
                                updateStatus === "checking" ||
                                updateStatus === "installing"
                              }
                            >
                              {ui.settings.dismissUpdate}
                            </button>
                          </>
                        ) : null}
                        <button
                          type="button"
                          className="secondary-button compact-button"
                          onClick={openUpdateDownloads}
                          disabled={updateStatus === "installing"}
                        >
                          {ui.settings.openReleases}
                        </button>
                      </div>
                    </div>
                  </div>
                </section>
              </div>
            ) : null}

            {settingsCategory === "input" ? (
              <div className="settings-cat-grid">
                <section className="settings-section">
                  <h3 className="settings-section-title">
                    {language === "cn" ? "边缘防误触与锁定" : "Edge Guard & Cursor Lock"}
                  </h3>
                  <div className="settings-group-card">
                    <div
                      className={`settings-group-row settings-group-row-toggle ${
                        machineRole === "client" ? "settings-row-disabled" : ""
                      }`}
                    >
                      <div className="settings-row-label">
                        <strong>
                          {language === "cn" ? "锁定光标到本机屏幕" : "Lock Cursor to Local Screen"}
                        </strong>
                        <span>
                          {language === "cn"
                            ? "临时锁死当前屏幕，看视频/玩游戏时不滑入其他电脑"
                            : "Prevent mouse from crossing screen edges without stopping runtime"}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="ios-pill-switch"
                        disabled={machineRole === "client"}
                        aria-pressed={Boolean(layout.cursorLocked)}
                        onClick={() => void handleToggleCursorLock()}
                      />
                    </div>

                    <div
                      className={`settings-group-row ${
                        machineRole === "client" ? "settings-row-disabled" : ""
                      }`}
                    >
                      <div className="settings-row-label">
                        <strong>
                          {language === "cn" ? "边缘穿越停留延迟" : "Edge Crossing Dwell"}
                        </strong>
                        <span>
                          {language === "cn"
                            ? "要求鼠标在屏边停留指定时长后再跨屏，减少边缘误触"
                            : "Wait before crossing screen edges to reduce accidental switches"}
                        </span>
                      </div>
                      <div className="segmented-control">
                        {(
                          [
                            [0, language === "cn" ? "即时" : "0ms"],
                            [120, "120ms"],
                            [240, "240ms"],
                          ] as const
                        ).map(([ms, label]) => (
                          <button
                            key={ms}
                            type="button"
                            disabled={machineRole === "client"}
                            className={
                              (layout.edgeCrossingDelayMs ?? 0) === ms ? "active" : ""
                            }
                            onClick={() => setEdgeCrossingDelayMs(ms)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div
                      className={`settings-group-row ${
                        machineRole === "client" ? "settings-row-disabled" : ""
                      }`}
                    >
                      <div className="settings-row-label">
                        <strong>
                          {language === "cn" ? "按住修饰键才穿越边缘" : "Require Modifier to Cross"}
                        </strong>
                        <span>
                          {language === "cn"
                            ? "开启后仅当按住指定修饰键时鼠标才可跨屏"
                            : "Require holding a modifier key before mouse crosses screen edge"}
                        </span>
                      </div>
                      <div className="segmented-control">
                        {(
                          [
                            ["none", language === "cn" ? "无需" : "None"],
                            ["alt", "Alt"],
                            ["control", "Ctrl"],
                            ["meta", metaKeyLabel],
                          ] as const
                        ).map(([mod, label]) => (
                          <button
                            key={mod}
                            type="button"
                            disabled={machineRole === "client"}
                            className={
                              (layout.edgeCrossingModifier ?? "none") === mod
                                ? "active"
                                : ""
                            }
                            onClick={() => setEdgeCrossingModifier(mod)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div
                      className={`settings-group-row ${
                        machineRole === "client" ? "settings-row-disabled" : ""
                      }`}
                    >
                      <div className="settings-row-label">
                        <strong>
                          {language === "cn" ? "屏幕角落防误触死区" : "Corner Crossing Deadzone"}
                        </strong>
                        <span>
                          {language === "cn"
                            ? "屏幕四角留出缓冲死区，防止点击关闭按钮或触发角时误穿屏"
                            : "Prevent crossing right at top/bottom screen corners"}
                        </span>
                      </div>
                      <div className="segmented-control">
                        {(
                          [
                            [0, language === "cn" ? "关闭" : "Off"],
                            [20, "20px"],
                            [40, "40px"],
                          ] as const
                        ).map(([px, label]) => (
                          <button
                            key={px}
                            type="button"
                            disabled={machineRole === "client"}
                            className={
                              (layout.edgeCornerDeadzonePx ?? 20) === px ? "active" : ""
                            }
                            onClick={() => setEdgeCornerDeadzonePx(px)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div
                      className={`settings-group-row settings-group-row-toggle ${
                        machineRole === "client" ? "settings-row-disabled" : ""
                      }`}
                    >
                      <div className="settings-row-label">
                        <strong>
                          {language === "cn"
                            ? "全屏应用时自动暂停跨屏"
                            : "Pause Crossing in Fullscreen Apps"}
                        </strong>
                        <span>
                          {language === "cn"
                            ? "本机全屏玩游戏或全屏看视频时自动锁定边缘，防止滑出屏幕"
                            : "Automatically block edge crossing while using a fullscreen app"}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="ios-pill-switch"
                        disabled={machineRole === "client"}
                        aria-pressed={Boolean(layout.autoPauseFullscreen)}
                        onClick={() =>
                          setAutoPauseFullscreen(!layout.autoPauseFullscreen)
                        }
                      />
                    </div>

                    <div
                      className={`settings-group-row settings-group-row-toggle ${
                        machineRole === "client" ? "settings-row-disabled" : ""
                      }`}
                    >
                      <div className="settings-row-label">
                        <strong>{ui.settings.lockSync}</strong>
                        <span>{ui.settings.lockSyncCopy}</span>
                      </div>
                      <button
                        type="button"
                        className="ios-pill-switch"
                        disabled={machineRole === "client"}
                        aria-pressed={Boolean(layout.lockSync)}
                        aria-label={ui.settings.lockSync}
                        onClick={() => setLockSync(!layout.lockSync)}
                      />
                    </div>
                  </div>
                </section>

                <section className="settings-section">
                  <h3 className="settings-section-title">
                    {language === "cn"
                      ? "同步、文件传输与隔空投送"
                      : "Sync, Transfers & AirDrop"}
                  </h3>
                  <div className="settings-group-card">
                    <div className="settings-group-row settings-group-row-toggle">
                      <div className="settings-row-label">
                        <strong>{ui.settings.clipboard}</strong>
                        <span>{ui.settings.clipboardCopy}</span>
                      </div>
                      <button
                        type="button"
                        className="ios-pill-switch"
                        aria-pressed={layout.clipboardSync}
                        aria-label={ui.settings.clipboard}
                        onClick={() => setClipboardSync(!layout.clipboardSync)}
                      />
                    </div>

                    <div className="settings-group-row settings-group-row-toggle">
                      <div className="settings-row-label">
                        <strong>{ui.settings.fileTransfer}</strong>
                        <span>{ui.settings.fileTransferCopy}</span>
                      </div>
                      <button
                        type="button"
                        className="ios-pill-switch"
                        aria-pressed={layout.fileTransferEnabled}
                        aria-label={ui.settings.fileTransfer}
                        onClick={() =>
                          setFileTransferEnabled(!layout.fileTransferEnabled)
                        }
                      />
                    </div>

                    {localPlatform.includes("mac") ? (
                      <div
                        className={`settings-group-row ${
                          machineRole === "client" ? "settings-row-disabled" : ""
                        }`}
                      >
                        <div className="settings-row-label">
                          <strong>{ui.settings.airdropRelay}</strong>
                          <span>{ui.settings.airdropRelayCopy}</span>
                        </div>
                        <div
                          className="segmented-control"
                          role="group"
                          aria-label={ui.settings.airdropRelay}
                        >
                          {(
                            [
                              ["auto", ui.settings.airdropRelayAuto],
                              ["always", ui.settings.airdropRelayAlways],
                              ["never", ui.settings.airdropRelayNever],
                            ] as const
                          ).map(([mode, label]) => (
                            <button
                              key={mode}
                              type="button"
                              disabled={machineRole === "client"}
                              className={
                                (layout.airdropRelay ?? "auto") === mode
                                  ? "active"
                                  : ""
                              }
                              aria-pressed={(layout.airdropRelay ?? "auto") === mode}
                              onClick={() => setAirdropRelay(mode)}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {layout.fileTransferEnabled ? (
                      <div className="settings-group-row">
                        <div className="settings-row-label">
                          <strong>{ui.settings.transfersCleanup}</strong>
                          <span>{ui.settings.transfersCleanupCopy}</span>
                        </div>
                        <div
                          className="segmented-control"
                          role="group"
                          aria-label={ui.settings.transfersCleanup}
                        >
                          {(
                            [
                              [0, ui.settings.transfersCleanupOff],
                              [1, ui.settings.transfersCleanupDay],
                              [7, ui.settings.transfersCleanupWeek],
                              [30, ui.settings.transfersCleanupMonth],
                            ] as const
                          ).map(([days, label]) => (
                            <button
                              key={days}
                              type="button"
                              className={
                                (layout.transfersCleanupDays ?? 0) === days
                                  ? "active"
                                  : ""
                              }
                              aria-pressed={
                                (layout.transfersCleanupDays ?? 0) === days
                              }
                              onClick={() => setTransfersCleanupDays(days)}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {machineRole === "client" ? (
                      <div className="settings-group-row">
                        <div className="settings-row-label">
                          <strong>{ui.settings.pairedWith}</strong>
                          <span>
                            {layout.pairedControllers.length > 0
                              ? layout.pairedControllers
                                  .map(
                                    (controller) =>
                                      controller.name ||
                                      controller.ip ||
                                      controller.id,
                                  )
                                  .join("、")
                              : ui.settings.notPaired}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="secondary-button compact-button danger-button"
                          disabled={layout.pairedControllers.length === 0}
                          onClick={() => void handleResetPairing()}
                        >
                          {ui.settings.resetPairing}
                        </button>
                      </div>
                    ) : null}
                  </div>
                </section>

                <section className="settings-section">
                  <div className="settings-section-head">
                    <h3 className="settings-section-title">
                      {language === "cn"
                        ? "远程连接与 WebRTC NAT 穿透（STUN / TURN / WSS）"
                        : "Remote Desktop & WebRTC NAT Traversal"}
                    </h3>
                  </div>
                  <div className="settings-group-card">
                    <div className="settings-group-block" style={{ display: "grid", gap: 8 }}>
                      <div className="settings-row-label">
                        <strong>
                          {language === "cn" ? "自建 WSS 信令服务器（可选）" : "WSS Signaling URL"}
                        </strong>
                        <span>
                          {language === "cn"
                            ? "支持类似 CrossDesk / RustDesk 的 9 位识别码跨网直连，例如 wss://signal.example.com/ws"
                            : "Optional WSS signaling server for 9-digit device ID dialing."}
                        </span>
                      </div>
                      <input
                        value={layout.remoteAccess?.signalingUrl ?? ""}
                        onChange={(e) => {
                          const v = e.target.value;
                          updateLayout((current) => ({
                            ...current,
                            remoteAccess: {
                              ...(current.remoteAccess ?? defaultLayout.remoteAccess!),
                              signalingUrl: v,
                            },
                          }));
                        }}
                        placeholder="wss://signal.example.com/ws"
                      />
                    </div>

                    <div className="settings-group-block" style={{ display: "grid", gap: 8 }}>
                      <div className="settings-row-label">
                        <strong>STUN Servers</strong>
                        <span>
                          {language === "cn"
                            ? "逗号分隔的 STUN 地址，用于 UDP 打洞获取公网映射地址。"
                            : "Comma-separated STUN URLs for NAT hole punching."}
                        </span>
                      </div>
                      <input
                        value={(layout.remoteAccess?.stunServers ?? defaultLayout.remoteAccess!.stunServers).join(", ")}
                        onChange={(e) => {
                          const list = e.target.value
                            .split(",")
                            .map((s) => s.trim())
                            .filter(Boolean);
                          updateLayout((current) => ({
                            ...current,
                            remoteAccess: {
                              ...(current.remoteAccess ?? defaultLayout.remoteAccess!),
                              stunServers: list,
                            },
                          }));
                        }}
                        placeholder="stun:stun.l.google.com:19302, stun:stun.cloudflare.com:3478"
                      />
                    </div>

                    <div className="settings-group-block" style={{ display: "grid", gap: 8 }}>
                      <div className="settings-row-label">
                        <strong>{language === "cn" ? "TURN 中继服务器（Coturn，可选）" : "TURN Relay Server (Optional)"}</strong>
                        <span>
                          {language === "cn"
                            ? "对称型 NAT 打洞失败时自动回退中继转发，格式如 turn:your-vps:3478"
                            : "Fallback Coturn relay URL when strict NAT blocks direct P2P."}
                        </span>
                      </div>
                      <div className="devices-manual-form">
                        <input
                          value={layout.remoteAccess?.turnUrl ?? ""}
                          onChange={(e) => {
                            const v = e.target.value;
                            updateLayout((current) => ({
                              ...current,
                              remoteAccess: {
                                ...(current.remoteAccess ?? defaultLayout.remoteAccess!),
                                turnUrl: v,
                              },
                            }));
                          }}
                          placeholder="turn:your-vps:3478"
                        />
                        <input
                          value={layout.remoteAccess?.turnUsername ?? ""}
                          onChange={(e) => {
                            const v = e.target.value;
                            updateLayout((current) => ({
                              ...current,
                              remoteAccess: {
                                ...(current.remoteAccess ?? defaultLayout.remoteAccess!),
                                turnUsername: v,
                              },
                            }));
                          }}
                          placeholder={language === "cn" ? "TURN 用户名" : "TURN username"}
                        />
                        <input
                          type="password"
                          value={layout.remoteAccess?.turnPassword ?? ""}
                          onChange={(e) => {
                            const v = e.target.value;
                            updateLayout((current) => ({
                              ...current,
                              remoteAccess: {
                                ...(current.remoteAccess ?? defaultLayout.remoteAccess!),
                                turnPassword: v,
                              },
                            }));
                          }}
                          placeholder={language === "cn" ? "TURN 凭证" : "TURN credential"}
                        />
                      </div>
                    </div>
                  </div>
                </section>
              </div>
            ) : null}

            {settingsCategory === "shortcuts" ? (
              <div className="settings-cat-grid">
                <section className="settings-section">
                  <div className="settings-section-head">
                    <h3 className="settings-section-title">
                      {language === "cn" ? "控制快捷键" : "Control Shortcuts"}
                    </h3>
                    {machineRole === "server" &&
                    (layout.edgeSwitchHotkey !== defaultLayout.edgeSwitchHotkey ||
                      layout.screenSwitchHotkeys.left !==
                        defaultLayout.screenSwitchHotkeys.left ||
                      layout.screenSwitchHotkeys.right !==
                        defaultLayout.screenSwitchHotkeys.right ||
                      layout.screenSwitchHotkeys.up !==
                        defaultLayout.screenSwitchHotkeys.up ||
                      layout.screenSwitchHotkeys.down !==
                        defaultLayout.screenSwitchHotkeys.down) ? (
                      <button
                        type="button"
                        className="settings-link-action"
                        onClick={() =>
                          updateLayout((current) => ({
                            ...current,
                            edgeSwitchHotkey: defaultLayout.edgeSwitchHotkey,
                            screenSwitchHotkeys: {
                              ...defaultLayout.screenSwitchHotkeys,
                            },
                          }))
                        }
                      >
                        {language === "cn" ? "恢复默认快捷键" : "Reset defaults"}
                      </button>
                    ) : null}
                  </div>
                  <div className="settings-group-card">
                    <div
                      className={`settings-group-row ${
                        machineRole === "client" ? "settings-row-disabled" : ""
                      }`}
                    >
                      <div className="settings-row-label">
                        <strong>{ui.settings.edgeSwitchHotkey}</strong>
                        <span>{ui.settings.edgeSwitchHotkeyCopy}</span>
                      </div>
                      <div className="shortcut-recorder-wrap">
                        <button
                          type="button"
                          ref={edgeSwitchHotkeyButtonRef}
                          disabled={machineRole === "client"}
                          className={`hotkey-recorder-button uu-recorder-pill ${
                            isCapturingEdgeSwitchHotkey ? "recording" : ""
                          }`}
                          aria-pressed={isCapturingEdgeSwitchHotkey}
                          onClick={() =>
                            setIsCapturingEdgeSwitchHotkey(
                              (recording) => !recording,
                            )
                          }
                        >
                          {isCapturingEdgeSwitchHotkey
                            ? ui.settings.edgeSwitchHotkeyRecording
                            : renderHotkeyTags(
                                formatEdgeSwitchHotkeyForDisplay(
                                  layout.edgeSwitchHotkey,
                                  metaKeyLabel,
                                ),
                                localPlatform,
                                language,
                              )}
                        </button>
                        {machineRole === "server" &&
                        layout.edgeSwitchHotkey !== "disabled" ? (
                          <button
                            type="button"
                            className="shortcut-clear-button"
                            title={language === "cn" ? "清空快捷键" : "Clear shortcut"}
                            aria-label={language === "cn" ? "清空快捷键" : "Clear shortcut"}
                            onClick={() => {
                              setIsCapturingEdgeSwitchHotkey(false);
                              setEdgeSwitchHotkey("disabled");
                            }}
                          >
                            <WindowCloseIcon />
                          </button>
                        ) : null}
                      </div>
                    </div>

                    <div
                      className={`settings-group-row settings-group-row-stack ${
                        machineRole === "client" ? "settings-row-disabled" : ""
                      }`}
                    >
                      <div className="settings-row-label">
                        <strong>{ui.settings.screenSwitchTitle}</strong>
                        <span>{ui.settings.screenSwitchCopy}</span>
                      </div>
                      <div className="uu-shortcut-grid">
                        {(
                          [
                            ["left", "←", language === "cn" ? "切到左侧屏幕" : "Switch Left"],
                            ["right", "→", language === "cn" ? "切到右侧屏幕" : "Switch Right"],
                            ["up", "↑", language === "cn" ? "切到上方屏幕" : "Switch Up"],
                            ["down", "↓", language === "cn" ? "切到下方屏幕" : "Switch Down"],
                          ] as const
                        ).map(([dir, glyph, label]) => {
                          const boundValue = layout.screenSwitchHotkeys[dir];
                          const isRecording = capturingDirection === dir;
                          return (
                            <div
                              key={dir}
                              className={`uu-shortcut-cell ${isRecording ? "recording" : ""}`}
                            >
                              <span className="uu-shortcut-action">
                                <span className="uu-shortcut-dir" aria-hidden="true">
                                  {glyph}
                                </span>
                                <span>{label}</span>
                              </span>
                              <div className="shortcut-recorder-wrap">
                                <button
                                  type="button"
                                  disabled={machineRole === "client"}
                                  ref={(el) => {
                                    screenSwitchButtonRefs.current[dir] = el;
                                  }}
                                  className={`hotkey-recorder-button uu-recorder-pill ${
                                    isRecording ? "recording" : ""
                                  }`}
                                  aria-pressed={isRecording}
                                  onClick={() =>
                                    setCapturingDirection((current) =>
                                      current === dir ? null : dir,
                                    )
                                  }
                                >
                                  {isRecording
                                    ? ui.settings.screenSwitchRecording
                                    : renderHotkeyTags(
                                        formatEdgeSwitchHotkeyForDisplay(
                                          boundValue,
                                          metaKeyLabel,
                                        ),
                                        localPlatform,
                                        language,
                                      )}
                                </button>
                                {machineRole === "server" &&
                                boundValue !== "disabled" ? (
                                  <button
                                    type="button"
                                    className="shortcut-clear-button"
                                    title={language === "cn" ? "清空快捷键" : "Clear shortcut"}
                                    aria-label={language === "cn" ? "清空快捷键" : "Clear shortcut"}
                                    onClick={() => {
                                      setCapturingDirection((current) =>
                                        current === dir ? null : current,
                                      );
                                      setScreenSwitchHotkey(dir, "disabled");
                                    }}
                                  >
                                    <WindowCloseIcon />
                                  </button>
                                ) : null}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </section>

                <section className="settings-section">
                  <h3 className="settings-section-title">
                    {language === "cn"
                      ? "按键透传与修饰键映射"
                      : "Shortcut Passthrough & Mapping"}
                  </h3>
                  <div className="settings-group-card">
                    <div
                      className={`settings-group-row settings-group-row-toggle ${
                        machineRole === "client" ? "settings-row-disabled" : ""
                      }`}
                    >
                      <div className="settings-row-label">
                        <strong>
                          {language === "cn"
                            ? "将系统快捷键发往对端"
                            : "Forward System Shortcuts to Remote"}
                        </strong>
                        <span>
                          {language === "cn"
                            ? "关闭后 Cmd+Tab / Alt+Tab / Cmd+Space / Cmd+Q 强制保留在本机"
                            : "When off, Cmd+Tab / Alt+Tab / Spotlight stay on local computer"}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="ios-pill-switch"
                        disabled={machineRole === "client"}
                        aria-pressed={layout.forwardSystemShortcuts ?? true}
                        onClick={() =>
                          setForwardSystemShortcuts(
                            !(layout.forwardSystemShortcuts ?? true),
                          )
                        }
                      />
                    </div>

                    <div
                      className={`settings-group-row settings-group-row-stack ${
                        machineRole === "client" ? "settings-row-disabled" : ""
                      }`}
                    >
                      <div className="card-title-row">
                        <div className="settings-row-label">
                          <strong>
                            {language === "cn"
                              ? "仅本机响应快捷键白名单"
                              : "Local-Only Hotkey Whitelist"}
                          </strong>
                          <span>
                            {language === "cn"
                              ? "即使正在操控远端，按下这些组合键也仅触发本机功能（如截图快捷键）"
                              : "These combinations are never sent remotely even while controlling a peer"}
                          </span>
                        </div>
                        <button
                          type="button"
                          ref={localHotkeyButtonRef}
                          disabled={machineRole === "client"}
                          className={`secondary-button compact-button ${
                            capturingLocalHotkey ? "recording" : ""
                          }`}
                          onClick={() =>
                            setCapturingLocalHotkey((current) => !current)
                          }
                        >
                          {capturingLocalHotkey
                            ? language === "cn"
                              ? "请按下组合键…"
                              : "Press keys…"
                            : language === "cn"
                              ? "+ 录入仅本机按键"
                              : "+ Add Local Key"}
                        </button>
                      </div>
                      {(layout.localOnlyHotkeys ?? []).length > 0 ? (
                        <div className="local-hotkey-chips">
                          {(layout.localOnlyHotkeys ?? []).map((hotkey) => (
                            <span key={hotkey} className="local-hotkey-chip">
                              {renderHotkeyTags(
                                formatEdgeSwitchHotkeyForDisplay(hotkey, metaKeyLabel),
                                localPlatform,
                                language,
                              )}
                              <button
                                type="button"
                                className="shortcut-clear-button"
                                aria-label={`Remove ${hotkey}`}
                                onClick={() => removeLocalOnlyHotkey(hotkey)}
                              >
                                <WindowCloseIcon />
                              </button>
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </div>

                    <div className="settings-group-row settings-group-row-toggle">
                      <div className="settings-row-label">
                        <strong>{ui.settings.modifierTitle}</strong>
                        <span>{ui.settings.modifierCopy}</span>
                      </div>
                      <button
                        type="button"
                        className="ios-pill-switch"
                        aria-pressed={layout.modifierRemap}
                        aria-label={ui.settings.modifierTitle}
                        onClick={() => setModifierRemap(!layout.modifierRemap)}
                      />
                    </div>

                    {layout.modifierRemap ? (
                      <>
                        <button
                          type="button"
                          className="settings-disclosure-row settings-disclosure-subrow"
                          aria-expanded={showModifierDetails}
                          onClick={() => setShowModifierDetails((open) => !open)}
                        >
                          <div className="settings-row-label">
                            <strong>
                              {language === "cn"
                                ? "自定义按键映射"
                                : "Custom Key Mapping"}
                            </strong>
                            <span>
                              {`Ctrl → ${ui.settings.modifierTargets[layout.modifierMap.control]} · Alt → ${ui.settings.modifierTargets[layout.modifierMap.alt]} · ⌘/Win → ${ui.settings.modifierTargets[layout.modifierMap.meta]}`}
                            </span>
                          </div>
                          <span className="settings-disclosure-meta">
                            <span
                              className={`settings-disclosure-chevron ${
                                showModifierDetails ? "open" : ""
                              }`}
                              aria-hidden="true"
                            >
                              ›
                            </span>
                          </span>
                        </button>

                        {showModifierDetails
                          ? (
                              [
                                ["control", ui.settings.modifierRowControl],
                                ["alt", ui.settings.modifierRowAlt],
                                ["meta", ui.settings.modifierRowMeta],
                              ] as [keyof ModifierMap, string][]
                            ).map(([rowKey, rowLabel]) => (
                              <div
                                className="settings-group-row settings-sub-row"
                                key={rowKey}
                              >
                                <div className="settings-row-label">
                                  <strong>{rowLabel}</strong>
                                </div>
                                <div className="segmented-control">
                                  {(
                                    ["control", "alt", "meta", "same"] as ModifierTarget[]
                                  ).map((target) => (
                                    <button
                                      key={target}
                                      type="button"
                                      className={
                                        layout.modifierMap[rowKey] === target
                                          ? "active"
                                          : ""
                                      }
                                      onClick={() =>
                                        setModifierMapTarget(rowKey, target)
                                      }
                                    >
                                      {ui.settings.modifierTargets[target]}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            ))
                          : null}
                      </>
                    ) : null}
                  </div>
                </section>

                <section className="settings-section">
                  <div className="settings-section-head">
                    <h3 className="settings-section-title">
                      {language === "cn"
                        ? "远程连接与 WebRTC NAT 穿透（STUN / TURN / WSS）"
                        : "Remote Desktop & WebRTC NAT Traversal"}
                    </h3>
                  </div>
                  <div className="settings-group-card">
                    <div className="settings-group-block" style={{ display: "grid", gap: 8 }}>
                      <div className="settings-row-label">
                        <strong>
                          {language === "cn" ? "自建 WSS 信令服务器（可选）" : "WSS Signaling URL"}
                        </strong>
                        <span>
                          {language === "cn"
                            ? "支持类似 CrossDesk / RustDesk 的 9 位识别码跨网直连，例如 wss://signal.example.com/ws"
                            : "Optional WSS signaling server for 9-digit device ID dialing."}
                        </span>
                      </div>
                      <input
                        value={layout.remoteAccess?.signalingUrl ?? ""}
                        onChange={(e) => {
                          const v = e.target.value;
                          updateLayout((current) => ({
                            ...current,
                            remoteAccess: {
                              ...(current.remoteAccess ?? defaultLayout.remoteAccess!),
                              signalingUrl: v,
                            },
                          }));
                        }}
                        placeholder="wss://signal.example.com/ws"
                      />
                    </div>

                    <div className="settings-group-block" style={{ display: "grid", gap: 8 }}>
                      <div className="settings-row-label">
                        <strong>STUN Servers</strong>
                        <span>
                          {language === "cn"
                            ? "逗号分隔的 STUN 地址，用于 UDP 打洞获取公网映射地址。"
                            : "Comma-separated STUN URLs for NAT hole punching."}
                        </span>
                      </div>
                      <input
                        value={(layout.remoteAccess?.stunServers ?? defaultLayout.remoteAccess!.stunServers).join(", ")}
                        onChange={(e) => {
                          const list = e.target.value
                            .split(",")
                            .map((s) => s.trim())
                            .filter(Boolean);
                          updateLayout((current) => ({
                            ...current,
                            remoteAccess: {
                              ...(current.remoteAccess ?? defaultLayout.remoteAccess!),
                              stunServers: list,
                            },
                          }));
                        }}
                        placeholder="stun:stun.l.google.com:19302, stun:stun.cloudflare.com:3478"
                      />
                    </div>

                    <div className="settings-group-block" style={{ display: "grid", gap: 8 }}>
                      <div className="settings-row-label">
                        <strong>{language === "cn" ? "TURN 中继服务器（Coturn，可选）" : "TURN Relay Server (Optional)"}</strong>
                        <span>
                          {language === "cn"
                            ? "对称型 NAT 打洞失败时自动回退中继转发，格式如 turn:your-vps:3478"
                            : "Fallback Coturn relay URL when strict NAT blocks direct P2P."}
                        </span>
                      </div>
                      <div className="devices-manual-form">
                        <input
                          value={layout.remoteAccess?.turnUrl ?? ""}
                          onChange={(e) => {
                            const v = e.target.value;
                            updateLayout((current) => ({
                              ...current,
                              remoteAccess: {
                                ...(current.remoteAccess ?? defaultLayout.remoteAccess!),
                                turnUrl: v,
                              },
                            }));
                          }}
                          placeholder="turn:your-vps:3478"
                        />
                        <input
                          value={layout.remoteAccess?.turnUsername ?? ""}
                          onChange={(e) => {
                            const v = e.target.value;
                            updateLayout((current) => ({
                              ...current,
                              remoteAccess: {
                                ...(current.remoteAccess ?? defaultLayout.remoteAccess!),
                                turnUsername: v,
                              },
                            }));
                          }}
                          placeholder={language === "cn" ? "TURN 用户名" : "TURN username"}
                        />
                        <input
                          type="password"
                          value={layout.remoteAccess?.turnPassword ?? ""}
                          onChange={(e) => {
                            const v = e.target.value;
                            updateLayout((current) => ({
                              ...current,
                              remoteAccess: {
                                ...(current.remoteAccess ?? defaultLayout.remoteAccess!),
                                turnPassword: v,
                              },
                            }));
                          }}
                          placeholder={language === "cn" ? "TURN 凭证" : "TURN credential"}
                        />
                      </div>
                    </div>
                  </div>
                </section>
              </div>
            ) : null}

            {settingsCategory === "network" ? (
              <div className="settings-cat-grid">
                {localPlatform.includes("mac") ? (
                  <section className="settings-section">
                    <div className="settings-section-head">
                      <h3 className="settings-section-title">
                        {language === "cn" ? "系统权限" : "System Permissions"}
                      </h3>
                      <span
                        className={`perm-summary-pill ${
                          allMacPermissionsReady
                            ? "ready"
                            : allCoreMacPermissionsReady
                              ? "partial"
                              : "missing"
                        }`}
                      >
                        {allMacPermissionsReady
                          ? language === "cn"
                            ? "全部就绪 ✓"
                            : "All Ready ✓"
                          : language === "cn"
                            ? `待处理 ${missingMacPermissionCount} 项`
                            : `${missingMacPermissionCount} Action Needed`}
                      </span>
                    </div>
                    <div className="settings-group-card">
                      <div className="settings-group-row">
                        <div className="settings-row-label">
                          <strong>
                            {allMacPermissionsReady
                              ? language === "cn"
                                ? "所有系统权限已就绪"
                                : "All System Permissions Granted"
                              : anyMacPendingRestart
                                ? language === "cn"
                                  ? "系统权限待重启生效"
                                  : "Relaunch Needed to Apply Permissions"
                                : allCoreMacPermissionsReady
                                  ? language === "cn"
                                    ? "键鼠权限已就绪 · 仅缺屏幕录制"
                                    : "Input Ready · Screen Recording Missing"
                                  : language === "cn"
                                    ? "需要启用 macOS 系统权限"
                                    : "macOS System Permissions Required"}
                          </strong>
                          <span>
                            {allMacPermissionsReady
                              ? language === "cn"
                                ? "辅助功能、输入监控与屏幕录制均已生效，跨端键鼠与无线副屏可直接使用。"
                                : "Accessibility, Input Monitoring, and Screen Recording are active."
                              : language === "cn"
                                ? "「输入监控」与「屏幕录制」在系统设置中勾选后，需点击右侧「重启应用」才会更新状态；若系统里明明已勾选仍不生效，可点「重置异常授权」清理旧签名记录后重新勾选。"
                                : "After toggling permissions in System Settings, click Relaunch so macOS applies them. If a toggle stays stuck after updating the app, use Reset Grants and re-enable."}
                          </span>
                        </div>
                        <div className="inline-actions">
                          {!allMacPermissionsReady || anyMacPendingRestart ? (
                            <>
                              <button
                                type="button"
                                className="secondary-button compact-button"
                                onClick={() => void handleResetMacosPermissions()}
                              >
                                {language === "cn"
                                  ? "重置异常授权"
                                  : "Reset Grants"}
                              </button>
                              <button
                                type="button"
                                className="primary-button compact-button"
                                onClick={() => void handleRelaunchApp()}
                                disabled={isAppRelaunchPending}
                              >
                                {isAppRelaunchPending
                                  ? ui.common.relaunching
                                  : ui.common.relaunch}
                              </button>
                            </>
                          ) : null}
                        </div>
                      </div>

                      {macPermissionItems.map((item) => (
                        <div
                          key={item.key}
                          className="settings-group-row settings-permission-row"
                        >
                          <div className="settings-row-label">
                            <strong>{item.title}</strong>
                            <span>{item.description}</span>
                          </div>
                          <div className="inline-actions">
                            {item.pendingRestart ? (
                              <>
                                <span className="perm-status-pill pending">
                                  {language === "cn"
                                    ? "已勾选 · 待重启"
                                    : "Restart Required"}
                                </span>
                                <button
                                  type="button"
                                  className="primary-button compact-button"
                                  onClick={() => void handleRelaunchApp()}
                                  disabled={isAppRelaunchPending}
                                >
                                  {isAppRelaunchPending
                                    ? ui.common.relaunching
                                    : ui.common.relaunch}
                                </button>
                              </>
                            ) : item.granted ? (
                              <span className="perm-status-pill ready">
                                {language === "cn" ? "已授权 ✓" : "Granted ✓"}
                              </span>
                            ) : (
                              <>
                                <span className="perm-status-pill missing">
                                  {language === "cn" ? "未授权" : "Not Granted"}
                                </span>
                                <button
                                  type="button"
                                  className="secondary-button compact-button"
                                  onClick={() =>
                                    void handleOpenMacosPermission(item.key)
                                  }
                                >
                                  {language === "cn" ? "去开启 ›" : "Open ›"}
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                ) : null}

                <section className="settings-section">
                  <h3 className="settings-section-title">
                    {ui.settings.transport} · {ui.settings.localInfo}
                  </h3>
                  <div className="settings-group-card">
                    <div className="settings-group-row">
                      <div className="settings-row-label">
                        <strong>{ui.settings.portMode}</strong>
                        <span>{ui.settings.transportCopy}</span>
                      </div>
                      <div className="segmented-control">
                        {(["auto", "fixed"] as TransportPortMode[]).map((mode) => (
                          <button
                            key={mode}
                            type="button"
                            className={
                              layout.transportPortMode === mode ? "active" : ""
                            }
                            onClick={() => setTransportPortMode(mode)}
                          >
                            {mode === "auto"
                              ? ui.settings.autoPort
                              : ui.settings.fixedPort}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="settings-group-row">
                      <div className="settings-row-label">
                        <strong>{ui.settings.portValue}</strong>
                        <span>{ui.settings.portHelp}</span>
                      </div>
                      <input
                        className="settings-number-input"
                        type="number"
                        min="1024"
                        max="65535"
                        key={layout.transportPort}
                        defaultValue={layout.transportPort}
                        placeholder={ui.settings.portPlaceholder}
                        onBlur={(event) => {
                          const raw = event.target.value.trim();
                          const port =
                            raw === ""
                              ? layout.transportPort
                              : normalizePort(Number(raw));
                          event.target.value = String(port);
                          if (port !== layout.transportPort) {
                            setTransportPort(port);
                          }
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.currentTarget.blur();
                          }
                        }}
                      />
                    </div>

                    <div className="settings-group-block">
                      <dl className="settings-kv-grid">
                        <div>
                          <dt>{ui.settings.name}</dt>
                          <dd>{runtime.discovery.localPeer.name}</dd>
                        </div>
                        <div>
                          <dt>{ui.settings.address}</dt>
                          <dd>{runtime.discovery.localPeer.ip}</dd>
                        </div>
                        <div>
                          <dt>{ui.settings.ports}</dt>
                          <dd>
                            UDP {runtime.discovery.port} · QUIC{" "}
                            {runtime.discovery.localPeer.quicPort}
                          </dd>
                        </div>
                        <div>
                          <dt>{ui.settings.activeDevice}</dt>
                          <dd>{activeDevice?.name ?? ui.common.none}</dd>
                        </div>
                        <div>
                          <dt>
                            {ui.settings.privilege}
                            <InfoTip
                              label={ui.settings.privilege}
                              text={ui.settings.privilegeCopy}
                            />
                          </dt>
                          <dd>
                            {runtime.privilege.isElevated
                              ? ui.settings.adminPrivilege
                              : ui.settings.standardPrivilege}
                          </dd>
                        </div>
                        {usesWindowsChrome && machineRole === "client" ? (
                          <div>
                            <dt>{ui.settings.inputServiceTitle}</dt>
                            <dd>{inputServiceStatusLabel}</dd>
                          </div>
                        ) : null}
                      </dl>
                      {runtime.privilege.canElevate || canManageInputService ? (
                        <div className="inline-actions" style={{ marginTop: 12 }}>
                          {runtime.privilege.canElevate ? (
                            <button
                              type="button"
                              className="primary-button compact-button"
                              onClick={() => void handleRestartAsAdmin()}
                              disabled={isAdminRestartPending}
                            >
                              {isAdminRestartPending
                                ? ui.settings.adminRestarting
                                : ui.settings.restartAsAdmin}
                            </button>
                          ) : null}
                          {canManageInputService ? (
                            <button
                              type="button"
                              className="primary-button compact-button"
                              onClick={() => setInputServiceAction("install")}
                              disabled={isInputServicePending}
                            >
                              {isInputServicePending
                                ? ui.common.pending
                                : inputServiceInstalled
                                  ? ui.settings.reinstallInputService
                                  : ui.settings.installInputService}
                            </button>
                          ) : null}
                          {canManageInputService && runtime.inputService.installed ? (
                            <button
                              type="button"
                              className="secondary-button compact-button danger-button"
                              onClick={() => setInputServiceAction("uninstall")}
                              disabled={isInputServicePending}
                            >
                              {ui.settings.uninstallInputService}
                            </button>
                          ) : null}
                          {canManageInputService ? (
                            <button
                              type="button"
                              className="secondary-button compact-button"
                              onClick={() => void refreshInputService()}
                              disabled={isInputServicePending}
                            >
                              {ui.common.refresh}
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  </div>
                </section>

                <section className="settings-section">
                  <h3 className="settings-section-title">
                    {ui.settings.diagnostics} · {ui.settings.performance}
                  </h3>
                  <div className="settings-group-card">
                    <div className="settings-group-row settings-group-row-toggle">
                      <div className="settings-row-label">
                        <strong>{ui.settings.performance}</strong>
                        <span>{ui.settings.performanceCopy}</span>
                      </div>
                      <button
                        type="button"
                        className="ios-pill-switch"
                        aria-pressed={layout.performanceMonitor}
                        aria-label={ui.settings.performance}
                        onClick={() =>
                          setPerformanceMonitor(!layout.performanceMonitor)
                        }
                      />
                    </div>

                    {layout.performanceMonitor ? (
                      <div className="settings-group-block">
                        <div
                          className="performance-chart"
                          aria-label={ui.settings.performance}
                        >
                          {performanceSamples.length > 0 ? (
                            performanceSamples.map((sample) => (
                              <span
                                key={sample.timestampMs}
                                style={{
                                  height: `${Math.max(6, Math.min(100, sample.appCpuPercent))}%`,
                                }}
                              />
                            ))
                          ) : (
                            <em>{ui.settings.noSamples}</em>
                          )}
                        </div>
                        <dl className="runtime-meta" style={{ marginTop: 10 }}>
                          <div>
                            <dt>{ui.settings.cpu}</dt>
                            <dd>
                              {formatPercent(
                                performanceSamples.at(-1)?.appCpuPercent,
                              )}
                            </dd>
                          </div>
                          <div>
                            <dt>{ui.settings.memory}</dt>
                            <dd>{formatMemory(performanceSamples.at(-1))}</dd>
                          </div>
                          <div>
                            <dt>{ui.settings.packets}</dt>
                            <dd>{formatPacketRate(performanceSamples)}</dd>
                          </div>
                          <div>
                            <dt>{ui.settings.inputRate}</dt>
                            <dd>{formatInputRate(performanceSamples)}</dd>
                          </div>
                          <div>
                            <dt>{ui.settings.clipboardPackets}</dt>
                            <dd>
                              {performanceSamples.at(-1)?.clipboardPackets ?? "--"}
                            </dd>
                          </div>
                        </dl>
                      </div>
                    ) : null}

                    <button
                      type="button"
                      className="settings-disclosure-row"
                      aria-expanded={showDiagnostics}
                      onClick={() => setShowDiagnostics((open) => !open)}
                    >
                      <div className="settings-row-label">
                        <strong>{ui.settings.diagnosticsTitle}</strong>
                        <span>{ui.settings.diagnosticsCopy}</span>
                      </div>
                      <span className="settings-disclosure-meta">
                        <span className="settings-disclosure-pill">
                          {diagnosticInfo?.peerCount ?? lanPeers.length}
                        </span>
                        <span
                          className={`settings-disclosure-chevron ${
                            showDiagnostics ? "open" : ""
                          }`}
                          aria-hidden="true"
                        >
                          ›
                        </span>
                      </span>
                    </button>

                    {showDiagnostics ? (
                      <div className="settings-group-block">
                        <div className="card-title-row">
                          <span className="settings-subhead">
                            {ui.settings.diagnostics}
                          </span>
                          <button
                            type="button"
                            className="secondary-button compact-button"
                            onClick={() => void refreshDiagnostics()}
                            disabled={isDiagnosticPending}
                          >
                            {isDiagnosticPending
                              ? ui.common.refreshing
                              : ui.common.refresh}
                          </button>
                        </div>
                        <dl className="settings-kv-grid">
                          <div>
                            <dt>{ui.settings.peers}</dt>
                            <dd>{diagnosticInfo?.peerCount ?? lanPeers.length}</dd>
                          </div>
                          <div>
                            <dt>{ui.settings.logDirectory}</dt>
                            <dd className="diagnostic-path">
                              {diagnosticInfo?.logDir || "--"}
                            </dd>
                          </div>
                        </dl>
                        <div className="inline-actions" style={{ marginTop: 12 }}>
                          <button
                            type="button"
                            className="secondary-button compact-button"
                            onClick={() => void copyDiagnostics()}
                            disabled={isDiagnosticPending}
                          >
                            {ui.settings.copyDiagnostics}
                          </button>
                          <button
                            type="button"
                            className="secondary-button compact-button"
                            onClick={() => void handleOpenLogDirectory()}
                            disabled={isDiagnosticPending || !isTauri()}
                          >
                            {ui.settings.openLogDirectory}
                          </button>
                          {machineRole === "server" || machineRole === "client" ? (
                            <button
                              type="button"
                              className="secondary-button compact-button"
                              onClick={() => void handleFetchClientLog()}
                              disabled={isDiagnosticPending || !isTauri()}
                            >
                              {machineRole === "client"
                                ? ui.settings.fetchServerLog
                                : ui.settings.fetchClientLog}
                            </button>
                          ) : null}
                        </div>
                        {diagnosticMessage ? (
                          <p
                            className="muted-copy diagnostic-message"
                            style={{ marginTop: 10 }}
                          >
                            {diagnosticMessage}
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </section>

                <section className="settings-section">
                  <div className="settings-section-head">
                    <h3 className="settings-section-title">
                      {language === "cn"
                        ? "远程连接与 WebRTC NAT 穿透（STUN / TURN / WSS）"
                        : "Remote Desktop & WebRTC NAT Traversal"}
                    </h3>
                  </div>
                  <div className="settings-group-card">
                    <div className="settings-group-block" style={{ display: "grid", gap: 8 }}>
                      <div className="settings-row-label">
                        <strong>
                          {language === "cn" ? "自建 WSS 信令服务器（可选）" : "WSS Signaling URL"}
                        </strong>
                        <span>
                          {language === "cn"
                            ? "支持类似 CrossDesk / RustDesk 的 9 位识别码跨网直连，例如 wss://signal.example.com/ws"
                            : "Optional WSS signaling server for 9-digit device ID dialing."}
                        </span>
                      </div>
                      <input
                        value={layout.remoteAccess?.signalingUrl ?? ""}
                        onChange={(e) => {
                          const v = e.target.value;
                          updateLayout((current) => ({
                            ...current,
                            remoteAccess: {
                              ...(current.remoteAccess ?? defaultLayout.remoteAccess!),
                              signalingUrl: v,
                            },
                          }));
                        }}
                        placeholder="wss://signal.example.com/ws"
                      />
                    </div>

                    <div className="settings-group-block" style={{ display: "grid", gap: 8 }}>
                      <div className="settings-row-label">
                        <strong>STUN Servers</strong>
                        <span>
                          {language === "cn"
                            ? "逗号分隔的 STUN 地址，用于 UDP 打洞获取公网映射地址。"
                            : "Comma-separated STUN URLs for NAT hole punching."}
                        </span>
                      </div>
                      <input
                        value={(layout.remoteAccess?.stunServers ?? defaultLayout.remoteAccess!.stunServers).join(", ")}
                        onChange={(e) => {
                          const list = e.target.value
                            .split(",")
                            .map((s) => s.trim())
                            .filter(Boolean);
                          updateLayout((current) => ({
                            ...current,
                            remoteAccess: {
                              ...(current.remoteAccess ?? defaultLayout.remoteAccess!),
                              stunServers: list,
                            },
                          }));
                        }}
                        placeholder="stun:stun.l.google.com:19302, stun:stun.cloudflare.com:3478"
                      />
                    </div>

                    <div className="settings-group-block" style={{ display: "grid", gap: 8 }}>
                      <div className="settings-row-label">
                        <strong>{language === "cn" ? "TURN 中继服务器（Coturn，可选）" : "TURN Relay Server (Optional)"}</strong>
                        <span>
                          {language === "cn"
                            ? "对称型 NAT 打洞失败时自动回退中继转发，格式如 turn:your-vps:3478"
                            : "Fallback Coturn relay URL when strict NAT blocks direct P2P."}
                        </span>
                      </div>
                      <div className="devices-manual-form">
                        <input
                          value={layout.remoteAccess?.turnUrl ?? ""}
                          onChange={(e) => {
                            const v = e.target.value;
                            updateLayout((current) => ({
                              ...current,
                              remoteAccess: {
                                ...(current.remoteAccess ?? defaultLayout.remoteAccess!),
                                turnUrl: v,
                              },
                            }));
                          }}
                          placeholder="turn:your-vps:3478"
                        />
                        <input
                          value={layout.remoteAccess?.turnUsername ?? ""}
                          onChange={(e) => {
                            const v = e.target.value;
                            updateLayout((current) => ({
                              ...current,
                              remoteAccess: {
                                ...(current.remoteAccess ?? defaultLayout.remoteAccess!),
                                turnUsername: v,
                              },
                            }));
                          }}
                          placeholder={language === "cn" ? "TURN 用户名" : "TURN username"}
                        />
                        <input
                          type="password"
                          value={layout.remoteAccess?.turnPassword ?? ""}
                          onChange={(e) => {
                            const v = e.target.value;
                            updateLayout((current) => ({
                              ...current,
                              remoteAccess: {
                                ...(current.remoteAccess ?? defaultLayout.remoteAccess!),
                                turnPassword: v,
                              },
                            }));
                          }}
                          placeholder={language === "cn" ? "TURN 凭证" : "TURN credential"}
                        />
                      </div>
                    </div>
                  </div>
                </section>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}
          </div>
        </div>
      </div>

      {editingDevice ? <DeviceSettingsModal key={editingDevice.id} device={editingDevice} language={language}
        onClose={() => setEditingDevice(null)}
        onSave={(pointerSpeed, scrollSpeed, invertScroll, macAddress) => saveModalLayout(current => {
          if (!current.devices.some(device => device.id === editingDevice.id)) throw new Error(language === "cn" ? "设备已移除。" : "Device no longer available.");
          return { ...current, devices: current.devices.map(device => device.id === editingDevice.id ? { ...device, pointerSpeed, scrollSpeed, invertScroll, macAddress } : device) };
        })}
        onRepair={() => { setEditingDevice(null); void handleRepairDevice(editingDevice); }}
        onRemove={() => { handleRemoveDevice(editingDevice.id); setEditingDevice(null); }}
      /> : null}

      {serverPairing ? (
        <div className="pairing-modal-backdrop" role="presentation">
          <form className="pairing-modal" onSubmit={confirmPairing}>
            <div>
              <p className="eyebrow">{ui.devices.pairingEyebrow}</p>
              <h2>{ui.devices.serverPairingTitle}</h2>
              <p>
                {ui.devices.serverPairingCopy} {serverPairing.peer.name} ·{" "}
                {serverPairing.peer.ip || serverPairing.peer.host}
              </p>
            </div>
            <input
              className="pairing-code-input"
              value={serverPairingCode}
              aria-invalid={serverPairingError ? "true" : undefined}
              aria-describedby={
                serverPairingError ? "server-pairing-error" : undefined
              }
              onChange={(event) => {
                if (serverPairingError) {
                  setServerPairingError(null);
                }
                setServerPairingCode(
                  event.target.value.replace(/\D/g, "").slice(0, 6),
                );
              }}
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder={ui.devices.pairingCodePlaceholder}
              autoFocus
            />
            {serverPairingError ? (
              <p
                id="server-pairing-error"
                className="pairing-inline-error"
                role="alert"
              >
                {serverPairingError}
              </p>
            ) : null}
            <div className="pairing-actions">
              <button
                type="button"
                className="secondary-button"
                onClick={() => {
                  setServerPairing(null);
                  setServerPairingCode("");
                  setServerPairingError(null);
                }}
                disabled={isPairingDevice}
              >
                {ui.common.cancel}
              </button>
              <button
                type="submit"
                className="primary-button"
                disabled={isPairingDevice || serverPairingCode.length < 6}
              >
                {isPairingDevice
                  ? ui.common.connecting
                  : ui.devices.confirmPairing}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {machineRole === "client" && runtime.pairing.state === "requested" ? (
        <div className="pairing-modal-backdrop" role="presentation">
          <div className="pairing-modal pairing-modal-client">
            <button
              type="button"
              className="pairing-close-button"
              onClick={dismissClientPairing}
              disabled={isDismissingPairing}
              title={ui.devices.closePairing}
              aria-label={ui.devices.closePairing}
            >
              <WindowCloseIcon />
            </button>
            <div>
              <p className="eyebrow">{ui.devices.pairingEyebrow}</p>
              <h2>{ui.devices.clientPairingTitle}</h2>
              <p>
                {runtime.pairing.requesterName || ui.roles.server} ·{" "}
                {runtime.pairing.requesterIp}
              </p>
            </div>
            <strong className="pairing-code-display">
              {runtime.pairing.code}
            </strong>
            <p>{ui.devices.clientPairingCopy}</p>
            <div className="pairing-actions">
              <button
                type="button"
                className="secondary-button"
                onClick={dismissClientPairing}
                disabled={isDismissingPairing}
              >
                {isDismissingPairing
                  ? ui.devices.dismissingPairing
                  : ui.devices.dismissPairing}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {isScanningLan ? (
        <div className="scan-modal-backdrop" role="presentation">
          <div className="scan-modal">
            <div className="scan-modal-spinner" aria-hidden="true" />
            <strong className="scan-modal-title">
              {ui.devices.scanningTitle}
            </strong>
            <p className="muted-copy">{ui.devices.scanningCopy}</p>
            {scanCountdown > 0 ? (
              <span className="scan-modal-countdown">{scanCountdown}s</span>
            ) : null}
          </div>
        </div>
      ) : null}

      {activeViewerSession ? (
        <RemoteDesktopViewer
          session={activeViewerSession}
          language={language}
          onClose={() => {
            setActiveViewerSession(null);
            void stopRemoteDesktopViewer();
          }}
        />
      ) : null}
    </main>
  );
}

function fallbackScreen(): Screen {
  return {
    id: "fallback",
    deviceId: "fallback",
    name: "Fallback",
    x: 0,
    y: 0,
    width: 1,
    height: 1,
    scale: 1,
    isPrimary: true,
  };
}

function getSystemTheme(): Exclude<ThemeMode, "system"> {
  if (window.matchMedia("(prefers-color-scheme: dark)").matches) {
    return "dark";
  }

  if (window.matchMedia("(prefers-color-scheme: light)").matches) {
    return "light";
  }

  return "dark";
}

function resolveTheme(
  themeMode: ThemeMode,
  systemTheme: Exclude<ThemeMode, "system">,
) {
  if (themeMode !== "system") {
    return themeMode;
  }

  return systemTheme;
}

function formatPercent(value?: number) {
  return typeof value === "number" ? `${Math.round(value)}%` : "--";
}

function formatMemory(sample?: PerformanceSample) {
  if (!sample) {
    return "--";
  }

  return `${Math.round(sample.appMemoryMb)} MB`;
}

function formatPacketRate(samples: PerformanceSample[]) {
  return formatCounterRate(samples, (sample) => sample.transportPackets, "/s");
}

function formatInputRate(samples: PerformanceSample[]) {
  return formatCounterRate(samples, (sample) => sample.inputEvents, "/s");
}

function formatCounterRate(
  samples: PerformanceSample[],
  pick: (sample: PerformanceSample) => number,
  suffix: string,
) {
  if (samples.length < 2) {
    return "--";
  }

  const previous = samples[samples.length - 2];
  const current = samples[samples.length - 1];
  const elapsedSeconds = Math.max(
    (current.timestampMs - previous.timestampMs) / 1000,
    0.001,
  );
  const rate = Math.max(0, (pick(current) - pick(previous)) / elapsedSeconds);

  return `${rate.toFixed(rate >= 10 ? 0 : 1)}${suffix}`;
}

function normalizePort(value: number) {
  if (!Number.isFinite(value)) {
    return 47833;
  }

  return Math.round(Math.min(65535, Math.max(1024, value)));
}

function normalizeEdgeSwitchHotkeyInput(value: string) {
  const normalized = value.trim().toLowerCase().replace(/\s+/g, "");
  return normalized.length === 0 ? "alt+shift+k" : normalized;
}

function renderHotkeyTags(
  displayHotkey: string,
  platform = "",
  language: AppLanguage = "cn",
) {
  if (displayHotkey.trim().toLowerCase() === "disabled") {
    return (
      <span className="hotkey-unset">
        {language === "cn" ? "点击设置" : "Click to set"}
      </span>
    );
  }

  const parts = displayHotkey
    .split("+")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  return (
    <span className="hotkey-tag-list">
      {parts.map((part, index) => (
        <span className="hotkey-tag-group" key={`${part}-${index}`}>
          {index > 0 ? <span className="hotkey-plus">+</span> : null}
          <span className="hotkey-tag">{hotkeyTagLabel(part, platform)}</span>
        </span>
      ))}
    </span>
  );
}

function hotkeyTagLabel(part: string, platform: string) {
  const useTextModifiers = prefersTextHotkeyModifiers(platform);

  switch (part.toLowerCase()) {
    case "command":
    case "cmd":
    case "meta":
      return useTextModifiers ? "Meta" : "⌘";
    case "shift":
      return useTextModifiers ? "Shift" : "⇧";
    case "alt":
    case "option":
      return useTextModifiers ? "Alt" : "⌥";
    case "control":
    case "ctrl":
      return useTextModifiers ? "Ctrl" : "⌃";
    case "win":
    case "windows":
      return "Win";
    case "space":
      return "Space";
    case "enter":
      return "Enter";
    case "escape":
      return "Esc";
    case "up":
      return "↑";
    case "down":
      return "↓";
    case "left":
      return "←";
    case "right":
      return "→";
    case "disabled":
      return "Off";
    default:
      return part.toUpperCase();
  }
}

function prefersTextHotkeyModifiers(platform: string) {
  const normalized = platform.toLowerCase();
  return normalized.includes("win") || normalized.includes("linux");
}

function clampZoom(value: number) {
  return Math.min(BOARD_ZOOM_MAX, Math.max(BOARD_ZOOM_MIN, value));
}

function formatZoom(value: number) {
  return `${Math.round(value * 100)}%`;
}

function shouldOfferPermissionRelaunch(message: string) {
  return [
    "辅助功能",
    "输入监控",
    "屏幕录制",
    "Accessibility",
    "Input Monitoring",
    "Screen Recording",
    "ScreenCapture",
  ].some((keyword) => message.includes(keyword));
}

function RestartIcon() {
  return (
    <svg className="button-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M20 12a8 8 0 1 1-2.34-5.66L20 8.68M20 4v4.68h-4.68"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </svg>
  );
}

function PlayIcon() {
  return (
    <svg className="runtime-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="currentColor" d="M7 4.5v15L18.8 12 7 4.5Z" />
    </svg>
  );
}

function DownloadIcon() {
  return (
    <svg className="runtime-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="currentColor"
        d="M12 3a1 1 0 0 1 1 1v8.59l2.3-2.3a1 1 0 1 1 1.4 1.42l-4 4a1 1 0 0 1-1.4 0l-4-4a1 1 0 1 1 1.4-1.42l2.3 2.3V4a1 1 0 0 1 1-1Z"
      />
      <path
        fill="currentColor"
        d="M5 18a1 1 0 0 1 1 1v1h12v-1a1 1 0 1 1 2 0v1.2A1.8 1.8 0 0 1 18.2 22H5.8A1.8 1.8 0 0 1 4 20.2V19a1 1 0 0 1 1-1Z"
      />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg className="runtime-icon" viewBox="0 0 24 24" aria-hidden="true">
      <rect width="12" height="12" x="6" y="6" rx="2.4" fill="currentColor" />
    </svg>
  );
}

function WindowMinimizeIcon() {
  return (
    <svg className="window-control-icon" viewBox="0 0 12 12" aria-hidden="true">
      <path d="M2.5 6.5h7" stroke="currentColor" strokeLinecap="round" />
    </svg>
  );
}

function WindowMaximizeIcon() {
  return (
    <svg className="window-control-icon" viewBox="0 0 12 12" aria-hidden="true">
      <rect
        x="3"
        y="3"
        width="6"
        height="6"
        fill="none"
        stroke="currentColor"
      />
    </svg>
  );
}

function WindowCloseIcon() {
  return (
    <svg className="window-control-icon" viewBox="0 0 12 12" aria-hidden="true">
      <path
        d="m3.25 3.25 5.5 5.5m0-5.5-5.5 5.5"
        stroke="currentColor"
        strokeLinecap="round"
      />
    </svg>
  );
}

function SidebarLayoutIcon() {
  return (
    <svg className="sidebar-svg-icon" viewBox="0 0 20 20" aria-hidden="true">
      <rect x="2.5" y="4" width="6.5" height="9.5" rx="1.6" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <rect x="11" y="5.5" width="6.5" height="8" rx="1.6" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M5.75 16.5h8.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function SidebarDevicesIcon() {
  return (
    <svg className="sidebar-svg-icon" viewBox="0 0 20 20" aria-hidden="true">
      <rect x="2.5" y="4" width="11" height="8" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <rect x="14.5" y="6.5" width="3" height="9.5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M5.5 15.5h5.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function SidebarDisplayExtendIcon() {
  return (
    <svg className="sidebar-svg-icon" viewBox="0 0 20 20" aria-hidden="true">
      <rect x="2.5" y="4.5" width="9.5" height="8" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <rect x="13.5" y="6" width="4" height="8.5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M5 15.5h5M8 8.5h7m-2-1.7 2 1.7-2 1.7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function SidebarRemoteDesktopIcon() {
  return (
    <svg className="sidebar-svg-icon" viewBox="0 0 20 20" aria-hidden="true">
      <rect x="2.5" y="3.5" width="15" height="10.5" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M7 16.8h6M10 14v2.8M7.5 8.8l2-2 2.2 2.2 2-2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function SidebarTransfersIcon() {
  return (
    <svg className="sidebar-svg-icon" viewBox="0 0 20 20" aria-hidden="true">
      <path d="M3 6.5a1.5 1.5 0 0 1 1.5-1.5h3.6l1.4 1.6h6A1.5 1.5 0 0 1 17 8.1v6.4a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 14.5V6.5Z" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M10 9.2v4.2m0-4.2-1.8 1.8M10 9.2l1.8 1.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function SidebarSettingsIcon() {
  return (
    <svg className="sidebar-svg-icon" viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="10" cy="10" r="2.7" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M10 3v1.8M10 15.2V17M3 10h1.8M15.2 10H17M5.05 5.05l1.27 1.27M13.68 13.68l1.27 1.27M14.95 5.05l-1.27 1.27M6.32 13.68l-1.27 1.27" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function ZoomOutIcon() {
  return (
    <svg className="zoom-icon" viewBox="0 0 24 24" aria-hidden="true">
      <circle
        cx="10.5"
        cy="10.5"
        r="6.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      />
      <path
        d="M7.5 10.5h6M15.5 15.5 21 21"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="2"
      />
    </svg>
  );
}

function ZoomInIcon() {
  return (
    <svg className="zoom-icon" viewBox="0 0 24 24" aria-hidden="true">
      <circle
        cx="10.5"
        cy="10.5"
        r="6.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      />
      <path
        d="M10.5 7.5v6M7.5 10.5h6M15.5 15.5 21 21"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="2"
      />
    </svg>
  );
}

function screenStatusKind(screen: FlattenedScreen) {
  if (screen.role === "local") {
    return "local";
  }

  return screen.online ? "online" : "offline";
}

// Issue #50: layout units are pixels / scale, so a 2560x1600 panel at 200%
// read as "1280 x 800". Show the panel's real resolution plus its scale.
// Halving before rounding undoes the logical-size rounding at 150%
// (1707 * 1.5 = 2560.5); panel dimensions are even in practice.
function screenResolutionLabel(screen: FlattenedScreen) {
  const scale = screen.scale > 0 ? screen.scale : 1;
  if (scale === 1) {
    return `${screen.width} x ${screen.height}`;
  }
  const pixels = (units: number) => Math.round((units * scale) / 2) * 2;
  return `${pixels(screen.width)} x ${pixels(screen.height)} · ${Math.round(scale * 100)}%`;
}

function screenStatusLabel(
  screen: FlattenedScreen,
  labels: { local: string; online: string; offline: string },
) {
  if (screen.role === "local") {
    return labels.local;
  }

  return screen.online ? labels.online : labels.offline;
}

function applyPeerPresence(layout: LayoutState, peers: LanPeer[]): LayoutState {
  const nextLayout = {
    ...layout,
    devices: layout.devices.map((device) => {
      if (device.role === "local") {
        return {
          ...device,
          online: true,
          inputReady: false,
          transportPort: layout.transportPort,
          quicPort: layout.quicPort,
          protocolVersion: 1,
        };
      }

      const peer = peers.find((candidate) =>
        deviceMatchesPeer(layout, device, candidate),
      );
      if (!peer) {
        return {
          ...device,
          online: false,
          inputReady: false,
        };
      }

      return {
        ...device,
        online: true,
        inputReady: peer.inputReady,
        host: device.source === "manual" ? device.host : peer.ip || peer.host || device.host,
        transportPort: peer.transportPort,
        quicPort: peer.quicPort,
        transportPublicKey: peer.transportPublicKey,
        protocolVersion: peer.protocolVersion,
        platform: normalizePlatform(peer.platform),
      };
    }),
  };

  return nextLayout;
}

function upsertPeerDevice(
  layout: LayoutState,
  peer: LanPeer,
  alias = "",
  manual = false,
): LayoutState {
  const existingIndex = layout.devices.findIndex(
    (device) =>
      device.id === peerDeviceId(peer) ||
      (device.transportPublicKey.trim().length > 0 &&
        device.transportPublicKey === peer.transportPublicKey),
  );
  const existingDevice =
    existingIndex >= 0 ? layout.devices[existingIndex] : undefined;
  const nextDevice = createDeviceFromPeer(layout, peer, alias, existingDevice, manual);
  const devices =
    existingIndex >= 0
      ? layout.devices.map((device, index) =>
          index === existingIndex ? nextDevice : device,
        )
      : [...layout.devices, nextDevice];

  return {
    ...layout,
    devices,
    inputMode: "control",
    activeDeviceId: nextDevice.id,
    selectedScreenId: nextDevice.screens[0]?.id ?? layout.selectedScreenId,
  };
}

function createDeviceFromPeer(
  layout: LayoutState,
  peer: LanPeer,
  alias = "",
  existingDevice?: Device,
  manual = false,
): Device {
  const id = existingDevice?.id ?? peerDeviceId(peer);

  return {
    id,
    name: alias || existingDevice?.name || peer.name,
    platform: normalizePlatform(peer.platform),
    host: !manual && existingDevice?.source === "manual" ? existingDevice.host : peer.ip || peer.host,
    transportPort: peer.transportPort,
    quicPort: peer.quicPort,
    transportPublicKey: peer.transportPublicKey,
    protocolVersion: peer.protocolVersion,
    color: existingDevice?.color ?? nextDeviceColor(layout),
    online: true,
    inputReady: peer.inputReady,
    role: "client",
    source: manual || existingDevice?.source === "manual" ? "manual" : "detected",
    screens: createScreensFromPeer(layout, id, peer.screens, existingDevice),
  };
}

function createScreensFromPeer(
  layout: LayoutState,
  deviceId: string,
  peerScreens: LanPeerScreen[],
  existingDevice?: Device,
): Screen[] {
  if (peerScreens.length === 0) {
    return [];
  }

  const localScreens =
    layout.devices.find((device) => device.role === "local")?.screens ?? [];
  const localBounds = getLayoutBounds(
    localScreens.length > 0 ? localScreens : [fallbackScreen()],
  );
  const layoutScreens = flattenScreens(layout);
  const layoutBounds = getLayoutBounds(
    layoutScreens.length > 0 ? layoutScreens : [fallbackScreen()],
  );
  const peerMinX = Math.min(...peerScreens.map((screen) => screen.x));
  const peerMinY = Math.min(...peerScreens.map((screen) => screen.y));
  const startX = layoutBounds.maxX;

  return peerScreens.map((screen, index) => {
    const id = uniqueScreenId(deviceId, screen, index);
    const existingScreen = existingDevice?.screens.find(
      (candidate) => candidate.id === id,
    );

    return {
      id,
      deviceId,
      name: screen.name || `Display ${index + 1}`,
      x: existingScreen?.x ?? startX + (screen.x - peerMinX),
      y: existingScreen?.y ?? localBounds.minY + (screen.y - peerMinY),
      width: screen.width,
      height: screen.height,
      scale: screen.scale,
      isPrimary: screen.isPrimary,
    };
  });
}

function formatScreenCount(count: number, language: AppLanguage) {
  return language === "en"
    ? `${count} ${count === 1 ? "screen" : "screens"}`
    : `${count} 屏`;
}

function fileTransferTargetIdAtPosition(
  position?: FileDropPosition | null,
  fallbackTargetId?: string | null,
) {
  if (!position) {
    return fallbackTargetId ?? null;
  }

  // wry reports the drop position in physical pixels on Windows and in
  // points on macOS; elementFromPoint takes CSS pixels.
  const ratio = navigator.userAgent.includes("Windows")
    ? window.devicePixelRatio
    : 1;
  const element = document.elementFromPoint(
    position.x / ratio,
    position.y / ratio,
  );
  const target = element?.closest<HTMLElement>("[data-file-transfer-target]");
  return target?.dataset.fileTransferTarget ?? fallbackTargetId ?? null;
}

function preferredPairedControllerId(
  layout: LayoutState,
  peers: LanPeer[],
): string | null {
  if (layout.pairedControllers.length === 0) {
    return null;
  }

  return (
    layout.pairedControllers.find((controller) =>
      peers.some(
        (peer) =>
          peer.id === controller.id ||
          (controller.transportPublicKey.trim().length > 0 &&
            peer.transportPublicKey === controller.transportPublicKey),
      ),
    )?.id ?? layout.pairedControllers[0].id
  );
}

function formatFileTransferSummary(
  summary: { targetName: string; fileCount: number; byteCount: number },
  language: AppLanguage,
) {
  const size = formatFileTransferBytes(summary.byteCount);
  if (language === "en") {
    return `${TEXT.en.devices.fileTransferSent} ${summary.fileCount} ${
      summary.fileCount === 1 ? "file" : "files"
    } to ${summary.targetName} · ${size}`;
  }

  return `${summary.fileCount} 个文件${TEXT.cn.devices.fileTransferSent}到 ${summary.targetName} · ${size}`;
}

function formatFileTransferBytes(bytes: number) {
  const gib = 1024 * 1024 * 1024;
  const mib = 1024 * 1024;
  if (bytes >= gib) {
    return `${(bytes / gib).toFixed(1)} GiB`;
  }
  if (bytes >= mib) {
    return `${(bytes / mib).toFixed(1)} MiB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }
  return `${bytes} B`;
}

function formatTransferProgressMeta(
  transfer: FileTransferProgressEntry,
  language: AppLanguage,
) {
  const base = `${formatFileTransferBytes(transfer.sentBytes)} / ${formatFileTransferBytes(
    transfer.totalBytes,
  )} · ${transfer.targetName}`;
  if (transfer.done || !transfer.speedBytesPerSec || transfer.speedBytesPerSec < 1024) {
    return base;
  }
  const speedText = `${formatFileTransferBytes(transfer.speedBytesPerSec)}/s`;
  const remainingBytes = Math.max(0, transfer.totalBytes - transfer.sentBytes);
  const etaSeconds = Math.ceil(remainingBytes / transfer.speedBytesPerSec);
  if (remainingBytes > 0 && etaSeconds >= 1 && etaSeconds < 86400) {
    const etaText =
      etaSeconds >= 60
        ? `${Math.floor(etaSeconds / 60)}m ${etaSeconds % 60}s`
        : `${etaSeconds}s`;
    return `${base} · ${speedText} (${language === "cn" ? `剩余 ~${etaText}` : `${etaText} left`})`;
  }
  return `${base} · ${speedText}`;
}

function updateStatusLabel(status: UpdateStatus, ui: AppText) {
  switch (status) {
    case "checking":
      return ui.settings.updateChecking;
    case "available":
      return ui.settings.updateAvailable;
    case "current":
      return ui.settings.updateCurrent;
    case "installing":
      return ui.settings.updateInstalling;
    case "error":
      return ui.settings.updateFailed;
    default:
      return ui.settings.updateIdle;
  }
}

function formatUpdaterError(
  error: unknown,
  fallback: string,
  signatureMismatch: string,
  manifestUnavailable: string,
) {
  const message = formatUnknownError(error, fallback);
  if (/could not fetch a valid release json/i.test(message)) {
    return manifestUnavailable;
  }
  return /different key|signature.*key/i.test(message)
    ? signatureMismatch
    : message;
}

function uniqueScreenId(
  deviceId: string,
  screen: LanPeerScreen,
  index: number,
) {
  return `${deviceId}-${sanitizeId(screen.id || screen.name || `display-${index + 1}`)}`;
}

function nextDeviceColor(layout: LayoutState) {
  return DEVICE_COLORS[layout.devices.length % DEVICE_COLORS.length];
}

function peerDeviceId(peer: LanPeer) {
  return sanitizeId(peer.id || peer.name || peer.ip) || "peer-device";
}

function findPeerDevice(layout: LayoutState, peer: LanPeer) {
  return layout.devices.find((device) => deviceMatchesPeer(layout, device, peer));
}

function deviceMatchesPeer(layout: LayoutState, device: Device, peer: LanPeer) {
  if (device.transportPublicKey.trim().length > 0) {
    return device.transportPublicKey === peer.transportPublicKey;
  }
  return (
    device.id === peerDeviceId(peer) ||
    sameClusterHost(layout, device, peer)
  );
}

function sameClusterHost(layout: LayoutState, device: Device, peer: LanPeer) {
  return (
    layout.clusterId.trim().length > 0 &&
    !peer.pairingRequired &&
    peer.clusterId === layout.clusterId &&
    (sameHost(device.host, peer.host) || sameHost(device.host, peer.ip))
  );
}

function sameHost(value: string, host: string) {
  const normalizedHost = host.trim().toLowerCase();
  return (
    normalizedHost.length > 0 &&
    value
      .split("/")
      .map((part) => part.trim().toLowerCase())
      .some((part) => part === normalizedHost)
  );
}

function deviceBadgeStatusClass(device: Device) {
  if (device.role === "local") {
    return "device-badge-local";
  }

  return device.online ? "device-badge-online" : "device-badge-offline";
}

function deviceSourceLabel(device: Device, language: AppLanguage) {
  if (device.role === "local") {
    return TEXT[language].devices.local;
  }

  if (device.source === "detected") {
    return TEXT[language].devices.lan;
  }

  return TEXT[language].devices.manual;
}

function deviceSourceTagClass(device: Device) {
  if (device.role === "local") {
    return "tag-pill-local";
  }

  if (device.source === "detected") {
    return "tag-pill-lan";
  }

  return "tag-pill-manual";
}

function sanitizeId(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function normalizePlatform(platform: string): Platform {
  if (platform === "windows" || platform === "macos") {
    return platform;
  }

  return "unknown";
}

function getBoardMetrics(
  bounds: { width: number; height: number },
  boardSize: { width: number; height: number },
  zoom: number,
): BoardMetrics {
  const maxFitScale = boardSize.width >= 1150 ? 0.28 : 0.2;
  const fitScale = Math.max(
    Math.min(
      (boardSize.width * BOARD_FILL_RATIO) / bounds.width,
      (boardSize.height * BOARD_FILL_RATIO) / bounds.height,
      maxFitScale,
    ),
    0.01,
  );
  const scale = fitScale * clampZoom(zoom);
  const contentWidth = bounds.width * scale;
  const contentHeight = bounds.height * scale;

  return {
    scale,
    offsetX: (boardSize.width - contentWidth) / 2,
    offsetY: (boardSize.height - contentHeight) / 2,
  };
}

export default App;
