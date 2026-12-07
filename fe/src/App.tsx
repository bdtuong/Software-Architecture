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
      'Không thể kết nối hệ thống. Kiểm tra kết nối rồi thử lại.',
    );
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status >= 500)
      throw new RetryableRequestError(
        'Chưa xác nhận được kết quả. Hãy thử gửi lại lượt quét này.',
      );
    const scanErrors: Record<string, string> = {
      QR_INVALID: 'Mã QR không hợp lệ. Hãy tạo mã mới rồi thử lại.',
      QR_EXPIRED: 'Mã QR đã hết hạn. Hãy tạo mã mới.',
      QR_FACTORY_MISMATCH: 'Mã QR thuộc nhà máy khác. Hãy chọn đúng nhà máy.',
      QR_USED: 'Mã QR này đã được quét. Hãy tạo mã mới cho lượt tiếp theo.',
      REQUEST_REUSED: 'Lượt quét này không khớp với yêu cầu đã gửi trước đó.',
    };
    throw new Error(
      scanErrors[body.code] ||
        body.error ||
        `Không xử lý được yêu cầu (${response.status}).`,
    );
  }
  return body as T;
}

const factoryName: Record<Factory, string> = {
  BINH_DUONG: 'Bình Dương',
  LONG_AN: 'Long An',
};
const outcomeCopy: Record<ScanOutcome, { title: string; detail: string }> = {
  RECORDED: {
    title: 'Đã ghi nhận điểm danh',
    detail: 'Lượt vào/ra đã được lưu thành công.',
  },
  ALREADY_IN: {
    title: 'Đã có lượt vào',
    detail: 'Nhân viên đã được ghi nhận vào trước đó. Không tạo thêm lượt vào.',
  },
  ALREADY_OUT: {
    title: 'Đã có lượt ra',
    detail: 'Nhân viên đã được ghi nhận ra trước đó. Không tạo thêm lượt ra.',
  },
  NOT_INSIDE: {
    title: 'Chưa có lượt vào',
    detail: 'Cần có lượt vào hợp lệ trước khi ghi nhận lượt ra.',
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
        cause instanceof Error ? cause.message : 'Không tải được lịch sử.',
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
      setEmployeeError('Nhập mã nhân viên trước khi tạo QR.');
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
        cause instanceof Error ? cause.message : 'Không tạo được QR.',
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
        cause instanceof Error ? cause.message : 'Không xử lý được lượt quét.';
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
      setGateError('Chưa có nội dung QR để quét.');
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
      if (!videoRef.current) throw new Error('Không có vùng xem camera.');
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
        'Không mở được camera. Hãy cấp quyền camera hoặc dùng ô dán mã QR bên dưới.',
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
      setCopyMessage('Đã sao chép mã QR.');
      setEmployeeError('');
    } catch {
      setEmployeeError('Không thể sao chép mã QR trên trình duyệt này.');
    }
  }

  const current = result ? outcomeCopy[result.outcome] : null;
  const stateLabel =
    attendance?.state.state === 'IN'
      ? 'Lượt gần nhất: Vào'
      : attendance?.state.state === 'OUT'
        ? 'Lượt gần nhất: Ra'
        : 'Chưa có dữ liệu';

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">T</span>
          <span>
            TMC <span className="brand-light">Điểm danh</span>
          </span>
        </div>
        <div className="top-meta">QUẢN LÝ ĐIỂM DANH</div>
      </header>

      <main>
        <section className="intro">
          <h1>Điểm danh bằng mã QR</h1>
          <p>
            Xuất trình mã tại cổng để ghi nhận lượt vào, ra và theo dõi lịch sử
            điểm danh.
          </p>
        </section>

        <nav className="view-switch" aria-label="Khu vực sử dụng">
          <button
            type="button"
            className={view === 'employee' ? 'active' : ''}
            aria-current={view === 'employee' ? 'page' : undefined}
            onClick={() => changeView('employee')}
          >
            Nhân viên
          </button>
          <button
            type="button"
            className={view === 'gate' ? 'active' : ''}
            aria-current={view === 'gate' ? 'page' : undefined}
            onClick={() => changeView('gate')}
          >
            Thiết bị cổng
          </button>
        </nav>

        {view === 'employee' ? (
          <div className="view-layout">
            <section
              className="panel employee-panel"
              aria-labelledby="employee-title"
            >
              <div className="panel-head">
                <h2 id="employee-title">Mã điểm danh</h2>
              </div>
              <div className="form-row">
                <label>
                  Mã nhân viên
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
                    placeholder="Nhập mã nhân viên"
                  />
                </label>
                <label>
                  Nhà máy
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
                    <option value="BINH_DUONG">Bình Dương</option>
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
                {issuing ? 'Đang tạo mã…' : issued ? 'Tạo mã mới' : 'Lấy mã QR'}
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
                      alt={`Mã QR của nhân viên ${employeeId}`}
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
                      {qrConsumed ? 'Mã QR đã được sử dụng' : 'Chưa có mã QR'}
                    </strong>
                    <span>
                      {qrConsumed
                        ? 'Tạo mã mới cho lượt điểm danh tiếp theo.'
                        : 'Nhập mã nhân viên và chọn “Lấy mã QR”.'}
                    </span>
                  </div>
                )}
              </div>
              {issued && (
                <div className={`expiry ${seconds === 0 ? 'expired' : ''}`}>
                  <span>
                    {seconds > 0
                      ? `Còn hiệu lực ${seconds} giây`
                      : 'Mã đã hết hạn'}
                  </span>
                  <button type="button" onClick={() => void copyQr()}>
                    Sao chép mã
                  </button>
                </div>
              )}
              {copyMessage && (
                <p className="copy-feedback" role="status">
                  {copyMessage}
                </p>
              )}
              <p className="panel-footnote">
                Mã QR chỉ sử dụng một lần và có hiệu lực trong 60 giây.
              </p>
            </section>

            <section className="result-panel history-panel">
              <div className="result-heading">
                <h2>Lịch sử điểm danh</h2>
                <button
                  type="button"
                  disabled={!activeEmployee}
                  onClick={() =>
                    void refreshAttendance(activeEmployee, factory)
                  }
                >
                  Làm mới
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
                  Có hai lượt cùng chiều liên tiếp; vui lòng liên hệ bộ phận
                  nhân sự để kiểm tra.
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
                          {item.direction === 'ENTRY' ? 'Vào cổng' : 'Ra cổng'}
                        </strong>
                        <small>{item.gateId || 'Bản điều chỉnh'}</small>
                      </div>
                      <time>
                        {new Date(item.occurredAt).toLocaleString('vi-VN', {
                          hour: '2-digit',
                          minute: '2-digit',
                          day: '2-digit',
                          month: '2-digit',
                        })}
                      </time>
                    </div>
                  ))
                ) : (
                  <p className="muted">
                    {activeEmployee
                      ? 'Chưa có lượt điểm danh nào.'
                      : 'Lịch sử sẽ hiển thị sau khi bạn lấy mã QR.'}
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
                <h2 id="kiosk-title">Quét mã tại cổng</h2>
              </div>
              <div className="form-row kiosk-controls">
                <label>
                  Mã cổng
                  <input
                    value={gateId}
                    maxLength={128}
                    onChange={(event) => setGateId(event.target.value)}
                  />
                </label>
                <label>
                  Chiều di chuyển
                  <select
                    value={direction}
                    onChange={(event) =>
                      setDirection(event.target.value as Direction)
                    }
                  >
                    <option value="ENTRY">Vào cổng</option>
                    <option value="EXIT">Ra cổng</option>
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
                  aria-label="Camera quét mã QR"
                />
                {!scanning && (
                  <div className="camera-placeholder">
                    <div className="scan-frame">
                      <span />
                      <span />
                      <span />
                      <span />
                    </div>
                    <strong>Camera chưa bật</strong>
                    <span>Bật camera và đưa mã QR vào khung quét.</span>
                  </div>
                )}
                {scanning && (
                  <div className="camera-overlay">
                    <span className="camera-pulse" /> Đang chờ mã QR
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
                  {scanning ? 'Dừng quét' : 'Bật camera quét'}
                </button>
              </div>
              {cameraError && (
                <p className="inline-error" role="alert">
                  {cameraError}
                </p>
              )}
              <details className="manual-entry">
                <summary>Nhập mã QR thủ công</summary>
                <div className="manual-row">
                  <input
                    aria-label="Nội dung mã QR"
                    value={manualQr}
                    onChange={(event) => setManualQr(event.target.value)}
                    placeholder="Dán nội dung mã QR"
                  />
                  <button
                    type="button"
                    disabled={sending}
                    onClick={() => handleQr(manualQr)}
                  >
                    Xác nhận
                  </button>
                </div>
              </details>
            </section>

            <section className="result-panel" aria-live="polite">
              <div className="result-heading">
                <h2>Kết quả điểm danh</h2>
                <span>
                  {sending
                    ? 'ĐANG XỬ LÝ'
                    : result
                      ? 'ĐÃ CÓ KẾT QUẢ'
                      : 'CHƯA QUÉT'}
                </span>
              </div>
              {sending ? (
                <p className="muted">Đang xác nhận lượt điểm danh…</p>
              ) : result && current ? (
                <div
                  className={`outcome ${result.outcome === 'RECORDED' ? 'success' : 'notice'}`}
                >
                  <strong>
                    {result.replayed
                      ? 'Lượt quét đã được xử lý'
                      : current.title}
                  </strong>
                  <p>
                    {result.replayed
                      ? 'Không ghi nhận thêm bản ghi mới.'
                      : current.detail}
                  </p>
                  <div className="outcome-meta">
                    <span>{result.employeeId}</span>
                    <span>
                      {result.direction === 'ENTRY' ? 'Vào cổng' : 'Ra cổng'}
                    </span>
                    <span>{factoryName[result.factory]}</span>
                  </div>
                </div>
              ) : (
                <p className="muted">Quét mã QR để xem kết quả điểm danh.</p>
              )}
              {gateError && (
                <div className="error-box" role="alert">
                  <strong>Chưa thể hoàn tất</strong>
                  <p>{gateError}</p>
                  {pending && (
                    <button
                      type="button"
                      disabled={sending}
                      onClick={() => void sendScan(pending)}
                    >
                      Thử gửi lại lượt quét
                    </button>
                  )}
                </div>
              )}
            </section>
          </div>
        )}
      </main>
      <footer>TMC · Hệ thống điểm danh</footer>
    </div>
  );
}
