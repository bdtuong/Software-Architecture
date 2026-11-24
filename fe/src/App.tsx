import { useCallback, useEffect, useRef, useState } from 'react';
import type { IScannerControls } from '@zxing/browser';
import QRCode from 'qrcode';

type Factory = 'BINH_DUONG' | 'LONG_AN';
type Direction = 'ENTRY' | 'EXIT';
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
  state: { state: 'IN' | 'OUT' | 'UNKNOWN'; asOf: string | null; requiresReview: boolean };
  history: { sourceId: string; direction: Direction; occurredAt: string; gateId: string | null }[];
};
type PendingScan = { requestId: string; qr: string; factory: Factory; gateId: string; direction: Direction };

class RetryableRequestError extends Error {}

async function api<T>(path: string, options?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { ...options, headers: { 'Content-Type': 'application/json', ...options?.headers } });
  } catch {
    throw new RetryableRequestError('Không kết nối được với BE. Kiểm tra server rồi thử gửi lại cùng lượt quét.');
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status >= 500)
      throw new RetryableRequestError('BE chưa xác nhận lượt quét. Hãy thử gửi lại cùng request ID.');
    const demoErrors: Record<string, string> = {
      QR_INVALID: 'Mã QR không hợp lệ. Hãy tạo mã mới rồi thử lại.',
      QR_EXPIRED: 'Mã QR đã hết hạn. Hãy tạo mã mới.',
      QR_FACTORY_MISMATCH: 'Mã QR thuộc nhà máy khác. Hãy chọn đúng nhà máy.',
      QR_USED: 'Mã QR này đã được quét. Hãy tạo mã mới cho lượt tiếp theo.',
      REQUEST_REUSED: 'Mã lượt quét đã được dùng với dữ liệu khác.',
    };
    throw new Error(demoErrors[body.code] || body.error || `Yêu cầu thất bại (${response.status}).`);
  }
  return body as T;
}

const factoryName: Record<Factory, string> = { BINH_DUONG: 'Bình Dương', LONG_AN: 'Long An' };
const outcomeCopy: Record<ScanOutcome, { title: string; detail: string }> = {
  RECORDED: { title: 'Đã ghi nhận điểm danh', detail: 'Bản ghi đã được lưu ở Attendance Management.' },
  ALREADY_IN: { title: 'Nhân viên đã vào ca', detail: 'Lượt ENTRY mới không tạo bản ghi trùng. Có thể quét EXIT khi ra cổng.' },
  ALREADY_OUT: { title: 'Nhân viên đã ra cổng', detail: 'Lượt EXIT mới không tạo bản ghi trùng. Có thể quét ENTRY khi vào lại.' },
  NOT_INSIDE: { title: 'Chưa có lượt vào', detail: 'Không ghi EXIT khi trạng thái hiện tại chưa là IN.' },
};

