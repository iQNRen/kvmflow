import { useEffect, useRef, useState } from "react";
import type { AppLanguage, CapturableDisplay, RemoteViewerSessionInfo } from "./types";

interface RemoteDesktopViewerProps {
  session: RemoteViewerSessionInfo;
  language: AppLanguage;
  onClose: () => void;
}

interface HelloPayload {
  type: "hello";
  engine: string;
  peerName: string;
  platform: string;
  codec: string;
  displays: CapturableDisplay[];
}

interface PongPayload {
  type: "pong";
  sentMs: number;
}

interface StatusPayload {
  type: "status";
  state: string;
  detail?: string;
}

function findH264SpsPps(annexb: Uint8Array): { avcC?: Uint8Array } {
  const nalus: Uint8Array[] = [];
  let i = 0;
  let lastStart = -1;
  while (i < annexb.length) {
    let scLen = 0;
    if (i + 3 < annexb.length && annexb[i] === 0 && annexb[i + 1] === 0 && annexb[i + 2] === 1) {
      scLen = 3;
    } else if (
      i + 4 < annexb.length &&
      annexb[i] === 0 &&
      annexb[i + 1] === 0 &&
      annexb[i + 2] === 0 &&
      annexb[i + 3] === 1
    ) {
      scLen = 4;
    }
    if (scLen > 0) {
      if (lastStart >= 0) {
        nalus.push(annexb.subarray(lastStart, i));
      }
      i += scLen;
      lastStart = i;
    } else {
      i += 1;
    }
  }
  if (lastStart >= 0 && lastStart < annexb.length) {
    nalus.push(annexb.subarray(lastStart));
  }
  const sps = nalus.find((n) => n.length > 0 && (n[0] & 0x1f) === 7);
  const pps = nalus.find((n) => n.length > 0 && (n[0] & 0x1f) === 8);
  if (!sps || !pps || sps.length < 4) {
    return {};
  }
  const avcC = new Uint8Array(11 + sps.length + pps.length);
  avcC[0] = 1;
  avcC[1] = sps[1];
  avcC[2] = sps[2];
  avcC[3] = sps[3];
  avcC[4] = 0xff;
  avcC[5] = 0xe1;
  avcC[6] = (sps.length >> 8) & 0xff;
  avcC[7] = sps.length & 0xff;
  avcC.set(sps, 8);
  const ppsPos = 8 + sps.length;
  avcC[ppsPos] = 1;
  avcC[ppsPos + 1] = (pps.length >> 8) & 0xff;
  avcC[ppsPos + 2] = pps.length & 0xff;
  avcC.set(pps, ppsPos + 3);
  return { avcC };
}

function annexBToAvcc(annexb: Uint8Array): Uint8Array {
  const nalus: Uint8Array[] = [];
  let i = 0;
  let lastStart = -1;
  while (i < annexb.length) {
    let scLen = 0;
    if (i + 3 < annexb.length && annexb[i] === 0 && annexb[i + 1] === 0 && annexb[i + 2] === 1) {
      scLen = 3;
    } else if (
      i + 4 < annexb.length &&
      annexb[i] === 0 &&
      annexb[i + 1] === 0 &&
      annexb[i + 2] === 0 &&
      annexb[i + 3] === 1
    ) {
      scLen = 4;
    }
    if (scLen > 0) {
      if (lastStart >= 0) {
        nalus.push(annexb.subarray(lastStart, i));
      }
      i += scLen;
      lastStart = i;
    } else {
      i += 1;
    }
  }
  if (lastStart >= 0 && lastStart < annexb.length) {
    nalus.push(annexb.subarray(lastStart));
  }
  let total = 0;
  for (const n of nalus) {
    total += 4 + n.length;
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const n of nalus) {
    out[pos] = (n.length >>> 24) & 0xff;
    out[pos + 1] = (n.length >>> 16) & 0xff;
    out[pos + 2] = (n.length >>> 8) & 0xff;
    out[pos + 3] = n.length & 0xff;
    out.set(n, pos + 4);
    pos += 4 + n.length;
  }
  return out;
}

