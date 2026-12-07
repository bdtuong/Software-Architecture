import { useCallback, useEffect, useRef, useState } from 'react';
import type { IScannerControls } from '@zxing/browser';
import QRCode from 'qrcode';

type Factory = 'BINH_DUONG' | 'LONG_AN';
type Direction = 'ENTRY' | 'EXIT';
type View = 'employee' | 'gate';
type ScanOutcome = 'RECORDED' | 'ALREADY_IN' | 'ALREADY_OUT' | 'NOT_INSIDE';
type ScanResult = {
  requestId: string;
  employeeId: string;
  factory: Factory;
  direction: Direction;
  outcome: ScanOutcome;
  recordId: string | null;
  replayed: boolean;
  processedAt: string;
};
type Attendance = {
  state: {
    state: 'IN' | 'OUT' | 'UNKNOWN';
    asOf: string | null;
    requiresReview: boolean;
  };
  history: {
    sourceId: string;
    direction: Direction;
    occurredAt: string;
    gateId: string | null;
  }[];
};
type PendingScan = {
  requestId: string;
  qr: string;
  factory: Factory;
  gateId: string;
  direction: Direction;
};

class RetryableRequestError extends Error {}

async function api<T>(path: string, options?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...options,
      headers: { 'Content-Type': 'application/json', ...options?.headers },
    });
  } catch {
    throw new RetryableRequestError(
      'Unable to connect to the attendance system. Check your connection and try again.',
    );
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status >= 500)
      throw new RetryableRequestError(
        'The scan result could not be confirmed. Retry this scan to check its status.',
      );
    const scanErrors: Record<string, string> = {
      QR_INVALID: 'This QR code is invalid. Request a new code and try again.',
      QR_EXPIRED: 'This QR code has expired. Request a new code.',
      QR_FACTORY_MISMATCH:
        'This QR code was issued for a different factory. Select the correct factory.',
      QR_USED:
        'This QR code has already been used. Request a new code for the next scan.',
      REQUEST_REUSED:
        'This scan conflicts with a request already submitted. Start a new scan.',
    };
    throw new Error(
      scanErrors[body.code] ||
        body.error ||
        `Unable to process the request (${response.status}).`,
    );
  }
  return body as T;
}

function formatAttendanceTime(value: string, includeSeconds = false) {
  return `${new Date(value).toLocaleString('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh',
    dateStyle: 'medium',
    timeStyle: includeSeconds ? 'medium' : 'short',
    hour12: false,
  })} ICT`;
}

const factoryName: Record<Factory, string> = {
  BINH_DUONG: 'Binh Duong',
  LONG_AN: 'Long An',
};
const outcomeCopy: Record<ScanOutcome, { title: string; detail: string }> = {
  RECORDED: {
    title: 'Attendance recorded',
    detail: 'The attendance event was saved successfully.',
  },
  ALREADY_IN: {
    title: 'Entry already recorded',
    detail:
      'This employee is already inside. No additional entry was recorded. Record an exit before another entry.',
  },
  ALREADY_OUT: {
    title: 'Exit already recorded',
    detail:
      'This employee is already outside. No additional exit was recorded. Record an entry before another exit.',
  },
  NOT_INSIDE: {
    title: 'No preceding entry',
    detail:
      'An exit cannot be recorded because there is no preceding entry at this factory.',
  },
};

