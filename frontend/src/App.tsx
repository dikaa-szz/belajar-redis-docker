import { useEffect, useRef, useState, type FormEvent } from 'react';
import QRCode from 'qrcode';
import './App.css';

const envApiBaseUrl =
  typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL
    ? String(import.meta.env.VITE_API_BASE_URL).replace(/\/+$/, '')
    : '';

const API_BASE_URL = envApiBaseUrl || 'http://127.0.0.1:8001/api';
const HISTORY_STORAGE_KEY = 'url_shortener_history_v1';

type QrErrorCorrectionLevel = 'L' | 'M' | 'Q' | 'H';

interface QrCustomization {
  fgColor: string;
  bgColor: string;
  errorCorrectionLevel: QrErrorCorrectionLevel;
  downloadSize: number;
}

interface ShortUrlData {
  original_url: string;
  short_code: string;
  short_url: string;
  clicks: number;
  created_at?: string;
  updated_at?: string;
}

interface ShortenPayload {
  original_url: string;
  custom_code?: string;
}

interface ApiResponse<T> {
  success: boolean;
  message: string;
  data: T;
}

interface LaravelValidationError {
  message?: string;
  errors?: Record<string, string[]>;
}

const DEFAULT_QR_CUSTOM: QrCustomization = {
  fgColor: '#0f172a',
  bgColor: '#ffffff',
  errorCorrectionLevel: 'M',
  downloadSize: 400,
};

const QR_COLOR_PRESETS: Array<{ label: string; fg: string; bg: string }> = [
  { label: 'Klasik Gelap', fg: '#0f172a', bg: '#ffffff' },
  { label: 'Biru Royal', fg: '#1d4ed8', bg: '#eff6ff' },
  { label: 'Hijau Zamrud', fg: '#047857', bg: '#ecfdf5' },
  { label: 'Ungu Modern', fg: '#6d28d9', bg: '#f5f3ff' },
  { label: 'Mode Gelap', fg: '#f8fafc', bg: '#0f172a' },
];

function slugifyCode(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9_-]/g, '');
}

// Mengambil short_code saja jika user menempelkan URL lengkap (misal: http://127.0.0.1:8001/api/halo)
function extractShortCode(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';

  try {
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      const parsed = new URL(trimmed);
      const segments = parsed.pathname.split('/').filter(Boolean);
      return segments[segments.length - 1] ?? '';
    }
  } catch {
    // Jika bukan URL valid, lanjutkan pembersihan manual di bawah
  }

  const withoutQuery = trimmed.split('?')[0].split('#')[0];
  const segments = withoutQuery.split('/').filter(Boolean);
  return segments[segments.length - 1] ?? '';
}