export default function App() {
  const [employeeId, setEmployeeId] = useState('E017');
  const [factory, setFactory] = useState<Factory>('BINH_DUONG');
  const [gateId, setGateId] = useState('G01');
  const [direction, setDirection] = useState<Direction>('ENTRY');
  const [issued, setIssued] = useState<{ qr: string; expiresAt: string } | null>(null);
  const [qrImage, setQrImage] = useState('');
  const [manualQr, setManualQr] = useState('');
  const [seconds, setSeconds] = useState(0);
  const [issuing, setIssuing] = useState(false);
  const [pending, setPending] = useState<PendingScan | null>(null);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<ScanResult | null>(null);
  const [error, setError] = useState('');
  const [attendance, setAttendance] = useState<Attendance | null>(null);
  const [activeEmployee, setActiveEmployee] = useState('E017');
  const [scanning, setScanning] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const videoRef = useRef<HTMLVideoElement>(null);
  const controlsRef = useRef<IScannerControls | null>(null);
  const scanLockRef = useRef(false);

  const refreshAttendance = useCallback(async (id: string, site: Factory) => {
    try {
      const value = await api<Attendance>(`/api/demo/attendance?employeeId=${encodeURIComponent(id)}&factory=${site}`);
      setAttendance(value);
      setActiveEmployee(id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được lịch sử.');
    }
  }, []);

  useEffect(() => { void refreshAttendance(employeeId, factory); }, []); // Initial synthetic employee only.
  useEffect(() => {
    const timer = window.setInterval(() => {
      setSeconds(issued ? Math.max(0, Math.ceil((new Date(issued.expiresAt).getTime() - Date.now()) / 1000)) : 0);
    }, 250);
    return () => window.clearInterval(timer);
  }, [issued]);
  useEffect(() => () => controlsRef.current?.stop(), []);

  async function issueQr() {
    if (!employeeId.trim()) { setError('Nhập mã nhân viên trước khi tạo QR.'); return; }
    setIssuing(true); setError(''); setIssued(null); setQrImage('');
    try {
      const value = await api<{ qr: string; expiresAt: string }>('/api/demo/qr', {
        method: 'POST', body: JSON.stringify({ employeeId: employeeId.trim(), factory }),
      });
      setIssued(value);
      setQrImage(await QRCode.toDataURL(value.qr, { width: 320, margin: 2, errorCorrectionLevel: 'M' }));
      setSeconds(Math.max(0, Math.ceil((new Date(value.expiresAt).getTime() - Date.now()) / 1000)));
      void refreshAttendance(employeeId.trim(), factory);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Không tạo được QR.'); }
    finally { setIssuing(false); }
  }

  async function sendScan(attempt: PendingScan) {
    setSending(true); setError(''); setResult(null); setPending(attempt);
    try {
      const value = await api<ScanResult>('/api/demo/scans', { method: 'POST', body: JSON.stringify(attempt) });
      setResult(value); setPending(null);
      void refreshAttendance(value.employeeId, value.factory);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Không xử lý được lượt quét.';
      setError(message);
      if (!(cause instanceof RetryableRequestError)) setPending(null);
    } finally { setSending(false); scanLockRef.current = false; }
  }

  function handleQr(qr: string) {
    if (scanLockRef.current || sending) return;
    const value = qr.trim();
    if (!value) { setError('Chưa có nội dung QR để quét.'); return; }
    scanLockRef.current = true;
    controlsRef.current?.stop(); controlsRef.current = null; setScanning(false);
    void sendScan({ requestId: crypto.randomUUID(), qr: value, factory, gateId: gateId.trim() || 'G01', direction });
  }

  async function startCamera() {
    setCameraError(''); setError(''); setScanning(true);
    try {
      if (!videoRef.current) throw new Error('Không có vùng xem camera.');
      const { BrowserQRCodeReader } = await import('@zxing/browser');
      const reader = new BrowserQRCodeReader();
      controlsRef.current = await reader.decodeFromVideoDevice(undefined, videoRef.current, (decoded) => {
        if (decoded) handleQr(decoded.getText());
      });
    } catch {
      setCameraError('Không mở được camera. Hãy cấp quyền camera hoặc dùng ô dán mã QR bên dưới.');
      setScanning(false);
    }
  }

  const current = result ? outcomeCopy[result.outcome] : null;
  const stateLabel = attendance?.state.state === 'IN' ? 'Đang ở trong' : attendance?.state.state === 'OUT' ? 'Đã ra cổng' : 'Chưa có dữ liệu';

  return <div className="app-shell">
    <header className="topbar">
      <div className="brand"><span className="brand-mark">T</span><span>TMC <span className="brand-light">Attendance</span></span></div>
      <div className="top-meta"><span className="live-dot" /> LOCAL DEMO <span className="top-sep" /> QR → GATE → ATTENDANCE</div>
    </header>

    <main>
      <section className="intro">
        <div><h1>Điểm danh qua cổng</h1><p>Hai góc nhìn của cùng một lượt quét: nhân viên đưa mã, kiosk ghi nhận kết quả từ Attendance Management.</p></div>
        <div className="simulation-note">Mô phỏng cổng &amp; passage · không kết nối turnstile thật</div>
      </section>

      <div className="workbench">
        <section className="panel employee-panel" aria-labelledby="employee-title">
          <div className="panel-head"><div><p className="section-index">NHÂN VIÊN</p><h2 id="employee-title">Mã QR của tôi</h2></div><span className="step-badge">01</span></div>
          <div className="form-row">
            <label>Mã nhân viên<input value={employeeId} maxLength={128} onChange={(event) => { setEmployeeId(event.target.value); setIssued(null); setQrImage(''); setPending(null); }} placeholder="VD: E017" /></label>
            <label>Nhà máy<select value={factory} onChange={(event) => { setFactory(event.target.value as Factory); setIssued(null); setQrImage(''); setPending(null); }}><option value="BINH_DUONG">Bình Dương</option><option value="LONG_AN">Long An</option></select></label>
          </div>
          <button className="primary-button" type="button" disabled={issuing} onClick={() => void issueQr()}>{issuing ? 'Đang tạo…' : issued ? 'Tạo mã QR mới' : 'Tạo mã QR'}</button>
          <div className={`qr-stage ${qrImage ? 'has-qr' : ''}`}>
            {qrImage ? <><img className="qr-image" src={qrImage} alt={`Mã QR demo của nhân viên ${employeeId}`} /><div className="qr-caption"><strong>{employeeId}</strong><span>{factoryName[factory]}</span></div></> : <div className="qr-empty"><div className="qr-empty-icon"><span /><span /><span /><span /></div><strong>Mã chưa được tạo</strong><span>Tạo mã để bắt đầu lượt điểm danh.</span></div>}
          </div>
          {issued && <div className={`expiry ${seconds === 0 ? 'expired' : ''}`}><span>{seconds > 0 ? `Hiệu lực còn ${seconds} giây` : 'Mã đã hết hạn'}</span><button type="button" onClick={() => void navigator.clipboard.writeText(issued.qr)}>Sao chép mã</button></div>}
          <p className="panel-footnote">Mã dùng một lần và hết hạn sau 60 giây. Dữ liệu nhân viên trong demo là dữ liệu giả lập.</p>
        </section>

        <section className="panel kiosk-panel" aria-labelledby="kiosk-title">
          <div className="panel-head"><div><p className="section-index">KIOSK / CỔNG</p><h2 id="kiosk-title">Quét &amp; xác nhận</h2></div><span className="step-badge">02</span></div>
          <div className="form-row kiosk-controls">
            <label>Cổng<input value={gateId} maxLength={128} onChange={(event) => setGateId(event.target.value)} /></label>
            <label>Chiều di chuyển<select value={direction} onChange={(event) => setDirection(event.target.value as Direction)}><option value="ENTRY">Vào cổng · ENTRY</option><option value="EXIT">Ra cổng · EXIT</option></select></label>
          </div>
          <div className={`camera-stage ${scanning ? 'camera-active' : ''}`}>
            <video ref={videoRef} muted playsInline aria-label="Camera quét mã QR" />
            {!scanning && <div className="camera-placeholder"><div className="scan-frame"><span /><span /><span /><span /></div><strong>Camera chưa bật</strong><span>Đưa mã QR vào khung quét sau khi bật camera.</span></div>}
            {scanning && <div className="camera-overlay"><span className="camera-pulse" /> Đang chờ mã QR</div>}
          </div>
          <div className="button-row"><button className="primary-button" type="button" disabled={sending} onClick={() => scanning ? (controlsRef.current?.stop(), setScanning(false)) : void startCamera()}>{scanning ? 'Dừng camera' : 'Bật camera quét'}</button><button className="secondary-button" type="button" disabled={!issued || sending} onClick={() => issued && handleQr(issued.qr)}>Dùng QR vừa tạo</button></div>
          {cameraError && <p className="inline-error" role="alert">{cameraError}</p>}
          <div className="manual-entry"><label htmlFor="manual-qr">Hoặc dán nội dung QR</label><div className="manual-row"><input id="manual-qr" value={manualQr} onChange={(event) => setManualQr(event.target.value)} placeholder="Dán mã QR để thử khi không có camera" /><button type="button" disabled={sending} onClick={() => handleQr(manualQr)}>Gửi</button></div></div>
        </section>
      </div>

      <div className="result-grid">
        <section className="result-panel" aria-live="polite"><div className="result-heading"><h2>Kết quả lượt quét</h2><span>{sending ? 'ĐANG XỬ LÝ' : result ? 'ĐÃ PHẢN HỒI' : 'CHỜ LƯỢT QUÉT'}</span></div>
          {sending ? <p className="muted">Đang chờ xác nhận từ Attendance Management…</p> : result && current ? <div className={`outcome ${result.outcome === 'RECORDED' ? 'success' : 'notice'}`}><strong>{result.replayed ? 'Đã xử lý lượt quét này trước đó' : current.title}</strong><p>{result.replayed ? 'Yêu cầu gửi lại dùng cùng request ID, không tạo thêm bản ghi.' : current.detail}</p><div className="outcome-meta"><span>{result.employeeId}</span><span>{result.direction}</span><span>{factoryName[result.factory]}</span></div></div> : <p className="muted">Quét mã để xem quyết định của cổng và trạng thái điểm danh.</p>}
          {error && <div className="error-box" role="alert"><strong>Chưa thể hoàn tất</strong><p>{error}</p>{pending && <button type="button" disabled={sending} onClick={() => void sendScan(pending)}>Thử gửi lại cùng lượt quét</button>}</div>}
        </section>

        <section className="result-panel history-panel"><div className="result-heading"><h2>Trạng thái nhân viên</h2><button type="button" onClick={() => void refreshAttendance(activeEmployee, factory)}>Làm mới</button></div><div className="status-line"><span className={`status-symbol ${attendance?.state.state.toLowerCase() || 'unknown'}`} /> <strong>{stateLabel}</strong><small>{activeEmployee}</small></div>
          {attendance?.state.requiresReview && <p className="review-note">Có hai lượt cùng chiều liên tiếp trong lịch sử; cần kiểm tra.</p>}
          <div className="history-list">{attendance?.history.length ? attendance.history.slice(0, 4).map((item) => <div className="history-item" key={item.sourceId}><span className={`direction-dot ${item.direction.toLowerCase()}`} /><div><strong>{item.direction === 'ENTRY' ? 'Vào cổng' : 'Ra cổng'}</strong><small>{item.gateId || 'Bản điều chỉnh'}</small></div><time>{new Date(item.occurredAt).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })}</time></div>) : <p className="muted">Chưa có lượt điểm danh nào.</p>}</div>
        </section>
      </div>
    </main>
    <footer>Demo nội bộ cho bài tập Software Architecture · Dữ liệu từ PostgreSQL</footer>
  </div>;
}