export default function App() {
  const [view, setView] = useState<View>('employee');
  const [employeeId, setEmployeeId] = useState('');
  const [factory, setFactory] = useState<Factory>('BINH_DUONG');
  const [gateId, setGateId] = useState('G01');
  const [direction, setDirection] = useState<Direction>('ENTRY');
  const [issued, setIssued] = useState<{
    qr: string;
    expiresAt: string;
  } | null>(null);
  const [qrImage, setQrImage] = useState('');
  const [qrConsumed, setQrConsumed] = useState(false);
  const [manualQr, setManualQr] = useState('');
  const [seconds, setSeconds] = useState(0);
  const [issuing, setIssuing] = useState(false);
  const [pending, setPending] = useState<PendingScan | null>(null);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<ScanResult | null>(null);
  const [employeeError, setEmployeeError] = useState('');
  const [copyMessage, setCopyMessage] = useState('');
  const [gateError, setGateError] = useState('');
  const [attendance, setAttendance] = useState<Attendance | null>(null);
  const [activeEmployee, setActiveEmployee] = useState('');
  const [scanning, setScanning] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const videoRef = useRef<HTMLVideoElement>(null);
  const controlsRef = useRef<IScannerControls | null>(null);
  const scanLockRef = useRef(false);

  const refreshAttendance = useCallback(async (id: string, site: Factory) => {
    try {
      const value = await api<Attendance>(
        `/api/demo/attendance?employeeId=${encodeURIComponent(id)}&factory=${site}`,
      );
      setAttendance(value);
      setActiveEmployee(id);
    } catch (cause) {
      setEmployeeError(
        cause instanceof Error
          ? cause.message
          : 'Unable to load attendance history.',
      );
    }
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setSeconds(
        issued
          ? Math.max(
              0,
              Math.ceil(
                (new Date(issued.expiresAt).getTime() - Date.now()) / 1000,
              ),
            )
          : 0,
      );
    }, 250);
    return () => window.clearInterval(timer);
  }, [issued]);
  useEffect(() => () => controlsRef.current?.stop(), []);

  async function issueQr() {
    if (!employeeId.trim()) {
      setEmployeeError('Enter an employee ID before requesting a QR code.');
      return;
    }
    setIssuing(true);
    setEmployeeError('');
    setCopyMessage('');
    setIssued(null);
    setQrImage('');
    setQrConsumed(false);
    try {
      const value = await api<{ qr: string; expiresAt: string }>(
        '/api/demo/qr',
        {
          method: 'POST',
          body: JSON.stringify({ employeeId: employeeId.trim(), factory }),
        },
      );
      setIssued(value);
      setQrImage(
        await QRCode.toDataURL(value.qr, {
          width: 320,
          margin: 2,
          errorCorrectionLevel: 'M',
        }),
      );
      setSeconds(
        Math.max(
          0,
          Math.ceil((new Date(value.expiresAt).getTime() - Date.now()) / 1000),
        ),
      );
      void refreshAttendance(employeeId.trim(), factory);
    } catch (cause) {
      setEmployeeError(
        cause instanceof Error ? cause.message : 'Unable to issue a QR code.',
      );
    } finally {
      setIssuing(false);
    }
  }

  async function sendScan(attempt: PendingScan) {
    setSending(true);
    setGateError('');
    setResult(null);
    setPending(attempt);
    try {
      const value = await api<ScanResult>('/api/demo/scans', {
        method: 'POST',
        body: JSON.stringify(attempt),
      });
      setResult(value);
      setPending(null);
      setManualQr('');
      if (attempt.qr === issued?.qr) {
        setIssued(null);
        setQrImage('');
        setCopyMessage('');
        setQrConsumed(true);
      }
      if (value.employeeId === employeeId.trim())
        void refreshAttendance(value.employeeId, value.factory);
    } catch (cause) {
      const message =
        cause instanceof Error ? cause.message : 'Unable to process the scan.';
      setGateError(message);
      if (!(cause instanceof RetryableRequestError)) setPending(null);
    } finally {
      setSending(false);
      scanLockRef.current = false;
    }
  }

  function handleQr(qr: string) {
    if (scanLockRef.current || sending) return;
    const value = qr.trim();
    if (!value) {
      setGateError('Enter or scan a QR code before submitting.');
      return;
    }
    scanLockRef.current = true;
    controlsRef.current?.stop();
    controlsRef.current = null;
    setScanning(false);
    void sendScan({
      requestId: crypto.randomUUID(),
      qr: value,
      factory,
      gateId: gateId.trim() || 'G01',
      direction,
    });
  }

  async function startCamera() {
    setCameraError('');
    setGateError('');
    setScanning(true);
    try {
      if (!videoRef.current)
        throw new Error('The camera preview is unavailable.');
      const { BrowserQRCodeReader } = await import('@zxing/browser');
      const reader = new BrowserQRCodeReader();
      controlsRef.current = await reader.decodeFromVideoDevice(
        undefined,
        videoRef.current,
        (decoded) => {
          if (decoded) handleQr(decoded.getText());
        },
      );
    } catch {
      setCameraError(
        'Unable to access the camera. Allow camera access or enter the QR code below.',
      );
      setScanning(false);
    }
  }

  function changeView(next: View) {
    controlsRef.current?.stop();
    controlsRef.current = null;
    setScanning(false);
    setView(next);
  }

  async function copyQr() {
    if (!issued) return;
    try {
      await navigator.clipboard.writeText(issued.qr);
      setCopyMessage('QR code copied.');
      setEmployeeError('');
    } catch {
      setEmployeeError('Unable to copy the QR code in this browser.');
    }
  }

  const current = result ? outcomeCopy[result.outcome] : null;
  const formattedScanTime = result
    ? formatAttendanceTime(result.processedAt, true)
    : null;
  const stateLabel =
    attendance?.state.state === 'IN'
      ? 'Latest event: Entry'
      : attendance?.state.state === 'OUT'
        ? 'Latest event: Exit'
        : 'No attendance records';

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">T</span>
          <span>
            TMC <span className="brand-light">Attendance</span>
          </span>
        </div>
        <div className="top-meta">ATTENDANCE MANAGEMENT</div>
      </header>

      <main>
        <section className="intro">
          <h1>QR attendance</h1>
          <p>
            Present your QR code at the gate to record entry or exit and view
            your attendance history.
          </p>
        </section>

        <nav className="view-switch" aria-label="Application area">
          <button
            type="button"
            className={view === 'employee' ? 'active' : ''}
            aria-current={view === 'employee' ? 'page' : undefined}
            onClick={() => changeView('employee')}
          >
            Employee
          </button>
          <button
            type="button"
            className={view === 'gate' ? 'active' : ''}
            aria-current={view === 'gate' ? 'page' : undefined}
            onClick={() => changeView('gate')}
          >
            Gate scanner
          </button>
        </nav>

        {view === 'employee' ? (
          <div className="view-layout">
            <section
              className="panel employee-panel"
              aria-labelledby="employee-title"
            >
              <div className="panel-head">
                <h2 id="employee-title">Attendance QR code</h2>
              </div>
              <div className="form-row">
                <label>
                  Employee ID
                  <input
                    value={employeeId}
                    maxLength={128}
                    onChange={(event) => {
                      setEmployeeId(event.target.value);
                      setIssued(null);
                      setQrImage('');
                      setQrConsumed(false);
                      setAttendance(null);
                      setActiveEmployee('');
                      setCopyMessage('');
                    }}
                    placeholder="Enter employee ID"
                  />
                </label>
                <label>
                  Factory
                  <select
                    value={factory}
                    onChange={(event) => {
                      setFactory(event.target.value as Factory);
                      setIssued(null);
                      setQrImage('');
                      setQrConsumed(false);
                      setAttendance(null);
                      setActiveEmployee('');
                      setCopyMessage('');
                    }}
                  >
                    <option value="BINH_DUONG">Binh Duong</option>
                    <option value="LONG_AN">Long An</option>
                  </select>
                </label>
              </div>
              <button
                className="primary-button"
                type="button"
                disabled={issuing}
                onClick={() => void issueQr()}
              >
                {issuing
                  ? 'Issuing code…'
                  : issued
                    ? 'Request a new code'
                    : 'Get QR code'}
              </button>
              {employeeError && (
                <p className="inline-error" role="alert">
                  {employeeError}
                </p>
              )}
              <div className={`qr-stage ${qrImage ? 'has-qr' : ''}`}>
                {qrImage ? (
                  <>
                    <img
                      className="qr-image"
                      src={qrImage}
                      alt={`QR code for employee ${employeeId}`}
                    />
                    <div className="qr-caption">
                      <strong>{employeeId}</strong>
                      <span>{factoryName[factory]}</span>
                    </div>
                  </>
                ) : (
                  <div className="qr-empty">
                    <div className="qr-empty-icon">
                      <span />
                      <span />
                      <span />
                      <span />
                    </div>
                    <strong>
                      {qrConsumed ? 'QR code already used' : 'No QR code yet'}
                    </strong>
                    <span>
                      {qrConsumed
                        ? 'Request a new code for your next attendance event.'
                        : 'Enter your employee ID and select “Get QR code”.'}
                    </span>
                  </div>
                )}
              </div>
              {issued && (
                <div className={`expiry ${seconds === 0 ? 'expired' : ''}`}>
                  <span>
                    {seconds > 0
                      ? `Valid for ${seconds} seconds`
                      : 'QR code expired'}
                  </span>
                  <button type="button" onClick={() => void copyQr()}>
                    Copy code
                  </button>
                </div>
              )}
              {copyMessage && (
                <p className="copy-feedback" role="status">
                  {copyMessage}
                </p>
              )}
              <p className="panel-footnote">
                Each QR code can be used once and expires after 60 seconds.
              </p>
            </section>

            <section className="result-panel history-panel">
              <div className="result-heading">
                <h2>Attendance history</h2>
                <button
                  type="button"
                  disabled={!activeEmployee}
                  onClick={() =>
                    void refreshAttendance(activeEmployee, factory)
                  }
                >
                  Refresh
                </button>
              </div>
              <div className="status-line">
                <span
                  className={`status-symbol ${attendance?.state.state.toLowerCase() || 'unknown'}`}
                />{' '}
                <strong>{stateLabel}</strong>
                <small>{activeEmployee}</small>
              </div>
              {attendance?.state.requiresReview && (
                <p className="review-note">
                  Two consecutive events have the same direction. Please contact
                  Human Resources to review your attendance.
                </p>
              )}
              <div className="history-list">
                {attendance?.history.length ? (
                  attendance.history.slice(0, 4).map((item) => (
                    <div className="history-item" key={item.sourceId}>
                      <span
                        className={`direction-dot ${item.direction.toLowerCase()}`}
                      />
                      <div>
                        <strong>
                          {item.direction === 'ENTRY' ? 'Entry' : 'Exit'}
                        </strong>
                        <small>{item.gateId || 'Manual correction'}</small>
                      </div>
                      <time>{formatAttendanceTime(item.occurredAt)}</time>
                    </div>
                  ))
                ) : (
                  <p className="muted">
                    {activeEmployee
                      ? 'No attendance events have been recorded.'
                      : 'Your attendance history will appear after you request a QR code.'}
                  </p>
                )}
              </div>
            </section>
          </div>
        ) : (
          <div className="view-layout">
            <section
              className="panel kiosk-panel"
              aria-labelledby="kiosk-title"
            >
              <div className="panel-head">
                <h2 id="kiosk-title">Scan at the gate</h2>
              </div>
              <div className="form-row kiosk-controls">
                <label>
                  Gate ID
                  <input
                    value={gateId}
                    maxLength={128}
                    onChange={(event) => setGateId(event.target.value)}
                  />
                </label>
                <label>
                  Direction
                  <select
                    value={direction}
                    onChange={(event) =>
                      setDirection(event.target.value as Direction)
                    }
                  >
                    <option value="ENTRY">Entry</option>
                    <option value="EXIT">Exit</option>
                  </select>
                </label>
              </div>
              <div
                className={`camera-stage ${scanning ? 'camera-active' : ''}`}
              >
                <video
                  ref={videoRef}
                  muted
                  playsInline
                  aria-label="QR scanner camera"
                />
                {!scanning && (
                  <div className="camera-placeholder">
                    <div className="scan-frame">
                      <span />
                      <span />
                      <span />
                      <span />
                    </div>
                    <strong>Camera is off</strong>
                    <span>
                      Turn on the camera and place the QR code inside the frame.
                    </span>
                  </div>
                )}
                {scanning && (
                  <div className="camera-overlay">
                    <span className="camera-pulse" /> Waiting for a QR code
                  </div>
                )}
              </div>
              <div className="button-row">
                <button
                  className="primary-button"
                  type="button"
                  disabled={sending}
                  onClick={() =>
                    scanning
                      ? (controlsRef.current?.stop(), setScanning(false))
                      : void startCamera()
                  }
                >
                  {scanning ? 'Stop scanning' : 'Turn on camera'}
                </button>
              </div>
              {cameraError && (
                <p className="inline-error" role="alert">
                  {cameraError}
                </p>
              )}
              <details className="manual-entry">
                <summary>Enter a QR code manually</summary>
                <div className="manual-row">
                  <input
                    aria-label="QR code content"
                    value={manualQr}
                    onChange={(event) => setManualQr(event.target.value)}
                    placeholder="Paste QR code content"
                  />
                  <button
                    type="button"
                    disabled={sending}
                    onClick={() => handleQr(manualQr)}
                  >
                    Submit scan
                  </button>
                </div>
              </details>
            </section>

            <section className="result-panel" aria-live="polite">
              <div className="result-heading">
                <h2>Scan result</h2>
                <span>
                  {sending
                    ? 'PROCESSING'
                    : result
                      ? 'PROCESSED'
                      : 'AWAITING SCAN'}
                </span>
              </div>
              {sending ? (
                <p className="muted">Confirming the attendance result…</p>
              ) : result && current ? (
                <div
                  className={`outcome ${result.outcome === 'RECORDED' ? 'success' : 'notice'}`}
                >
                  <strong>{current.title}</strong>
                  <p>{current.detail}</p>
                  {result.replayed && (
                    <p className="replay-note">
                      This request was previously processed. The original result
                      is shown; no additional event was created.
                    </p>
                  )}
                  <p className="scan-time">
                    <strong>
                      {result.outcome === 'RECORDED'
                        ? 'Recorded at'
                        : 'Processed at'}
                      :
                    </strong>{' '}
                    <time dateTime={result.processedAt}>
                      {formattedScanTime}
                    </time>
                  </p>
                  <div className="outcome-meta">
                    <span>{result.employeeId}</span>
                    <span>
                      {result.direction === 'ENTRY' ? 'Entry' : 'Exit'}
                    </span>
                    <span>{factoryName[result.factory]}</span>
                  </div>
                </div>
              ) : (
                <p className="muted">
                  Scan a QR code to view the attendance result.
                </p>
              )}
              {gateError && (
                <div className="error-box" role="alert">
                  <strong>Scan could not be completed</strong>
                  <p>{gateError}</p>
                  {pending && (
                    <button
                      type="button"
                      disabled={sending}
                      onClick={() => void sendScan(pending)}
                    >
                      Retry this scan
                    </button>
                  )}
                </div>
              )}
            </section>
          </div>
        )}
      </main>
      <footer>TMC · Attendance system</footer>
    </div>
  );
}