function loadHistoryFromStorage(): ShortUrlData[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function parseJsonSafe<T>(response: Response): Promise<T | null> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function extractErrorMessage(
  body: (ApiResponse<unknown> & LaravelValidationError) | null,
  fallback: string
): string {
  if (body?.errors) {
    const firstFieldErrors = Object.values(body.errors)[0];
    if (Array.isArray(firstFieldErrors) && firstFieldErrors.length > 0) {
      return firstFieldErrors[0];
    }
  }
  return body?.message || fallback;
}

export function App() {
  const [originalUrl, setOriginalUrl] = useState<string>('');
  const [customCode, setCustomCode] = useState<string>('');
  const [result, setResult] = useState<ShortUrlData | null>(null);
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [statusNotice, setStatusNotice] = useState<string>('');
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [sharedCode, setSharedCode] = useState<string | null>(null);

  // Kunci menu aksi tambahan per item (misal: "result:kode" atau "history:kode")
  const [expandedMenuKey, setExpandedMenuKey] = useState<string | null>(null);

  // State untuk Custom QR Code
  const [activeQrCode, setActiveQrCode] = useState<string | null>(null);
  const [qrCustom, setQrCustom] = useState<QrCustomization>(DEFAULT_QR_CUSTOM);
  const [qrImageMap, setQrImageMap] = useState<Record<string, string>>({});
  const [qrError, setQrError] = useState<string>('');
  const [copiedQrCode, setCopiedQrCode] = useState<string | null>(null);

  // State untuk ganti / setel ulang nama short_code yang sudah ada
  const [editingCode, setEditingCode] = useState<string | null>(null);
  const [renameInput, setRenameInput] = useState<string>('');
  const [isRenaming, setIsRenaming] = useState<boolean>(false);

  const [history, setHistory] = useState<ShortUrlData[]>(() => loadHistoryFromStorage());
  const [refreshingCode, setRefreshingCode] = useState<string | null>(null);

  const [statsCode, setStatsCode] = useState<string>('');
  const [statsData, setStatsData] = useState<ShortUrlData | null>(null);
  const [statsError, setStatsError] = useState<string>('');
  const [isCheckingStats, setIsCheckingStats] = useState<boolean>(false);
  const [liveSync, setLiveSync] = useState<boolean>(true);

  const pollTimeoutsRef = useRef<number[]>([]);

  useEffect(() => {
    try {
      localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(history));
    } catch {
      // Abaikan jika localStorage tidak tersedia
    }
  }, [history]);

  useEffect(() => {
    return () => {
      pollTimeoutsRef.current.forEach((id) => window.clearTimeout(id));
      pollTimeoutsRef.current = [];
    };
  }, []);

  const toggleActionMenu = (menuKey: string) => {
    setExpandedMenuKey((prev) => (prev === menuKey ? null : menuKey));
  };

  const buildQrCacheKey = (code: string, custom: QrCustomization) =>
    `${code}|${custom.fgColor}|${custom.bgColor}|${custom.errorCorrectionLevel}|${custom.downloadSize}`;

  const generateQrDataUrl = async (
    code: string,
    targetUrl: string,
    custom: QrCustomization = qrCustom,
    widthPx = 260
  ): Promise<string | null> => {
    const cacheKey = `${buildQrCacheKey(code, custom)}|w=${widthPx}`;
    if (qrImageMap[cacheKey]) {
      return qrImageMap[cacheKey];
    }

    try {
      const dataUrl = await QRCode.toDataURL(targetUrl, {
        width: widthPx,
        margin: 2,
        errorCorrectionLevel: custom.errorCorrectionLevel,
        color: {
          dark: custom.fgColor,
          light: custom.bgColor,
        },
      });
      setQrImageMap((prev) => ({ ...prev, [cacheKey]: dataUrl }));
      return dataUrl;
    } catch {
      setQrError('Gagal membuat QR Code. Coba periksa kontras warna atau format URL.');
      return null;
    }
  };

  // Render ulang pratinjau QR saat kustomisasi berubah dan panel QR sedang terbuka
  useEffect(() => {
    if (!activeQrCode) return;

    const targetItem =
      result?.short_code === activeQrCode
        ? result
        : history.find((item) => item.short_code === activeQrCode);

    if (!targetItem) return;

    let cancelled = false;
    void (async () => {
      const dataUrl = await generateQrDataUrl(
        targetItem.short_code,
        targetItem.short_url,
        qrCustom,
        260
      );
      if (!cancelled && dataUrl) {
        setQrError('');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeQrCode, qrCustom, result, history]);

  const handleToggleQr = async (code: string, targetUrl: string) => {
    setQrError('');
    if (activeQrCode === code) {
      setActiveQrCode(null);
      return;
    }

    const dataUrl = await generateQrDataUrl(code, targetUrl, qrCustom, 260);
    if (dataUrl) {
      setActiveQrCode(code);
    }
  };

  const handleDownloadQr = async (code: string, targetUrl: string) => {
    setQrError('');
    const dataUrl = await generateQrDataUrl(
      code,
      targetUrl,
      qrCustom,
      qrCustom.downloadSize
    );
    if (!dataUrl) return;

    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = `qr-${code}-${qrCustom.downloadSize}px.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleCopyQrImage = async (code: string, targetUrl: string) => {
    setQrError('');
    if (
      typeof ClipboardItem === 'undefined' ||
      !navigator.clipboard ||
      typeof navigator.clipboard.write !== 'function'
    ) {
      setQrError('Browser ini tidak mendukung salin gambar langsung ke clipboard. Gunakan Unduh PNG.');
      return;
    }

    const dataUrl = await generateQrDataUrl(
      code,
      targetUrl,
      qrCustom,
      qrCustom.downloadSize
    );
    if (!dataUrl) return;

    try {
      const res = await fetch(dataUrl);
      const blob = await res.blob();
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      setCopiedQrCode(code);
      setTimeout(() => setCopiedQrCode((prev) => (prev === code ? null : prev)), 2000);
    } catch {
      setQrError('Gagal menyalin gambar QR ke clipboard. Coba gunakan Unduh PNG.');
    }
  };

  const upsertHistoryItem = (item: ShortUrlData, previousCode?: string) => {
    setHistory((prev) => {
      const filtered = prev.filter(
        (entry) =>
          entry.short_code !== item.short_code &&
          (!previousCode || entry.short_code !== previousCode)
      );
      return [item, ...filtered];
    });
  };

  const applyLatestStats = (latest: ShortUrlData) => {
    upsertHistoryItem(latest);

    setResult((prev) =>
      prev && prev.short_code === latest.short_code
        ? { ...prev, clicks: latest.clicks, short_url: latest.short_url }
        : prev
    );

    setStatsData((prev) =>
      prev && prev.short_code === latest.short_code ? latest : prev
    );
  };

  const fetchStatsByCode = async (
    targetCode: string,
    options?: { silent?: boolean; selectAsActiveStats?: boolean }
  ) => {
    const cleanCode = extractShortCode(targetCode);
    if (!cleanCode) {
      if (!options?.silent) {
        setStatsError('Masukkan short code terlebih dahulu.');
      }
      return null;
    }

    if (options?.selectAsActiveStats) {
      setStatsCode(cleanCode);
    }

    if (!options?.silent) {
      setStatsError('');
      setIsCheckingStats(true);
      setRefreshingCode(cleanCode);
    }

    try {
      const response = await fetch(
        `${API_BASE_URL}/stats/${encodeURIComponent(cleanCode)}`,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
          },
        }
      );

      const body = await parseJsonSafe<ApiResponse<ShortUrlData> & { message?: string }>(
        response
      );

      if (!response.ok || !body?.data) {
        if (!options?.silent) {
          setStatsData(null);
          setStatsError(
            body?.message || 'Short code tidak ditemukan atau terjadi kesalahan.'
          );
        }
        return null;
      }

      const latest = body.data;
      if (options?.selectAsActiveStats) {
        setStatsCode(latest.short_code);
        setStatsData(latest);
        setStatsError('');
      }
      applyLatestStats(latest);
      return latest;
    } catch {
      if (!options?.silent) {
        setStatsData(null);
        setStatsError('Terjadi kesalahan saat mengambil statistik.');
      }
      return null;
    } finally {
      if (!options?.silent) {
        setIsCheckingStats(false);
        setRefreshingCode(null);
      }
    }
  };

  useEffect(() => {
    const activeCode = extractShortCode(statsData?.short_code || statsCode);
    if (!liveSync || !activeCode) return;

    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void fetchStatsByCode(activeCode, { silent: true });
      }
    }, 3000);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void fetchStatsByCode(activeCode, { silent: true });
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [liveSync, statsData?.short_code, statsCode]);

  const handleLinkClick = (item: ShortUrlData) => {
    const code = extractShortCode(item.short_code || item.short_url);
    if (!code) return;

    const optimisticClicks = (item.clicks ?? 0) + 1;
    const optimisticItem: ShortUrlData = {
      ...item,
      short_code: code,
      clicks: optimisticClicks,
    };

    applyLatestStats(optimisticItem);
    setStatsCode(code);
    setStatsData((prev) =>
      prev && prev.short_code === code
        ? { ...prev, clicks: optimisticClicks }
        : prev
    );

    const delays = [400, 1200, 2500];
    delays.forEach((delay) => {
      const timeoutId = window.setTimeout(() => {
        void fetchStatsByCode(code, { silent: true });
      }, delay);
      pollTimeoutsRef.current.push(timeoutId);
    });
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMessage('');
    setStatusNotice('');
    setQrError('');
    setResult(null);
    setCopiedCode(null);
    setExpandedMenuKey(null);
    setIsLoading(true);

    const cleanCustomCode = slugifyCode(customCode);
    const payload: ShortenPayload = {
      original_url: originalUrl.trim(),
    };

    if (cleanCustomCode !== '') {
      payload.custom_code = cleanCustomCode;
    }

    try {
      const response = await fetch(`${API_BASE_URL}/shorten`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });

      const body = await parseJsonSafe<ApiResponse<ShortUrlData> & LaravelValidationError>(
        response
      );

      if (!response.ok || !body?.data) {
        setErrorMessage(
          extractErrorMessage(body, `Gagal membuat short URL dari server (${API_BASE_URL}).`)
        );
        return;
      }

      const created = body.data;
      setResult(created);
      setStatsCode(created.short_code);
      setStatsData(created);
      setStatsError('');
      setOriginalUrl('');
      setCustomCode('');
      setStatusNotice(body.message || 'Short URL berhasil dibuat.');
      upsertHistoryItem(created);
    } catch {
      setErrorMessage(`Gagal terhubung ke server backend (${API_BASE_URL}).`);
    } finally {
      setIsLoading(false);
    }
  };

  const startRename = (code: string) => {
    setErrorMessage('');
    setStatusNotice('');
    setEditingCode(code);
    setRenameInput(code);
    setExpandedMenuKey(null);
  };

  const cancelRename = () => {
    setEditingCode(null);
    setRenameInput('');
  };

  const handleRenameSubmit = async (e: FormEvent<HTMLFormElement>, oldCode: string) => {
    e.preventDefault();
    const cleanNewCode = slugifyCode(renameInput);

    if (!cleanNewCode) {
      setErrorMessage('Masukkan nama short code baru terlebih dahulu.');
      return;
    }

    if (cleanNewCode === oldCode) {
      cancelRename();
      return;
    }

    setErrorMessage('');
    setStatusNotice('');
    setIsRenaming(true);

    try {
      const response = await fetch(
        `${API_BASE_URL}/urls/${encodeURIComponent(oldCode)}`,
        {
          method: 'PATCH',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ new_code: cleanNewCode }),
        }
      );

      const body = await parseJsonSafe<
        ApiResponse<ShortUrlData & { previous_code?: string }> & LaravelValidationError
      >(response);

      if (!response.ok || !body?.data) {
        setErrorMessage(extractErrorMessage(body, 'Gagal mengubah nama short code.'));
        return;
      }

      const updated = body.data;
      upsertHistoryItem(updated, oldCode);

      if (result?.short_code === oldCode) {
        setResult(updated);
      }
      if (statsData?.short_code === oldCode || statsCode === oldCode) {
        setStatsCode(updated.short_code);
        setStatsData(updated);
      }
      if (activeQrCode === oldCode) {
        setActiveQrCode(updated.short_code);
        void generateQrDataUrl(updated.short_code, updated.short_url, qrCustom, 260);
      }

      setStatusNotice(
        body.message || `Nama berhasil diubah menjadi ${updated.short_code}.`
      );
      cancelRename();
    } catch {
      setErrorMessage(`Gagal terhubung ke server backend (${API_BASE_URL}).`);
    } finally {
      setIsRenaming(false);
    }
  };

  const handleStatsSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    await fetchStatsByCode(statsCode, { selectAsActiveStats: true });
  };

  const handleCopy = async (shortUrl: string, code: string) => {
    try {
      await navigator.clipboard.writeText(shortUrl);
      setCopiedCode(code);
      setTimeout(() => setCopiedCode((prev) => (prev === code ? null : prev)), 2000);
    } catch {
      setErrorMessage('Gagal menyalin URL ke clipboard.');
    }
  };

  const markSharedFeedback = (code: string) => {
    setSharedCode(code);
    window.setTimeout(() => {
      setSharedCode((prev) => (prev === code ? null : prev));
    }, 2000);
  };

  const handleNativeShare = async (item: ShortUrlData) => {
    const shareText = `Cek link ini: ${item.short_url}`;

    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: `Short Link (${item.short_code})`,
          text: shareText,
          url: item.short_url,
        });
        markSharedFeedback(item.short_code);
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return;
        }
      }
    }

    await handleCopy(item.short_url, item.short_code);
    setStatusNotice('Link disalin ke clipboard (Web Share tidak didukung di browser ini).');
  };

  const getWhatsAppShareUrl = (item: ShortUrlData) =>
    `https://wa.me/?text=${encodeURIComponent(`Cek link ini: ${item.short_url}`)}`;

  const getTelegramShareUrl = (item: ShortUrlData) =>
    `https://t.me/share/url?url=${encodeURIComponent(item.short_url)}&text=${encodeURIComponent(
      `Link pendek: ${item.short_code}`
    )}`;

  const handleRemoveHistoryItem = (code: string) => {
    setHistory((prev) => prev.filter((item) => item.short_code !== code));
    if (editingCode === code) {
      cancelRename();
    }
    if (activeQrCode === code) {
      setActiveQrCode(null);
    }
    setExpandedMenuKey((prev) =>
      prev === `result:${code}` || prev === `history:${code}` ? null : prev
    );
  };

  const handleClearHistory = () => {
    setHistory([]);
    cancelRename();
    setActiveQrCode(null);
    setExpandedMenuKey(null);
  };

  const renderLinkActions = (
    item: ShortUrlData,
    variant: 'result' | 'history'
  ) => {
    const menuKey = `${variant}:${item.short_code}`;
    const isMenuOpen = expandedMenuKey === menuKey;
    const isPrimary = variant === 'result';
    const baseBtnClass = isPrimary
      ? 'us-btn us-btn--secondary'
      : 'us-btn us-btn--mini';

    return (
      <div className="us-actions-wrapper">
        <div className="us-action-group">
          <button
            type="button"
            onClick={() => void handleCopy(item.short_url, item.short_code)}
            className={baseBtnClass}
          >
            {copiedCode === item.short_code ? 'Tersalin' : 'Salin'}
          </button>

          <button
            type="button"
            onClick={() => void handleNativeShare(item)}
            className={baseBtnClass}
          >
            {sharedCode === item.short_code ? 'Dibagikan' : 'Bagikan'}
          </button>

          <button
            type="button"
            onClick={() => void handleToggleQr(item.short_code, item.short_url)}
            className={baseBtnClass}
          >
            {activeQrCode === item.short_code ? 'Tutup QR' : 'Custom QR'}
          </button>

          <button
            type="button"
            onClick={() => toggleActionMenu(menuKey)}
            aria-expanded={isMenuOpen}
            className={`${baseBtnClass}${isMenuOpen ? ' us-btn--active' : ''}`}
          >
            {isMenuOpen ? 'Tutup Opsi' : 'Lainnya'}
          </button>
        </div>

        {isMenuOpen && (
          <div className="us-secondary-menu">
            <a
              href={getWhatsAppShareUrl(item)}
              target="_blank"
              rel="noreferrer"
              onClick={() => setExpandedMenuKey(null)}
              className="us-btn us-btn--mini"
            >
              WhatsApp
            </a>

            <a
              href={getTelegramShareUrl(item)}
              target="_blank"
              rel="noreferrer"
              onClick={() => setExpandedMenuKey(null)}
              className="us-btn us-btn--mini"
            >
              Telegram
            </a>

            <button
              type="button"
              onClick={() => startRename(item.short_code)}
              className="us-btn us-btn--mini"
            >
              Ganti Nama
            </button>

            <button
              type="button"
              onClick={() => {
                setExpandedMenuKey(null);
                void fetchStatsByCode(item.short_code, { selectAsActiveStats: true });
              }}
              disabled={refreshingCode === item.short_code}
              className="us-btn us-btn--mini"
            >
              {refreshingCode === item.short_code
                ? 'Memuat...'
                : isPrimary
                ? 'Refresh Klik'
                : 'Update Klik'}
            </button>

            {variant === 'history' && (
              <button
                type="button"
                onClick={() => handleRemoveHistoryItem(item.short_code)}
                className="us-btn us-btn--mini-danger"
              >
                Buang
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderQrPanel = (code: string, shortUrl: string) => {
    if (activeQrCode !== code) return null;
    const previewKey = `${buildQrCacheKey(code, qrCustom)}|w=260`;
    const imgSrc = qrImageMap[previewKey];

    return (
      <div className="us-qr-box">
        <div className="us-qr-layout">
          <div className="us-qr-preview-col">
            {imgSrc ? (
              <img
                src={imgSrc}
                alt={`QR Code untuk ${shortUrl}`}
                style={{ backgroundColor: qrCustom.bgColor }}
                className="us-qr-image"
              />
            ) : (
              <div className="us-qr-placeholder">Membuat QR...</div>
            )}
            <div className="us-qr-caption">
              Target: <strong>{shortUrl}</strong>
            </div>
          </div>

          <div className="us-qr-controls-col">
            <div className="us-qr-section-label">Preset Tema Cepat</div>
            <div className="us-preset-row">
              {QR_COLOR_PRESETS.map((preset) => {
                const isSelected =
                  qrCustom.fgColor.toLowerCase() === preset.fg.toLowerCase() &&
                  qrCustom.bgColor.toLowerCase() === preset.bg.toLowerCase();
                return (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() =>
                      setQrCustom((prev) => ({
                        ...prev,
                        fgColor: preset.fg,
                        bgColor: preset.bg,
                      }))
                    }
                    className={`us-preset-chip${isSelected ? ' us-preset-chip--active' : ''}`}
                  >
                    <span
                      style={{
                        backgroundColor: preset.fg,
                        borderColor: preset.bg,
                      }}
                      className="us-swatch-dot"
                    />
                    <span>{preset.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="us-qr-color-grid">
              <label className="us-qr-field-label">
                <span>Warna QR</span>
                <div className="us-color-input-wrap">
                  <input
                    type="color"
                    value={qrCustom.fgColor}
                    onChange={(e) =>
                      setQrCustom((prev) => ({ ...prev, fgColor: e.target.value }))
                    }
                    className="us-color-picker"
                  />
                  <span className="us-color-hex">{qrCustom.fgColor.toUpperCase()}</span>
                </div>
              </label>

              <label className="us-qr-field-label">
                <span>Warna Latar</span>
                <div className="us-color-input-wrap">
                  <input
                    type="color"
                    value={qrCustom.bgColor}
                    onChange={(e) =>
                      setQrCustom((prev) => ({ ...prev, bgColor: e.target.value }))
                    }
                    className="us-color-picker"
                  />
                  <span className="us-color-hex">{qrCustom.bgColor.toUpperCase()}</span>
                </div>
              </label>
            </div>

            <div className="us-qr-color-grid">
              <label className="us-qr-field-label">
                <span>Resolusi Unduh</span>
                <select
                  value={qrCustom.downloadSize}
                  onChange={(e) =>
                    setQrCustom((prev) => ({
                      ...prev,
                      downloadSize: Number(e.target.value),
                    }))
                  }
                  className="us-qr-select"
                >
                  <option value={240}>240 x 240 px</option>
                  <option value={400}>400 x 400 px</option>
                  <option value={600}>600 x 600 px</option>
                </select>
              </label>

              <label className="us-qr-field-label">
                <span>Error Correction</span>
                <select
                  value={qrCustom.errorCorrectionLevel}
                  onChange={(e) =>
                    setQrCustom((prev) => ({
                      ...prev,
                      errorCorrectionLevel: e.target.value as QrErrorCorrectionLevel,
                    }))
                  }
                  className="us-qr-select"
                >
                  <option value="L">L — Rendah (7%)</option>
                  <option value="M">M — Sedang (15%)</option>
                  <option value="Q">Q — Tinggi (25%)</option>
                  <option value="H">H — Maksimal (30%)</option>
                </select>
              </label>
            </div>

            <div className="us-action-group">
              <button
                type="button"
                onClick={() => void handleDownloadQr(code, shortUrl)}
                className="us-btn us-btn--mini-primary"
              >
                Unduh PNG ({qrCustom.downloadSize}px)
              </button>
              <button
                type="button"
                onClick={() => void handleCopyQrImage(code, shortUrl)}
                className="us-btn us-btn--mini"
              >
                {copiedQrCode === code ? 'Gambar Tersalin' : 'Salin Gambar'}
              </button>
              <button
                type="button"
                onClick={() => setQrCustom(DEFAULT_QR_CUSTOM)}
                className="us-btn us-btn--mini"
              >
                Reset
              </button>
              <button
                type="button"
                onClick={() => setActiveQrCode(null)}
                className="us-btn us-btn--mini"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  };

  const renderRenameForm = (currentCode: string) => (
    <form
      onSubmit={(e) => void handleRenameSubmit(e, currentCode)}
      className="us-rename-form"
    >
      <input
        type="text"
        value={renameInput}
        onChange={(e) => setRenameInput(e.target.value)}
        placeholder="nama-baru-link"
        className="us-rename-input"
        autoFocus
      />
      <button
        type="submit"
        disabled={isRenaming}
        className="us-btn us-btn--mini-primary"
      >
        {isRenaming ? 'Menyimpan...' : 'Simpan Nama'}
      </button>
      <button
        type="button"
        onClick={cancelRename}
        disabled={isRenaming}
        className="us-btn us-btn--mini"
      >
        Batal
      </button>
    </form>
  );

  return (
    <div className="us-page">
      <div className="us-container">
        <header className="us-header">
          <div className="us-badge-row">
            <span className="us-badge">Custom QR Code</span>
            <span className="us-badge">Bagikan Link</span>
          </div>
          <h1 className="us-title">URL Shortener Dashboard</h1>
          <p className="us-subtitle">
            Pendekkan URL, atur nama custom agar rapi, kustomisasi QR Code, bagikan link, dan pantau klik secara langsung.
          </p>
        </header>

        <section className="us-card" aria-label="Form Buat Short URL">
          <form onSubmit={handleSubmit} className="us-form">
            <div className="us-field-group">
              <label htmlFor="original-url" className="us-label">
                URL Asli
              </label>
              <input
                id="original-url"
                type="url"
                required
                placeholder="https://example.com/artikel-atau-halaman-panjang"
                value={originalUrl}
                onChange={(e) => setOriginalUrl(e.target.value)}
                className="us-input"
              />
            </div>

            <div className="us-field-group">
              <label htmlFor="custom-code" className="us-label">
                Custom Nama Link <span className="us-optional">(Opsional — huruf, angka, -, _)</span>
              </label>
              <input
                id="custom-code"
                type="text"
                placeholder="contoh: promo-spesial"
                value={customCode}
                onChange={(e) => setCustomCode(e.target.value)}
                className="us-input"
              />
              {customCode.trim() !== '' && (
                <span className="us-helper-text">
                  Pratinjau nama rapi: <strong>{slugifyCode(customCode) || '-'}</strong>
                </span>
              )}
            </div>

            <button
              type="submit"
              disabled={isLoading}
              className="us-btn us-btn--primary"
            >
              {isLoading ? 'Membuat Short URL...' : 'Buat Short URL'}
            </button>
          </form>

          {statusNotice && (
            <div role="status" className="us-notice-box">
              {statusNotice}
            </div>
          )}

          {qrError && (
            <div role="alert" className="us-error-box">
              {qrError}
            </div>
          )}

          {errorMessage && (
            <div role="alert" className="us-error-box">
              {errorMessage}
            </div>
          )}

          {result && (
            <div className="us-result-box">
              <div className="us-result-header">
                <span className="us-result-tag">Berhasil Dibuat</span>
                <span className="us-click-pill">{result.clicks} Klik</span>
              </div>

              <div className="us-short-url-row">
                <a
                  href={result.short_url}
                  target="_blank"
                  rel="noreferrer"
                  onClick={() => handleLinkClick(result)}
                  className="us-short-url-link"
                >
                  {result.short_url}
                </a>

                {renderLinkActions(result, 'result')}
              </div>

              {renderQrPanel(result.short_code, result.short_url)}
              {editingCode === result.short_code && renderRenameForm(result.short_code)}

              <div className="us-meta-text">
                <div>
                  <strong>Kode / Alias:</strong>{' '}
                  <code className="us-code-chip">{result.short_code}</code>
                </div>
                <div className="us-break-all">
                  <strong>URL Tujuan:</strong> {result.original_url}
                </div>
              </div>
            </div>
          )}
        </section>

        <div className="us-grid">
          <section className="us-card" aria-label="Cek Statistik Klik">
            <div className="us-stats-header">
              <div>
                <h2 className="us-section-title">Statistik Klik Realtime</h2>
                <p className="us-section-desc">
                  Angka naik otomatis saat link diklik &amp; disinkronkan tiap 3 detik.
                </p>
              </div>

              <div className="us-sync-controls">
                <span
                  className={`us-sync-pill ${
                    liveSync ? 'us-sync-pill--live' : 'us-sync-pill--paused'
                  }`}
                >
                  <span className="us-sync-dot" aria-hidden="true" />
                  <span>{liveSync ? 'Live Sync Aktif' : 'Jeda'}</span>
                </span>

                <label className="us-toggle-label">
                  <input
                    type="checkbox"
                    checked={liveSync}
                    onChange={(e) => setLiveSync(e.target.checked)}
                  />
                  <span>Auto-sync</span>
                </label>
              </div>
            </div>

            <form onSubmit={handleStatsSubmit} className="us-stats-form">
              <input
                type="text"
                placeholder="Masukkan kode atau link pendek..."
                value={statsCode}
                onChange={(e) => setStatsCode(e.target.value)}
                className="us-input us-input--grow"
              />
              <button
                type="submit"
                disabled={isCheckingStats}
                className="us-btn us-btn--dark"
              >
                {isCheckingStats ? 'Mencari...' : 'Cek'}
              </button>
            </form>

            {statsError && (
              <div role="alert" className="us-error-box">
                {statsError}
              </div>
            )}

            {statsData && (
              <div className="us-stats-card">
                <div className="us-stats-card-top">
                  <span className="us-stats-eyebrow">Ringkasan Performa</span>
                  <code className="us-code-chip">{statsData.short_code}</code>
                </div>

                <div className="us-stat-hero">
                  <span className="us-stat-number">{statsData.clicks}</span>
                  <span className="us-stat-unit">total klik tercatat</span>
                </div>

                <div className="us-meta-text">
                  <div className="us-break-all">
                    <strong>URL Asli:</strong> {statsData.original_url}
                  </div>
                </div>
              </div>
            )}
          </section>

          <section className="us-card" aria-label="Riwayat Short URL">
            <div className="us-history-top">
              <div>
                <h2 className="us-section-title">Riwayat ({history.length})</h2>
                <p className="us-section-desc">
                  Klik link untuk menguji klik, bagikan, atau kustomisasi QR.
                </p>
              </div>
              {history.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearHistory}
                  className="us-btn us-btn--danger-outline"
                >
                  Hapus Semua
                </button>
              )}
            </div>

            {history.length === 0 ? (
              <div className="us-empty-state">
                Belum ada riwayat URL. Buat short URL pertama Anda di atas.
              </div>
            ) : (
              <div className="us-history-list">
                {history.map((item) => (
                  <div key={item.short_code} className="us-history-card">
                    <div className="us-history-card-top">
                      <a
                        href={item.short_url}
                        target="_blank"
                        rel="noreferrer"
                        onClick={() => handleLinkClick(item)}
                        className="us-history-link"
                      >
                        {item.short_url}
                      </a>
                      <span className="us-click-pill">{item.clicks} klik</span>
                    </div>

                    <div className="us-history-url">{item.original_url}</div>

                    {renderQrPanel(item.short_code, item.short_url)}
                    {editingCode === item.short_code && renderRenameForm(item.short_code)}

                    {renderLinkActions(item, 'history')}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

export default App;