import { useEffect, useRef, useState } from 'react';

interface ScannerProps {
  /** Called with each decoded QR text. The scanner pauses while it runs. */
  onScan: (text: string) => Promise<void>;
}

/** Ignore the same code read again within this window (cameras read many frames). */
const REPEAT_WINDOW_MS = 3000;
/** Leave the result on screen this long before reading the next code. */
const PAUSE_AFTER_SCAN_MS = 1200;

type CameraState = 'off' | 'starting' | 'on' | 'unavailable';

/**
 * Camera QR scanner. Uses the browser's built-in barcode detector where it
 * exists (qr-scanner falls back to a web worker otherwise). The camera only
 * starts when asked, because browsers require a user gesture and permission,
 * and only work on https or localhost.
 */
export function Scanner({ onScan }: ScannerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const scannerRef = useRef<{ stop: () => void; destroy: () => void } | null>(null);
  const busy = useRef(false);
  const last = useRef<{ text: string; at: number } | null>(null);
  const onScanRef = useRef(onScan);
  const [state, setState] = useState<CameraState>('off');
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  useEffect(
    () => () => {
      scannerRef.current?.destroy();
      scannerRef.current = null;
    },
    [],
  );

  async function start() {
    if (!videoRef.current) return;
    setState('starting');
    setProblem(null);
    try {
      // Loaded on demand: only door staff need it.
      const { default: QrScanner } = await import('qr-scanner');
      if (!(await QrScanner.hasCamera())) throw new Error('no-camera');
      const scanner = new QrScanner(
        videoRef.current,
        (result) => {
          const text = result.data;
          const now = Date.now();
          if (busy.current) return;
          if (
            last.current &&
            last.current.text === text &&
            now - last.current.at < REPEAT_WINDOW_MS
          )
            return;
          last.current = { text, at: now };
          busy.current = true;
          void onScanRef.current(text).finally(() => {
            setTimeout(() => (busy.current = false), PAUSE_AFTER_SCAN_MS);
          });
        },
        {
          preferredCamera: 'environment',
          highlightScanRegion: true,
          returnDetailedScanResult: true,
        },
      );
      scannerRef.current = scanner;
      await scanner.start();
      setState('on');
    } catch (err) {
      scannerRef.current?.destroy();
      scannerRef.current = null;
      setState('unavailable');
      const message = err instanceof Error ? err.message : String(err);
      setProblem(
        message === 'no-camera'
          ? 'No camera found on this device.'
          : !window.isSecureContext
            ? 'The camera needs a secure (https) connection. Use the code field below instead.'
            : 'Could not use the camera. Allow camera access in your browser, or type codes below.',
      );
    }
  }

  function stop() {
    scannerRef.current?.destroy();
    scannerRef.current = null;
    setState('off');
  }

  return (
    <div className="scanner">
      <div className={`scanner-view${state === 'on' ? ' is-on' : ''}`}>
        <video ref={videoRef} muted playsInline aria-label="Camera preview" />
        {state !== 'on' && (
          <div className="scanner-placeholder">
            <button
              type="button"
              className="button"
              onClick={() => void start()}
              disabled={state === 'starting'}
            >
              {state === 'starting' ? 'Starting camera…' : 'Start camera'}
            </button>
          </div>
        )}
      </div>
      {problem && (
        <p className="alert" role="alert">
          {problem}
        </p>
      )}
      {state === 'on' && (
        <button type="button" className="link-button" onClick={stop}>
          Stop camera
        </button>
      )}
    </div>
  );
}