export function RemoteDesktopViewer({
  session,
  language,
  onClose,
}: RemoteDesktopViewerProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const activeButtonRef = useRef<number>(-1);
  const framesInWindowRef = useRef<number>(0);

  const [connState, setConnState] = useState<"connecting" | "connected" | "closed">("connecting");
  const [statusDetail, setStatusDetail] = useState<string>("");
  const [peerName, setPeerName] = useState<string>(session.peerName);
  const [codecLabel, setCodecLabel] = useState<string>(session.codec.toUpperCase());
  const [displays, setDisplays] = useState<CapturableDisplay[]>([]);
  const [selectedDisplayId, setSelectedDisplayId] = useState<number>(0);
  const [resolution, setResolution] = useState<string>("");
  const [fps, setFps] = useState<number>(0);
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [scaleMode, setScaleMode] = useState<"fit" | "actual">("fit");

  useEffect(() => {
    const fpsTimer = window.setInterval(() => {
      setFps(framesInWindowRef.current);
      framesInWindowRef.current = 0;
    }, 1000);
    return () => window.clearInterval(fpsTimer);
  }, []);

  useEffect(() => {
    let closed = false;
    let decoder: VideoDecoder | null = null;
    let decoderConfigured = false;
    let decodingJpeg = false;
    let pendingJpeg: Blob | null = null;

    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d") ?? null;

    const drawJpegBlob = async (blob: Blob) => {
      if (decodingJpeg) {
        pendingJpeg = blob;
        return;
      }
      decodingJpeg = true;
      try {
        const bitmap = await createImageBitmap(blob);
        if (!closed && canvas && ctx) {
          if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            setResolution(`${bitmap.width}×${bitmap.height}`);
          }
          ctx.drawImage(bitmap, 0, 0);
          framesInWindowRef.current += 1;
        }
        bitmap.close();
      } catch {
        // Skip corrupt frame
      } finally {
        decodingJpeg = false;
        if (pendingJpeg && !closed) {
          const next = pendingJpeg;
          pendingJpeg = null;
          void drawJpegBlob(next);
        }
      }
    };

    const ensureH264Decoder = (annexb: Uint8Array) => {
      if (typeof VideoDecoder === "undefined") {
        return false;
      }
      if (!decoder) {
        decoder = new VideoDecoder({
          output: (frame) => {
            if (!closed && canvas && ctx) {
              if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
                canvas.width = frame.displayWidth;
                canvas.height = frame.displayHeight;
                setResolution(`${frame.displayWidth}×${frame.displayHeight}`);
              }
              ctx.drawImage(frame, 0, 0);
              framesInWindowRef.current += 1;
            }
            frame.close();
          },
          error: () => {
            decoderConfigured = false;
          },
        });
      }
      if (!decoderConfigured) {
        const { avcC } = findH264SpsPps(annexb);
        if (!avcC) {
          return false;
        }
        decoder.configure({
          codec: `avc1.${avcC[1].toString(16).padStart(2, "0")}${avcC[2].toString(16).padStart(2, "0")}${avcC[3].toString(16).padStart(2, "0")}`,
          description: avcC,
          optimizeForLatency: true,
        });
        decoderConfigured = true;
      }
      return true;
    };

    const ws = new WebSocket(session.wsUrl);
    ws.binaryType = "arraybuffer";
    wsRef.current = ws;

    const pingTimer = window.setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "ping", sent_ms: Date.now() }));
      }
    }, 2000);

    ws.onopen = () => {
      if (!closed) {
        setConnState("connected");
      }
    };

    ws.onmessage = (event) => {
      if (typeof event.data === "string") {
        try {
          const parsed = JSON.parse(event.data) as HelloPayload | PongPayload | StatusPayload;
          if (parsed.type === "hello") {
            setPeerName(parsed.peerName);
            setCodecLabel(parsed.codec.toUpperCase());
            setDisplays(parsed.displays ?? []);
            const primary = parsed.displays?.find((d) => d.isPrimary) ?? parsed.displays?.[0];
            if (primary) setSelectedDisplayId(primary.id);
          } else if (parsed.type === "pong") {
            const delta = Math.max(1, Date.now() - parsed.sentMs);
            setRttMs(delta);
          } else if (parsed.type === "status" && parsed.state === "closed") {
            setConnState("closed");
            setStatusDetail(parsed.detail ?? "");
          }
        } catch {
          // ignore
        }
        return;
      }

      const buf = new Uint8Array(event.data as ArrayBuffer);
      if (buf.length <= 17) return;
      const tag = buf[0];
      const payload = buf.subarray(17);

      if (tag === 0x01) {
        setCodecLabel("JPEG");
        void drawJpegBlob(new Blob([payload], { type: "image/jpeg" }));
      } else if (tag === 0x02 || tag === 0x03) {
        setCodecLabel("H.264");
        const isKey = tag === 0x02;
        if (!decoderConfigured && !isKey) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "requestKeyframe" }));
          }
          return;
        }
        if (ensureH264Decoder(payload) && decoder && typeof EncodedVideoChunk !== "undefined") {
          try {
            const avcc = annexBToAvcc(payload);
            decoder.decode(
              new EncodedVideoChunk({
                type: isKey ? "key" : "delta",
                timestamp: performance.now() * 1000,
                data: avcc,
              }),
            );
          } catch {
            decoderConfigured = false;
          }
        }
      }
    };

    ws.onclose = () => {
      if (!closed) {
        setConnState("closed");
      }
    };

    return () => {
      closed = true;
      window.clearInterval(pingTimer);
      wsRef.current = null;
      try {
        ws.close();
      } catch {
        // ignore
      }
      try {
        decoder?.close();
      } catch {
        // ignore
      }
    };
  }, [session.wsUrl]);

  const sendInput = (msg: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  };

  const normalizedCoords = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
    };
  };

  const handleToggleFullscreen = () => {
    const el = rootRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void el.requestFullscreen?.();
    }
  };

  return (
    <div
      ref={rootRef}
      className="rd-viewer-overlay"
      tabIndex={0}
      onKeyDown={(event) => {
        if ((event.target as HTMLElement)?.tagName === "SELECT") return;
        event.preventDefault();
        event.stopPropagation();
        sendInput({
          type: "key",
          code: event.code,
          key: event.key,
          down: true,
        });
      }}
      onKeyUp={(event) => {
        if ((event.target as HTMLElement)?.tagName === "SELECT") return;
        event.preventDefault();
        event.stopPropagation();
        sendInput({
          type: "key",
          code: event.code,
          key: event.key,
          down: false,
        });
      }}
    >
      <div className="rd-viewer-toolbar">
        <div className="rd-viewer-brand">
          <span
            className={`rd-viewer-dot ${
              connState === "connected" ? "online" : connState === "closed" ? "error" : ""
            }`}
          />
          <strong>{peerName}</strong>
          <span className="rd-viewer-pill">
            {session.engine === "webrtc" ? "WebRTC P2P" : "QUIC TLS 1.3"} · {codecLabel}
          </span>
          {resolution ? <span className="rd-viewer-stat">{resolution}</span> : null}
          <span className="rd-viewer-stat">{fps} fps</span>
          {rttMs !== null ? <span className="rd-viewer-stat">{rttMs} ms</span> : null}
        </div>

        <div className="rd-viewer-actions">
          {displays.length > 1 ? (
            <select
              className="rd-viewer-select"
              value={selectedDisplayId}
              onChange={(event) => {
                const nextId = Number(event.target.value);
                setSelectedDisplayId(nextId);
                sendInput({ type: "switchDisplay", display_id: nextId });
              }}
            >
              {displays.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} ({d.width}×{d.height})
                </option>
              ))}
            </select>
          ) : null}

          <button
            type="button"
            className="secondary-button compact-button"
            onClick={() => setScaleMode((m) => (m === "fit" ? "actual" : "fit"))}
          >
            {scaleMode === "fit"
              ? language === "cn"
                ? "自适应"
                : "Fit"
              : "1:1"}
          </button>

          <button
            type="button"
            className="secondary-button compact-button"
            onClick={() => sendInput({ type: "secureAttention" })}
            title="Ctrl+Alt+Del (Windows)"
          >
            Ctrl+Alt+Del
          </button>

          <button
            type="button"
            className="secondary-button compact-button"
            onClick={handleToggleFullscreen}
          >
            {language === "cn" ? "全屏" : "Fullscreen"}
          </button>

          <button
            type="button"
            className="primary-button compact-button"
            onClick={onClose}
          >
            {language === "cn" ? "断开控制" : "Disconnect"}
          </button>
        </div>
      </div>

      <div
        className={`rd-viewer-stage ${scaleMode === "actual" ? "actual" : "fit"}`}
        onContextMenu={(event) => event.preventDefault()}
      >
        <canvas
          ref={canvasRef}
          className="rd-viewer-canvas"
          onPointerMove={(event) => {
            const p = normalizedCoords(event.clientX, event.clientY);
            if (!p) return;
            sendInput({
              type: "pointer",
              kind: activeButtonRef.current >= 0 ? 3 : 0,
              x: p.x,
              y: p.y,
              button: Math.max(0, activeButtonRef.current),
            });
          }}
          onPointerDown={(event) => {
            rootRef.current?.focus();
            activeButtonRef.current = event.button;
            event.currentTarget.setPointerCapture?.(event.pointerId);
            const p = normalizedCoords(event.clientX, event.clientY);
            if (!p) return;
            sendInput({
              type: "pointer",
              kind: 1,
              x: p.x,
              y: p.y,
              button: event.button,
            });
          }}
          onPointerUp={(event) => {
            const p = normalizedCoords(event.clientX, event.clientY);
            if (p) {
              sendInput({
                type: "pointer",
                kind: 2,
                x: p.x,
                y: p.y,
                button: event.button,
              });
            }
            activeButtonRef.current = -1;
          }}
          onWheel={(event) => {
            event.preventDefault();
            const p = normalizedCoords(event.clientX, event.clientY);
            if (!p) return;
            sendInput({
              type: "pointer",
              kind: 4,
              x: p.x,
              y: p.y,
              deltaX: Math.round(-event.deltaX),
              deltaY: Math.round(-event.deltaY),
            });
          }}
        />
        {connState === "closed" ? (
          <div className="rd-viewer-closed-banner">
            <strong>
              {language === "cn" ? "远程会话已结束" : "Remote Session Ended"}
            </strong>
            <span>{statusDetail || (language === "cn" ? "对端已断开或画面流已关闭" : "Stream closed.")}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}
